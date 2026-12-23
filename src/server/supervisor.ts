import { preferences } from "../preferences.js";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { appendDelegationRecord, createSession, getAgent, removeSession, sessionFilePath, updateAgent, type AgentMeta } from "../agents-store.js";
import { cleanApprovalPattern } from "../command-whitelist.js";
import { syncAgentWorkshop } from "../agent-workshop.js";
import { DELEGATE_GOAL_MS, DELEGATE_TIMEOUT_MS } from "../delegate-tool.js";
import { DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES, readConfig } from "../config.js";
import { appendHistoryEvent, readHistory, type AgentExchangeRecord } from "../history.js";
import type { EngineCommand } from "../engine-commands.js";
import type { ContextReport } from "../context-usage.js";
import type { FormValues } from "../form-tool.js";
import { messageFiles, type Attachment } from "../attachments.js";
import { t } from "../i18n.js";
import { acceptRelayedEvent, logEvent, withActor, type JournalActor } from "../journal.js";
import { cancelComputerCalls, computerName, listComputers, requestComputer } from "./computers.js";
import { closeAllBrowsers, requestBrowser } from "../browser/engine.js";
import { recordAccountLimits } from "../account-status.js";
import type { ClientEventMessage, ParentToWorkerMessage, SessionWork, WorkStep, WorkerToParentMessage } from "./protocol.js";
import type { SubagentActivity } from "../runtime/agent-session.js";
import type { GoalRefusal } from "../goal-tool.js";
import type { Goal, GoalPause, GoalRun } from "../goals-store.js";

const isCompiled = import.meta.url.endsWith(".js");
const WORKER_PATH = fileURLToPath(new URL(isCompiled ? "../agent-worker.js" : "../agent-worker.ts", import.meta.url));

const MAX_RAPID_RESTARTS = 5;
/**
 * Quand le superviseur reprend ses billes sur une délégation restée ouverte.
 *
 * C'est l'agent demandeur qui tient le vrai délai (DELEGATE_TIMEOUT_MS, côté
 * worker) : passé celui-ci, il a déjà rendu la main et n'attend plus rien. Ce
 * qui reste ici, c'est la trace — l'entrée en mémoire et le fichier de session
 * de délégation, que rien ne vient effacer si la cible n'aboutit jamais (par
 * exemple une proposition de commande ouverte dans une session de délégation,
 * que personne ne validera jamais).
 *
 * Une minute après le renoncement du demandeur, donc : assez tard pour que la
 * fin normale ait toujours la priorité, assez tôt pour ne rien laisser traîner.
 */
const DELEGATE_RECLAIM_MS = DELEGATE_TIMEOUT_MS + 60_000;
/** What an agent gets back of a request carried over many turns. */
const DELEGATE_ANSWER_CHARS = 30_000;
/** Why a request "until it is done" came back unfinished, for the asking agent. */
const GOAL_ENDS: Record<GoalPause, string> = {
  user: "the user stopped it",
  needs_user: "it cannot go on without an answer or a decision",
  impossible: "it cannot be done as asked",
  idle: "the agent stopped acting on it",
  limit: "it was taken up as many times as allowed",
  failed: "its turns kept failing",
  disabled: "the agent was switched off",
};
const notFinished = (why: string, remark?: string): string =>
  `[Allkin] What you asked for is not finished: ${why}.${remark ? ` ${remark}` : ""} What was done stays done. To go on, ask again with what was missing: the agent starts a new conversation and knows nothing of this one.`;
const RESTART_WINDOW_MS = 30_000;
const RESTART_DELAY_MS = 2_000;
/** What is kept of the end of a worker's stderr, to tell why it crashed. */
const STDERR_TAIL_CHARS = 4096;

/** The last line of an error in what a worker wrote ("TypeError: …",
 *  "FATAL ERROR: … heap out of memory"): developer text, as Node printed it. */
function lastErrorLine(text: string): string | undefined {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^(?:Uncaught\s+)?[A-Z]?\w*(?:Error|Exception)\b|^FATAL ERROR\b/.test(lines[i])) return lines[i].slice(0, 300);
  }
  return undefined;
}

/** Cadence du balayage de veille. Le seuil réel est agentIdleTimeoutMinutes ;
 *  ce pas ne fait que décider de la précision avec laquelle on l'applique. */
const IDLE_SWEEP_MS = 60_000;

/** Conversation ouverte par un humain dans un navigateur, par opposition aux
 *  sessions de délégation qu'Allkin crée et détruit toute seule. */
interface RootSession {
  agentId: string;
  sessionId: string;
}

interface DelegateEntry {
  requestId: string;
  originAgentId: string;
  /** Agent qui doit répondre. Sans lui, la mort d'un worker ne permettrait pas
   *  de retrouver les délégations qu'il laisse en plan. */
  targetAgentId: string;
  /** The workers at both ends when the request was made. The delegation ends
   *  with either of them (handleChildExit); a worker started for the same
   *  agent since then knows nothing of it. */
  originChild: ChildProcess;
  targetChild: ChildProcess | undefined;
  /** Délai de garde : armé à l'ouverture, désarmé à la première issue. */
  timer: ReturnType<typeof setTimeout> | null;
  /** Session de l'agent demandeur — session utilisateur, ou session de
   *  délégation si la chaîne fait plus d'un maillon. */
  originSessionId: string;
  /** Conversation utilisateur au bout de la chaîne, celle qui affichera
   *  l'échange. Résolue à la création, jamais recalculée : les maillons
   *  intermédiaires disparaissent au fur et à mesure que la chaîne se dénoue. */
  root: RootSession;
  buffer: string[];
  /** Conservés pour l'archivage : la session est supprimée en fin de tour,
   *  l'échange doit survivre ailleurs. */
  request: string;
  requestedAt: string;
  /** How deep in a chain this session is, given again with every turn. */
  depth?: number;
  /** The asking agent, when this delegation carries the target's automatic
   *  approval (carriesApproval): given again with every turn. */
  approvalFrom?: string;
  /** "Until it is done": the answer waits for the end of the goal
   *  (server/goals.ts), not of the first turn; what each turn said. */
  untilDone?: { turns: string[] };
}

/**
 * Une tâche confiée à un agent par programme (voir runTask) : une session
 * jetable, dont on rassemble le texte jusqu'à la fin du tour. C'est ainsi que
 * l'interface d'un plugin fait travailler l'agent qui lui est dédié.
 * An action's run (server/actions.ts) is one too, in a session that stays.
 */
interface TaskEntry {
  agentId: string;
  /** The worker the task was given to: the task ends with it (handleChildExit). */
  child: ChildProcess | undefined;
  buffer: string[];
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (result: TaskResult) => void;
  reject: (error: Error) => void;
  /** See TaskOptions. */
  keepSession: boolean;
  actor?: JournalActor;
  onText?: (text: string) => void;
  /** Nobody is there and nothing is approved ahead: said with every message. */
  unattended: boolean;
  /** The run ends with its goal (server/goals.ts), not with its first turn. */
  untilDone: boolean;
  timeoutMs: number;
}

export interface TaskResult {
  text: string;
  usage?: unknown;
  sessionId: string;
  /** Run until it is done: how its goal ended — null when it was taken away. */
  goal?: GoalEnd | null;
}

/** How a goal ended, for who waits for it. */
export type GoalEnd = Pick<Goal, "state" | "reason" | "remark" | "relaunches">;

export interface TaskOptions {
  /** Past it the task is interrupted. */
  timeoutMs?: number;
  /** An action's run: the session stays in the agent's conversations, and
   *  what happens in it reaches the pages and the terminal attached to it.
   *  Without it the session is thrown away at the end (a tool's task). */
  keepSession?: boolean;
  /** The session to work in (an `allkin run` attached to it already); a new one otherwise. */
  sessionId?: string;
  /** The agent's automatic approval and its commands approved ahead apply:
   *  the owner's setting on an action. Never for a tool's task. */
  autoApprove?: boolean;
  /** Who refuses what nobody is there to approve, in the journal. */
  actor?: JournalActor;
  /** Each text of the agent, as it comes. */
  onText?: (text: string) => void;
  /** Files given with the message (a mission sent by an action). */
  attachments?: Attachment[];
  /** The work goes on until it is done (server/goals.ts): what is to be
   *  reached, and the run it belongs to. `timeoutMs` then bounds one turn. */
  untilDone?: { goal: string; run: GoalRun };
}

/** Délai de garde d'une tâche : au-delà, elle est abandonnée. */
const TASK_TIMEOUT_MS = 5 * 60_000;
/** Steps kept for a working session: enough to tell what a long turn did. */
const MAX_WORK_STEPS = 60;

/** Ce que fait un agent, du point de vue de l'utilisateur.
 *  - "awaiting_approval" prime sur "working" : c'est le seul état qui réclame
 *    une action humaine, il ne doit jamais être masqué par une autre session
 *    du même agent qui, elle, tourne encore. */
export type AgentActivityStatus = "idle" | "working" | "awaiting_approval";

/** What an approval may carry beyond yes or no — see respondApproval. */
export interface ApprovalRemember {
  session?: boolean;
  pattern?: string;
}

export type CommandProposalMessage = Extract<WorkerToParentMessage, { type: "command_proposal" }>;
export type FormRequestMessage = Extract<WorkerToParentMessage, { type: "form_request" }>;

export interface AgentEvent {
  agentId: string;
  sessionId: string;
  message: ClientEventMessage;
}

/** A sub-agent at work or just ended, as a profile opened meanwhile draws it
 *  (getSubagents): the last word of its worker, its times on the server's
 *  clock. */
export type SubagentView = Omit<SubagentActivity, "phase"> & { sessionId: string; endedAgoMs?: number };

/** How long an ended sub-agent stays known. */
const SUBAGENT_KEEP_MS = 2 * 60_000;

export interface AgentStatusChange {
  agentId: string;
  status: AgentActivityStatus;
}

/** Dernière erreur d'un agent, telle que l'accueil l'affiche. */
export interface AgentError {
  message: string;
  /** ISO 8601, comme tous les horodatages exposés aux clients. */
  at: string;
}

export interface AgentSupervisor {
  on(event: "event", listener: (e: AgentEvent) => void): this;
  on(event: "status", listener: (s: AgentStatusChange) => void): this;
  /** L'agent redémarrait en boucle : le superviseur a renoncé à le relancer. */
  on(event: "gave_up", listener: (e: { agentId: string }) => void): this;
  /* What the goals listen to (server/goals.ts): a message of someone's left,
     the user stopped the turn, a worker went with whatever it was doing, the
     emergency stop was lifted. */
  on(event: "user_message" | "interrupted", listener: (e: { agentId: string; sessionId: string }) => void): this;
  on(event: "worker_gone", listener: (e: { agentId: string; crashed: boolean }) => void): this;
  on(event: "resumed", listener: () => void): this;
  /** What happens in a delegation asked "until it is done": no page shows it. */
  on(event: "run_event", listener: (e: AgentEvent) => void): this;
}

/**
 * Superviseur : spawn/supervise un child process par agent, route les
 * messages IPC, et gère la délégation agent -> agent en interne
 * (les sessions de délégation ne sont jamais exposées aux clients web).
 */
/** A message was sent while the emergency stop is in force. */
export class AgentsPausedError extends Error {
  constructor() {
    super(t("server.supervisor.paused"));
    this.name = "AgentsPausedError";
  }
}

/** An agent switched off (AgentMeta.disabled): nothing
 *  reaches it — a conversation, a delegation, an action, a mission. */
export class AgentDisabledError extends Error {
  constructor(agentId: string) {
    super(t("server.supervisor.agentDisabled", { agent: getAgent(agentId)?.name ?? agentId }));
    this.name = "AgentDisabledError";
  }
}

export class AgentSupervisor extends EventEmitter {
  /** The current worker of each awake agent. A stopped worker leaves it at
   *  once, before its process is gone (see stopAgent). */
  private readonly children = new Map<string, ChildProcess>();
  private readonly restartTimestamps = new Map<string, number[]>();
  /** Restarts scheduled after a crash, until they run or a stop cancels them. */
  private readonly restartTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly delegateSessions = new Map<string, DelegateEntry>(); // sessionId -> entry
  private readonly taskSessions = new Map<string, TaskEntry>(); // sessionId -> entry
  // Sessions in the middle of a turn, by agent. An agent may have several
  // sessions open (delegation sessions among them): sets, not a boolean.
  // Whether a session waits for the user is not kept apart: it is what the
  // two registries below hold (isAwaiting).
  private readonly workingSessions = new Map<string, Set<string>>();
  /* What each working session is doing, by session id: start of the turn,
     messages queued behind it, steps taken so far. Ephemeral like the activity
     messages it is built from; a conversation opened in the middle of a turn
     reads it to draw its work indicator (see getWork). */
  private readonly work = new Map<string, { agentId: string; since: number; turns: number; steps: WorkStep[] }>();
  /* The sub-agents of each agent, by the Agent call that launched them: at
     work, or ended a short while ago — the satellites of its profile, for a
     page opened meanwhile (getSubagents). Ephemeral like the activity they
     are built from: an ended one goes SUBAGENT_KEEP_MS after its end. A
     sub-agent runs in the background by default and outlives the turn that
     launched it: nothing here follows the turns. */
  private readonly subagents = new Map<string, Map<string, { child: ChildProcess; startedAt: number; endedAt?: number; view: Omit<SubagentView, "elapsedMs" | "endedAgoMs"> }>>();
  private readonly subagentSweeps = new Map<string, ReturnType<typeof setTimeout>>();
  // The proposals waiting for an approval, whole (command, explanation, risk,
  // requestId), by agent then by request. Without them, a client that reloads
  // the thread (a change of view, a reconnection) could not draw the approval
  // card again: command_proposal is sent once, live, and never written to the
  // history. By request, not by session: sub-agents working in parallel make
  // one session wait for several approvals at once. It is also what an answer
  // is checked against (respondApproval): only what is in here still waits.
  // Kept until answered, the session interrupted or closed, or its worker
  // gone — not at the end of the turn: a sub-agent runs in the background by
  // default, and asks after the turn that launched it has ended.
  private readonly pendingProposals = new Map<string, Map<string, CommandProposalMessage>>();
  // The same for the forms waiting to be filled in, by request too and as
  // long: they are not written to the history either until answered (see
  // AgentSession), so without this a change of view would lose a form the
  // agent still waits for.
  private readonly pendingForms = new Map<string, Map<string, FormRequestMessage>>();
  // Dernière erreur remontée par un agent, et depuis quand il attend une
  // réponse : deux informations que le fil « Activité récente » de l'accueil
  // affiche, et que ni l'historique ni le statut ne portent. L'erreur est
  // volontairement effacée dès qu'un nouveau tour démarre — elle décrit ce qui
  // reste à traiter, pas un journal (celui-ci vit dans l'historique de session).
  private readonly lastErrors = new Map<string, AgentError>();
  private readonly awaitingSince = new Map<string, number>();
  /** Dernier signe de vie de chaque worker (message reçu ou envoyé), pour
   *  décider qui peut être éteint. Absent = jamais sollicité depuis son
   *  démarrage, ce qui compte comme une inactivité depuis toujours. */
  private readonly lastActivity = new Map<string, number>();
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;

  /** État courant de chaque agent vivant. Les agents non démarrés sont absents. */
  getAgentStatuses(): Record<string, AgentActivityStatus> {
    const statuses: Record<string, AgentActivityStatus> = {};
    for (const agentId of this.children.keys()) statuses[agentId] = this.getAgentStatus(agentId);
    return statuses;
  }

  private getAgentStatus(agentId: string): AgentActivityStatus {
    if (this.isAwaiting(agentId)) return "awaiting_approval";
    if (this.workingSessions.get(agentId)?.size) return "working";
    return "idle";
  }

  // Diffusé à chaque transition idle/working/awaiting_approval, pour que la
  // sidebar (et la page d'accueil) reflètent l'état en direct plutôt que
  // seulement au chargement de la page — sans ça, l'utilisateur ne voit un
  // statut à jour qu'en rechargeant ou en rouvrant l'agent.
  private emitStatus(agentId: string): void {
    const status = this.getAgentStatus(agentId);
    // Point de passage obligé de toute transition : c'est donc ici que se tient
    // à jour l'instant depuis lequel l'agent attend (première attente retenue,
    // pas la dernière — c'est l'ancienneté qui intéresse l'utilisateur).
    if (status === "awaiting_approval") {
      if (!this.awaitingSince.has(agentId)) this.awaitingSince.set(agentId, Date.now());
    } else {
      this.awaitingSince.delete(agentId);
    }
    this.emit("status", { agentId, status } satisfies AgentStatusChange);
  }

  /** Dernière erreur non suivie d'un nouveau tour, ou null. */
  getLastError(agentId: string): AgentError | null {
    return this.lastErrors.get(agentId) ?? null;
  }

  /** Depuis quand l'agent attend une réponse (ms epoch), ou null. */
  getAwaitingSince(agentId: string): number | null {
    return this.awaitingSince.get(agentId) ?? null;
  }

  /* ---- The goal of a conversation (server/goals.ts, 2026-12-16) ----
     The loop is not here: the supervisor only keeps a session at work between
     two of its turns, and says what the loop listens to — the events
     "user_message", "interrupted", "worker_gone" and "resumed". */

  /** True for a session whose work is not over with its turn. Set by the loop. */
  keepsWorking: ((agentId: string, sessionId: string) => boolean) | null = null;
  /** An agent sets the goal of its conversation (goal-tool.ts). Set by the loop. */
  startGoal: ((agentId: string, sessionId: string, goal: string, proof?: string) => { ok: true } | { ok: false; code: GoalRefusal }) | null = null;

  /** A goal for a run nobody follows: an action, a delegation. Returns what
   *  the model reads after the message, or null when the session cannot have
   *  one. Set by the loop, like the two below. */
  startRunGoal: ((agentId: string, sessionId: string, goal: string, run: GoalRun) => string | null) | null = null;
  /** The run of a session ends otherwise than by its goal: the goal goes with
   *  it, or stays paused in a conversation that stays. */
  dropRunGoal: ((agentId: string, sessionId: string, keep: boolean, why?: string) => void) | null = null;
  /** Whether a goal under way waits for an hour to come, with nothing running. */
  goalWaits: ((agentId: string, sessionId: string) => boolean) | null = null;

  /**
   * The goal of a run has ended — met, paused, or taken away (null): what
   * waited for it gets its answer. Called by the loop.
   */
  goalEnded(agentId: string, sessionId: string, end: GoalEnd | null): void {
    const task = this.taskSessions.get(sessionId);
    if (task?.untilDone) {
      this.finishTask(sessionId, null, { text: task.buffer.join("\n\n"), sessionId, goal: end });
      return;
    }
    const delegation = this.delegateSessions.get(sessionId);
    if (delegation?.untilDone) this.answerDelegation(agentId, sessionId, delegation, end);
  }

  /** What a message to this session must say again: a worker restarted has
   *  forgotten that nobody is there, or how deep in a chain it works. */
  private terms(sessionId: string): { unattended?: true; delegateDepth?: number; approvalFrom?: string } {
    const task = this.taskSessions.get(sessionId);
    if (task) return task.unattended ? { unattended: true } : {};
    const delegation = this.delegateSessions.get(sessionId);
    return {
      ...(delegation?.depth ? { delegateDepth: delegation.depth } : {}),
      ...(delegation?.approvalFrom ? { approvalFrom: delegation.approvalFrom } : {}),
    };
  }

  /**
   * Whether a delegation carries the automatic approval of the agent it goes
   * to (2026-12-18): the target names the asking agent in `autoApproveFrom`,
   * and the request comes from a conversation where the user is — never from
   * an action, a task run by program or another delegation, where nobody
   * stands behind the request. Read here, from what the server holds, never
   * from what the asking worker says of itself.
   */
  private carriesApproval(originAgentId: string, originSessionId: string, target: AgentMeta): boolean {
    if (!target.autoApproveFrom?.includes(originAgentId)) return false;
    const origin = getAgent(originAgentId);
    if (!origin || origin.plugin || origin.disabled) return false;
    if (this.taskSessions.has(originSessionId) || this.delegateSessions.has(originSessionId)) return false;
    return true;
  }

  /** The worker a supervised session now runs in. */
  private follow(agentId: string, sessionId: string): void {
    const child = this.children.get(agentId);
    const task = this.taskSessions.get(sessionId);
    if (task) {
      // Its agent may have been renamed meanwhile: the folder moved with the session.
      task.agentId = agentId;
      task.child = child;
      if (task.untilDone) this.armTask(sessionId, task);
    }
    const delegation = this.delegateSessions.get(sessionId);
    if (delegation) {
      delegation.targetAgentId = agentId;
      delegation.targetChild = child;
    }
  }

  /** Turns of this session running or waiting behind one — none between two
   *  turns of a goal, though the session is at work. */
  turnsUnderWay(sessionId: string): number {
    return this.work.get(sessionId)?.turns ?? 0;
  }

  /** A session nobody watches: a delegation, a task run by program, an action. */
  isSupervised(sessionId: string): boolean {
    return this.delegateSessions.has(sessionId) || this.taskSessions.has(sessionId);
  }

  subagentsAtWork(agentId: string, sessionId: string): boolean {
    for (const entry of this.subagents.get(agentId)?.values() ?? []) if (entry.endedAt === undefined && entry.view.sessionId === sessionId) return true;
    return false;
  }

  /** At work with no turn under way: what comes next is the loop's to send. */
  holdWork(agentId: string, sessionId: string): void {
    if (!this.work.has(sessionId)) this.work.set(sessionId, { agentId, since: Date.now(), turns: 0, steps: [] });
    this.mark(this.workingSessions, agentId, sessionId, true);
    this.emitStatus(agentId);
  }

  /** At rest again, unless a turn runs: its own end says it then. */
  releaseWork(agentId: string, sessionId: string): void {
    const work = this.work.get(sessionId);
    if (!work || work.turns > 0) return;
    this.work.delete(sessionId);
    this.mark(this.workingSessions, agentId, sessionId, false);
    this.emitStatus(agentId);
  }

  /** The tool calls of a session reported from now on, or no longer (its next
   *  messages say it again: sendUserMessage). */
  observeTools(agentId: string, sessionId: string, on: boolean): void {
    this.send(agentId, { type: "observe_tools", sessionId, on });
  }

  /**
   * A turn of a goal: a message of the server's, which the thread shows as a
   * line of its own (server/goals.ts) and never as the user's words.
   */
  sendGoalTurn(agentId: string, sessionId: string, text: string): void {
    if (this.paused) throw new AgentsPausedError();
    if (getAgent(agentId)?.disabled) throw new AgentDisabledError(agentId);
    this.ensureAwake(agentId);
    this.beginWork(agentId, sessionId, true);
    this.emitStatus(agentId);
    this.follow(agentId, sessionId);
    this.send(agentId, { type: "user_message", sessionId, text, observeTools: true, logged: true, fresh: false, ...this.terms(sessionId) });
  }

  /** Un tour démarre : l'agent travaille, et son erreur précédente n'a plus
   *  lieu d'être signalée. */
  private beginWork(agentId: string, sessionId: string, newTurn = false): void {
    this.mark(this.workingSessions, agentId, sessionId, true);
    this.lastErrors.delete(agentId);
    const work = this.work.get(sessionId);
    if (!work) this.work.set(sessionId, { agentId, since: Date.now(), turns: 1, steps: [] });
    // A message sent while the agent works waits for its turn: one more to go.
    else if (newTurn) {
      // Between two turns of a goal: this one starts now.
      if (work.turns === 0) {
        work.since = Date.now();
        work.steps = [];
      }
      work.turns += 1;
    }
  }

  /** True while this session works or waits for the user (a command to
   *  approve, a form): closing it then would cut what it is doing. */
  isSessionBusy(agentId: string, sessionId: string): boolean {
    return Boolean(this.workingSessions.get(agentId)?.has(sessionId)) || this.isAwaiting(agentId, sessionId);
  }

  /** Where a conversation stands: at work, waiting for the user (a command
   *  to approve, a form), or neither — the state of a sent mission. */
  sessionState(agentId: string, sessionId: string): "working" | "awaiting" | "idle" {
    if (this.isAwaiting(agentId, sessionId)) return "awaiting";
    if (this.workingSessions.get(agentId)?.has(sessionId)) return "working";
    return "idle";
  }

  /** True while something of this agent waits for the user — a command to
   *  approve, a form to fill in —, in this session when one is named. */
  private isAwaiting(agentId: string, sessionId?: string): boolean {
    const waits = (pending: { sessionId: string }) => sessionId === undefined || pending.sessionId === sessionId;
    return (
      [...(this.pendingProposals.get(agentId)?.values() ?? [])].some(waits) ||
      [...(this.pendingForms.get(agentId)?.values() ?? [])].some(waits)
    );
  }

  /** Sessions of this agent in the middle of a turn, with what they did so far. */
  getWork(agentId: string): SessionWork[] {
    const out: SessionWork[] = [];
    for (const [sessionId, work] of this.work) {
      if (work.agentId !== agentId) continue;
      out.push({ sessionId, since: work.since, queued: Math.max(0, work.turns - 1), steps: work.steps });
    }
    return out;
  }

  /** The sub-agents of this agent at work, and those ended a short while ago, oldest first. */
  getSubagents(agentId: string): SubagentView[] {
    const now = Date.now();
    return [...(this.subagents.get(agentId)?.values() ?? [])].map(({ startedAt, endedAt, view }) => ({
      ...view,
      elapsedMs: (endedAt ?? now) - startedAt,
      ...(endedAt !== undefined ? { endedAgoMs: now - endedAt } : {}),
    }));
  }

  private hasSubagentsAtWork(agentId: string): boolean {
    for (const entry of this.subagents.get(agentId)?.values() ?? []) if (entry.endedAt === undefined) return true;
    return false;
  }

  /** What a worker says of a sub-agent, kept for getSubagents. */
  private noteSubagent(agentId: string, child: ChildProcess, message: Extract<WorkerToParentMessage, { type: "subagent_activity" }>): void {
    const { type: _type, phase, elapsedMs, ...view } = message;
    let byCall = this.subagents.get(agentId);
    if (!byCall) this.subagents.set(agentId, (byCall = new Map()));
    const now = Date.now();
    const known = byCall.get(view.toolUseId);
    // What the start said (the task asked) stays when the next words do not repeat it.
    if (known) known.view = { ...known.view, ...view };
    else byCall.set(view.toolUseId, { child, startedAt: now - elapsedMs, view });
    if (phase === "end") byCall.get(view.toolUseId)!.endedAt = now;
    this.sweepSubagents(agentId);
  }

  /** The ended ones are forgotten SUBAGENT_KEEP_MS after their end, the
   *  next of them looked at when its time comes. */
  private sweepSubagents(agentId: string): void {
    clearTimeout(this.subagentSweeps.get(agentId));
    this.subagentSweeps.delete(agentId);
    const byCall = this.subagents.get(agentId);
    if (!byCall) return;
    const now = Date.now();
    let next = Infinity;
    for (const [toolUseId, entry] of byCall) {
      if (entry.endedAt === undefined) continue;
      const left = entry.endedAt + SUBAGENT_KEEP_MS - now;
      if (left <= 0) byCall.delete(toolUseId);
      else next = Math.min(next, left);
    }
    if (byCall.size === 0) {
      this.subagents.delete(agentId);
      return;
    }
    if (next === Infinity) return;
    const timer = setTimeout(() => this.sweepSubagents(agentId), next + 50);
    timer.unref?.();
    this.subagentSweeps.set(agentId, timer);
  }

  /** A worker gone, its sub-agents with it: said ended ("stopped") to the open pages. */
  private stopSubagentsOf(agentId: string, child: ChildProcess): void {
    const now = Date.now();
    for (const entry of this.subagents.get(agentId)?.values() ?? []) {
      if (entry.child !== child || entry.endedAt !== undefined) continue;
      entry.endedAt = now;
      entry.view = { ...entry.view, status: "stopped" };
      const message = { type: "subagent_activity" as const, phase: "end" as const, ...entry.view, elapsedMs: now - entry.startedAt };
      this.emit("event", { agentId, sessionId: entry.view.sessionId, message } satisfies AgentEvent);
    }
    this.sweepSubagents(agentId);
  }

  /** A step of a working session. A transient one (a phase: thinking, writing)
   *  is replaced by whatever comes next. */
  private noteStep(sessionId: string, label: string, transient?: boolean): void {
    const work = this.work.get(sessionId);
    if (!work) return;
    if (work.steps.at(-1)?.transient) work.steps.pop();
    // An empty label only ends the phase in flight.
    if (label) work.steps.push({ at: Date.now(), label, ...(transient ? { transient: true } : {}) });
    if (work.steps.length > MAX_WORK_STEPS) work.steps.splice(0, work.steps.length - MAX_WORK_STEPS);
  }

  /** Propositions encore en attente de validation pour un agent, tous
   *  sessions confondues — ce que le fil doit redessiner à l'ouverture. */
  getPendingProposals(agentId: string): CommandProposalMessage[] {
    return [...(this.pendingProposals.get(agentId)?.values() ?? [])];
  }

  /** Formulaires encore à remplir pour un agent — ce que le fil doit
   *  redessiner à l'ouverture, au même titre que les propositions. */
  getPendingForms(agentId: string): FormRequestMessage[] {
    return [...(this.pendingForms.get(agentId)?.values() ?? [])];
  }

  private mark(map: Map<string, Set<string>>, agentId: string, sessionId: string, on: boolean): void {
    if (on) {
      let set = map.get(agentId);
      if (!set) map.set(agentId, (set = new Set()));
      set.add(sessionId);
    } else {
      map.get(agentId)?.delete(sessionId);
    }
  }

  hasAgent(agentId: string): boolean {
    return this.children.has(agentId);
  }

  /** PID du process de cet agent, pour le relevé CPU/RAM de la page Système.
   *  undefined si l'agent n'est pas démarré. */
  getAgentPid(agentId: string): number | undefined {
    return this.children.get(agentId)?.pid;
  }

  /**
   * Démarre l'agent s'il dort, et note qu'on vient de le solliciter.
   *
   * Un worker éteint n'est pas un worker perdu : sa conversation est relue
   * depuis son historique au démarrage (AgentSession.isResume), et le worker
   * ouvre la session à la demande (getOrCreateSession). Réveiller revient donc
   * à forker un process — mesuré à ~0,15 s, invisible devant un tour de modèle.
   */
  private ensureAwake(agentId: string): void {
    if (!this.children.has(agentId)) this.spawnAgent(agentId);
    /* Still no worker, and no pause to explain it: Node refused the fork
       (spawnAgent). Said to the caller before anything waits for the agent. */
    if (!this.children.has(agentId) && !this.paused) throw new Error(t("server.supervisor.notStarted", { agent: agentId }));
    this.lastActivity.set(agentId, Date.now());
  }

  /**
   * Vrai si l'agent peut être éteint sans rien perdre.
   *
   * Tout ce qu'un worker garde en mémoire disparaît avec lui : validation en
   * attente, formulaire ouvert, tour en cours. On n'éteint donc que ce qui
   * n'attend rien et ne fait rien — y compris du côté des délégations, dans les
   * deux sens : ni celles qu'il doit honorer, ni celles dont il attend la
   * réponse.
   */
  private isDormant(agentId: string): boolean {
    if (this.workingSessions.get(agentId)?.size) return false;
    if (this.isAwaiting(agentId)) return false;
    // A sub-agent in the background works after its turn: put to sleep, it would die with the worker.
    if (this.hasSubagentsAtWork(agentId)) return false;
    for (const entry of this.delegateSessions.values()) {
      if (entry.targetAgentId === agentId || entry.originAgentId === agentId) return false;
    }
    return true;
  }

  /** Éteint les workers inactifs depuis assez longtemps. Appelé périodiquement. */
  private sweepIdleAgents(): void {
    const minutes = readConfig().agentIdleTimeoutMinutes ?? DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES;
    if (minutes <= 0) return; // veille désactivée
    const seuil = Date.now() - minutes * 60_000;

    for (const agentId of [...this.children.keys()]) {
      if ((this.lastActivity.get(agentId) ?? 0) > seuil) continue;
      if (!this.isDormant(agentId)) {
        // Occupé : on repart de maintenant, sinon il serait candidat à
        // l'extinction à la seconde où il se libère.
        this.lastActivity.set(agentId, Date.now());
        continue;
      }
      console.error(`[supervisor] agent "${agentId}" idle for ${minutes} min, put to sleep.`);
      this.stopAgent(agentId);
    }
  }

  /** Démarre le balayage de veille. Sans appel, aucun agent n'est jamais éteint. */
  startIdleSweep(): void {
    if (this.idleSweepTimer) return;
    this.idleSweepTimer = setInterval(() => this.sweepIdleAgents(), IDLE_SWEEP_MS);
    this.idleSweepTimer.unref?.();
  }

  stopIdleSweep(): void {
    if (this.idleSweepTimer) clearInterval(this.idleSweepTimer);
    this.idleSweepTimer = null;
  }

  /* ---- Emergency stop ----------------------------------------------------
     Every way of waking an agent ends in spawnAgent(), and every message in
     sendUserMessage(): the pause is checked there, and nowhere else — a new
     path to an agent is covered without having to think of it. */
  private paused = false;

  isPaused(): boolean {
    return this.paused;
  }

  /** Stops every agent — turns in progress included — and keeps them stopped. */
  pauseAll(): void {
    this.paused = true;
    this.stopAll();
  }

  /** Lets agents start again. None is woken: the next message does it — or the
   *  goal one was working towards (server/goals.ts). */
  resumeAll(): void {
    this.paused = false;
    this.emit("resumed");
  }

  /** At startup, when config.json says a stop is in force. */
  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  spawnAgent(agentId: string): void {
    // Whatever wakes the agent, a restart a crash had scheduled is moot.
    this.cancelRestart(agentId);
    if (this.paused) return;
    if (this.children.has(agentId)) return;
    this.lastActivity.set(agentId, Date.now());
    // Its workshop, in accord with its competences before its worker reads
    // them (agent-workshop.ts): every way of creating or changing an agent
    // ends here.
    try {
      syncAgentWorkshop(getAgent(agentId));
    } catch (error) {
      console.error(`[supervisor] workshop of ${agentId}: ${error instanceof Error ? error.message : error}`);
    }

    let child: ChildProcess;
    try {
      child = fork(WORKER_PATH, [agentId], {
        execArgv: process.execArgv,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
    } catch (error) {
      /* Node emits only five errors of a fork (EACCES, EAGAIN, EMFILE, ENFILE,
         ENOENT: the 'error' below) and throws the others, ENOMEM first: thrown
         from here, one killed the server from a restart timer or a worker's
         message. No process was made, nothing is left to end: the agent stays
         asleep, ensureAwake tells whoever needed it, the next request tries
         again. */
      console.error(`[supervisor] agent "${agentId}": worker not started: ${error instanceof Error ? error.message : error}`);
      return;
    }
    child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(`[${agentId}] ${chunk}`));
    // The end of what the worker wrote on stderr: a crash says why there (journalCrash).
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(`[${agentId}] ${chunk}`);
      stderrTail = (stderrTail + chunk.toString("utf-8")).slice(-STDERR_TAIL_CHARS);
    });

    // Tied to this process, not to the agent: what a stopped worker still
    // sends, and its exit, must not reach the worker that replaced it.
    child.on("message", (message: WorkerToParentMessage) => {
      /* Thrown while a message is handled (a disk that refuses a session's
         file), an error reached nobody but Node, whose crash handler ended the
         server and every agent with it (server/index.ts). What the message
         started stays as far as it got. */
      try {
        this.handleChildMessage(agentId, child, message);
      } catch (error) {
        console.error(`[supervisor] agent "${agentId}": ${message?.type} message not handled: ${error instanceof Error ? error.message : error}`);
      }
    });
    child.on("exit", (code, signal) => this.handleChildExit(agentId, child, code, signal, () => stderrTail));
    /* Unheard, an 'error' takes the whole server down: a message written to a
       worker that has just died, a fork that failed. A failed fork (no pid)
       sends no 'exit': it ends here, like a crash. */
    child.on("error", (error) => {
      console.error(`[supervisor] agent "${agentId}": worker error: ${error.message}`);
      if (child.pid === undefined) this.handleChildExit(agentId, child, null, null, () => error.message);
    });

    this.children.set(agentId, child);
    this.enforceAwakeLimit(agentId);
  }

  /**
   * Keeps the number of agents switched on under the chosen limit
   * (Settings › Agents): the agents idle for the longest are put to sleep,
   * never `keep` — the one just woken — nor a busy one. When everyone is busy,
   * the limit is exceeded for a while rather than cutting a turn off.
   */
  private enforceAwakeLimit(keep: string): void {
    const max = preferences().maxAwakeAgents;
    if (!max || this.children.size <= max) return;
    const candidates = [...this.children.keys()]
      .filter((agentId) => agentId !== keep && this.isDormant(agentId))
      .sort((a, b) => (this.lastActivity.get(a) ?? 0) - (this.lastActivity.get(b) ?? 0));
    for (const agentId of candidates) {
      if (this.children.size <= max) break;
      console.error(`[supervisor] more than ${max} agents awake: "${agentId}" put to sleep.`);
      this.stopAgent(agentId);
    }
  }

  /**
   * Stops the agent's worker and lets go of it at once, without waiting for
   * its process to end: a message can wake the agent before then, and the new
   * worker must find nothing of the old one. What only lived in it goes now:
   * its turns, the approvals and forms it waited for. Its exit, when it comes,
   * only ends what it did with other agents, and restarts nothing
   * (handleChildExit).
   */
  stopAgent(agentId: string): void {
    this.cancelRestart(agentId);
    const child = this.children.get(agentId);
    child?.kill("SIGTERM");
    this.children.delete(agentId);
    // Un agent arrêté (ou supprimé) n'a plus rien à signaler : sans cet
    // effacement, son erreur resterait au fil d'activité de l'accueil.
    this.lastErrors.delete(agentId);
    this.awaitingSince.delete(agentId);
    this.lastActivity.delete(agentId);
    if (!child) return;
    this.forgetTurns(agentId);
    this.emitStatus(agentId);
    this.emit("worker_gone", { agentId, crashed: false });
  }

  /** stopAgent, resolved once its process is gone (at most a few seconds):
   *  for what must not run beside it — renaming its folder. */
  stopAgentAndWait(agentId: string, timeoutMs = 4000): Promise<void> {
    const child = this.children.get(agentId);
    this.stopAgent(agentId);
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  stopAll(): void {
    // Nothing more runs on the user's computers either (emergency stop).
    const cancelled = cancelComputerCalls();
    if (cancelled) logEvent("computer.stopped", { data: { calls: cancelled } });
    // The agents' browsers close too (browser/engine.ts): their profiles stay.
    void closeAllBrowsers().then((closed) => {
      if (closed) logEvent("browser.stopped", { data: { browsers: closed } });
    });
    for (const agentId of this.children.keys()) this.stopAgent(agentId);
  }

  /** What only lived in the agent's worker — its turns, the approvals and
   *  forms it waited for. Without this, an agent whose worker is gone would
   *  stay "working" for good: nobody will send the turn_done any more. */
  private forgetTurns(agentId: string): void {
    this.workingSessions.delete(agentId);
    for (const [sessionId, work] of this.work) if (work.agentId === agentId) this.work.delete(sessionId);
    this.pendingProposals.delete(agentId);
    this.pendingForms.delete(agentId);
  }

  /** The session closed or was interrupted: nothing it asked the user for is
   *  waited for any more. True when something was. */
  private forgetPending(agentId: string, sessionId: string): boolean {
    let forgot = false;
    for (const pending of [this.pendingProposals.get(agentId), this.pendingForms.get(agentId)]) {
      for (const [requestId, item] of pending ?? []) {
        if (item.sessionId !== sessionId) continue;
        pending?.delete(requestId);
        forgot = true;
      }
    }
    return forgot;
  }

  private cancelRestart(agentId: string): void {
    const timer = this.restartTimers.get(agentId);
    if (timer) clearTimeout(timer);
    this.restartTimers.delete(agentId);
  }

  /**
   * The process of a worker has ended. Still the agent's current worker, it
   * crashed: restarted, within limits. Otherwise it was stopped (stopAgent),
   * which already forgot its turns: the agent may have a new worker by now,
   * and this exit touches neither it nor anything of the agent.
   */
  private handleChildExit(
    agentId: string,
    child: ChildProcess,
    code: number | null,
    signal: NodeJS.Signals | null = null,
    stderrTail: () => string = () => ""
  ): void {
    const crashed = this.children.get(agentId) === child;
    if (crashed) {
      // Out of the map before anything is sent: a dead worker cannot be written to.
      this.children.delete(agentId);
      this.forgetTurns(agentId);
    }
    /* What this worker leaves unfinished with other agents, both ways — the
       delegations it was answering (the asking agent waits for an answer that
       will never come) and those it asked for (the target works for nobody) —,
       and its tasks. Without this, a mere crash blocked an agent for good.
       Settled at the exit, stop or crash alike: their sessions' files are
       removed, and the process that wrote them is gone now. */
    for (const [sessionId, entry] of [...this.delegateSessions]) {
      if (entry.targetChild === child && entry.untilDone && entry.originChild !== child) {
        // Asked until it is done: the loop takes it up in the next worker.
        entry.targetChild = undefined;
      } else if (entry.targetChild === child) {
        this.failDelegation(sessionId, t("server.supervisor.agentStoppedNamed", { agent: agentId }));
      } else if (entry.originChild === child) {
        this.abandonDelegation(sessionId, entry);
      }
    }
    for (const [sessionId, entry] of [...this.taskSessions]) {
      if (entry.child !== child) continue;
      // Until it is done: the loop takes it up, once the agent may work again.
      if (entry.untilDone) entry.child = undefined;
      else this.finishTask(sessionId, new Error(t("server.supervisor.agentStopped")));
    }
    this.stopSubagentsOf(agentId, child);
    if (!crashed) return;
    this.emitStatus(agentId);
    this.emit("worker_gone", { agentId, crashed: true });

    console.error(`[supervisor] agent "${agentId}" stopped (code ${code}), restarting...`);
    const now = Date.now();
    const timestamps = (this.restartTimestamps.get(agentId) ?? []).filter((t) => now - t < RESTART_WINDOW_MS);
    timestamps.push(now);
    this.restartTimestamps.set(agentId, timestamps);

    const gaveUp = timestamps.length > MAX_RAPID_RESTARTS;
    this.journalCrash(agentId, child, gaveUp, { exitCode: code, signal, crashes: timestamps.length }, stderrTail);
    if (gaveUp) {
      console.error(`[supervisor] agent "${agentId}" restarts too often, giving up.`);
      // L'agent reste arrêté jusqu'à sa prochaine sollicitation : l'interface
      // doit le savoir (voir les notifications, server/http.ts).
      this.emit("gave_up", { agentId });
      return;
    }

    this.restartTimers.set(agentId, setTimeout(() => this.spawnAgent(agentId), RESTART_DELAY_MS));
  }

  /**
   * The crash of a worker in the event log, signed by Allkin, with the error
   * line it wrote last ("TypeError: …", as Node prints it). Written once its
   * output has been read to the end — 'close' comes after 'exit' —, or after
   * a second when something still holds that output open.
   */
  private journalCrash(
    agentId: string,
    child: ChildProcess,
    gaveUp: boolean,
    facts: { exitCode: number | null; signal: NodeJS.Signals | null; crashes: number },
    stderrTail: () => string
  ): void {
    let written = false;
    const write = () => {
      if (written) return;
      written = true;
      clearTimeout(timer);
      const error = lastErrorLine(stderrTail());
      logEvent(gaveUp ? "agent.worker.gaveUp" : "agent.worker.crashed", {
        actor: { kind: "system" },
        target: { kind: "agent", id: agentId, name: getAgent(agentId)?.name ?? agentId },
        data: {
          ...(facts.exitCode !== null ? { exitCode: facts.exitCode } : {}),
          ...(facts.signal ? { signal: facts.signal } : {}),
          ...(gaveUp ? { crashes: facts.crashes, within: RESTART_WINDOW_MS / 1000 } : {}),
          ...(error ? { error } : {}),
        },
      });
    };
    const timer = setTimeout(write, 1000);
    timer.unref();
    child.once("close", write);
  }

  private send(agentId: string, message: ParentToWorkerMessage): void {
    const child = this.children.get(agentId);
    /* Channel closed: the worker is dying, or never started. Written to, it
       would emit an 'error'; its end (spawnAgent) forgets its turns. */
    if (child?.connected) child.send(message);
  }

  /** The machine's time zone changed (src/machine-time.ts): every worker
   *  running reads it again; the next ones start with it. */
  followTimeZone(): void {
    for (const agentId of this.children.keys()) this.send(agentId, { type: "time_zone_changed" });
  }

  sendUserMessage(
    agentId: string,
    sessionId: string,
    text: string,
    attachments: Attachment[] = [],
    delegateDepth?: number,
    unattended = false,
    /** An audit (server/agent-audit.ts), a goal (server/goals.ts): the worker reports every tool call. */
    observeTools = false,
    /** What the model reads in place of `text`, which alone goes in the
     *  thread: the work file of the session puts its context before it. */
    modelText?: string
  ): void {
    if (this.paused) throw new AgentsPausedError();
    if (getAgent(agentId)?.disabled) throw new AgentDisabledError(agentId);
    // Réveille avant d'envoyer : sans ça, un message adressé à un agent en
    // veille tomberait dans le vide (send() est sans effet sans worker).
    this.ensureAwake(agentId);
    this.beginWork(agentId, sessionId, true);
    this.emitStatus(agentId);
    /* Written here, not by the worker: a worker that was asleep takes a few
       hundred milliseconds to start, and a conversation opened meanwhile (a
       mission just sent) would load a log without the message in it. */
    let logged = false;
    let fresh = false;
    try {
      const path = sessionFilePath(agentId, sessionId);
      fresh = readHistory(path).length === 0;
      const files = messageFiles(attachments);
      appendHistoryEvent(path, { type: "user_message", timestamp: new Date().toISOString(), text, ...(files.length ? { files } : {}) });
      logged = true;
    } catch (error) {
      // The worker writes it then, as it always did.
      console.error(`[supervisor] user message not logged: ${error instanceof Error ? error.message : error}`);
    }
    this.send(agentId, {
      type: "user_message",
      sessionId,
      text: modelText ?? text,
      attachments,
      delegateDepth,
      ...(unattended ? { unattended } : {}),
      ...this.terms(sessionId),
      ...(observeTools || this.keepsWorking?.(agentId, sessionId) ? { observeTools: true } : {}),
      ...(logged ? { logged, fresh } : {}),
    });
    this.emit("user_message", { agentId, sessionId });
  }

  /** Who waits for a context_reply of a worker, by request. */
  private readonly contextWaiters = new Map<string, (report: ContextReport | null) => void>();

  /**
   * What fills the model's context in a conversation, asked of its engine
   * (2026-12-18, context-usage.ts): no model call, nothing sent to the agent,
   * so neither a turn nor work — the worker is woken when it sleeps, and the
   * conversation taken up again in it. null: the engine gave nothing, or the
   * worker did not answer in time.
   */
  contextUsage(agentId: string, sessionId: string): Promise<ContextReport | null> {
    if (this.paused) throw new AgentsPausedError();
    if (getAgent(agentId)?.disabled) throw new AgentDisabledError(agentId);
    this.ensureAwake(agentId);
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const done = (report: ContextReport | null) => {
        clearTimeout(timer);
        this.contextWaiters.delete(requestId);
        resolve(report);
      };
      const timer = setTimeout(() => done(null), 45_000);
      this.contextWaiters.set(requestId, done);
      this.send(agentId, { type: "context_request", sessionId, requestId });
    });
  }

  /**
   * A command of the engine the server decided to send to a conversation
   * (2026-11-18, engine-commands.ts): the Compact button, or a /compact or a
   * /context a human typed in its send box — `typed` is then what they wrote,
   * logged as their message so that the thread shows it again. Woken, counted
   * and stopped like a message: it waits behind a turn under way, and its
   * end comes up from the worker like a turn's (turn_done), with the line of
   * the thread for a compaction (context_compacted).
   */
  sendEngineCommand(agentId: string, sessionId: string, command: EngineCommand, args = "", typed?: string): void {
    if (this.paused) throw new AgentsPausedError();
    if (getAgent(agentId)?.disabled) throw new AgentDisabledError(agentId);
    this.ensureAwake(agentId);
    this.beginWork(agentId, sessionId, true);
    this.emitStatus(agentId);
    let fresh = false;
    if (typed !== undefined) {
      try {
        const path = sessionFilePath(agentId, sessionId);
        fresh = readHistory(path).length === 0;
        appendHistoryEvent(path, { type: "user_message", timestamp: new Date().toISOString(), text: typed });
      } catch (error) {
        console.error(`[supervisor] command not logged: ${error instanceof Error ? error.message : error}`);
      }
    }
    this.send(agentId, { type: "engine_command", sessionId, command, ...(args ? { args } : {}), ...(fresh ? { fresh } : {}) });
  }

  /**
   * The conversation's auto-approve switch, or `all` in a terminal chat: the
   * user's say, so saved on the agent here, as the Agent page saves it — the
   * worker runs the agent's own tools and writes no right. Its live sessions
   * take the value from the message; the next ones, and a worker started
   * later, read it from the agent.
   */
  setAutoApprove(agentId: string, sessionId: string, value: boolean): void {
    try {
      updateAgent(agentId, { autoApproveAll: value }, { allowRightsChange: true });
    } catch (error) {
      console.error(`[supervisor] auto-approval not saved: ${error instanceof Error ? error.message : error}`);
    }
    this.send(agentId, { type: "set_auto_approve", sessionId, value });
  }

  /**
   * Effort and Thinking of the send bar, with the model: the user's say, so
   * saved on the agent here, as setAutoApprove saves its switch — the worker
   * writes no right, and one asleep would get nothing at all. A value left
   * undefined is not touched, and updateAgent keeps only what the worker
   * takes (reasoning.ts). The live sessions take what was saved from the
   * message; the next ones, and a worker started later, read it from the
   * agent. A tool's agent keeps them too (updateAgent).
   */
  setReasoning(agentId: string, sessionId: string, effort?: string, thinking?: string, model?: string): void {
    let saved: AgentMeta;
    try {
      saved = updateAgent(agentId, { effort, thinking, model }, { allowRightsChange: true });
    } catch (error) {
      console.error(`[supervisor] reasoning not saved: ${error instanceof Error ? error.message : error}`);
      return;
    }
    this.send(agentId, {
      type: "set_reasoning",
      sessionId,
      effort: saved.effort ?? "",
      thinking: saved.thinking ?? "",
      ...(model !== undefined ? { model: saved.model ?? "" } : {}),
    });
  }

  /**
   * `remember` goes with an approval of a shell command only (`shell` on the
   * proposal): `session` approves the rest of the session, `pattern` adds a
   * pattern to the agent's list of approved commands, read by the next
   * command. A refusal, or another kind of proposal, remembers nothing.
   *
   * Only a proposal still waiting is answered; false otherwise, and nothing
   * happens. A card left on screen after its worker was stopped or restarted,
   * after its turn was interrupted, or answered twice, names a request no
   * worker waits for. An answer starts no turn either: the session keeps
   * waiting while another of its proposals or forms does, then works again
   * if its turn goes on — or stays idle, the turn being over when a sub-agent
   * in the background asked. Marking it working here left it so for good
   * once nothing followed, and the next message counted a turn that never
   * ended.
   */
  respondApproval(
    agentId: string,
    sessionId: string,
    requestId: string,
    approved: boolean,
    remember: ApprovalRemember = {}
  ): boolean {
    const proposal = this.pendingProposals.get(agentId)?.get(requestId);
    if (!proposal || proposal.sessionId !== sessionId) return false;
    this.pendingProposals.get(agentId)?.delete(requestId);
    /* A pattern: a shell command of the machine, or a call on the machine of
       an SSH service (ssh-tool.ts), saved as `ssh:<service> <pattern>` — never
       from a supervised session, whose card offers neither (forSession off). */
    const sshCard = proposal.ssh !== undefined && proposal.forSession === true;
    // A script of a competence (skill-script-tool.ts): saved as `skill:<id> <pattern>`.
    const skillCard = proposal.skill !== undefined && proposal.forSession === true;
    const canRemember = approved && (proposal.shell === true || sshCard || skillCard);
    // For the rest of the session: a shell command of the machine, or an
    // action on a computer (its own switch in the worker; no pattern, never ahead).
    const sessionWide = approved && remember.session === true && (proposal.shell === true || proposal.forSession === true);
    const cleaned = canRemember ? cleanApprovalPattern(remember.pattern) : null;
    const pattern = cleaned && proposal.ssh ? `${proposal.ssh.id} ${cleaned}` : cleaned && proposal.skill ? `${proposal.skill.id} ${cleaned}` : cleaned;
    if (pattern) {
      const current = getAgent(agentId)?.autoApproveCommands ?? [];
      if (!current.includes(pattern)) {
        try {
          updateAgent(agentId, { autoApproveCommands: [...current, pattern] }, { allowRightsChange: true });
        } catch (error) {
          console.error(`[supervisor] approved pattern not saved: ${error instanceof Error ? error.message : error}`);
        }
      }
    }
    // The decision, in the journal: signed by who answered (the author of the
    // request — a page, the terminal, an audit or a task for Allkin itself).
    logEvent(approved ? "approval.granted" : "approval.refused", {
      target: { kind: "session", id: sessionId, agentId },
      data: {
        tool: proposal.tool ?? null,
        command: proposal.command,
        risk: proposal.riskLevel,
        ...(pattern ? { remember: "pattern", pattern } : sessionWide ? { remember: "session" } : {}),
        ...(proposal.computer ? { computer: proposal.computer.id } : {}),
        ...(proposal.ssh ? { ssh: proposal.ssh.id } : {}),
        ...(proposal.service ? { service: proposal.service.id } : {}),
        ...(proposal.skill ? { skill: proposal.skill.id } : {}),
        ...(proposal.browser ? { site: proposal.browser.site, ...(proposal.browser.computer ? { computer: proposal.browser.computer.id } : {}) } : {}),
      },
    });
    this.emitStatus(agentId);
    this.send(agentId, {
      type: "approval_response",
      sessionId,
      requestId,
      approved,
      ...(sessionWide ? { forSession: true } : {}),
    });
    return true;
  }

  /** values null = the user cancelled the form. */
  respondForm(agentId: string, sessionId: string, requestId: string, values: FormValues | null): void {
    // A late answer (a form left on screen after its turn was interrupted, or
    // after its worker stopped) must not put the agent back to work: nobody
    // would bring it back to rest. Only a form still waiting is answered, and
    // it starts no turn — as for an approval.
    const form = this.pendingForms.get(agentId)?.get(requestId);
    if (!form || form.sessionId !== sessionId) return;
    this.pendingForms.get(agentId)?.delete(requestId);
    this.emitStatus(agentId);
    this.send(agentId, { type: "form_response", sessionId, requestId, values });
  }

  closeSession(agentId: string, sessionId: string): void {
    this.send(agentId, { type: "close_session", sessionId });
  }

  // The turn itself ends the usual way: interrupt() brings a "result" up in
  // the worker, which sends turn_done/error like any end of turn. What the
  // session waits for goes at once: the engine gives up the approval of the
  // interrupted turn without waiting for it, and the worker refuses or
  // cancels whatever else is left, its sub-agents' (AgentSession.interrupt).
  /**
   * Interrupts the turn of a session, in the name of whoever asked (the stop
   * button: the person). `quiet`: Allkin's own reasons, which write their own
   * line, or none — a task that outran its time, an audit and its report.
   */
  interrupt(agentId: string, sessionId: string, quiet = false): void {
    // Only a turn that runs: the button pressed over nothing leaves no line.
    if (!quiet && this.workingSessions.get(agentId)?.has(sessionId)) {
      logEvent("agent.turn.interrupted", { target: { kind: "session", id: sessionId, agentId } });
    }
    this.send(agentId, { type: "interrupt", sessionId });
    // A request running on one of the user's computers is cancelled with the turn.
    cancelComputerCalls({ sessionId });
    if (this.forgetPending(agentId, sessionId)) this.emitStatus(agentId);
    // Stopped by the user: what another agent was carrying to its end for this turn stops too.
    if (!quiet) {
      this.stopRunsFor(sessionId);
      this.emit("interrupted", { agentId, sessionId });
    }
  }

  /** The delegations "until it is done" asked from this session, and those
   *  they asked in turn: nobody waits for them any more. The others end with
   *  their one turn, as always. */
  private stopRunsFor(originSessionId: string): void {
    for (const [sessionId, entry] of [...this.delegateSessions]) {
      if (entry.originSessionId !== originSessionId) continue;
      if (entry.untilDone) this.abandonDelegation(sessionId, entry);
      else this.stopRunsFor(sessionId);
    }
  }

  private handleChildMessage(agentId: string, child: ChildProcess, message: WorkerToParentMessage): void {
    /* A worker cannot fork another worker itself: only the supervisor (this
       process) does, on a mere fire-and-forget notice. The change is already
       on the disk, so it counts even from a worker stopped since. */
    if (message.type === "agent_created") {
      this.spawnAgent(message.agentId);
      return;
    }
    if (message.type === "agent_removed") {
      this.stopAgent(message.agentId);
      return;
    }
    // What happened stays true after the worker is gone: logged even from a
    // worker stopped since, and always in the name of this one's agent.
    if (message.type === "journal") {
      acceptRelayedEvent(agentId, message.event);
      return;
    }

    /* Anything else from a worker already stopped is dropped: it speaks of
       turns stopAgent forgot, in sessions its successor may have taken up. A
       late turn_done would end the new worker's turn, a late proposal would
       wait for an approval no worker can receive. */
    if (this.children.get(agentId) !== child) return;
    this.lastActivity.set(agentId, Date.now());
    if (message.type === "ready") {
      return;
    }
    // Kept for a profile opened meanwhile; it goes on to the pages below.
    if (message.type === "subagent_activity") this.noteSubagent(agentId, child, message);

    if (message.type === "delegate_request") {
      this.handleDelegateRequest(agentId, child, message);
      return;
    }
    /* The user's computers (server/computers.ts): the request goes down the
       page's socket, the answer — or its code — back to the worker. The
       registry is the server's: a worker only asks. */
    if (message.type === "computer_call") {
      const { requestId, sessionId, computerId, kind, args } = message;
      void requestComputer(computerId, kind, args, { sessionId }).then((reply) => this.send(agentId, { type: "computer_reply", requestId, ...reply }));
      return;
    }
    if (message.type === "computer_list") {
      this.send(agentId, { type: "computer_reply", requestId: message.requestId, ok: true, result: listComputers() });
      return;
    }
    /* The agent's browser (browser/engine.ts): the server holds it, the
       worker only asks; the answer — or its code — goes back as browser_reply. */
    if (message.type === "browser_call") {
      const { requestId, kind, args } = message;
      void requestBrowser(agentId, kind, args).then((reply) => this.send(agentId, { type: "browser_reply", requestId, ...reply }));
      return;
    }
    if (message.type === "context_reply") {
      this.contextWaiters.get(message.requestId)?.(message.report ?? null);
      return;
    }
    /* The agent sets the goal of its conversation: the loop holds it. */
    if (message.type === "goal_start") {
      const { requestId, sessionId, goal, proof } = message;
      const reply = this.startGoal?.(agentId, sessionId, goal, proof) ?? { ok: false as const, code: "unavailable" as const };
      this.send(agentId, { type: "goal_reply", requestId, ...reply });
      return;
    }
    /* A subscription's windows, as the engine just read them: kept for the
       Consumption page (account-status.ts), sent to no client. */
    if (message.type === "account_limits") {
      recordAccountLimits(message.accountId, message.info);
      return;
    }
    // The card names the computer: the registry knows its name, the worker its id.
    if (message.type === "command_proposal" && message.computer) {
      message = { ...message, computer: { id: message.computer.id, name: computerName(message.computer.id) ?? message.computer.id } };
    }

    // A form to fill in puts the agent in the same state as an approval to
    // give: it no longer works, it waits for the user (isAwaiting).
    if (message.type === "command_proposal") {
      let proposals = this.pendingProposals.get(agentId);
      if (!proposals) this.pendingProposals.set(agentId, (proposals = new Map()));
      proposals.set(message.requestId, message);
    } else if (message.type === "form_request") {
      let forms = this.pendingForms.get(agentId);
      if (!forms) this.pendingForms.set(agentId, (forms = new Map()));
      forms.set(message.requestId, message);
    } else if (message.type === "turn_done" || message.type === "error" || message.type === "closed") {
      // Retenue jusqu'au prochain tour : c'est ce que l'accueil signale en
      // rouge, et ce que l'utilisateur doit encore aller voir.
      if (message.type === "error") {
        this.lastErrors.set(agentId, { message: message.message, at: new Date().toISOString() });
      }
      /* Messages sent during a turn wait behind it: the end of this turn is
         the start of the next one, the session keeps working. Only turn_done
         counts a turn down — an error is followed by turn_done or closed. */
      const work = this.work.get(message.sessionId);
      let queued = 0;
      if (work && message.type !== "closed") {
        if (message.type === "turn_done") work.turns = Math.max(0, work.turns - 1);
        queued = message.type === "turn_done" ? work.turns : work.turns - 1;
      }
      /* A goal under way: the turn is over, the work is not. The session stays
         at work until the loop sends the next one, or says it is done. */
      if (queued <= 0 && message.type !== "closed" && this.keepsWorking?.(agentId, message.sessionId)) {
        if (message.type === "turn_done") {
          this.work.set(message.sessionId, { agentId, since: Date.now(), turns: 0, steps: [] });
          this.mark(this.workingSessions, agentId, message.sessionId, true);
          message = { ...message, queued: 1 };
        }
      } else if (work && queued > 0) {
        if (message.type === "turn_done") {
          work.since = Date.now();
          work.steps = [];
          message = { ...message, queued };
        }
      } else {
        this.work.delete(message.sessionId);
        this.mark(this.workingSessions, agentId, message.sessionId, false);
      }
      // The end of a turn is not the end of what it asked the user for: a
      // sub-agent in the background asks after it (see pendingProposals).
      if (message.type === "closed") this.forgetPending(agentId, message.sessionId);
    }
    if (
      message.type === "command_proposal" ||
      message.type === "form_request" ||
      message.type === "turn_done" ||
      message.type === "error" ||
      message.type === "closed"
    ) {
      this.emitStatus(agentId);
    }

    if (message.type === "activity") {
      this.noteStep(message.sessionId, message.label, message.transient);
    } else if (message.type === "assistant_text") {
      // The text is on screen: the phase that announced it is over.
      const steps = this.work.get(message.sessionId)?.steps;
      if (steps?.at(-1)?.transient) steps.pop();
    }

    const taskEntry = this.taskSessions.get(message.sessionId);
    if (taskEntry) {
      this.handleTaskChildEvent(taskEntry, message);
      return;
    }

    const delegateEntry = this.delegateSessions.get(message.sessionId);
    if (delegateEntry) {
      this.handleDelegateChildEvent(agentId, delegateEntry, message);
      return;
    }

    this.emit("event", { agentId, sessionId: message.sessionId, message } satisfies AgentEvent);
  }

  /**
   * Referme une session de délégation et efface son fichier.
   *
   * Ces sessions sont un détail d'implémentation : elles apparaissaient dans
   * la liste des sessions de l'agent cible comme des conversations que
   * l'utilisateur n'a jamais ouvertes. On archive l'échange dans le journal de
   * délégations avant de supprimer, pour que la page Historique puisse le
   * montrer sans polluer la liste des conversations.
   */
  private discardDelegateSession(
    targetAgentId: string,
    sessionId: string,
    entry: DelegateEntry,
    response: string
  ): void {
    appendDelegationRecord(targetAgentId, {
      originAgentId: entry.originAgentId,
      requestedAt: entry.requestedAt,
      request: entry.request,
      response,
    });
    if (entry.untilDone) this.dropRunGoal?.(targetAgentId, sessionId, false);
    this.closeSession(targetAgentId, sessionId);
    // Après closeSession : le worker doit lâcher le fichier avant l'effacement.
    removeSession(targetAgentId, sessionId);
  }

  /**
   * Remonte une chaîne de délégations jusqu'à la conversation utilisateur.
   * A (session humaine) -> B -> C : la session de C a pour racine celle de A,
   * pas celle de B, qui n'existe que le temps de l'aller-retour. C'est dans le
   * fil de A que l'utilisateur doit voir passer les deux échanges.
   */
  private resolveRootSession(agentId: string, sessionId: string): RootSession {
    const entry = this.delegateSessions.get(sessionId);
    return entry ? entry.root : { agentId, sessionId };
  }

  private handleDelegateRequest(
    originAgentId: string,
    originChild: ChildProcess,
    request: Extract<WorkerToParentMessage, { type: "delegate_request" }>
  ): void {
    const { requestId, targetAgentId, delegateDepth } = request;

    // « Disponible » ne veut plus dire « déjà démarré » : un agent en veille est
    // un interlocuteur valable, on le réveille. Seul un agent qui n'existe plus
    // (supprimé entre-temps) est un échec.
    // Un agent de plugin ne travaille que pour son plugin : même un id deviné
    // ne permet pas de le solliciter.
    // An agent switched off answers nobody either.
    const target = getAgent(targetAgentId);
    if (!target || target.plugin || target.disabled) {
      this.send(originAgentId, {
        type: "delegate_error",
        requestId,
        message: target?.disabled ? `Agent "${target.name}" is switched off by the user.` : `Agent "${targetAgentId}" indisponible.`,
      });
      return;
    }
    try {
      this.ensureAwake(targetAgentId);
    } catch (error) {
      // No worker for the target: the asking agent hears it now, not at its timeout.
      this.send(originAgentId, { type: "delegate_error", requestId, message: error instanceof Error ? error.message : String(error) });
      return;
    }

    let sessionId: string;
    try {
      sessionId = createSession(targetAgentId);
    } catch (error) {
      /* The target's folder refused the session's file (a full disk, a
         read-only one, its rights): the asking agent hears it now, not at its
         timeout. Nothing was opened, no session is marked working. */
      console.error(`[supervisor] agent "${originAgentId}": delegation to "${targetAgentId}" not opened: ${error instanceof Error ? error.message : error}`);
      this.send(originAgentId, { type: "delegate_error", requestId, message: t("server.supervisor.delegateNotOpened", { agent: targetAgentId }) });
      return;
    }
    const entry: DelegateEntry = {
      requestId,
      originAgentId,
      targetAgentId,
      originChild,
      targetChild: this.children.get(targetAgentId),
      timer: null,
      originSessionId: request.sessionId,
      root: this.resolveRootSession(originAgentId, request.sessionId),
      buffer: [],
      request: request.message,
      requestedAt: new Date().toISOString(),
      ...(delegateDepth ? { depth: delegateDepth } : {}),
      ...(this.carriesApproval(originAgentId, request.sessionId, target) ? { approvalFrom: originAgentId } : {}),
    };
    const guidance = request.untilDone ? (this.startRunGoal?.(targetAgentId, sessionId, request.message, { kind: "delegation" }) ?? null) : null;
    if (guidance !== null) entry.untilDone = { turns: [] };
    entry.timer = setTimeout(() => {
      if (entry.untilDone) {
        // What was done and said so far is worth more than a refusal.
        this.interrupt(targetAgentId, sessionId, true);
        this.stopRunsFor(sessionId);
        this.answerDelegation(targetAgentId, sessionId, entry, "timeout");
        return;
      }
      this.failDelegation(
        sessionId,
        t("server.supervisor.delegateTimeout", { agent: targetAgentId, minutes: Math.round(DELEGATE_TIMEOUT_MS / 60_000) })
      );
    }, entry.untilDone ? DELEGATE_GOAL_MS : DELEGATE_RECLAIM_MS);
    // Le minuteur ne doit pas maintenir le process en vie à lui seul.
    entry.timer.unref?.();
    this.delegateSessions.set(sessionId, entry);
    try {
      /* Said in the message itself: for the agent that receives it, a
         delegation arrives where the user's words do. Without this line it
         could not tell an order of its owner from the request of an agent
         that a web page or a file has turned (see prompts/agent-rules.md).
         The page reads this format to show who wrote: AGENT_ENVELOPE_RE in
         web/app.js changes with it. */
      const origin = getAgent(entry.originAgentId);
      const envelope = `[Message from the agent "${origin?.name ?? entry.originAgentId}" (${entry.originAgentId}), not from the user]`;
      const text = `${envelope}\n\n${request.message}`;
      this.sendUserMessage(targetAgentId, sessionId, text, [], delegateDepth, false, false, guidance === null ? undefined : `${text}\n\n${guidance}`);
    } catch (error) {
      this.failDelegation(sessionId, error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * The end of a request carried "until it is done": the asking agent gets
   * what was said, the last turns first when there are many, and how it
   * ended — with what is missing when it is not finished.
   */
  private answerDelegation(targetAgentId: string, sessionId: string, entry: DelegateEntry, end: GoalEnd | "timeout" | null): void {
    this.clearDelegateTimer(entry);
    this.delegateSessions.delete(sessionId);
    const turns = [...(entry.untilDone?.turns ?? []), entry.buffer.join("\n\n")].filter((text) => text.trim());
    const kept: string[] = [];
    let size = 0;
    for (const text of turns.reverse()) {
      if (kept.length > 0 && size + text.length > DELEGATE_ANSWER_CHARS) break;
      kept.unshift(text);
      size += text.length;
    }
    const met = end !== null && end !== "timeout" && end.state === "met";
    const response = kept.join("\n\n") || t("server.supervisor.delegateNoText");
    const note = end === "timeout" ? notFinished(`its time is up (${Math.round(DELEGATE_GOAL_MS / 60_000)} minutes)`) : met ? "[Allkin] Checked: what you asked for is done." : notFinished(end?.reason ? GOAL_ENDS[end.reason] : "it was stopped", end?.remark);
    const cut = kept.length < turns.length ? "[Allkin] Its earlier answers are left out.\n\n" : "";
    this.send(entry.originAgentId, { type: "delegate_response", requestId: entry.requestId, text: `${cut}${response}\n\n${note}` });
    this.publishExchange(entry, targetAgentId, response, met);
    this.discardDelegateSession(targetAgentId, sessionId, entry, response);
  }

  /**
   * Termine une délégation en échec : débloque l'agent demandeur, archive
   * l'échec là où il sera visible, et efface la session de délégation.
   *
   * Toute issue anormale passe par ici — délai dépassé, worker de la cible
   * arrêté. Sans elle, l'appel `delegate_to_agent` du demandeur n'était jamais
   * résolu : son tour restait ouvert indéfiniment, et l'utilisateur voyait un
   * agent « en cours de traitement » qui n'attendait plus rien.
   */
  private failDelegation(sessionId: string, message: string): void {
    const entry = this.delegateSessions.get(sessionId);
    if (!entry) return;
    this.clearDelegateTimer(entry);
    this.delegateSessions.delete(sessionId);

    this.send(entry.originAgentId, { type: "delegate_error", requestId: entry.requestId, message });
    this.publishExchange(entry, entry.targetAgentId, message, false);
    this.discardDelegateSession(entry.targetAgentId, sessionId, entry, t("server.supervisor.delegateFailed", { message }));
  }

  /**
   * Abandonne une délégation dont le demandeur a disparu : personne n'attend
   * plus la réponse, la session de la cible n'a donc plus de raison d'être.
   * Aucun delegate_error n'est envoyé — il n'irait nulle part.
   */
  private abandonDelegation(sessionId: string, entry: DelegateEntry): void {
    this.clearDelegateTimer(entry);
    if (entry.untilDone) {
      // Hours of work for nobody otherwise: its turn stops, and what it asked of others.
      this.interrupt(entry.targetAgentId, sessionId, true);
      this.stopRunsFor(sessionId);
    }
    this.delegateSessions.delete(sessionId);
    this.discardDelegateSession(
      entry.targetAgentId,
      sessionId,
      entry,
      t("server.supervisor.delegateAbandoned")
    );
  }

  private clearDelegateTimer(entry: DelegateEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
  }

  /**
   * Publie un échange entre agents dans la conversation utilisateur d'origine :
   * écrit dans son historique (pour qu'il réapparaisse à la réouverture) puis
   * diffusé en direct.
   *
   * Toujours enregistré, quel que soit le réglage d'affichage de l'agent : la
   * case « voir les échanges » est un filtre côté navigateur. La cocher doit
   * révéler ce qui s'est passé avant, pas seulement ce qui se passera après.
   */
  private publishExchange(entry: DelegateEntry, targetAgentId: string, response: string, ok: boolean): void {
    const exchange: AgentExchangeRecord = {
      originAgentId: entry.originAgentId,
      originAgentName: getAgent(entry.originAgentId)?.name ?? entry.originAgentId,
      targetAgentId,
      targetAgentName: getAgent(targetAgentId)?.name ?? targetAgentId,
      request: entry.request,
      response,
      ok,
    };
    const timestamp = new Date().toISOString();

    try {
      appendHistoryEvent(sessionFilePath(entry.root.agentId, entry.root.sessionId), {
        type: "agent_exchange",
        timestamp,
        exchange,
      });
    } catch {
      // L'archivage ne doit jamais faire échouer une délégation en cours.
    }

    this.emit("event", {
      agentId: entry.root.agentId,
      sessionId: entry.root.sessionId,
      message: { type: "agent_exchange", sessionId: entry.root.sessionId, timestamp, exchange },
    } satisfies AgentEvent);
  }

  private handleDelegateChildEvent(targetAgentId: string, entry: DelegateEntry, message: WorkerToParentMessage): void {
    if (entry.untilDone && "sessionId" in message) {
      this.emit("run_event", { agentId: targetAgentId, sessionId: message.sessionId, message } as AgentEvent);
    }
    if (message.type === "assistant_text") {
      entry.buffer.push(message.text);
      return;
    }

    // The delegate works too: its profile lights up what it uses, and shows its sub-agents.
    if (message.type === "tool_activity" || message.type === "subagent_activity") {
      this.emit("event", { agentId: targetAgentId, sessionId: message.sessionId, message } satisfies AgentEvent);
      return;
    }

    // Personne ne remplira un formulaire ouvert dans une session de délégation :
    // elle n'est affichée nulle part, son « interlocuteur » est un autre agent.
    // On l'annule tout de suite plutôt que de laisser le tour attendre à vide ;
    // l'agent délégué reçoit une annulation et poursuit par écrit.
    if (message.type === "form_request") {
      this.respondForm(targetAgentId, message.sessionId, message.requestId, null);
      return;
    }

    if (entry.untilDone) {
      // The end of a turn is not the end of the request: the loop decides, and
      // it alone hears a session no page shows (goalEnded gives the answer).
      if (message.type === "turn_done") {
        entry.untilDone.turns.push(entry.buffer.join("\n\n"));
        entry.buffer = [];
      }
      return;
    }

    if (message.type === "turn_done") {
      this.clearDelegateTimer(entry);
      this.delegateSessions.delete(message.sessionId);
      const response = entry.buffer.join("\n\n") || t("server.supervisor.delegateNoText");
      this.send(entry.originAgentId, {
        type: "delegate_response",
        requestId: entry.requestId,
        text: response,
      });
      this.publishExchange(entry, targetAgentId, response, true);
      this.discardDelegateSession(targetAgentId, message.sessionId, entry, response);
      return;
    }

    if (message.type === "error") {
      this.clearDelegateTimer(entry);
      this.delegateSessions.delete(message.sessionId);
      this.send(entry.originAgentId, { type: "delegate_error", requestId: entry.requestId, message: message.message });
      this.publishExchange(entry, targetAgentId, message.message, false);
      this.discardDelegateSession(
        targetAgentId,
        message.sessionId,
        entry,
        t("server.supervisor.delegateFailed", { message: message.message })
      );
    }
  }

  /**
   * Confie une tâche à un agent et rend le texte de sa réponse, une fois le
   * tour terminé. La session est jetable et invisible : ni diffusée aux
   * clients web, ni notifiée, et effacée à la fin — comme une délégation, mais
   * demandée par programme (l'interface d'un plugin, via son agent dédié).
   *
   * Personne n'est là pour valider une commande ou remplir un formulaire : les
   * deux sont refusés d'office, l'agent poursuit par écrit — but for the
   * commands an action's automatic approval lets through (`autoApprove`).
   */
  runTask(agentId: string, text: string, options: TaskOptions = {}): Promise<TaskResult> {
    if (!getAgent(agentId)) return Promise.reject(new Error(t("server.supervisor.taskAgentNotFound", { agent: agentId })));
    if (getAgent(agentId)?.disabled) return Promise.reject(new AgentDisabledError(agentId));
    if (this.paused) return Promise.reject(new AgentsPausedError());
    this.ensureAwake(agentId);
    const sessionId = options.sessionId ?? createSession(agentId);
    return this.openTask(agentId, sessionId, options, () => {
      let modelText: string | undefined;
      if (options.untilDone) {
        const guidance = this.startRunGoal?.(agentId, sessionId, options.untilDone.goal, options.untilDone.run) ?? null;
        // A session that takes no goal runs once, as without the setting.
        if (guidance === null) this.taskSessions.get(sessionId)!.untilDone = false;
        else modelText = `${text}\n\n${guidance}`;
      }
      this.sendUserMessage(agentId, sessionId, text, options.attachments ?? [], undefined, options.autoApprove !== true, false, modelText);
    });
  }

  /**
   * A run "until it is done" that a restart of the server cut: what its goal
   * will do from now on is followed again, under the rules it left with.
   * Nothing is sent here: the loop takes the goal up (server/goals.ts).
   */
  followRun(agentId: string, sessionId: string, options: Pick<TaskOptions, "actor" | "autoApprove" | "timeoutMs">): Promise<TaskResult> {
    return this.openTask(agentId, sessionId, { ...options, keepSession: true, untilDone: true }, () => {});
  }

  private openTask(
    agentId: string,
    sessionId: string,
    options: Omit<TaskOptions, "untilDone"> & { untilDone?: unknown },
    start: () => void
  ): Promise<TaskResult> {
    return new Promise<TaskResult>((resolve, reject) => {
      const entry: TaskEntry = {
        agentId,
        child: this.children.get(agentId),
        buffer: [],
        timer: null,
        resolve,
        reject,
        keepSession: options.keepSession === true,
        unattended: options.autoApprove !== true,
        untilDone: Boolean(options.untilDone),
        timeoutMs: options.timeoutMs ?? TASK_TIMEOUT_MS,
        ...(options.actor ? { actor: options.actor } : {}),
        ...(options.onText ? { onText: options.onText } : {}),
      };
      this.taskSessions.set(sessionId, entry);
      this.armTask(sessionId, entry);
      try {
        start();
      } catch (error) {
        this.finishTask(sessionId, error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** The time a task has — each of its turns, for a run until it is done. */
  private armTask(sessionId: string, entry: TaskEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    const { agentId, timeoutMs, keepSession } = entry;
    const minutes = Math.round(timeoutMs / 60_000);
    entry.timer = setTimeout(() => {
      // Held by the emergency stop, or until a subscription's limit lifts: nothing hangs.
      if (entry.untilDone && (this.paused || this.goalWaits?.(agentId, sessionId))) {
        this.armTask(sessionId, entry);
        return;
      }
      // The session of a task is thrown away at its end: the line names the agent.
      logEvent("agent.turn.interrupted", {
        actor: { kind: "system" },
        target: keepSession ? { kind: "session", id: sessionId, agentId } : { kind: "agent", id: agentId, name: getAgent(agentId)?.name ?? agentId },
        data: { reason: "timeout", minutes },
      });
      this.interrupt(agentId, sessionId, true);
      this.finishTask(sessionId, new TaskTimeoutError(minutes));
    }, timeoutMs);
    entry.timer.unref?.();
  }

  private handleTaskChildEvent(entry: TaskEntry, message: WorkerToParentMessage): void {
    if (!("sessionId" in message)) return;
    const { sessionId } = message;
    // Nobody is there to answer: what the run cannot do is refused in the
    // name of who ran it (an action), at once.
    const unattended = <T>(fn: () => T): T => (entry.actor ? withActor(entry.actor, fn) : fn());
    if (message.type === "form_request") {
      unattended(() => this.respondForm(entry.agentId, sessionId, message.requestId, null));
      return;
    }
    if (message.type === "command_proposal") {
      unattended(() => this.respondApproval(entry.agentId, sessionId, message.requestId, false));
      return;
    }
    if (message.type === "assistant_text") {
      entry.buffer.push(message.text);
      entry.onText?.(message.text);
    }
    if (entry.keepSession) {
      // An action's run: its conversation and the terminal attached to it
      // follow it, as any other turn.
      this.emit("event", { agentId: entry.agentId, sessionId, message } satisfies AgentEvent);
    } else if (message.type === "tool_activity" || message.type === "subagent_activity") {
      // A tool's task at work: the profile lights up what it uses, and shows its sub-agents.
      this.emit("event", { agentId: entry.agentId, sessionId, message } satisfies AgentEvent);
    }
    // Until it is done: the loop says when (goalEnded), past a turn that failed too.
    if (entry.untilDone) return;
    if (message.type === "turn_done") {
      this.finishTask(sessionId, null, { text: entry.buffer.join("\n\n"), usage: message.usage, sessionId });
    } else if (message.type === "error") {
      this.finishTask(sessionId, new Error(message.message));
    }
  }

  private finishTask(sessionId: string, error: Error | null, result?: TaskResult): void {
    const entry = this.taskSessions.get(sessionId);
    if (!entry) return;
    this.taskSessions.delete(sessionId);
    if (entry.timer) clearTimeout(entry.timer);
    // Over before its goal (its time, a message that could not leave): the goal waits for the user.
    if (entry.untilDone && error) {
      this.stopRunsFor(sessionId);
      this.dropRunGoal?.(entry.agentId, sessionId, true, error.message);
    }
    try {
      // An action's conversation stays as an `allkin run` always left it: a
      // sub-agent it sent in the background may still answer there.
      if (!entry.keepSession) {
        this.closeSession(entry.agentId, sessionId);
        removeSession(entry.agentId, sessionId);
      }
    } catch {
      // Une session déjà partie n'empêche pas de rendre le résultat.
    }
    if (error) entry.reject(error);
    else entry.resolve(result ?? { text: entry.buffer.join("\n\n"), sessionId });
  }

  /** The agents a delegation now works for, by the agent it was asked of:
   *  an action's run follows its agent into the agents it asks (server/actions.ts). */
  delegationOrigins(agentId: string): string[] {
    const origins: string[] = [];
    for (const entry of this.delegateSessions.values()) if (entry.targetAgentId === agentId) origins.push(entry.originAgentId);
    return origins;
  }
}

/** A task that outran its time. */
export class TaskTimeoutError extends Error {
  constructor(public minutes: number) {
    super(t("server.supervisor.taskTimeout", { minutes }));
    this.name = "TaskTimeoutError";
  }
}
