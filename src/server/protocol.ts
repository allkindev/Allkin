import type { Attachment } from "../attachments.js";
import type { EngineCommand } from "../engine-commands.js";
import type { ContextReport } from "../context-usage.js";
import type { FormSpec, FormValues } from "../form-tool.js";
import type { AgentExchangeRecord, ContextCompactRecord, GoalRecord, ImageRecord, MediaRecord, MemoryRecord, MessageFile } from "../history.js";
import type { RelayedEvent } from "../journal.js";
import type { SubagentActivity, TurnOutcome } from "../runtime/agent-session.js";
import type { GoalRefusal } from "../goal-tool.js";
import type { GoalView } from "./goals.js";
import type { TurnUsageRecord } from "../usage-store.js";
import type { ComputerRequestKind } from "../computers-protocol.js";
import type { BrowserRequestKind } from "../browser-protocol.js";

/** Messages envoyés par le superviseur (parent) vers un worker d'agent (child). */
export type ParentToWorkerMessage =
  /* `logged`: the supervisor already wrote the message to the session log (so
     a conversation opened right away shows it), the worker must not write it
     again. `fresh`: that log was empty before this message — the session
     starts here, it is not a resume. */
  | {
      type: "user_message";
      sessionId: string;
      text: string;
      attachments?: Attachment[];
      delegateDepth?: number;
      /** Nobody is in front of the screen (a task run by program): no automatic approval. */
      unattended?: boolean;
      /** A delegation whose automatic approval is carried (2026-12-18): the
       *  agent that asked, from a conversation where the user is, named in
       *  this agent's `autoApproveFrom`. Decided by the supervisor; the
       *  worker reads the agent's list again before applying it. */
      approvalFrom?: string;
      /** An audit (server/agent-audit.ts), or a goal under way
       *  (server/goals.ts): every tool call and its result go up as
       *  tool_call / tool_result messages, for the server to judge. */
      observeTools?: boolean;
      logged?: boolean;
      fresh?: boolean;
    }
  | { type: "set_auto_approve"; sessionId: string; value: boolean }
  /* The reasoning depth as saved on the agent (supervisor.setReasoning), in
     the SDK's words: "" or absent = the SDK's default. `model` only when the
     change named one, "" = the account's. See AgentSession.setRaisonnement. */
  | { type: "set_reasoning"; sessionId: string; effort?: string; thinking?: string; model?: string }
  // forSession: approved, and so is every command of this session after it.
  | { type: "approval_response"; sessionId: string; requestId: string; approved: boolean; forSession?: boolean }
  // values null = formulaire annulé par l'utilisateur.
  | { type: "form_response"; sessionId: string; requestId: string; values: FormValues | null }
  | { type: "close_session"; sessionId: string }
  | { type: "interrupt"; sessionId: string }
  /* A command of the engine the server decided to send (2026-11-18,
     engine-commands.ts): the Compact button, a /compact or a /context typed
     in the send box. `fresh`: the session's log was empty before it. */
  | { type: "engine_command"; sessionId: string; command: EngineCommand; args?: string; fresh?: boolean }
  /* What fills the model's context, asked by the gauge of the conversation's
     band (context-usage.ts): answered by a context_reply. */
  | { type: "context_request"; sessionId: string; requestId: string }
  | { type: "delegate_response"; requestId: string; text: string }
  | { type: "delegate_error"; requestId: string; message: string }
  /* The answer of the user's computer to a computer_call (server/computers.ts):
     what the client returned, or why nothing came (`code`: offline,
     cancelled, timeout, forbidden, confirm-refused, locked…). */
  | { type: "computer_reply"; requestId: string; ok: boolean; result?: unknown; code?: string; message?: string }
  /* The answer of the agent's browser to a browser_call (browser/engine.ts). */
  | { type: "browser_reply"; requestId: string; ok: boolean; result?: unknown; code?: string; message?: string }
  /* The server's answer to a goal_start (server/goals.ts). */
  | { type: "goal_reply"; requestId: string; ok: boolean; code?: GoalRefusal }
  // The tool calls of a live session reported from now on, or no longer.
  | { type: "observe_tools"; sessionId: string; on: boolean }
  /* The machine's time zone changed (src/machine-time.ts): the worker reads
     it again, as the server did. */
  | { type: "time_zone_changed" };

/** Messages envoyés par un worker d'agent (child) vers le superviseur (parent). */
export type WorkerToParentMessage =
  | { type: "ready" }
  | { type: "assistant_text"; sessionId: string; text: string }
  // What the agent is doing right now. Ephemeral: never logged — it only feeds
  // the work indicator of the conversation. `transient` marks a phase (thinking,
  // writing, preparing a tool call): the next activity replaces it instead of
  // adding a step after it.
  | { type: "activity"; sessionId: string; label: string; transient?: boolean }
  | {
      type: "command_proposal";
      sessionId: string;
      requestId: string;
      command: string;
      explanation: string;
      riskLevel: string;
      // A shell command the user may approve for the session or add to the
      // agent's list (see validate-command-hook.ts).
      shell?: boolean;
      /** The tool whose call waits for this approval (see CommandProposal). */
      tool?: string;
      /** An action on one of the user's computers (computers-tool.ts): the
       *  card names it. `name` is set by the supervisor, from its registry. */
      computer?: { id: string; name?: string };
      /** A call on the machine of an SSH service (ssh-tool.ts): `ssh:<service>`
       *  and its name. May be approved for the session or always, through a
       *  pattern saved as `ssh:<service> <pattern>`. */
      ssh?: { id: string; name: string };
      /** A change on a Home Assistant service (ha-tool.ts): the service and
       *  its name. May be approved for the session, never always. */
      service?: { id: string; name: string };
      /** A script of a competence (skill-script-tool.ts): `skill:<id>` and the
       *  competence's name. May be approved for the session or always — the
       *  card then saves `skill:<id> *`, the whole competence. */
      skill?: { id: string; name: string };
      /** A sequence of actions in the agent's browser (browser-tool.ts): the
       *  site it acts on, the page, `scope` — what "for this session" is keyed
       *  on: the site, on that computer when the browser is a PC's (lot 2). */
      browser?: { site: string; url: string; scope: string; computer?: { id: string; name: string } };
      /** May be approved for the rest of the session without being a shell
       *  command of the machine (no pattern, never ahead): a computer's. */
      forSession?: boolean;
    }
  // Formulaire à afficher dans le fil : l'agent attend qu'il soit rempli ou
  // annulé, exactement comme il attend une validation de commande.
  | { type: "form_request"; sessionId: string; requestId: string; form: FormSpec }
  // Commande exécutée sans jamais poser la question (liste blanche ou
  // auto-approbation globale) : pas de "command_proposal" pour elle, ce
  // message est la seule trace en direct qu'elle a eu lieu.
  | {
      type: "command_executed";
      sessionId: string;
      timestamp: string;
      command: string;
      explanation: string;
      riskLevel: string;
      output: string;
      exitCode: number | null;
      /** Run on one of the user's computers (computers-tool.ts), not on the machine. */
      computer?: { id: string; name: string };
      /** A navigation or a sequence in the agent's browser (browser-tool.ts):
       *  the page, and the computer when the browser is a PC's (lot 2). */
      browser?: { url: string; title: string; computer?: { id: string; name: string } };
    }
  // Image générée pendant le tour : affichée tout de suite dans le fil (elle
  // est aussi dans l'historique, pour les rechargements).
  | { type: "image_generated"; sessionId: string; timestamp: string; image: ImageRecord }
  // A video or an audio made during the turn (media-tools.ts): shown at once.
  | { type: "media_generated"; sessionId: string; timestamp: string; media: MediaRecord }
  // Files a tool saved in the agent's folder during the turn (the
  // attachments of a mail, gmail-tool.ts): their block in the thread at once.
  | { type: "files_saved"; sessionId: string; timestamp: string; files: MessageFile[] }
  // A memory kept, rewritten or forgotten by the agent (memory-tool.ts): its
  // line in the thread at once (it is in the history too, for reloads).
  | { type: "memory_changed"; sessionId: string; timestamp: string; memory: MemoryRecord }
  // The engine summarised the beginning of the conversation to free its
  // context: its line in the thread at once (it is in the history too).
  | { type: "context_compacted"; sessionId: string; timestamp: string; compact: ContextCompactRecord }
  /* The answer to a context_request: the engine's report, or none. */
  | { type: "context_reply"; requestId: string; report?: ContextReport }
  /* A session with `observeTools` (an audit, server/agent-audit.ts; a goal
     under way, server/goals.ts):
     what was called, with which arguments, and what came back — digests, not
     the full texts (see AgentSession). The server judges them; the model's
     own account of what it did is never trusted. A `denied` result is a
     refusal by one of Allkin's hooks, before the tool ran. */
  | { type: "tool_call"; sessionId: string; toolUseId: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; sessionId: string; toolUseId: string; name: string; ok: boolean; denied?: boolean; text: string; durationMs?: number }
  /* A tool call starting or ending, in every session (ToolActivity of
     agent-session.ts): the agent's profile lights the branch of the tool
     and the item it touches. Ephemeral, for the activity socket only. */
  | { type: "tool_activity"; sessionId: string; phase: "start" | "end"; toolUseId: string; tool: string; item?: string }
  /* A sub-agent of the session starting, at work, ending (SubagentActivity of
     agent-session.ts): the satellites of the agent's profile. The supervisor
     keeps the ones at work (getSubagents), for a profile opened meanwhile. */
  | ({ type: "subagent_activity"; sessionId: string } & SubagentActivity)
  // usage absent si la comptabilité a échoué : le tour reste terminé, c'est
  // seulement la ligne de coût qui manque.
  // `queued`, set by the supervisor: messages sent during this turn that the
  // agent starts on now — the session keeps working. At least 1 while a goal
  // is under way: the work is not over with the turn (keepsWorking).
  // `outcome`: how it ended, when it was not by itself.
  | { type: "turn_done"; sessionId: string; usage?: TurnUsageRecord; queued?: number; outcome?: TurnOutcome }
  | { type: "error"; sessionId: string; message: string }
  | { type: "closed"; sessionId: string }
  /* What the engine read of a subscription's windows in the headers of a
     call (its `rate_limit_event`, as it came): for the Consumption page. The
     supervisor records it (account-status.ts) and passes it on to nobody. */
  | { type: "account_limits"; accountId: string; info: unknown }
  // sessionId : la session de l'agent demandeur. Sans elle, le superviseur
  // saurait router la réponse (via requestId) mais pas à quelle conversation
  // utilisateur rattacher l'échange pour l'afficher.
  | {
      type: "delegate_request";
      requestId: string;
      sessionId: string;
      targetAgentId: string;
      message: string;
      delegateDepth: number;
      /** The answer waits until the task is checked as done (server/goals.ts). */
      untilDone?: boolean;
    }
  /* The agent sets the goal of its conversation (goal-tool.ts): the server
     holds the goals (server/goals.ts) and answers with goal_reply. */
  | { type: "goal_start"; requestId: string; sessionId: string; goal: string; proof?: string }
  | { type: "agent_created"; agentId: string }
  | { type: "agent_removed"; agentId: string }
  /* A request for one of the user's computers (computers-tool.ts): the
     supervisor relays it to the page Allkin Client shows (server/computers.ts)
     and answers with computer_reply. `sessionId` is what an interruption of
     the turn cancels. */
  | { type: "computer_call"; requestId: string; sessionId: string; computerId: string; kind: ComputerRequestKind; args: Record<string, unknown> }
  // The computers reachable now (the supervisor's registry): answered by computer_reply.
  | { type: "computer_list"; requestId: string }
  /* A request for the agent's browser (browser-tool.ts): the supervisor
     holds the browsers (browser/engine.ts) and answers with browser_reply.
     `sessionId` is what an interruption of the turn cancels. */
  | { type: "browser_call"; requestId: string; sessionId: string; kind: BrowserRequestKind; args: Record<string, unknown> }
  // An event for the journal (journal.ts): the supervisor writes it, signed
  // with this worker's agent — whatever the message says.
  | { type: "journal"; event: RelayedEvent };

/**
 * Échange complet entre deux agents, fabriqué par le superviseur (et non par un
 * worker) une fois la délégation terminée, puis diffusé à la conversation
 * utilisateur qui est à l'origine de la chaîne.
 */
export interface AgentExchangeMessage {
  type: "agent_exchange";
  /** Session racine : celle qu'un navigateur a ouverte, jamais une session de délégation. */
  sessionId: string;
  timestamp: string;
  exchange: AgentExchangeRecord;
}

/**
 * A step of a conversation's goal, made by the server (server/goals.ts): its
 * line in the thread (`record`), or the answer to a /goal that changed nothing
 * (`say`: where the goal stands, or why not); the goal as it stands now, null
 * once it is gone; and what the session is doing (`now`: the server's clock),
 * for the page's work indicator.
 */
export interface GoalMessage {
  type: "goal";
  sessionId: string;
  timestamp: string;
  record?: GoalRecord;
  say?: "status" | "none" | GoalRefusal;
  goal: GoalView | null;
  work: SessionWork | null;
  now: number;
}

/** Ce qu'un client web peut recevoir : les messages du worker, plus ceux que le
 *  superviseur synthétise lui-même. */
/** One line of what a working session did: a tool call, or the phase it is in. */
export interface WorkStep {
  /** When it started (ms epoch). */
  at: number;
  label: string;
  transient?: boolean;
}

/** A session in the middle of a turn — what a conversation opened meanwhile
 *  needs to draw its work indicator. */
export interface SessionWork {
  sessionId: string;
  /** Start of the current turn (ms epoch). */
  since: number;
  /** Messages waiting behind the current turn. */
  queued: number;
  steps: WorkStep[];
}

export type ClientEventMessage = WorkerToParentMessage | AgentExchangeMessage | GoalMessage;
