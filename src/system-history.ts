/**
 * The machine over time, for the timeline of the System page: the processor
 * and the memory.
 *
 *   · the last hour, a point every 10 seconds, kept in memory only — a
 *     restart starts the line again, which the page shows by drawing it
 *     shorter (2026-10-20);
 *   · the last week, a point every 5 minutes — the average of its thirty
 *     readings, and the processor's peak among them —, kept on disk in
 *     ~/.allkin/system-history.json so that a restart does not erase the day
 *     (2026-10-22: the timeline shows 1 hour, 24 hours or 7 days).
 *
 * The processor's share comes from the counters of os.cpus() between two
 * points: no pause and no command, a few microseconds every 10 seconds, and it
 * runs whether a page looks or not (a page opened at noon shows the morning).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { memoryInfo } from "./system-stats.js";

export const HISTORY_STEP_MS = 10_000;
/** One hour of points. */
const HISTORY_POINTS = 360;
/** The long line: a point every 5 minutes, a week of them. */
export const LONG_STEP_MS = 5 * 60_000;
const LONG_POINTS = (7 * 24 * 60 * 60_000) / LONG_STEP_MS;
const LONG_FILE = join(ALLKIN_DIR, "system-history.json");

export type HistoryRange = "1h" | "24h" | "7d";
export const HISTORY_RANGES: readonly HistoryRange[] = ["1h", "24h", "7d"];

interface HistoryPoint {
  /** Milliseconds since the epoch. */
  at: number;
  /** Percent of the whole machine. */
  cpu: number;
  mem: number;
  /** The processor's peak within the point's stretch (the long line only). */
  cpuMax?: number;
}

const points: HistoryPoint[] = [];
let long: HistoryPoint[] = [];
let timer: ReturnType<typeof setInterval> | null = null;
let previous = cpuCounters();

function cpuCounters(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

const tenth = (value: number) => Math.round(value * 10) / 10;
const slotOf = (at: number) => Math.floor(at / LONG_STEP_MS);

function sample(): void {
  const now = cpuCounters();
  const idle = now.idle - previous.idle;
  const total = now.total - previous.total;
  previous = now;
  const cpu = total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : 0;
  const point = { at: Date.now(), cpu: tenth(cpu), mem: tenth(memoryInfo().percent) };
  const last = points[points.length - 1];
  // The first reading of a new stretch of 5 minutes closes the one before.
  if (last && slotOf(last.at) !== slotOf(point.at)) closeSlot(slotOf(last.at));
  points.push(point);
  if (points.length > HISTORY_POINTS) points.splice(0, points.length - HISTORY_POINTS);
}

/** The readings of a stretch of 5 minutes, as one point of the long line. */
function closeSlot(slot: number): void {
  const inSlot = points.filter((p) => slotOf(p.at) === slot);
  if (!inSlot.length) return;
  const average = (key: "cpu" | "mem") => tenth(inSlot.reduce((sum, p) => sum + p[key], 0) / inSlot.length);
  long.push({ at: (slot + 1) * LONG_STEP_MS, cpu: average("cpu"), mem: average("mem"), cpuMax: Math.max(...inSlot.map((p) => p.cpu)) });
  if (long.length > LONG_POINTS) long.splice(0, long.length - LONG_POINTS);
  saveLong();
}

function saveLong(): void {
  try {
    mkdirSync(dirname(LONG_FILE), { recursive: true, mode: 0o700 });
    const tmp = `${LONG_FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, stepMs: LONG_STEP_MS, points: long }) + "\n", { mode: 0o600 });
    renameSync(tmp, LONG_FILE);
  } catch (error) {
    console.error(`[system-history] write: ${error instanceof Error ? error.message : error}`);
  }
}

/** The long line kept by the run before, its points of the last week only. */
function loadLong(): HistoryPoint[] {
  try {
    const file = JSON.parse(readFileSync(LONG_FILE, "utf-8")) as { points?: unknown };
    const since = Date.now() - LONG_POINTS * LONG_STEP_MS;
    const valid = (p: unknown): p is HistoryPoint => {
      const point = p as HistoryPoint;
      return Boolean(point) && Number.isFinite(point.at) && Number.isFinite(point.cpu) && Number.isFinite(point.mem);
    };
    return Array.isArray(file.points) ? file.points.filter(valid).filter((p) => p.at >= since && p.at <= Date.now()).sort((a, b) => a.at - b.at) : [];
  } catch {
    // None yet, or unreadable: the line starts again.
    return [];
  }
}

/** Starts the sampling, once for the life of the server. */
export function startSystemHistory(): void {
  if (timer) return;
  long = loadLong();
  previous = cpuCounters();
  timer = setInterval(sample, HISTORY_STEP_MS);
  timer.unref();
}

/**
 * The line of a range: the last hour as read every 10 seconds; the last 24
 * hours a point every 5 minutes; the last week a point every 30 minutes. The
 * long ranges end with the stretch being read, so that the line reaches now.
 */
export function systemHistory(range: HistoryRange = "1h"): { range: HistoryRange; stepMs: number; points: HistoryPoint[] } {
  if (range === "1h") return { range, stepMs: HISTORY_STEP_MS, points: [...points] };
  const now = Date.now();
  const current = points.filter((p) => slotOf(p.at) === slotOf(now));
  const line = [...long];
  if (current.length) {
    const average = (key: "cpu" | "mem") => tenth(current.reduce((sum, p) => sum + p[key], 0) / current.length);
    line.push({ at: current[current.length - 1].at, cpu: average("cpu"), mem: average("mem"), cpuMax: Math.max(...current.map((p) => p.cpu)) });
  }
  if (range === "24h") return { range, stepMs: LONG_STEP_MS, points: line.filter((p) => p.at >= now - 24 * 3600_000) };
  // The week: six points of 5 minutes make one of 30.
  const week: HistoryPoint[] = [];
  const step = 6 * LONG_STEP_MS;
  for (const p of line.filter((point) => point.at >= now - 7 * 24 * 3600_000)) {
    const slot = Math.ceil(p.at / step);
    const last = week[week.length - 1] as (HistoryPoint & { n: number; slot: number }) | undefined;
    if (last && last.slot === slot) {
      last.cpu = (last.cpu * last.n + p.cpu) / (last.n + 1);
      last.mem = (last.mem * last.n + p.mem) / (last.n + 1);
      last.cpuMax = Math.max(last.cpuMax ?? 0, p.cpuMax ?? p.cpu);
      last.at = p.at;
      last.n += 1;
    } else week.push({ at: p.at, cpu: p.cpu, mem: p.mem, cpuMax: p.cpuMax ?? p.cpu, n: 1, slot } as HistoryPoint & { n: number; slot: number });
  }
  return { range, stepMs: step, points: week.map((p) => ({ at: p.at, cpu: tenth(p.cpu), mem: tenth(p.mem), cpuMax: p.cpuMax })) };
}
