import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { createAgent, getAgent, isValidId, listAgents, removeAgent, updateAgent, writeAgentClaudeMd } from "./agents-store.js";
import { archiveCurrentPrompt } from "./agent-prompt-archive.js";
import { t } from "./i18n.js";
import { generateClaudeMd } from "./prompt-generator.js";
import type { ApprovalRequester } from "./validate-command-hook.js";
import { appendHistoryEvent } from "./history.js";
import { logEvent } from "./journal.js";

export const CREATE_AGENT_TOOL_NAME = "mcp__allkin-agent-admin__create_agent";
export const UPDATE_AGENT_PROMPT_TOOL_NAME = "mcp__allkin-agent-admin__update_agent_prompt";
export const REMOVE_AGENT_TOOL_NAME = "mcp__allkin-agent-admin__remove_agent";

/** Notifie le superviseur (process parent) pour démarrer/arrêter le process de
 *  l'agent créé/supprimé — un worker ne peut pas forker un autre worker lui-même. */
export interface AgentLifecycleNotifier {
  notifyCreated(agentId: string): void;
  notifyRemoved(agentId: string): void;
}

function createCreateAgentTool(notifier: AgentLifecycleNotifier) {
  return tool(
    "create_agent",
    "Crée un nouvel agent Allkin persistant, avec un CLAUDE.md généré automatiquement à partir de la " +
      "description fournie. L'agent créé démarre sans aucun droit : ni accès système, ni lecture système, " +
      "ni gestion des agents. Tu ne peux pas lui en accorder — seul l'utilisateur le peut, depuis " +
      "l'interface web. Inutile donc de créer un agent dans l'espoir qu'il fasse ce que tu n'as pas le " +
      "droit de faire : il aura exactement les mêmes limites que toi.",
    {
      name: z
        .string()
        .describe(
          "Name of the agent to create. Letters (accented ones included), digits, '-', '_' and " +
            "spaces only, a letter or a digit first, 50 characters at most. Its folder (its id) is " +
            "the name in small letters without accents, spaces kept; no other agent may have a name " +
            "giving the same folder."
        ),
      description: z
        .string()
        .describe(
          "Rôle et domaine de l'agent, aussi détaillé que nécessaire : c'est à partir de ce texte " +
            "que son CLAUDE.md est rédigé. Seuls les cent premiers caractères sont conservés comme " +
            "étiquette dans la liste des agents — écris-les donc en premier, en une phrase claire."
        ),
    },
    async (args) => {
      let agent;
      try {
        // Born with nothing (no agent grants a right), the memory included.
        agent = createAgent({ name: args.name, description: args.description, canRemember: false });
      } catch (error) {
        return {
          content: [
            { type: "text" as const, text: `Échec de la création : ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }

      try {
        // Sur args.description, pas sur agent.description : le store n'a gardé
        // que les cent premiers caractères comme étiquette, alors que la
        // rédaction du rôle mérite tout ce que l'agent a écrit.
        const claudeMd = await generateClaudeMd({ name: agent.name, description: args.description });
        writeAgentClaudeMd(agent.id, claudeMd);
      } catch (error) {
        // L'agent existe déjà avec le template générique par défaut ; la génération du
        // prompt a échoué mais ce n'est pas bloquant, on le signale simplement.
        notifier.notifyCreated(agent.id);
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Agent "${agent.id}" créé, mais la génération automatique du prompt a échoué ` +
                `(${error instanceof Error ? error.message : String(error)}) : il garde le template par défaut.`,
            },
          ],
        };
      }

      notifier.notifyCreated(agent.id);
      return {
        content: [{ type: "text" as const, text: `Agent "${agent.id}" (${agent.name}) créé avec un prompt généré.` }],
      };
    }
  );
}

/** Why an agent's role cannot be rewritten by another agent, or null when it can. */
function promptUpdateRefusal(selfAgentId: string, agentId: string): string | null {
  if (!isValidId(agentId)) return `Unknown agent: ${agentId}.`;
  if (agentId === selfAgentId) {
    return "You cannot rewrite your own role with this tool. Tell the user, who can do it from the web interface.";
  }
  const target = getAgent(agentId);
  if (!target) return `Unknown agent: ${agentId}.`;
  if (target.plugin) {
    return `"${target.name}" (${agentId}) is the agent of an integration: its role is its integration's and cannot be rewritten. Explain it to the user rather than trying again.`;
  }
  return null;
}

function createUpdateAgentPromptTool(selfAgentId: string) {
  return tool(
    "update_agent_prompt",
    "Regenerates the CLAUDE.md (the role) of an existing agent from a new description, and updates its " +
      "recorded description (visible to the other agents). The user approves each rewrite, and the previous " +
      "role is archived. The agents of integrations and your own role are out of reach of this tool.",
    {
      agent_id: z.string().describe("Identifiant de l'agent à reprompter"),
      description: z.string().describe("Nouvelle description du rôle de l'agent, sert à régénérer son CLAUDE.md"),
    },
    async (args) => {
      // Checked again here: the hook asks the user, this is what holds if it is ever missing.
      const refusal = promptUpdateRefusal(selfAgentId, args.agent_id);
      const agent = refusal ? undefined : getAgent(args.agent_id);
      if (!agent) {
        return {
          content: [{ type: "text" as const, text: refusal ?? `Unknown agent: ${args.agent_id}.` }],
          isError: true,
        };
      }

      try {
        const claudeMd = await generateClaudeMd({ name: agent.name, description: args.description });
        // The role in place may be the owner's own writing: kept
        // (claude-md-versions/, see agent-prompt-archive.ts).
        archiveCurrentPrompt(agent.id);
        writeAgentClaudeMd(agent.id, claudeMd);
        updateAgent(agent.id, { description: args.description });
        // Signed by the agent that rewrote it (this runs in its worker).
        logEvent("agent.role.edited", {
          target: { kind: "agent", id: agent.id, name: agent.name },
          data: { by: "agent", chars: claudeMd.length },
        });
      } catch (error) {
        return {
          content: [
            { type: "text" as const, text: `Échec de la régénération : ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }

      return {
        content: [{ type: "text" as const, text: `Prompt de "${agent.id}" régénéré.` }],
      };
    }
  );
}

function createRemoveAgentTool(selfAgentId: string, notifier: AgentLifecycleNotifier) {
  return tool(
    "remove_agent",
    "Supprime définitivement un agent (fichiers, historique, commande shell dédiée). Irréversible — " +
      "demande une validation explicite de l'utilisateur.",
    {
      agent_id: z.string().describe("Identifiant de l'agent à supprimer"),
    },
    async (args) => {
      if (args.agent_id === selfAgentId) {
        return {
          content: [{ type: "text" as const, text: "Impossible de se supprimer soi-même." }],
          isError: true,
        };
      }

      const known = listAgents().some((a) => a.id === args.agent_id);
      if (!known) {
        return {
          content: [{ type: "text" as const, text: `Agent inconnu : ${args.agent_id}.` }],
          isError: true,
        };
      }

      try {
        removeAgent(args.agent_id);
      } catch (error) {
        return {
          content: [
            { type: "text" as const, text: `Échec de la suppression : ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }

      notifier.notifyRemoved(args.agent_id);
      return { content: [{ type: "text" as const, text: `Agent "${args.agent_id}" supprimé.` }] };
    }
  );
}

export function createAgentAdminMcpServer(selfAgentId: string, notifier: AgentLifecycleNotifier) {
  return createSdkMcpServer({
    name: "allkin-agent-admin",
    version: "0.1.0",
    tools: [
      createCreateAgentTool(notifier),
      createUpdateAgentPromptTool(selfAgentId),
      createRemoveAgentTool(selfAgentId, notifier),
    ],
  });
}

interface RemoveAgentInput {
  agent_id: string;
}

/**
 * Garde-fou pour remove_agent : même carte d'approbation que run_command
 * (command_proposal), déjà câblée de bout en bout jusqu'à l'UI web.
 * create_agent has no such hook on purpose: the agent it creates is born
 * without any right, and can be deleted afterwards. update_agent_prompt has
 * its own, below.
 */
export function createValidateAgentRemovalHook(sessionPath: string, requestApproval: ApprovalRequester): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};

    const preInput = input as PreToolUseHookInput;
    if (preInput.tool_name !== REMOVE_AGENT_TOOL_NAME) return {};

    const { agent_id } = preInput.tool_input as unknown as RemoveAgentInput;
    const target = getAgent(agent_id);

    // An integration's agent: a plain refusal, without asking the user —
    // asking would suggest the answer is theirs, while the deletion would
    // fail anyway (agents-store.removeAgent).
    if (target?.plugin) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            `"${target.name}" (${agent_id}) is the agent of an integration: it leaves with its integration and cannot be deleted. ` +
            "Explain it to the user rather than trying again.",
        },
      };
    }

    const command = `allkin agent remove ${agent_id}`;
    const explanation = target
      ? `Suppression définitive de l'agent "${target.name}" (${agent_id}) : son historique et ses sessions seront perdus.`
      : `Suppression définitive de l'agent "${agent_id}".`;

    const approved = await requestApproval({ command, explanation, riskLevel: "élevé", tool: REMOVE_AGENT_TOOL_NAME });

    if (!approved) {
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level: "élevé",
        status: "refused",
      });
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "Suppression refusée par l'utilisateur.",
        },
      };
    }

    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    };
  };
}

interface UpdateAgentPromptInput {
  agent_id: string;
  description: string;
}

/**
 * Guard for update_agent_prompt: the role of an agent is what it obeys. An
 * agent that could rewrite another's without anyone seeing it would give its
 * orders to an administrator — so the user reads the new description and
 * approves it, on the same card as a command.
 */
export function createValidateAgentPromptHook(
  selfAgentId: string,
  sessionPath: string,
  requestApproval: ApprovalRequester
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};

    const preInput = input as PreToolUseHookInput;
    if (preInput.tool_name !== UPDATE_AGENT_PROMPT_TOOL_NAME) return {};

    const { agent_id, description } = preInput.tool_input as unknown as UpdateAgentPromptInput;
    const refusal = promptUpdateRefusal(selfAgentId, String(agent_id ?? ""));
    if (refusal) {
      return {
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: refusal },
      };
    }

    const target = getAgent(agent_id)!;
    const command = `allkin agent role ${agent_id}`;
    const explanation = t("server.agentAdmin.rewriteRole", {
      name: target.name,
      id: agent_id,
      description: String(description ?? "").trim(),
    });
    const approved = await requestApproval({ command, explanation, riskLevel: "moyen", tool: UPDATE_AGENT_PROMPT_TOOL_NAME });

    if (!approved) {
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level: "moyen",
        status: "refused",
      });
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "Rewrite refused by the user.",
        },
      };
    }

    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
  };
}
