import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { appendHistoryEvent, type RiskLevel } from "./history.js";
import { createCommandMatcher } from "./command-whitelist.js";
import { preferences } from "./preferences.js";
import { namesPrivateDir } from "./private-dir.js";

export const RUN_COMMAND_TOOL_NAME = "mcp__allkin__run_command";

export interface ValidationState {
  autoApproveAll: boolean;
}

interface RunCommandInput {
  command: string;
  explanation: string;
  risk_level: RiskLevel;
}

export interface CommandProposal {
  command: string;
  explanation: string;
  riskLevel: RiskLevel;
  /** A shell command of run_command: the only kind the user may approve for
   *  the rest of the session or add to the agent's list from the card. */
  shell?: boolean;
  /** The tool whose call waits for this approval: what an audit reads to
   *  answer by itself (server/agent-audit.ts), never the wording above. */
  tool?: string;
}

export type ApprovalRequester = (proposal: CommandProposal) => Promise<boolean>;

export function createValidateCommandHook(
  sessionPath: string,
  state: ValidationState,
  requestApproval: ApprovalRequester,
  autoApproveCommands: () => string[] = () => []
): HookCallback {

  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};

    const preInput = input as PreToolUseHookInput;
    if (preInput.tool_name !== RUN_COMMAND_TOOL_NAME) return {};

    const { command, explanation, risk_level } = preInput.tool_input as unknown as RunCommandInput;

    // Commands refused to every agent (Settings › Agents). Read at each
    // command, not when the session opens: a pattern added now applies to the
    // next command of every running agent. Checked first: neither the
    // auto-approval of an agent nor its own list can let one through.
    if (createCommandMatcher(preferences().commandDenyPatterns)(command)) {
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level,
        status: "refused",
      });
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Refused by Allkin: this command matches a pattern the user forbids to every agent " +
            "(Settings, Security, Forbidden commands). Do not try another way to the same result: " +
            "tell the user what you wanted to do and why.",
        },
      };
    }

    // The user's private folder (private-dir.ts): no agent reads nor changes
    // it. A command that names it is refused here, before any approval —
    // neither the agent's list nor its auto-approval lets it through.
    if (namesPrivateDir(command)) {
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level,
        status: "refused",
      });
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Refused by Allkin: this command touches the user's private folder (~/private), which no " +
            "agent may read or change. Do not try another way into it: tell the user what you needed.",
        },
      };
    }

    // La liste blanche ne dispense de rien d'autre que la question posée à
    // l'humain : la commande reste journalisée et exécutée exactement comme
    // une commande validée à la main (voir run-command-tool.ts).
    // The agent's list is read at each command too: a pattern added from an
    // approval card applies to the very next command of the session.
    const approved =
      state.autoApproveAll ||
      createCommandMatcher(autoApproveCommands(), "contained")(command) ||
      (await requestApproval({ command, explanation, riskLevel: risk_level, shell: true, tool: RUN_COMMAND_TOOL_NAME }));

    if (!approved) {
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level,
        status: "refused",
      });
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "Refused by the user. Do not run the same command again: ask them what they prefer.",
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
