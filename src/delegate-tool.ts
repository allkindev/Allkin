import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { listAgents } from "./agents-store.js";

export const DELEGATE_TOOL_NAME = "mcp__allkin-orchestration__delegate_to_agent";

/** Profondeur maximale d'une chaîne de délégations (A -> B -> C -> D). Au-delà,
 *  l'outil refuse plutôt que de risquer une boucle A -> B -> A -> B -> ... */
export const MAX_DELEGATE_DEPTH = 3;

/**
 * Temps qu'un agent accepte d'attendre la réponse d'un agent délégué avant de
 * rendre la main. Passé ce délai, l'outil renvoie une erreur et l'agent reprend
 * son tour : mieux vaut une réponse « je n'ai pas pu joindre X » qu'une
 * conversation figée.
 *
 * Le superviseur s'aligne dessus pour récupérer ses propres traces (voir
 * DELEGATE_RECLAIM_MS) : les deux délais doivent rester solidaires, d'où cette
 * constante unique plutôt qu'un nombre recopié de chaque côté.
 */
export const DELEGATE_TIMEOUT_MS = 5 * 60_000;

export type DelegateFn = (targetAgentId: string, message: string, depth: number) => Promise<string>;

/**
 * @param allowedAgentIds Agents que celui-ci a le droit de solliciter, tels que
 *   résolus par reachableAgents() (agent-rights.ts). `undefined` = every
 *   agent, read at each call — one created after the session started
 *   included (the agent's `canTalkToAllAgents`, 2026-12-04). C'est
 *   la même liste que celle affichée dans son prompt : l'outil ne doit ni en
 *   refuser une qui y figure, ni en accepter une qui n'y figure pas.
 */
export function createDelegateToAgentTool(
  selfAgentId: string,
  delegate: DelegateFn,
  depth: number,
  allowedAgentIds?: string[]
) {
  const joignables = (): { id: string; name: string }[] => {
    // Un agent de plugin ne se sollicite pas : il travaille pour son plugin.
    const autres = listAgents().filter((a) => a.id !== selfAgentId && !a.plugin && !a.disabled);
    if (!allowedAgentIds) return autres;
    const permis = new Set(allowedAgentIds);
    return autres.filter((a) => permis.has(a.id));
  };

  return tool(
    "delegate_to_agent",
    "Délègue une tâche à un autre agent persistant et renvoie sa réponse. " +
      "Utiliser pour faire le lien entre agents spécialisés plutôt que de répondre soi-même hors de son domaine. " +
      "La liste des agents disponibles (id, nom, description) figure dans la section « Autres agents Allkin » du prompt système.",
    {
      agent_id: z.string().describe("Identifiant de l'agent cible (voir la section « Autres agents Allkin » du prompt système)"),
      message: z.string().describe("Message/tâche à transmettre à l'agent cible"),
    },
    async (args) => {
      if (args.agent_id === selfAgentId) {
        return {
          content: [{ type: "text" as const, text: "Impossible de se déléguer une tâche à soi-même." }],
          isError: true,
        };
      }

      if (depth >= MAX_DELEGATE_DEPTH) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Profondeur de délégation maximale atteinte (${MAX_DELEGATE_DEPTH}) : la chaîne de délégations ` +
                "est déjà trop longue pour continuer (risque de boucle). Réponds directement avec ce que tu sais, " +
                "ou explique la limite à l'utilisateur.",
            },
          ],
          isError: true,
        };
      }

      // Un agent hors de la liste est traité comme inexistant : du point de vue
      // de celui qui appelle, c'est la même chose — il n'a jamais été annoncé
      // dans son prompt, et lui apprendre ici qu'il existe mais lui est
      // interdit l'inviterait à chercher un détour.
      const disponibles = joignables();
      if (!disponibles.some((a) => a.id === args.agent_id)) {
        const available = disponibles.map((a) => `${a.id} (${a.name})`).join(", ");
        return {
          content: [
            {
              type: "text" as const,
              text: available
                ? `Agent inconnu : ${args.agent_id}. Agents disponibles : ${available}.`
                : "Aucun agent ne t'est accessible : traite la demande toi-même, ou explique la limite à l'utilisateur.",
            },
          ],
          isError: true,
        };
      }

      try {
        const reply = await delegate(args.agent_id, args.message, depth + 1);
        return { content: [{ type: "text" as const, text: reply }] };
      } catch (error) {
        return {
          content: [
            { type: "text" as const, text: `Échec de la délégation : ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }
    }
  );
}

export function createDelegateMcpServer(
  selfAgentId: string,
  delegate: DelegateFn,
  depth: number,
  allowedAgentIds?: string[]
) {
  return createSdkMcpServer({
    name: "allkin-orchestration",
    version: "0.1.0",
    tools: [createDelegateToAgentTool(selfAgentId, delegate, depth, allowedAgentIds)],
  });
}
