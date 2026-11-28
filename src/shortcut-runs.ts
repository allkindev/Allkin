/**
 * The runs of the scripts of the shortcuts (2026-10-22, asked by the owner with
 * the Mosaïque): the last ones are kept — when, how
 * long, how they ended — and the output of the very last, so that a tile says
 * how its script last went and its window can show that output again. The
 * runs themselves are script-run.ts's; this file only remembers them.
 *
 * ~/.allkin/shortcut-runs.json: per shortcut, its last KEEP runs (newest
 * first) and the end of the last one's output. What runs now lives in memory
 * only: a run does not outlive the server that follows it.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR, ensureAllkinDir } from "./config.js";
import type { FinDExecution } from "./shell-run.js";

export const SHORTCUT_RUNS_PATH = join(ALLKIN_DIR, "shortcut-runs.json");
const KEEP = 10;
/** The end of the output kept: enough to see how it ended. */
export const RUN_OUTPUT_MAX = 8000;

export type RunOutcome = "ok" | "failed" | "stopped";

export interface ShortcutRun {
  at: string;
  seconds: number;
  exitCode: number | null;
  /** Why it was ended, when it did not end by itself (shell-run.ts): "arret"
   *  (stopped), "silence", "total", "plafond". */
  cause: string;
  outcome: RunOutcome;
}

interface RunsFile {
  version: 1;
  shortcuts: Record<string, { runs: ShortcutRun[]; output: string }>;
}

function readFile(): RunsFile {
  try {
    const parsed = JSON.parse(readFileSync(SHORTCUT_RUNS_PATH, "utf-8")) as Partial<RunsFile>;
    if (parsed && typeof parsed.shortcuts === "object" && parsed.shortcuts) return { version: 1, shortcuts: parsed.shortcuts };
  } catch {
    // None yet.
  }
  return { version: 1, shortcuts: {} };
}

function writeFile(file: RunsFile): void {
  ensureAllkinDir();
  writeFileSync(`${SHORTCUT_RUNS_PATH}.tmp`, JSON.stringify(file) + "\n", { mode: 0o600 });
  renameSync(`${SHORTCUT_RUNS_PATH}.tmp`, SHORTCUT_RUNS_PATH);
}

/** Shortcut id → its run in progress: the id that stops it, when it began,
 *  and the end of its output so far. */
const running = new Map<string, { runId: string; startedAt: string; output: string }>();

export function runStarted(shortcutId: string, runId: string, startedAt: string): void {
  running.set(shortcutId, { runId, startedAt, output: "" });
}

/** A piece of the output of a run in progress: its end is kept, for a page
 *  that did not start the run (the « Output » of a card, 2026-10-28). */
export function runOutput(shortcutId: string, text: string): void {
  const run = running.get(shortcutId);
  if (run) run.output = (run.output + text).slice(-RUN_OUTPUT_MAX);
}

export function isRunning(shortcutId: string): boolean {
  return running.has(shortcutId);
}

/** The run in progress of a shortcut, if one is. */
export function liveRun(shortcutId: string): { runId: string; at: string; output: string } | null {
  const run = running.get(shortcutId);
  return run ? { runId: run.runId, at: run.startedAt, output: run.output } : null;
}

/** How a run ended, in three words the interface shows. */
export function outcomeOf(end: Pick<FinDExecution, "exitCode" | "cause">): RunOutcome {
  if (end.cause === "arret") return "stopped";
  return end.exitCode === 0 && !end.cause ? "ok" : "failed";
}

/** Keeps a run that ended, and the end of its output. */
export function runEnded(shortcutId: string, startedAt: string, end: FinDExecution, output: string): ShortcutRun {
  running.delete(shortcutId);
  const run: ShortcutRun = {
    at: startedAt,
    seconds: Math.round(end.dureeMs / 100) / 10,
    exitCode: end.exitCode,
    cause: end.cause || "",
    outcome: outcomeOf(end),
  };
  const file = readFile();
  const kept = file.shortcuts[shortcutId] ?? { runs: [], output: "" };
  kept.runs = [run, ...kept.runs].slice(0, KEEP);
  kept.output = output.length > RUN_OUTPUT_MAX ? output.slice(-RUN_OUTPUT_MAX) : output;
  file.shortcuts[shortcutId] = kept;
  writeFile(file);
  return run;
}

/** The runs kept for a shortcut, the newest first, and the last one's output. */
export function runsOf(shortcutId: string): { runs: ShortcutRun[]; output: string } {
  return readFile().shortcuts[shortcutId] ?? { runs: [], output: "" };
}

/** The last run of every shortcut that has one: what the list shows. */
export function lastRuns(): Map<string, ShortcutRun> {
  const out = new Map<string, ShortcutRun>();
  for (const [id, kept] of Object.entries(readFile().shortcuts)) if (kept.runs[0]) out.set(id, kept.runs[0]);
  return out;
}

/** A shortcut removed: its runs go with it. */
export function forgetRuns(shortcutId: string): void {
  const file = readFile();
  if (!(shortcutId in file.shortcuts)) return;
  delete file.shortcuts[shortcutId];
  writeFile(file);
}
