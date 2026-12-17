/**
 * The goal of a conversation (2026-12-16): what the user wants carried to its
 * end without being asked again. The server keeps it and holds the loop
 * (server/goals.ts); this file is what is written down, and how a goal is
 * typed in the send box.
 *
 * One goal per session, kept beside the agent (goals.json, one entry per
 * session) and read again at every step: a server restarted takes the work up
 * where it stood. Never in a backup (backup-contents.ts): given back by a
 * restore, a goal under way would start an agent by itself.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentDir } from "./agents-store.js";

/** In the agent's folder, out of `data/`. */
export const GOALS_FILE = "goals.json";

/** A goal is said in a few sentences; what is longer belongs in a file it names. */
export const GOAL_MAX_CHARS = 4000;
export const PROOF_MAX_CHARS = 1000;
/** The message of an action, a mission's text: longer than what one types as a goal. */
export const RUN_GOAL_MAX_CHARS = 20_000;
/** Relaunches before the goal is paused — and given again by each "resume". */
export const GOAL_RELAUNCHES = 250;

/** Steps kept with the goal, for the details of its strip; the thread keeps them all. */
export const GOAL_STEPS_KEPT = 30;

/** A line of the goal's log: what happened, and what the check said. */
export interface GoalStep {
  at: string;
  event: string;
  n?: number;
  reason?: string;
  remark?: string;
}

/**
 * Why a goal waits for the user. A code: the page and the notification say
 * it in the user's language.
 *   user        paused, or the turn stopped, by the user
 *   needs_user  the work cannot go on without an answer or a decision
 *   impossible  what was asked cannot be done
 *   idle        several turns in a row without a single action
 *   limit       the ceiling of relaunches is reached
 *   failed      the turns keep failing (the provider, the worker)
 *   disabled    the agent was switched off
 */
export type GoalPause = "user" | "needs_user" | "impossible" | "idle" | "limit" | "failed" | "disabled";

/**
 * A goal nobody follows on screen: the message of an action, or what an agent
 * asks another to carry to its end. Written with the goal, so that a server
 * restarted takes the run up under the same rules (server/actions.ts).
 */
export interface GoalRun {
  kind: "action" | "delegation";
  /** An action: one key for the conversations of one run (a mission's agents). */
  key?: string;
  /** What the runner of the actions needs to go on with the run. */
  action?: {
    id: string | null;
    label: string | null;
    agentId: string;
    missionId?: string;
    /** The owner's setting: the agent's automatic approval applies. */
    autoApprove: boolean;
    trigger: "schedule" | "event";
    event?: string;
    events?: number;
    startedAt: string;
  };
  /** The run has ended: the conversation is the user's, like any other. */
  over?: boolean;
}

export interface Goal {
  goal: string;
  /** What shows that it is met, when that was said. */
  proof?: string;
  by: "user" | "agent";
  state: "running" | "paused" | "met";
  reason?: GoalPause;
  /** The last word of the check: what is missing, or what shows it is met. */
  remark?: string;
  setAt: string;
  changedAt: string;
  /** Relaunches since the goal was set, and since it was last resumed. */
  relaunches: number;
  sinceResume: number;
  /** Turns in a row without an action, and turns in a row that failed. */
  idle: number;
  failures: number;
  /** Tool calls observed, and tokens billed (cache read left out). */
  actions: number;
  tokens: number;
  /** The provider's limit is reached: nothing before this moment. */
  waitUntil?: string;
  /** How long the work has lasted (ms), up to the stretch under way — begun at
   *  `workingSince`, absent while the goal rests. */
  worked?: number;
  workingSince?: string;
  /** The last steps, oldest first. */
  steps?: GoalStep[];
  run?: GoalRun;
  /** Met, and the user has seen it: its strip is gone from the conversation. */
  seen?: boolean;
}

/** A goal of a run that is not over. */
export const inRun = (goal: Goal | null): goal is Goal & { run: GoalRun } => Boolean(goal?.run && !goal.run.over);

/** The goal at work from now on. */
export function atWork(goal: Goal): Goal {
  return goal.workingSince ? goal : { ...goal, workingSince: new Date().toISOString() };
}

/** The goal at rest: the stretch that ends is added to what was worked. */
export function atRest(goal: Goal, until = Date.now()): Goal {
  if (!goal.workingSince) return goal;
  return { ...goal, worked: (goal.worked ?? 0) + Math.max(0, until - Date.parse(goal.workingSince)), workingSince: undefined };
}

function storePath(agentId: string): string {
  return join(agentDir(agentId), GOALS_FILE);
}

export function readGoals(agentId: string): Record<string, Goal> {
  try {
    const parsed = JSON.parse(readFileSync(storePath(agentId), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, Goal>) : {};
  } catch {
    return {};
  }
}

function writeGoals(agentId: string, goals: Record<string, Goal>): void {
  const path = storePath(agentId);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(goals, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, path);
}

export function getGoal(agentId: string, sessionId: string): Goal | null {
  return readGoals(agentId)[sessionId] ?? null;
}

export function saveGoal(agentId: string, sessionId: string, goal: Goal): void {
  writeGoals(agentId, { ...readGoals(agentId), [sessionId]: goal });
}

export function removeGoal(agentId: string, sessionId: string): Goal | null {
  const goals = readGoals(agentId);
  const goal = goals[sessionId];
  if (!goal) return null;
  delete goals[sessionId];
  writeGoals(agentId, goals);
  return goal;
}

/* ---- Typed in the send box ---- */

export type GoalCommand = { op: "set"; goal: string } | { op: "status" | "pause" | "resume" | "clear" };

/**
 * `/goal <what to reach>`, `/goal` alone for where it stands, `/goal pause`,
 * `/goal resume`, `/goal clear`. Read where /compact is — the message a human
 * typed in a conversation, nowhere else (server/http.ts) —, and never passed
 * on: the engine has a command of that name, which stops without a word when
 * its own check fails. Anything else is null and stays a message.
 */
export function parseGoalCommand(text: string): GoalCommand | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  if (!rest) return { op: "status" };
  const word = rest.toLowerCase();
  if (word === "status" || word === "pause" || word === "resume" || word === "clear") return { op: word };
  return { op: "set", goal: rest };
}
