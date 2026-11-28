/**
 * The event log: one chronological record of what happened on the machine —
 * who did what, when, with what result. Lines are added, never rewritten:
 * not even when an agent is renamed or deleted (a line keeps the names of the
 * moment). No unread state: the bell is for what needs attention, this is
 * the record.
 *
 * `~/.allkin/journal/<YYYY-MM-DD>.jsonl`, one file per day (UTC), one event
 * per line. A line holds a type of the catalogue (journal-events.ts) and its
 * parameters, never a sentence: the interface writes it in the language in
 * force. Its `id` is its place, `<day>#<line>`, which is also the cursor of
 * the pages read by GET /api/journal.
 *
 * One writer, the server process (openJournal). An agent's worker hands its
 * events to the supervisor over IPC (relayJournal → acceptRelayedEvent),
 * which signs them with the agent's id: a worker cannot write in the owner's
 * name. Who acts comes from the request (withActor, as the language does in
 * i18n.ts), or is given by the caller.
 *
 * Each line carries the SHA-256 of the line before it (`prev`, "" for the
 * first line of a journal): a line edited, removed or slipped in breaks the
 * chain, which verifyJournal() finds. It detects; it does not prevent — root
 * can rewrite everything, chain included.
 *
 * Never in a line: a message's text, a password, a PIN, a code, a token, a
 * key. Every string goes through redactSecrets (secret-detect.ts), and a
 * field named after a secret keeps its name but loses its value.
 *
 * A line that cannot be written never fails the action it records: the
 * failure goes to the developer log.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_DIR } from "./config.js";
import {
  isJournalType,
  journalEventSpec,
  JOURNAL_CATEGORIES,
  JOURNAL_LEVELS,
  type JournalCategory,
  type JournalLevel,
  type JournalEventSpec,
  type JournalType,
} from "./journal-events.js";
import { redactSecrets } from "./secret-detect.js";

export type { JournalCategory, JournalLevel, JournalType } from "./journal-events.js";

/** Who acted. `user` is the owner (or someone trying to sign in), with what
 *  the request says of the device; `cli` a command of the terminal; `schedule`
 *  a scheduled task; `tool` a plugin. The Unix socket is anonymous: what a
 *  process connected to it says it is, is declared, not proven. */
export type JournalActor =
  | { kind: "user"; ip?: string; os?: string; browser?: string }
  | { kind: "cli" }
  | { kind: "schedule"; taskId?: string }
  | { kind: "agent"; id: string }
  | { kind: "tool"; id: string }
  | { kind: "webhook"; ip?: string }
  | { kind: "system" };

export type JournalActorKind = JournalActor["kind"];

export const JOURNAL_ACTOR_KINDS: readonly JournalActorKind[] = ["user", "cli", "schedule", "agent", "tool", "webhook", "system"];

const TARGET_KINDS = ["agent", "session", "plugin", "skill", "service", "task", "setting", "device", "file", "shortcut", "mission", "computer", "browser"] as const;

/** What the event is about. `name` is its name at that moment; `agentId` the
 *  agent a session, a file or a task belongs to. */
export interface JournalTarget {
  kind: (typeof TARGET_KINDS)[number];
  id: string;
  name?: string;
  agentId?: string;
}

export type JournalValue = string | number | boolean | null | JournalValue[] | { [key: string]: JournalValue };

export interface JournalEntry {
  v: 1;
  id: string;
  at: string;
  type: JournalType;
  cat: JournalCategory;
  level: JournalLevel;
  actor: JournalActor;
  target?: JournalTarget;
  data?: Record<string, JournalValue>;
  /** A line written for repeats (see `coalesce` in journal-events.ts): how
   *  many came after the line written for the first, and when. */
  count?: number;
  since?: string;
  until?: string;
  prev: string;
}

export interface EventDetails {
  /** Who acted; by default the actor of the request being answered, or the system. */
  actor?: JournalActor;
  target?: JournalTarget;
  data?: Record<string, unknown>;
  /** Instead of the level of the catalogue (a start after a crash is a warning). */
  level?: JournalLevel;
}

/** What a worker sends: no actor, the supervisor sets it. */
export interface RelayedEvent {
  type: string;
  level?: string;
  target?: unknown;
  data?: unknown;
}

/** What replaces a secret, in a string or in a field named after one. */
export const JOURNAL_REDACTED = "[redacted]";

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const ENTRY_ID = /^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,8})$/;
const MAX_STRING = 1000;
const MAX_ITEMS = 50;
const MAX_KEYS = 40;
const MAX_DEPTH = 4;
/** Field names whose value never goes in: what they hold opens something. */
const SECRET_FIELD = /(password|passwd|passphrase|secret|token|apikey|authkey|cookie|authorization|credential|pin|hash)$/i;
const SECRET_FIELD_NAMES = new Set(["code", "otp"]);
const COALESCE_MS = 60_000;
/** Lines a minute past which the journal stops writing until the minute
 *  ends, then says how many it left out: a runaway loop must not fill the disk. */
const FLOOD_LIMIT = 600;
/** Past this size the oldest days go, whatever the retention says. */
const MAX_JOURNAL_BYTES = 512 * 1024 * 1024;
const DAY_MS = 86_400_000;

/* ---- Who acts ---------------------------------------------------------- */

const actorScope = new AsyncLocalStorage<JournalActor>();

/** Runs `fn` with `actor` as the author of every event it logs, however deep. */
export function withActor<T>(actor: JournalActor, fn: () => T): T {
  return actorScope.run(actor, fn);
}

/** The author of the events logged now: the request's, or the system. */
export function currentActor(): JournalActor {
  return actorScope.getStore() ?? { kind: "system" };
}

/* ---- Writing ------------------------------------------------------------ */

type Mode = { kind: "off" } | { kind: "writer" } | { kind: "relay"; send: (event: RelayedEvent) => void };

let mode: Mode = { kind: "off" };

/** The writer's place: the day of the last file, its number of lines, and
 *  the fingerprint of the last line of the journal. */
let place: { day: string; lines: number; lastHash: string } | null = null;

const listeners = new Set<(entry: JournalEntry) => void>();

interface WriteInput {
  type: JournalType;
  level: JournalLevel;
  actor: JournalActor;
  target?: JournalTarget;
  data?: Record<string, JournalValue>;
  count?: number;
  since?: string;
  until?: string;
}

/** How the run before ended, as the journal tells it (see `previous` in journal-events.ts). */
export type PreviousRun = "none" | "stopped" | "restarting" | "crashed" | "abrupt";

const LIFECYCLE: Partial<Record<JournalType, PreviousRun>> = {
  "system.stopped": "stopped",
  "system.restarting": "restarting",
  "system.crashed": "crashed",
};

/**
 * Makes this process the writer of the journal: the server, first thing at
 * start. Returns how the previous run ended.
 */
export function openJournal(): { previous: PreviousRun } {
  mkdirSync(JOURNAL_DIR, { recursive: true, mode: 0o700 });
  // The mode of mkdirSync only applies to a folder it creates.
  chmodSync(JOURNAL_DIR, 0o700);
  const days = listDays();
  const newest = days.at(-1);
  place = { day: newest ?? dayOf(Date.now()), lines: newest ? readLines(newest).length : 0, lastHash: "" };
  let previous: PreviousRun | null = null;
  let anyLine = false;
  // Newest day first: its last line gives the chain, and the last start or
  // stop says how the run before ended (a start with nothing after it: the
  // run left no line at its end).
  for (const day of [...days].reverse()) {
    const lines = readLines(day);
    if (!lines.length) continue;
    if (!anyLine) {
      place.lastHash = hashLine(lines[lines.length - 1]);
      anyLine = true;
    }
    for (let i = lines.length - 1; i >= 0 && previous === null; i--) {
      const entry = parseLine(lines[i]);
      if (!entry) continue;
      previous = entry.type === "system.started" ? "abrupt" : (LIFECYCLE[entry.type] ?? null);
    }
    if (previous !== null) break;
  }
  mode = { kind: "writer" };
  return { previous: previous ?? (anyLine ? "abrupt" : "none") };
}

/** Makes this process an agent's worker: its events go to the supervisor. */
export function relayJournal(send: (event: RelayedEvent) => void): void {
  mode = { kind: "relay", send };
}

/** Called for every line written (the server pushes it to the open pages). */
export function onJournalEntry(listener: (entry: JournalEntry) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Logs an event. In the server, a line of the journal; in a worker, a message
 * to the supervisor; anywhere else, nothing. Never throws.
 */
export function logEvent(type: JournalType, details: EventDetails = {}): void {
  try {
    if (mode.kind === "relay") {
      const data = details.data ? cleanData(details.data) : undefined;
      mode.send({
        type,
        ...(details.level ? { level: details.level } : {}),
        ...(details.target ? { target: details.target } : {}),
        ...(data ? { data } : {}),
      });
      return;
    }
    if (mode.kind !== "writer") return;
    const spec = journalEventSpec(type);
    const input: WriteInput = {
      type,
      level: details.level && JOURNAL_LEVELS.includes(details.level) ? details.level : spec.level,
      actor: cleanActor(details.actor ?? currentActor()),
      ...optionalTarget(details.target),
      ...optionalData(details.data),
    };
    if (spec.coalesce && absorbRepeat(input, spec.coalesce)) return;
    settleRepeats(input);
    write(input);
  } catch (error) {
    console.error(`[journal] ${type} not written: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** An event a worker sent: checked again (a worker is not trusted), and
 *  signed with the agent the supervisor knows it as. */
export function acceptRelayedEvent(agentId: string, event: RelayedEvent): void {
  if (!event || typeof event !== "object" || !isJournalType(event.type)) return;
  const level = JOURNAL_LEVELS.find((candidate) => candidate === event.level);
  const data = isPlainObject(event.data) ? event.data : undefined;
  const target = cleanTarget(event.target);
  logEvent(event.type, { actor: { kind: "agent", id: agentId }, ...(target ? { target } : {}), ...(data ? { data } : {}), ...(level ? { level } : {}) });
}

/** What an error says, for a line: its class and its message. */
export function errorDetails(error: unknown): Record<string, string> {
  if (error instanceof Error) return { error: error.name, message: error.message };
  return { error: "unknown", message: String(error) };
}

/** Writes what waits: the repeats counted, the lines a flood left out. For
 *  a stop, before the last line. */
export function flushJournal(): void {
  for (const key of [...repeats.keys()]) flushRepeat(key);
  flushOverflow();
}

function write(input: WriteInput, forced = false): JournalEntry | null {
  if (!place) return null;
  if (!forced && !admit(input.type)) return null;
  const now = new Date();
  const day = dayOf(now.getTime());
  if (day !== place.day) place = { ...place, day, lines: 0 };
  const entry: JournalEntry = {
    v: 1,
    id: `${day}#${place.lines + 1}`,
    at: now.toISOString(),
    type: input.type,
    cat: journalEventSpec(input.type).cat,
    level: input.level,
    actor: input.actor,
    ...(input.target ? { target: input.target } : {}),
    ...(input.data ? { data: input.data } : {}),
    ...(input.count ? { count: input.count, since: input.since, until: input.until } : {}),
    prev: place.lastHash,
  };
  const line = JSON.stringify(entry);
  appendFileSync(join(JOURNAL_DIR, `${day}.jsonl`), line + "\n", { mode: 0o600 });
  place.lines++;
  place.lastHash = hashLine(line);
  for (const listener of listeners) {
    try {
      listener(entry);
    } catch (error) {
      console.error(`[journal] listener failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return entry;
}

/* ---- Repeats and floods ------------------------------------------------- */

interface Repeat {
  input: WriteInput;
  count: number;
  since?: string;
  until?: string;
  /** The parameters of the last repeat: what the line of the count says
   *  (the attempts left after the last wrong code, say). */
  lastData?: Record<string, JournalValue>;
  timer: NodeJS.Timeout;
  /** Who acted on what (whoOf): the lines that settle this count. */
  who: string;
}

const repeats = new Map<string, Repeat>();

/** True when the event repeats one written less than a minute ago: it is
 *  counted, and the count written when the minute ends. */
function absorbRepeat(input: WriteInput, coalesce: JournalEventSpec["coalesce"]): boolean {
  // The parameters the repeats must share, as the catalogue says.
  const named =
    coalesce === "data"
      ? (input.data ?? null)
      : Array.isArray(coalesce)
        ? coalesce.map((field) => input.data?.[field] ?? null)
        : null;
  const key = JSON.stringify([input.type, input.actor, input.target?.kind, input.target?.id, named]);
  const open = repeats.get(key);
  if (open) {
    const now = new Date().toISOString();
    open.count++;
    open.since ??= now;
    open.until = now;
    open.lastData = input.data;
    return true;
  }
  const timer = setTimeout(() => flushRepeat(key), COALESCE_MS);
  timer.unref();
  repeats.set(key, { input, count: 0, timer, who: whoOf(input) });
  return false;
}

function whoOf(input: WriteInput): string {
  return JSON.stringify([input.actor, input.target?.kind ?? null, input.target?.id ?? null]);
}

/** The counts that wait for this actor and this target, written before a
 *  line that follows them — "crashed", "crashed ×4", "left stopped" —, not a
 *  minute after the line they led to. A window with nothing counted yet stays
 *  open: two kinds of repeats that alternate stay counted. */
function settleRepeats(input: WriteInput): void {
  const who = whoOf(input);
  for (const [key, repeat] of [...repeats]) if (repeat.count && repeat.who === who) flushRepeat(key);
}

function flushRepeat(key: string): void {
  const repeat = repeats.get(key);
  if (!repeat) return;
  clearTimeout(repeat.timer);
  repeats.delete(key);
  if (!repeat.count) return;
  const { data: firstData, ...rest } = repeat.input;
  const data = repeat.lastData ?? firstData;
  write({ ...rest, ...(data ? { data } : {}), count: repeat.count, since: repeat.since, until: repeat.until });
}

let floodWindow = { start: 0, count: 0, dropped: 0, timer: null as NodeJS.Timeout | null };

/** Whether a line may be written in this minute. The server's own life
 *  (system.*) always may. */
function admit(type: JournalType): boolean {
  const now = Date.now();
  if (now - floodWindow.start >= 60_000) {
    flushOverflow();
    floodWindow = { start: now, count: 0, dropped: 0, timer: null };
  }
  if (type.startsWith("system.")) return true;
  if (floodWindow.count < FLOOD_LIMIT) {
    floodWindow.count++;
    return true;
  }
  floodWindow.dropped++;
  if (!floodWindow.timer) {
    floodWindow.timer = setTimeout(flushOverflow, Math.max(0, floodWindow.start + 60_000 - now));
    floodWindow.timer.unref();
  }
  return false;
}

function flushOverflow(): void {
  const { dropped, timer } = floodWindow;
  if (timer) clearTimeout(timer);
  floodWindow = { ...floodWindow, dropped: 0, timer: null };
  if (dropped) write({ type: "journal.overflow", level: "warning", actor: { kind: "system" }, data: { dropped } }, true);
}

/* ---- Cleaning ----------------------------------------------------------- */

function cleanText(text: string, max = MAX_STRING): string {
  const cut = text.length > max ? `${text.slice(0, max)}…` : text;
  return redactSecrets(cut, JOURNAL_REDACTED);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanValue(value: unknown, depth: number): JournalValue | undefined {
  if (value === null) return null;
  if (typeof value === "string") return cleanText(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (typeof value !== "object" || depth >= MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ITEMS)
      .map((item) => cleanValue(item, depth + 1))
      .filter((item): item is JournalValue => item !== undefined);
  }
  const out: Record<string, JournalValue> = {};
  for (const [key, child] of Object.entries(value).slice(0, MAX_KEYS)) {
    if (SECRET_FIELD.test(key) || SECRET_FIELD_NAMES.has(key.toLowerCase())) {
      out[key] = JOURNAL_REDACTED;
      continue;
    }
    const clean = cleanValue(child, depth + 1);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function cleanData(data: Record<string, unknown>): Record<string, JournalValue> | undefined {
  const clean = cleanValue(data, 0);
  return isPlainObject(clean) && Object.keys(clean).length ? (clean as Record<string, JournalValue>) : undefined;
}

function optionalData(data: Record<string, unknown> | undefined): { data?: Record<string, JournalValue> } {
  const clean = data ? cleanData(data) : undefined;
  return clean ? { data: clean } : {};
}

function shortText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value ? cleanText(value, max) : undefined;
}

function cleanActor(actor: JournalActor): JournalActor {
  switch (actor.kind) {
    case "user":
      return {
        kind: "user",
        ...withText("ip", actor.ip, 64),
        ...withText("os", actor.os, 32),
        ...withText("browser", actor.browser, 32),
      };
    case "schedule":
      return { kind: "schedule", ...withText("taskId", actor.taskId, 64) };
    case "agent":
    case "tool":
      return { kind: actor.kind, id: shortText(actor.id, 100) ?? "?" };
    case "webhook":
      return { kind: "webhook", ...withText("ip", actor.ip, 64) };
    case "cli":
      return { kind: "cli" };
    default:
      return { kind: "system" };
  }
}

function withText<K extends string>(key: K, value: unknown, max: number): Partial<Record<K, string>> {
  const text = shortText(value, max);
  return text ? ({ [key]: text } as Record<K, string>) : {};
}

function cleanTarget(target: unknown): JournalTarget | undefined {
  if (!isPlainObject(target)) return undefined;
  const kind = TARGET_KINDS.find((candidate) => candidate === target.kind);
  const id = shortText(target.id, 200);
  if (!kind || !id) return undefined;
  return { kind, id, ...withText("name", target.name, 200), ...withText("agentId", target.agentId, 100) };
}

function optionalTarget(target: JournalTarget | undefined): { target?: JournalTarget } {
  const clean = cleanTarget(target);
  return clean ? { target: clean } : {};
}

/* ---- Files ------------------------------------------------------------- */

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function hashLine(line: string): string {
  return createHash("sha256").update(line).digest("hex");
}

/** The days the journal holds, oldest first. */
function listDays(): string[] {
  if (!existsSync(JOURNAL_DIR)) return [];
  return readdirSync(JOURNAL_DIR)
    .map((name) => DAY_FILE.exec(name)?.[1])
    .filter((day): day is string => Boolean(day))
    .sort();
}

/** The raw lines of a day, as written (the fingerprints are of these). */
function readLines(day: string): string[] {
  try {
    const text = readFileSync(join(JOURNAL_DIR, `${day}.jsonl`), "utf-8");
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
  } catch {
    return [];
  }
}

function parseLine(line: string): JournalEntry | null {
  try {
    const entry = JSON.parse(line) as JournalEntry;
    return entry && typeof entry === "object" && typeof entry.type === "string" && typeof entry.at === "string" ? entry : null;
  } catch {
    return null;
  }
}

/* ---- Reading ------------------------------------------------------------ */

export interface JournalQuery {
  /** Bounds on the time of the event, ms epoch: from included, to excluded. */
  from?: number;
  to?: number;
  cats?: JournalCategory[];
  levels?: JournalLevel[];
  /** Exact types, or a family ending with ".*" ("system.*"). */
  types?: string[];
  actors?: JournalActorKind[];
  /** The events of an agent: done by it, or about it. */
  agent?: string;
  /** Words that must all be found, case and accents aside: each in what the
   *  line names (actor, target, parameters), or in its sentence. The page
   *  has the sentences: it says for each word the types whose sentence holds
   *  it, and the values whose text does ("plantage" → `crashed`), in
   *  `wordHints` (word → { types, values }). */
  words?: string[];
  wordHints?: Record<string, { types: string[]; values: string[] }>;
  /** The id of the last line of the page before: only older lines come. */
  before?: string;
  limit?: number;
}

export function isJournalId(value: unknown): value is string {
  return typeof value === "string" && ENTRY_ID.test(value);
}

function matchesType(type: string, wanted: string[]): boolean {
  return wanted.some((one) => (one.endsWith(".*") ? type.startsWith(one.slice(0, -1)) : type === one));
}

/** `spans`: the ids the agent of `query.agent` went by (agentSpans). */
function matches(entry: JournalEntry, query: JournalQuery, spans: IdSpan[] | null = null): boolean {
  const at = Date.parse(entry.at);
  if (query.from !== undefined && !(at >= query.from)) return false;
  if (query.to !== undefined && !(at < query.to)) return false;
  if (query.cats?.length && !query.cats.includes(entry.cat)) return false;
  if (query.levels?.length && !query.levels.includes(entry.level)) return false;
  if (query.types?.length && !matchesType(entry.type, query.types)) return false;
  if (query.actors?.length && !query.actors.includes(entry.actor?.kind)) return false;
  if (spans) {
    const held = (id: string | undefined) => id !== undefined && spans.some((span) => span.id === id && at >= span.from && at < span.until);
    const byAgent = entry.actor?.kind === "agent" && held(entry.actor.id);
    const aboutAgent = (entry.target?.kind === "agent" && held(entry.target.id)) || held(entry.target?.agentId);
    if (!byAgent && !aboutAgent) return false;
  }
  if (query.words?.length) {
    const named = plainText(JSON.stringify([entry.actor, entry.target, entry.data]));
    const found = (word: string) => {
      const hints = query.wordHints?.[word];
      return named.includes(word) || Boolean(hints?.types.includes(entry.type)) || Boolean(hints?.values.some((value) => named.includes(`"${value}"`)));
    };
    if (!query.words.every(found)) return false;
  }
  return true;
}

/** What a search compares: lower case, accents off ("Café" finds "cafe"). */
export function plainText(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** A line as read: with its own fingerprint, the `prev` of the line after it. */
export type ReadEntry = JournalEntry & { hash: string };

/** A page of the journal, newest first, and the cursor of the next page
 *  (null when the journal holds nothing older). */
export function readJournal(query: JournalQuery): { entries: ReadEntry[]; next: string | null } {
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 100), 1), 500);
  const cursor = query.before ? ENTRY_ID.exec(query.before) : null;
  const fromDay = query.from !== undefined ? dayOf(query.from) : null;
  const toDay = query.to !== undefined ? dayOf(query.to - 1) : null;
  const spans = query.agent ? agentSpans(query.agent) : null;
  const entries: ReadEntry[] = [];
  for (const day of listDays().reverse()) {
    if (cursor && day > cursor[1]) continue;
    if (toDay && day > toDay) continue;
    if (fromDay && day < fromDay) break;
    const lines = readLines(day);
    const end = cursor && day === cursor[1] ? Math.min(lines.length, Number(cursor[2]) - 1) : lines.length;
    for (let i = end - 1; i >= 0; i--) {
      const entry = parseLine(lines[i]);
      if (!entry || !matches(entry, query, spans)) continue;
      // The place is the id: a line whose own id says otherwise was moved.
      entries.push({ ...entry, id: `${day}#${i + 1}`, hash: hashLine(lines[i]) });
      if (entries.length === limit) return { entries, next: `${day}#${i + 1}` };
    }
  }
  return { entries, next: null };
}

/** At most so many lines kept whole by journalMarks: past it, the timeline counts. */
const MARKS_MAX = 1000;

/**
 * The marks of the System page's timeline (2026-10-22) over a stretch of time
 * (`from` and `to` required): every line that stands out — an alert, an
 * error, an action — whole, newest first; the others only counted, in
 * `buckets` slots of equal length, oldest first. The filters of the page
 * apply, so the timeline shows what the list does.
 */
export function journalMarks(
  query: JournalQuery & { from: number; to: number },
  buckets: number,
): { lines: ReadEntry[]; counts: number[]; truncated: boolean } {
  const slots = Math.min(Math.max(Math.trunc(buckets), 1), 400);
  const span = Math.max(1, query.to - query.from);
  const counts = new Array<number>(slots).fill(0);
  const lines: ReadEntry[] = [];
  let truncated = false;
  const fromDay = dayOf(query.from);
  const toDay = dayOf(query.to - 1);
  const spans = query.agent ? agentSpans(query.agent) : null;
  for (const day of listDays().reverse()) {
    if (day > toDay) continue;
    if (day < fromDay) break;
    const raw = readLines(day);
    for (let i = raw.length - 1; i >= 0; i--) {
      const entry = parseLine(raw[i]);
      if (!entry || !matches(entry, query, spans)) continue;
      if (entry.level !== "info" || entry.cat === "tasks") {
        if (lines.length < MARKS_MAX) lines.push({ ...entry, id: `${day}#${i + 1}`, hash: hashLine(raw[i]) });
        else truncated = true;
        continue;
      }
      const slot = Math.floor(((Date.parse(entry.at) - query.from) / span) * slots);
      counts[Math.min(slots - 1, Math.max(0, slot))] += 1;
    }
  }
  return { lines, counts, truncated };
}

/** A rename read in the journal: the agent known as `from` became `to`. */
interface Rename {
  at: number;
  from: string;
  to: string;
}

/** What each past day holds, read once — its counts by category and level,
 *  its counts by type, its renames: a day that is over never changes (its
 *  size says if it did — a restore, a hand); the day being written is read
 *  again when it grows. */
interface DayFacts {
  counts: Record<string, number>;
  types: Record<string, number>;
  renames: Rename[];
}
const dayFacts = new Map<string, DayFacts & { size: number }>();

/** The days of the journal, the facts of those gone forgotten (pruned, removed by hand). */
function currentDays(): string[] {
  const days = listDays();
  for (const day of [...dayFacts.keys()]) if (!days.includes(day)) dayFacts.delete(day);
  return days;
}

function factsOf(day: string): DayFacts | null {
  let size = 0;
  try {
    size = statSync(join(JOURNAL_DIR, `${day}.jsonl`)).size;
  } catch {
    return null;
  }
  let known = dayFacts.get(day);
  if (!known || known.size !== size) {
    const counts: Record<string, number> = {};
    const types: Record<string, number> = {};
    const renames: Rename[] = [];
    for (const line of readLines(day)) {
      const entry = parseLine(line);
      if (!entry) continue;
      // One line can stand for several events (repeats): counted as it reads, one line.
      const key = `${entry.cat}|${entry.level}`;
      counts[key] = (counts[key] ?? 0) + 1;
      types[entry.type] = (types[entry.type] ?? 0) + 1;
      const rename = renameOf(entry);
      if (rename) renames.push(rename);
    }
    known = { size, counts, types, renames };
    dayFacts.set(day, known);
  }
  return known;
}

function renameOf(entry: JournalEntry): Rename | null {
  if (entry.type !== "agent.renamed") return null;
  const from = entry.data?.oldId;
  const to = entry.data?.newId;
  const at = Date.parse(entry.at);
  return typeof from === "string" && typeof to === "string" && from !== to && Number.isFinite(at) ? { at, from, to } : null;
}

/** A stretch of time during which an agent went by `id`: from included, until excluded. */
interface IdSpan {
  id: string;
  from: number;
  until: number;
}

/**
 * The ids the agent known now as `agentId` went by, each with the time it
 * held it, newest first: a rename gives an agent a new id (agent-rename.ts),
 * and the journal keeps the lines of the old one as they were written.
 * Walked back from now: the id it had before the last rename into its id, and
 * so on. An id renamed away and taken later by another agent splits at that
 * moment, so that the filter never mixes two agents.
 */
function agentSpans(agentId: string): IdSpan[] {
  const renames = currentDays()
    .flatMap((day) => factsOf(day)?.renames ?? [])
    .sort((a, b) => a.at - b.at);
  const spans: IdSpan[] = [];
  let id = agentId;
  let until = Infinity;
  for (;;) {
    let into: Rename | null = null;
    let away: Rename | null = null;
    for (const rename of renames) {
      if (rename.at >= until) break;
      if (rename.to === id) into = rename;
      if (rename.from === id) away = rename;
    }
    if (into && (!away || into.at > away.at)) {
      spans.push({ id, from: into.at, until });
      id = into.from;
      until = into.at;
      continue;
    }
    spans.push({ id, from: away ? away.at : -Infinity, until });
    return spans;
  }
}

/**
 * How many lines the journal holds, by category and by level, for the levels
 * asked (all when none): the counts of the filters of the page. Past days are
 * counted once and kept; only the day being written is read again.
 */
export function summarizeJournal(levels: JournalLevel[] = []): {
  total: number;
  byCat: Record<JournalCategory, number>;
  byLevel: Record<JournalLevel, number>;
} {
  const byCat = Object.fromEntries(JOURNAL_CATEGORIES.map((cat) => [cat, 0])) as Record<JournalCategory, number>;
  const byLevel = Object.fromEntries(JOURNAL_LEVELS.map((level) => [level, 0])) as Record<JournalLevel, number>;
  let total = 0;
  for (const day of currentDays()) {
    const known = factsOf(day);
    if (!known) continue;
    for (const [key, n] of Object.entries(known.counts)) {
      const [cat, level] = key.split("|") as [JournalCategory, JournalLevel];
      byLevel[level] = (byLevel[level] ?? 0) + n;
      if (levels.length && !levels.includes(level)) continue;
      byCat[cat] = (byCat[cat] ?? 0) + n;
      total += n;
    }
  }
  return { total, byCat, byLevel };
}

/**
 * How many lines of each type the journal wrote over the last `days` days —
 * today and the days before it —: what the page of a new action shows beside
 * an event ("seen 6 times this week"), so that one recognises what really
 * happens on this machine. Counts only, never a line.
 */
export function journalTypeCounts(days = 7, now = Date.now()): Record<string, number> {
  const span = Math.min(Math.max(Math.trunc(days), 1), 31);
  const first = dayOf(now - (span - 1) * 86_400_000);
  const last = dayOf(now);
  const counts: Record<string, number> = {};
  for (const day of currentDays()) {
    if (day < first || day > last) continue;
    for (const [type, n] of Object.entries(factsOf(day)?.types ?? {})) counts[type] = (counts[type] ?? 0) + n;
  }
  return counts;
}

/** The lines asked for, oldest first, exactly as written (fingerprints
 *  included): the export of the journal. */
export function exportJournal(query: JournalQuery): string {
  const fromDay = query.from !== undefined ? dayOf(query.from) : null;
  const toDay = query.to !== undefined ? dayOf(query.to - 1) : null;
  const spans = query.agent ? agentSpans(query.agent) : null;
  const out: string[] = [];
  for (const day of listDays()) {
    if ((fromDay && day < fromDay) || (toDay && day > toDay)) continue;
    for (const line of readLines(day)) {
      const entry = parseLine(line);
      if (entry && matches(entry, query, spans)) out.push(line);
    }
  }
  return out.length ? `${out.join("\n")}\n` : "";
}

export interface JournalIntegrity {
  ok: boolean;
  lines: number;
  days: number;
  /** The oldest line kept: the chain is checked from it (older days were pruned). */
  first: string | null;
  /** Lines where a new journal starts after older lines (days restored from
   *  a backup before a journal started afresh): not a break. */
  restarts: string[];
  /** The first line that fails, and the line before it: a "chain" break
   *  means one of the two was edited, or lines between them removed. `at`:
   *  the time the failing line says, when it can still be read. */
  broken?: { id: string; after: string | null; at?: string; reason: "chain" | "unreadable" | "place" };
}

/** Walks the whole journal and checks every link of the chain. */
export function verifyJournal(): JournalIntegrity {
  const days = listDays();
  const restarts: string[] = [];
  let lines = 0;
  let first: string | null = null;
  let previousId: string | null = null;
  let previousHash: string | null = null;
  const result = (broken?: { id: string; at?: string; reason: "chain" | "unreadable" | "place" }): JournalIntegrity => ({
    ok: !broken,
    lines,
    days: days.length,
    first,
    restarts,
    ...(broken ? { broken: { ...broken, after: previousId } } : {}),
  });
  for (const day of days) {
    const raw = readLines(day);
    for (let i = 0; i < raw.length; i++) {
      const id = `${day}#${i + 1}`;
      const entry = parseLine(raw[i]);
      if (!entry) return result({ id, reason: "unreadable" });
      if (entry.id !== id) return result({ id, at: entry.at, reason: "place" });
      if (previousHash !== null && entry.prev !== previousHash) {
        const startsAfresh = entry.prev === "" && entry.type === "system.started" && entry.data?.previous === "none";
        if (!startsAfresh) return result({ id, at: entry.at, reason: "chain" });
        restarts.push(id);
      }
      first ??= id;
      previousId = id;
      previousHash = hashLine(raw[i]);
      lines++;
    }
  }
  return result();
}

/* ---- Retention ---------------------------------------------------------- */

/**
 * Deletes the days past `keepDays` (0 = keep everything), then the oldest
 * ones while the journal weighs more than its ceiling. Whole days only, never
 * the one being written. Leaves a line saying what went.
 */
export function pruneJournal(keepDays: number, now = Date.now()): number {
  if (mode.kind !== "writer" || !place) return 0;
  const days = listDays().filter((day) => day !== place!.day);
  const removed: string[] = [];
  const remove = (day: string) => {
    try {
      unlinkSync(join(JOURNAL_DIR, `${day}.jsonl`));
      removed.push(day);
    } catch (error) {
      console.error(`[journal] ${day} not pruned: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (keepDays > 0) {
    const cutoff = dayOf(now - keepDays * DAY_MS);
    for (const day of days) if (day < cutoff) remove(day);
  }
  let bySize = false;
  const left = days.filter((day) => !removed.includes(day));
  const size = (day: string) => {
    try {
      return statSync(join(JOURNAL_DIR, `${day}.jsonl`)).size;
    } catch {
      return 0;
    }
  };
  let total = left.reduce((sum, day) => sum + size(day), size(place.day));
  while (total > MAX_JOURNAL_BYTES && left.length) {
    const day = left.shift()!;
    total -= size(day);
    remove(day);
    bySize = true;
  }
  if (removed.length) {
    removed.sort();
    logEvent("journal.pruned", {
      actor: { kind: "system" },
      data: { days: removed.length, from: removed[0], to: removed[removed.length - 1], keepDays, ...(bySize ? { reason: "size" } : {}) },
    });
  }
  return removed.length;
}

/** The size of the journal on the disk (the Backup window counts it). */
export function journalFiles(): { abs: string; rel: string; size: number }[] {
  return listDays().map((day) => {
    const abs = join(JOURNAL_DIR, `${day}.jsonl`);
    let size = 0;
    try {
      size = statSync(abs).size;
    } catch {
      // Pruned between the listing and the stat.
    }
    return { abs, rel: `${day}.jsonl`, size };
  });
}

export { JOURNAL_CATEGORIES, JOURNAL_LEVELS };
