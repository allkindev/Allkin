/**
 * The goal of a conversation carried to its end (2026-12-16).
 *
 * A turn ends when the model stops calling tools, whether the work is done or
 * not. While a conversation has a goal under way, the server looks at what
 * the turn really did and, while something is left, sends the agent back to
 * it — through the one door of every message (supervisor.sendGoalTurn) —,
 * until the goal is met, only the user can unblock it, or a ceiling is
 * reached. The agent does not decide alone that it is over, and neither does
 * a check that failed: in doubt, the work goes on.
 *
 * The loop is the server's and the goal is on the disk (goals-store.ts): a
 * worker that crashes, a server restarted, an emergency stop lifted take the
 * work up where it stood.
 *
 * A goal widens no right: its turns are those of the conversation, with its
 * cards, and what waits for the user waits. Between two turns the session
 * stays "at work" (supervisor.keepsWorking), so nothing says the agent is
 * free while it is not, and its worker is not put to sleep.
 *
 * An action's run, or what an agent asks another, may carry a goal too
 * ("until it is done"): the same loop in a session nobody follows. Every turn
 * then says again that nobody is there (supervisor.terms), so a restart widens
 * nothing; and whoever waits for the run gets its answer when the goal ends,
 * met or not (supervisor.goalEnded). An action's conversation stays, with its
 * goal paused when it is not met: the user answers there and the work goes on,
 * theirs like any other.
 *
 * At the end of a turn, in this order:
 *   1. a message of the user waits: it goes first;
 *   2. emergency stop, a card waiting, a sub-agent at work: nothing yet;
 *   3. the turn failed: tried again, three times, further and further apart —
 *      or at the hour the subscription's limit lifts;
 *   4. the check (goal-judge.ts): met, needs the user, impossible;
 *   5. no action for three turns, or the relaunches used up: paused;
 *   6. the agent is sent back to the work.
 */
import { getAgent, listAgents, listSessions, removeSession, resolveSessionFilePath, sessionFilePath } from "../agents-store.js";
import { judgeGoal, type ObservedAction } from "../goal-judge.js";
import type { GoalRefusal } from "../goal-tool.js";
import {
  atRest,
  atWork,
  getGoal,
  GOAL_MAX_CHARS,
  GOAL_RELAUNCHES,
  GOAL_STEPS_KEPT,
  inRun,
  PROOF_MAX_CHARS,
  readGoals,
  removeGoal,
  RUN_GOAL_MAX_CHARS,
  saveGoal,
  type Goal,
  type GoalPause,
  type GoalRun,
} from "../goals-store.js";
import { appendHistoryEvent, readHistory, type GoalRecord } from "../history.js";
import { t } from "../i18n.js";
import { logEvent, type JournalActor } from "../journal.js";
import { addNotification } from "../notifications-store.js";
import type { TurnOutcome } from "../runtime/agent-session.js";
import type { Attachment } from "../attachments.js";
import type { TurnUsageRecord } from "../usage-store.js";
import type { GoalMessage } from "./protocol.js";
import { AgentDisabledError, type AgentEvent, type AgentSupervisor } from "./supervisor.js";

const SYSTEM: JournalActor = { kind: "system" };

/** The delays and ceilings of the loop; a bench shortens them. */
export interface GoalLimits {
  /** Between two looks at what keeps a goal waiting (a card, a sub-agent). */
  pollMs: number;
  /** A sub-agent ended: the engine starts a turn by itself; without one after
   *  this long, the check is made all the same. */
  quietMs: number;
  /** After a worker stopped or a server started. */
  restartMs: number;
  /** Before each new try of a turn that failed; past the last, the goal is paused. */
  retryMs: number[];
  /** Turns in a row without an action before the goal is paused. */
  idleTurns: number;
  relaunches: number;
}

const DEFAULT_LIMITS: GoalLimits = {
  pollMs: 10_000,
  quietMs: 60_000,
  restartMs: 3_000,
  retryMs: [30_000, 120_000, 600_000],
  idleTurns: 3,
  relaunches: GOAL_RELAUNCHES,
};

/** Actions kept for the check, and answers of earlier turns. */
const ACTIONS_KEPT = 80;
const REPLIES_KEPT = 3;
/** From this many characters, an answer without an action is work all the same. */
const TEXT_AT_WORK = 2000;
/** A subscription's limit lifts at the minute: a little after it. */
const AFTER_LIMIT_MS = 60_000;
/** setTimeout holds no more than this. */
const TIMER_MAX_MS = 2_000_000_000;

/** What only lives while the server runs. */
interface Run {
  agentId: string;
  sessionId: string;
  actions: ObservedAction[];
  replies: string[];
  /** The turn under way: what it wrote, and how many actions it made. */
  text: string[];
  acted: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Grows with every turn and every change: a check made meanwhile is void. */
  epoch: number;
  toolsInFlight: Set<string>;
  lastEventAt: number;
  /** A sub-agent was waited for since the last turn. */
  afterSubagent: boolean;
  /** The engine failed outside a turn's own end: said by the "closed" after it. */
  error: string | null;
}

export class GoalError extends Error {
  constructor(readonly code: GoalRefusal) {
    super(code);
  }
}

/** A goal as the pages see it. */
export type GoalView = Pick<
  Goal,
  "goal" | "proof" | "by" | "state" | "reason" | "remark" | "setAt" | "changedAt" | "relaunches" | "actions" | "tokens" | "waitUntil" | "steps" | "seen"
> & {
  /** How many relaunches are left before the goal is paused. */
  left: number;
  /** How long the work has lasted (ms), now; it goes on while `working`. */
  worked: number;
  working: boolean;
};

function viewOf(goal: Goal | null, ceiling: number): GoalView | null {
  if (!goal) return null;
  const { goal: text, proof, by, state, reason, remark, setAt, changedAt, relaunches, actions, tokens, waitUntil, steps, seen } = goal;
  const left = Math.max(0, ceiling - goal.sinceResume);
  return { goal: text, proof, by, state, reason, remark, setAt, changedAt, relaunches, actions, tokens, waitUntil, steps, seen, left, worked: atRest(goal).worked ?? 0, working: Boolean(goal.workingSince) };
}

export class GoalRunner {
  private readonly runs = new Map<string, Run>();
  private readonly limits: GoalLimits;
  private stopped = false;
  /** The work file of the conversation, put before the words of a turn
   *  (server/work-file.ts) — as before a message of the user. */
  workFile: { start: (agentId: string, sessionId: string) => string | null; abort: (sessionId: string) => void } | null = null;

  constructor(
    private readonly supervisor: AgentSupervisor,
    limits: Partial<GoalLimits> = {},
  ) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    supervisor.keepsWorking = (agentId, sessionId) => this.isRunning(agentId, sessionId);
    supervisor.startGoal = (agentId, sessionId, goal, proof) => {
      try {
        this.setByAgent(agentId, sessionId, goal, proof);
        return { ok: true };
      } catch (error) {
        if (error instanceof GoalError) return { ok: false, code: error.code };
        throw error;
      }
    };
    supervisor.startRunGoal = (agentId, sessionId, goal, run) => this.startRun(agentId, sessionId, goal, run);
    supervisor.dropRunGoal = (agentId, sessionId, keep, why) => this.dropRun(agentId, sessionId, keep, why);
    supervisor.goalWaits = (agentId, sessionId) => Boolean(getGoal(agentId, sessionId)?.waitUntil);
    supervisor.on("event", (e: AgentEvent) => this.onEvent(e));
    supervisor.on("run_event", (e: AgentEvent) => this.onEvent(e));
    supervisor.on("user_message", ({ agentId, sessionId }: { agentId: string; sessionId: string }) => this.onUserMessage(agentId, sessionId));
    supervisor.on("interrupted", ({ agentId, sessionId }: { agentId: string; sessionId: string }) => {
      if (this.isRunning(agentId, sessionId)) this.pause(agentId, sessionId, "user");
    });
    supervisor.on("worker_gone", ({ agentId, crashed }: { agentId: string; crashed: boolean }) => this.onWorkerGone(agentId, crashed));
    supervisor.on("resumed", () => this.takeUp());
  }

  /** The server has started: the goals under way go on. */
  start(): void {
    this.takeUp();
  }

  /** The server stops: nothing is sent any more, the goals stay as they are. */
  stop(): void {
    this.stopped = true;
    for (const run of this.runs.values()) this.clearTimer(run);
  }

  isOpen(agentId: string, sessionId: string): boolean {
    const goal = getGoal(agentId, sessionId);
    return goal !== null && goal.state !== "met";
  }

  isRunning(agentId: string, sessionId: string): boolean {
    const run = this.runs.get(sessionId);
    return run !== undefined && run.agentId === agentId;
  }

  /* ---- What the user asks (the send box) and the agent (start_goal) ---- */

  /** A goal the user typed: it takes the place of the one there was, and leaves as their message. */
  set(agentId: string, sessionId: string, text: string, typed: string, attachments: Attachment[] = []): void {
    this.assertOpen(agentId, sessionId);
    const before = getGoal(agentId, sessionId);
    const goal = this.write(agentId, sessionId, text, undefined, "user");
    try {
      const block = this.workFileBlock(agentId, sessionId);
      this.supervisor.sendUserMessage(agentId, sessionId, typed, attachments, undefined, false, true, `${block}${firstTurn(goal)}`);
    } catch (error) {
      // Nothing left: the conversation is as it was.
      this.workFile?.abort(sessionId);
      this.forgetRun(sessionId);
      if (before) saveGoal(agentId, sessionId, before);
      else removeGoal(agentId, sessionId);
      throw error;
    }
    this.record(agentId, sessionId, { event: "set", by: "user", goal: goal.goal });
    logEvent("goal.started", { target: this.target(agentId, sessionId) });
  }

  /** The goal written otherwise by the user: the same work — its figures go
   *  on —, under way again if it waited. The agent reads it as a message. */
  change(agentId: string, sessionId: string, text: string, typed: string, attachments: Attachment[] = []): void {
    const before = getGoal(agentId, sessionId);
    if (!before || before.state === "met") {
      this.set(agentId, sessionId, text, typed, attachments);
      return;
    }
    this.assertOpen(agentId, sessionId);
    const was = this.isRunning(agentId, sessionId);
    // What the last check said was of the former words; so was the proof.
    const goal = atWork({
      ...before,
      goal: text.slice(0, GOAL_MAX_CHARS),
      proof: undefined,
      by: "user",
      state: "running",
      reason: undefined,
      remark: undefined,
      waitUntil: undefined,
      sinceResume: 0,
      idle: 0,
      failures: 0,
      changedAt: new Date().toISOString(),
    });
    saveGoal(agentId, sessionId, goal);
    const run = this.runFor(agentId, sessionId);
    try {
      const block = this.workFileBlock(agentId, sessionId);
      this.supervisor.sendUserMessage(agentId, sessionId, typed, attachments, undefined, false, true, `${block}${changedTurn(goal)}`);
    } catch (error) {
      this.workFile?.abort(sessionId);
      saveGoal(agentId, sessionId, before);
      if (!was) this.forgetRun(sessionId);
      throw error;
    }
    this.clearTimer(run);
    run.epoch += 1;
    this.record(agentId, sessionId, { event: "changed", goal: goal.goal });
    logEvent("goal.changed", { target: this.target(agentId, sessionId), data: { relaunches: goal.relaunches } });
  }

  /** Met, and the user closed its strip: nothing of the conversation changes. */
  markSeen(agentId: string, sessionId: string): boolean {
    const goal = getGoal(agentId, sessionId);
    if (goal?.state !== "met") return false;
    if (!goal.seen) {
      saveGoal(agentId, sessionId, { ...goal, seen: true });
      this.tell(agentId, sessionId);
    }
    return true;
  }

  private setByAgent(agentId: string, sessionId: string, text: string, proof?: string): void {
    this.assertOpen(agentId, sessionId);
    const current = getGoal(agentId, sessionId);
    if (current && current.state !== "met") throw new GoalError("running");
    const goal = this.write(agentId, sessionId, text, proof, "agent");
    this.supervisor.observeTools(agentId, sessionId, true);
    this.record(agentId, sessionId, { event: "set", by: "agent", goal: goal.goal });
    logEvent("goal.started", { actor: { kind: "agent", id: agentId }, target: this.target(agentId, sessionId) });
  }

  /* ---- A run nobody follows: an action, a delegation ---- */

  /** The goal of a run about to leave. Returns what the model reads after the
   *  message; null for a session that cannot have one (an integration's agent). */
  private startRun(agentId: string, sessionId: string, text: string, run: GoalRun): string | null {
    const agent = getAgent(agentId);
    if (!agent || agent.plugin || !text.trim()) return null;
    this.write(agentId, sessionId, text.trim(), undefined, run.kind === "action" ? "user" : "agent", run);
    if (run.kind === "action") this.record(agentId, sessionId, { event: "set", by: "user", goal: text.trim() });
    return run.kind === "action" ? ACTION_TURN : DELEGATION_TURN;
  }

  /** The run ended before its goal: out of time, or nobody waits for it any more. */
  private dropRun(agentId: string, sessionId: string, keep: boolean, why = ""): void {
    const goal = getGoal(agentId, sessionId);
    if (!goal) {
      this.forgetRun(sessionId);
      return;
    }
    if (keep) this.pause(agentId, sessionId, "failed", why);
    else {
      removeGoal(agentId, sessionId);
      this.forgetRun(sessionId);
    }
  }

  /** Whoever waits for the run of this goal hears how it ended. From here on
   *  its conversation, when it stays, is the user's. */
  private endRun(agentId: string, sessionId: string, goal: Goal | null): void {
    if (goal && inRun(goal)) saveGoal(agentId, sessionId, { ...goal, run: { ...goal.run, over: true } });
    const end = goal && { state: goal.state, reason: goal.reason, remark: goal.remark, relaunches: goal.relaunches };
    this.supervisor.goalEnded(agentId, sessionId, end);
  }

  /** False when there is nothing to pause. A turn under way ends by itself. */
  pauseByUser(agentId: string, sessionId: string): boolean {
    if (!this.isRunning(agentId, sessionId)) return false;
    this.pause(agentId, sessionId, "user");
    return true;
  }

  /** Takes a paused goal up again, with all its relaunches. False when none is paused. */
  resume(agentId: string, sessionId: string): boolean {
    const goal = getGoal(agentId, sessionId);
    if (goal?.state !== "paused") return false;
    this.assertOpen(agentId, sessionId);
    // Refused before anything changes, as a message would be.
    if (this.supervisor.isPaused()) throw new Error(t("server.supervisor.paused"));
    if (getAgent(agentId)?.disabled) throw new AgentDisabledError(agentId);
    this.reopen(agentId, sessionId, goal);
    if (this.supervisor.turnsUnderWay(sessionId) === 0) this.relaunch(agentId, sessionId, "resumed");
    else this.record(agentId, sessionId, { event: "resumed" });
    return true;
  }

  clear(agentId: string, sessionId: string): boolean {
    const goal = removeGoal(agentId, sessionId);
    if (!goal) return false;
    this.leave(agentId, sessionId);
    this.record(agentId, sessionId, { event: "cleared" });
    if (inRun(goal)) this.endRun(agentId, sessionId, null);
    else if (goal.state !== "met") logEvent("goal.cleared", { target: this.target(agentId, sessionId), data: { relaunches: goal.relaunches } });
    return true;
  }

  /** The session is archived or deleted: its goal goes with it. */
  forget(agentId: string, sessionId: string): void {
    const goal = removeGoal(agentId, sessionId);
    this.forgetRun(sessionId);
    if (inRun(goal)) this.endRun(agentId, sessionId, null);
    else if (goal && goal.state !== "met") logEvent("goal.cleared", { target: this.target(agentId, sessionId), data: { relaunches: goal.relaunches } });
  }

  /* ---- What happens in the sessions ---- */

  private onEvent({ agentId, sessionId, message }: AgentEvent): void {
    const run = this.runs.get(sessionId);
    if (!run || run.agentId !== agentId || message.type === "goal") return;
    run.lastEventAt = Date.now();
    switch (message.type) {
      case "assistant_text":
        run.text.push(message.text);
        break;
      case "tool_call":
        run.acted += 1;
        run.actions.push({ id: message.toolUseId, name: message.name, input: message.input });
        if (run.actions.length > ACTIONS_KEPT) run.actions.splice(0, run.actions.length - ACTIONS_KEPT);
        break;
      case "tool_result": {
        const action = run.actions.find((one) => one.id === message.toolUseId);
        // A call refused by a hook comes back a second time as a failure: the refusal stays.
        if (action && action.outcome !== "refused") {
          action.outcome = message.denied ? "refused" : message.ok ? "ok" : "failed";
          action.text = message.text;
        }
        break;
      }
      case "tool_activity":
        if (message.phase === "start") run.toolsInFlight.add(message.toolUseId);
        else run.toolsInFlight.delete(message.toolUseId);
        break;
      case "command_proposal":
      case "form_request":
        // Nobody watches a goal: without a word, it would wait for days. (A
        // run: what nobody is there to approve is refused at once.)
        if (!this.supervisor.isSupervised(sessionId)) this.notify(agentId, "waiting", "");
        break;
      case "error":
        run.error = message.message;
        break;
      case "turn_done":
        run.error = null;
        this.onTurnDone(run, message.usage, message.outcome);
        break;
      case "closed":
        // Archived or deleted, its goal was forgotten first: here, the engine went by itself.
        {
          const { error } = run;
          run.error = null;
          this.afterEvent(run, () => this.onFailure(run, { failure: "engine", ...(error ? { error } : {}) }));
        }
        break;
    }
  }

  private onTurnDone(run: Run, usage: TurnUsageRecord | undefined, outcome: TurnOutcome | undefined): void {
    const { agentId, sessionId } = run;
    const goal = getGoal(agentId, sessionId);
    if (!goal || goal.state !== "running") return;
    this.clearTimer(run);
    run.epoch += 1;
    run.afterSubagent = false;
    run.toolsInFlight.clear();
    const text = run.text.join("\n\n").trim();
    if (text) run.replies = [...run.replies, text].slice(-REPLIES_KEPT);
    const acted = run.acted;
    run.text = [];
    run.acted = 0;
    const tokens = Object.values(usage?.models ?? {}).reduce((sum, one) => sum + one.in + one.cacheCreate + one.out, 0);
    const failed = Boolean(outcome?.failure);
    saveGoal(agentId, sessionId, {
      ...goal,
      actions: goal.actions + acted,
      tokens: goal.tokens + tokens,
      // A long text is work too: a chapter written needs no tool.
      ...(failed ? {} : { failures: 0, idle: acted > 0 || text.length > TEXT_AT_WORK ? 0 : goal.idle + 1 }),
    });
    // What the user wrote meanwhile goes first: its turn starts now, and its end comes here.
    if (this.supervisor.turnsUnderWay(sessionId) > 0) return;
    this.afterEvent(run, () => (failed ? this.onFailure(run, outcome!) : void this.check(run)));
  }

  /** Once the event in hand has reached everyone: what is decided of it — a
   *  pause, a new turn — is told after it, never before. */
  private afterEvent(run: Run, work: () => void): void {
    const { epoch } = run;
    setImmediate(() => {
      if (!this.stopped && run.epoch === epoch && this.runs.get(run.sessionId) === run) work();
    });
  }

  /** A turn lost: tried again later, or when the subscription's limit lifts. */
  private onFailure(run: Run, outcome: TurnOutcome): void {
    const { agentId, sessionId } = run;
    const goal = getGoal(agentId, sessionId);
    if (!goal) this.lost(run);
    if (!goal || goal.state !== "running" || this.stopped || this.supervisor.isPaused()) return;
    run.epoch += 1;
    run.text = [];
    run.acted = 0;
    run.toolsInFlight.clear();
    if (outcome.retryAt && outcome.retryAt > Date.now()) {
      // An agent waits for the answer, for minutes and not for hours.
      if (goal.run?.kind === "delegation") {
        this.pause(agentId, sessionId, "failed", outcome.error?.slice(0, 300));
        return;
      }
      const waitUntil = new Date(outcome.retryAt + AFTER_LIMIT_MS).toISOString();
      saveGoal(agentId, sessionId, { ...atRest(goal), waitUntil, changedAt: new Date().toISOString() });
      // Hours, maybe days: the agent is not at work meanwhile.
      this.supervisor.releaseWork(agentId, sessionId);
      this.record(agentId, sessionId, { event: "waiting", until: waitUntil });
      this.plan(run, outcome.retryAt + AFTER_LIMIT_MS - Date.now(), () => this.relaunch(agentId, sessionId, "relaunch"));
      return;
    }
    const failures = goal.failures + 1;
    saveGoal(agentId, sessionId, { ...goal, failures });
    const delay = this.limits.retryMs[failures - 1];
    if (delay === undefined) {
      this.pause(agentId, sessionId, "failed", outcome.error?.slice(0, 300));
      return;
    }
    this.supervisor.holdWork(agentId, sessionId);
    this.plan(run, delay, () => this.relaunch(agentId, sessionId, "retry"));
  }

  private onUserMessage(agentId: string, sessionId: string): void {
    const goal = getGoal(agentId, sessionId);
    if (!goal) return;
    const run = this.runs.get(sessionId);
    if (goal.state === "running" && run) {
      // The turn of this message takes the place of whatever was planned.
      this.clearTimer(run);
      run.epoch += 1;
      saveGoal(agentId, sessionId, { ...atWork(goal), idle: 0, failures: 0, waitUntil: undefined });
    } else if (goal.state === "paused" && goal.reason === "needs_user") {
      // What the work was waiting for: it goes on with this message, the
      // question answered.
      this.reopen(agentId, sessionId, { ...goal, remark: undefined });
      this.record(agentId, sessionId, { event: "resumed" });
    } else {
      // The conversation goes on to something else.
      this.markSeen(agentId, sessionId);
    }
  }

  /** A worker gone takes its turn with it: stopped (a setting changed), the
   *  work is taken up at once; crashed, it counts as a failure. */
  private onWorkerGone(agentId: string, crashed: boolean): void {
    if (this.stopped || this.supervisor.isPaused()) return;
    for (const run of this.runs.values()) {
      // Already waiting for its hour: nothing was under way.
      if (run.agentId !== agentId || (run.timer && getGoal(agentId, run.sessionId)?.waitUntil)) continue;
      if (crashed) this.onFailure(run, { failure: "worker" });
      else {
        run.epoch += 1;
        this.plan(run, this.limits.restartMs, () => this.relaunch(agentId, run.sessionId, "restart"));
      }
    }
  }

  /** The agent, or its conversation, is gone with the goal in it. */
  private lost(run: Run): void {
    this.forgetRun(run.sessionId);
    this.endRun(run.agentId, run.sessionId, null);
  }

  /** An agent renamed: its folder moved, and the goals in it. */
  moved(oldId: string): void {
    for (const run of [...this.runs.values()]) if (run.agentId === oldId) this.forgetRun(run.sessionId);
    this.takeUp();
  }

  /** Every goal under way that nothing carries any more: the server started,
   *  the emergency stop was lifted, an agent was renamed. */
  private takeUp(): void {
    if (this.stopped || this.supervisor.isPaused()) return;
    for (const agent of listAgents()) {
      const active = new Set(listSessions(agent.id).filter((session) => session.status === "active").map((session) => session.id));
      for (const [sessionId, goal] of Object.entries(readGoals(agent.id))) {
        if (!active.has(sessionId)) {
          removeGoal(agent.id, sessionId);
          continue;
        }
        if (inRun(goal) && goal.state === "running" && !this.supervisor.isSupervised(sessionId)) {
          // Nobody waits for it any more: the agent that asked went with the
          // server. An action's run is followed again before this (actions.ts).
          if (goal.run.kind === "delegation") {
            removeGoal(agent.id, sessionId);
            removeSession(agent.id, sessionId);
          } else this.pause(agent.id, sessionId, "failed");
          continue;
        }
        if (goal.state !== "running" || this.supervisor.turnsUnderWay(sessionId) > 0) continue;
        // Already on its way: a check under way, a new try planned.
        if (this.runs.has(sessionId) && this.supervisor.sessionState(agent.id, sessionId) !== "idle") continue;
        const run = this.runFor(agent.id, sessionId);
        run.epoch += 1;
        const wait = goal.waitUntil ? Date.parse(goal.waitUntil) - Date.now() : 0;
        // Stopped meanwhile: that time was not worked.
        if (!goal.waitUntil) saveGoal(agent.id, sessionId, atWork(atRest(goal, Date.parse(goal.changedAt))));
        this.plan(run, Math.max(wait, this.limits.restartMs), () => this.relaunch(agent.id, sessionId, "restart"));
      }
    }
  }

  /* ---- The end of a turn ---- */

  private async check(run: Run): Promise<void> {
    const { agentId, sessionId, epoch } = run;
    const still = (): Goal | null => {
      if (this.stopped || run.epoch !== epoch || this.runs.get(sessionId) !== run || this.supervisor.isPaused()) return null;
      if (this.supervisor.turnsUnderWay(sessionId) > 0) return null;
      const goal = getGoal(agentId, sessionId);
      return goal?.state === "running" ? goal : null;
    };
    if (!still()) return;
    // A card waits for the user, or a sub-agent works in the background: its
    // end starts a turn of its own, whose end comes back here.
    const subagents = this.supervisor.subagentsAtWork(agentId, sessionId);
    if (subagents) run.afterSubagent = true;
    const settling = run.afterSubagent && (run.toolsInFlight.size > 0 || Date.now() - run.lastEventAt < this.limits.quietMs);
    if (subagents || settling || this.supervisor.sessionState(agentId, sessionId) === "awaiting") {
      this.plan(run, this.limits.pollMs, () => void this.check(run));
      return;
    }

    const before = still()!;
    const judged = await judgeGoal(agentId, sessionId, {
      goal: before.goal,
      ...(before.proof ? { proof: before.proof } : {}),
      userSaid: this.userSaid(agentId, sessionId, before),
      replies: run.replies,
      actions: run.actions,
      actionsInAll: before.actions,
      ...(before.remark ? { before: before.remark } : {}),
    });
    // Something happened while it was read — a message, a pause, a stop: that decides.
    const goal = still();
    if (!goal) return;

    if (judged.verdict === "met") {
      this.finish(agentId, sessionId, goal, judged.remark);
      return;
    }
    if (judged.verdict === "needs_user" || judged.verdict === "impossible") {
      this.pause(agentId, sessionId, judged.verdict, judged.remark);
      return;
    }
    if (judged.remark) saveGoal(agentId, sessionId, { ...goal, remark: judged.remark });
    if (goal.idle >= this.limits.idleTurns) {
      this.pause(agentId, sessionId, "idle", judged.remark);
      return;
    }
    if (goal.sinceResume >= this.limits.relaunches) {
      this.lastWord(agentId, sessionId, goal);
      return;
    }
    this.relaunch(agentId, sessionId, "relaunch", judged.remark);
  }

  private relaunch(agentId: string, sessionId: string, event: "relaunch" | "retry" | "restart" | "resumed", remark = ""): void {
    const goal = getGoal(agentId, sessionId);
    const known = this.runs.get(sessionId);
    if (!goal && known && !this.stopped) this.lost(known);
    if (goal?.state !== "running" || this.stopped || this.supervisor.isPaused() || this.supervisor.turnsUnderWay(sessionId) > 0) return;
    const run = this.runFor(agentId, sessionId);
    this.clearTimer(run);
    run.epoch += 1;
    const next: Goal = { ...atWork(goal), relaunches: goal.relaunches + 1, sinceResume: goal.sinceResume + 1, waitUntil: undefined, changedAt: new Date().toISOString() };
    saveGoal(agentId, sessionId, next);
    try {
      this.supervisor.sendGoalTurn(agentId, sessionId, `${this.workFileBlock(agentId, sessionId)}${nextTurn(next, event)}`);
    } catch (error) {
      this.workFile?.abort(sessionId);
      if (error instanceof AgentDisabledError) this.pause(agentId, sessionId, "disabled");
      // No worker could be started: as a turn that failed.
      else this.onFailure(run, { failure: "worker", error: error instanceof Error ? error.message : String(error) });
      return;
    }
    this.record(agentId, sessionId, { event, n: next.relaunches, ...(remark ? { remark } : {}) });
  }

  /** The ceiling of relaunches: the agent says where it stands, and the goal waits. */
  private lastWord(agentId: string, sessionId: string, goal: Goal): void {
    // Asked by an agent: it gets what was said so far, and its session goes.
    if (goal.run?.kind === "delegation") {
      this.pause(agentId, sessionId, "limit", goal.remark);
      return;
    }
    try {
      this.supervisor.sendGoalTurn(
        agentId,
        sessionId,
        `[Allkin] The work on the goal of this conversation is paused: it was taken up ${goal.sinceResume} times without reaching its end. Do not go on with it. Write for the user where it stands: what is done, what is left, with the figures, and what slowed it down. They decide whether it resumes.`,
      );
    } catch {
      // Without it, the line of the thread and the notification still say it.
    }
    this.pause(agentId, sessionId, "limit", goal.remark);
  }

  private finish(agentId: string, sessionId: string, goal: Goal, remark: string): void {
    saveGoal(agentId, sessionId, { ...atRest(goal), state: "met", reason: undefined, remark, changedAt: new Date().toISOString() });
    this.leave(agentId, sessionId);
    this.record(agentId, sessionId, { event: "met", ...(remark ? { remark } : {}) });
    if (inRun(goal)) {
      // The line of the journal is the run's: action.ran, or the exchange of the agents.
      if (goal.run.kind === "action") this.notify(agentId, "met", remark);
      this.endRun(agentId, sessionId, getGoal(agentId, sessionId));
      return;
    }
    logEvent("goal.met", { actor: SYSTEM, target: this.target(agentId, sessionId), data: { relaunches: goal.relaunches, actions: goal.actions } });
    this.notify(agentId, "met", remark);
  }

  private pause(agentId: string, sessionId: string, reason: GoalPause, remark = ""): void {
    const goal = getGoal(agentId, sessionId);
    if (goal?.state !== "running") return;
    saveGoal(agentId, sessionId, { ...atRest(goal), state: "paused", reason, ...(remark ? { remark } : {}), waitUntil: undefined, changedAt: new Date().toISOString() });
    this.leave(agentId, sessionId);
    this.record(agentId, sessionId, { event: "paused", reason, ...(remark ? { remark } : {}) });
    if (inRun(goal)) {
      if (goal.run.kind === "action" && reason !== "user") this.notify(agentId, reason, remark);
      this.endRun(agentId, sessionId, getGoal(agentId, sessionId));
      return;
    }
    logEvent("goal.paused", {
      // By the user: signed by whoever asked; otherwise by Allkin.
      ...(reason === "user" ? {} : { actor: SYSTEM, level: "warning" as const }),
      target: this.target(agentId, sessionId),
      data: { reason, relaunches: goal.relaunches },
    });
    if (reason !== "user") this.notify(agentId, reason, remark);
  }

  /* ---- Helpers ---- */

  private assertOpen(agentId: string, sessionId: string): void {
    const agent = getAgent(agentId);
    const open = listSessions(agentId).some((session) => session.id === sessionId && session.status === "active");
    if (!agent || agent.plugin || !open || this.supervisor.isSupervised(sessionId)) throw new GoalError("unavailable");
  }

  private write(agentId: string, sessionId: string, text: string, proof: string | undefined, by: Goal["by"], run?: GoalRun): Goal {
    const now = new Date().toISOString();
    const goal: Goal = {
      goal: text.slice(0, run ? RUN_GOAL_MAX_CHARS : GOAL_MAX_CHARS),
      ...(run ? { run } : {}),
      ...(proof ? { proof: proof.slice(0, PROOF_MAX_CHARS) } : {}),
      by,
      state: "running",
      setAt: now,
      changedAt: now,
      relaunches: 0,
      sinceResume: 0,
      idle: 0,
      failures: 0,
      actions: 0,
      tokens: 0,
      worked: 0,
      workingSince: now,
    };
    this.forgetRun(sessionId);
    saveGoal(agentId, sessionId, goal);
    this.runFor(agentId, sessionId);
    return goal;
  }

  /** A paused goal under way again, its ceilings whole. */
  private reopen(agentId: string, sessionId: string, goal: Goal): void {
    saveGoal(agentId, sessionId, { ...atWork(goal), state: "running", reason: undefined, sinceResume: 0, idle: 0, failures: 0, changedAt: new Date().toISOString() });
    this.runFor(agentId, sessionId);
    this.supervisor.observeTools(agentId, sessionId, true);
    logEvent("goal.resumed", { target: this.target(agentId, sessionId), data: { relaunches: goal.relaunches } });
  }

  private runFor(agentId: string, sessionId: string): Run {
    const known = this.runs.get(sessionId);
    if (known && known.agentId === agentId) return known;
    const run: Run = {
      agentId,
      sessionId,
      actions: [],
      replies: [],
      text: [],
      acted: 0,
      timer: null,
      epoch: 0,
      toolsInFlight: new Set(),
      lastEventAt: Date.now(),
      afterSubagent: false,
      error: null,
    };
    this.runs.set(sessionId, run);
    return run;
  }

  private forgetRun(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (!run) return;
    this.clearTimer(run);
    run.epoch += 1;
    this.runs.delete(sessionId);
  }

  /** No longer under way: the session is at rest, unless a turn runs. */
  private leave(agentId: string, sessionId: string): void {
    this.forgetRun(sessionId);
    this.supervisor.observeTools(agentId, sessionId, false);
    this.supervisor.releaseWork(agentId, sessionId);
  }

  private clearTimer(run: Run): void {
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
  }

  private plan(run: Run, ms: number, work: () => void): void {
    this.clearTimer(run);
    if (this.stopped) return;
    // Longer than a timer holds: looked at again on the way.
    const far = ms > TIMER_MAX_MS;
    run.timer = setTimeout(
      () => {
        run.timer = null;
        if (far) this.plan(run, ms - TIMER_MAX_MS, work);
        else work();
      },
      far ? TIMER_MAX_MS : Math.max(0, ms),
    );
    run.timer.unref?.();
  }

  private workFileBlock(agentId: string, sessionId: string): string {
    try {
      const block = this.workFile?.start(agentId, sessionId);
      return block ? `${block}\n\n` : "";
    } catch {
      // A work file gone or refused since: the goal goes on without it.
      return "";
    }
  }

  /** What the user wrote since the goal was set, their own words alone. */
  private userSaid(agentId: string, sessionId: string, goal: Goal): string[] {
    try {
      return readHistory(resolveSessionFilePath(agentId, sessionId))
        .filter((event) => event.type === "user_message" && event.timestamp > goal.setAt && event.text && event.text.trim() !== goal.goal && !/^\/goal\b/i.test(event.text.trim()))
        .slice(-5)
        .map((event) => event.text!);
    } catch {
      return [];
    }
  }

  private target(agentId: string, sessionId: string) {
    return { kind: "session" as const, id: sessionId, agentId };
  }

  view(agentId: string, sessionId: string): GoalView | null {
    return viewOf(getGoal(agentId, sessionId), this.limits.relaunches);
  }

  /** What a page is told of the goal, and of what the session is doing. */
  message(agentId: string, sessionId: string): GoalMessage {
    const now = Date.now();
    return {
      type: "goal",
      sessionId,
      timestamp: new Date(now).toISOString(),
      goal: this.view(agentId, sessionId),
      work: this.supervisor.getWork(agentId).find((work) => work.sessionId === sessionId) ?? null,
      now,
    };
  }

  /** A line of the thread, kept in the conversation and drawn at once. */
  private record(agentId: string, sessionId: string, record: GoalRecord): void {
    const timestamp = new Date().toISOString();
    try {
      appendHistoryEvent(sessionFilePath(agentId, sessionId), { type: "goal", timestamp, goal: record });
    } catch (error) {
      console.error(`[goal] line not kept: ${error instanceof Error ? error.message : error}`);
    }
    const goal = getGoal(agentId, sessionId);
    if (goal) {
      const { event, n, reason, remark } = record;
      const step = { at: timestamp, event, ...(n ? { n } : {}), ...(reason ? { reason } : {}), ...(remark ? { remark } : {}) };
      saveGoal(agentId, sessionId, { ...goal, steps: [...(goal.steps ?? []), step].slice(-GOAL_STEPS_KEPT) });
    }
    this.tell(agentId, sessionId, { timestamp, record });
  }

  /** Every page that shows the conversation: how the goal stands now. */
  private tell(agentId: string, sessionId: string, step: Partial<GoalMessage> = {}): void {
    this.supervisor.emit("event", { agentId, sessionId, message: { ...this.message(agentId, sessionId), ...step } } satisfies AgentEvent);
  }

  private notify(agentId: string, what: "met" | "waiting" | Exclude<GoalPause, "user">, remark: string): void {
    const agent = getAgent(agentId)?.name ?? agentId;
    const plain = what === "met" || what === "waiting";
    addNotification({
      kind: "goal",
      level: what === "met" ? "success" : "warning",
      title: t(plain ? `http.notifications.goal.${what}` : "http.notifications.goal.paused", { agent }),
      body: remark || (plain ? undefined : t(`http.notifications.goal.${what}`)),
      agentId,
      target: { view: "chat", agentId },
      key: `goal:${agentId}`,
    });
  }
}

/* ---- What the agent reads ---- */

const asked = (goal: Goal): string => `Goal:\n${goal.goal}${goal.proof ? `\n\nWhat shows it is met:\n${goal.proof}` : ""}`;

function firstTurn(goal: Goal): string {
  return [
    "[Allkin] The user sets a goal for this conversation. Carry it to its end: work with your tools, in this answer, as far as you can. After each of your answers Allkin checks what was really done; while something is left, you are sent back to it, so never stop to ask whether to go on.",
    "Stop only when the goal is met — say then what shows it — or when nothing more can be done without the user: ask them plainly for what is missing. Your rights do not change, and what waits for an approval still waits for it.",
    "",
    asked(goal),
  ].join("\n");
}

/** After the message of an action that goes on until it is done. */
const ACTION_TURN = [
  "[Allkin] This message comes from an action of the user, who is not there, and it is a goal to carry to its end: work with your tools, in this answer, as far as you can. After each of your answers Allkin checks what was really done; while something is left, you are sent back to it, so never stop to ask whether to go on.",
  "What needs an approval nobody is there to give is refused: do what can be done without it. Stop only when what is asked is done — say then what shows it — or when nothing more can be done without the user: write plainly what you need from them, they read it when they come back. Your rights do not change.",
].join("\n");

/** After the message of an agent that asks for a work "until it is done". */
const DELEGATION_TURN = [
  "[Allkin] The agent that writes to you waits until this is done: work with your tools, in this answer, as far as you can. After each of your answers Allkin checks what was really done; while something is left, you are sent back to it, so never stop to ask whether to go on.",
  "Stop only when what is asked is done — say then what shows it, with the result it needs — or when nothing more can be done without an answer: say plainly what is missing. Your rights do not change, and what waits for an approval of the user still waits for it.",
].join("\n");

function changedTurn(goal: Goal): string {
  return [
    "[Allkin] The user writes the goal of this conversation otherwise. What is done stays done; from now on, work towards this one, with your tools, as far as you can.",
    "Stop only when it is met — say then what shows it — or when nothing more can be done without the user: ask them plainly for what is missing.",
    "",
    asked(goal),
  ].join("\n");
}

function nextTurn(goal: Goal, event: "relaunch" | "retry" | "restart" | "resumed"): string {
  const opening = {
    relaunch: "[Allkin] The goal of this conversation is not met yet. The user is not there: nobody answers this message but you.",
    retry: "[Allkin] Your last answer was cut by a failure. The goal of this conversation still stands.",
    restart: "[Allkin] Your work was interrupted on the way (Allkin or your session restarted). The goal of this conversation still stands.",
    resumed: "[Allkin] The user takes the goal of this conversation up again.",
  }[event];
  return [
    opening,
    ...(goal.run && !goal.run.over && event !== "relaunch" ? ["The user is not there: nobody answers this message but you."] : []),
    ...(goal.remark ? [`Seen at the last check: ${goal.remark}`] : []),
    event === "relaunch"
      ? "Go on from where you stopped, now, with your tools: make the next calls instead of announcing them, and do not do again what is done."
      : "Check first where the work stands, then go on from there: do not do again what is done.",
    "If it is met, say what shows it. If only the user can unblock it, ask them plainly.",
    "",
    asked(goal),
  ].join("\n");
}
