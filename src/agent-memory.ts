/**
 * The memory of an agent, and what every agent knows about the user
 * (2026-10-18).
 *
 * An agent's memory is a short list of facts it keeps from one conversation
 * to the next: `memory.json` beside its role (agents/<id>/memory.json), out
 * of its data/ folder — its file tools cannot reach it, so the cap and the
 * refusal of secrets below hold whatever it does. It is written by the
 * agent's memory tools (memory-tool.ts), by the review of a conversation
 * once archived (memory-review.ts), and by the user, who reads and corrects
 * it in the memory window of the interface. The shared file about the user,
 * `~/.allkin/user-memory.json`, works the same way under the scope "user":
 * written by the user, or by an agent once the user accepted its proposal.
 *
 * Both are read again when a conversation starts (system-prompt.ts): a
 * change shows from the next conversation, never in the middle of one.
 *
 * Two processes write here — the agent's worker (its tools) and the server
 * (the interface, the review): every change reads the file again just before
 * it, and the file is replaced in one rename, never written in place.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { agentDir, isValidId } from "./agents-store.js";
import { looksLikeSecret } from "./secret-detect.js";

/** The scope of the shared file about the user; any other scope is an agent id. */
export const USER_MEMORY_SCOPE = "user";
/** Characters a memory may hold: ≈ 1,100 tokens for an agent's, ≈ 550 for the shared one. */
export const AGENT_MEMORY_CAP = 4000;
export const USER_MEMORY_CAP = 2000;
/** One memory is one short sentence that stands on its own. */
export const MEMORY_ENTRY_MAX = 300;
/** Conversations whose review is remembered (memory-review.ts). */
const REVIEWED_KEPT = 300;

export type MemoryAuthor = "agent" | "user" | "review";

export interface MemoryEntry {
  /** "m12": what the agent names it by in its tools. */
  id: string;
  text: string;
  /** Written, and last changed (ISO). */
  at: string;
  editedAt?: string;
  by: MemoryAuthor;
  /** The conversation it came from. */
  sessionId?: string;
  /** The shared file: the agent that proposed it. */
  agentId?: string;
}

export interface MemoryFile {
  next: number;
  entries: MemoryEntry[];
  /** The last time the user opened it: what is newer is "new". */
  seenAt?: string;
  /** The conversations the review read, and how many messages they had then. */
  reviewed?: Record<string, number>;
}

export type MemoryErrorCode = "empty" | "tooLong" | "secret" | "full" | "unknown";

/** A refusal. The code says which: the interface words it in the user's
 *  language, the tools in English for the model. */
export class MemoryError extends Error {
  constructor(
    readonly code: MemoryErrorCode,
    readonly vars: Record<string, string> = {},
  ) {
    super(code);
  }
}

export function isUserScope(scope: string): boolean {
  return scope === USER_MEMORY_SCOPE;
}

export function memoryCap(scope: string): number {
  return isUserScope(scope) ? USER_MEMORY_CAP : AGENT_MEMORY_CAP;
}

export function memoryPath(scope: string): string {
  if (isUserScope(scope)) return join(ALLKIN_DIR, "user-memory.json");
  if (!isValidId(scope)) throw new MemoryError("unknown");
  return join(agentDir(scope), "memory.json");
}

function emptyFile(): MemoryFile {
  return { next: 1, entries: [] };
}

/** What a file may hold, whoever wrote it (an older version, an archive, a hand). */
function sanitize(raw: unknown): MemoryFile {
  if (!raw || typeof raw !== "object") return emptyFile();
  const source = raw as Partial<MemoryFile>;
  const entries: MemoryEntry[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(source.entries) ? source.entries : []) {
    if (!item || typeof item !== "object") continue;
    const e = item as Partial<MemoryEntry>;
    if (typeof e.id !== "string" || !/^m\d{1,9}$/.test(e.id) || seen.has(e.id)) continue;
    if (typeof e.text !== "string" || !e.text.trim()) continue;
    seen.add(e.id);
    entries.push({
      id: e.id,
      text: e.text,
      at: typeof e.at === "string" ? e.at : new Date(0).toISOString(),
      ...(typeof e.editedAt === "string" ? { editedAt: e.editedAt } : {}),
      by: e.by === "user" || e.by === "review" ? e.by : "agent",
      ...(typeof e.sessionId === "string" && isValidId(e.sessionId) ? { sessionId: e.sessionId } : {}),
      ...(typeof e.agentId === "string" && isValidId(e.agentId) ? { agentId: e.agentId } : {}),
    });
  }
  const highest = entries.reduce((n, e) => Math.max(n, Number(e.id.slice(1))), 0);
  const reviewed: Record<string, number> = {};
  if (source.reviewed && typeof source.reviewed === "object") {
    for (const [id, count] of Object.entries(source.reviewed)) {
      if (isValidId(id) && typeof count === "number" && count >= 0) reviewed[id] = count;
    }
  }
  return {
    next: Math.max(typeof source.next === "number" && Number.isFinite(source.next) ? Math.floor(source.next) : 1, highest + 1),
    entries,
    ...(typeof source.seenAt === "string" ? { seenAt: source.seenAt } : {}),
    ...(Object.keys(reviewed).length > 0 ? { reviewed } : {}),
  };
}

export function readMemory(scope: string): MemoryFile {
  const path = memoryPath(scope);
  if (!existsSync(path)) return emptyFile();
  try {
    return sanitize(JSON.parse(readFileSync(path, "utf-8")));
  } catch {
    // Unreadable: an empty memory rather than an agent that cannot start.
    return emptyFile();
  }
}

function writeMemory(scope: string, file: MemoryFile): void {
  const path = memoryPath(scope);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

/** Characters used: what the cap counts. */
export function memoryUsed(file: MemoryFile): number {
  return file.entries.reduce((n, e) => n + e.text.length, 0);
}

/** One line, its spaces folded. */
export function cleanMemoryText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** For telling two memories that say the same thing: case, accents and
 *  punctuation aside. */
function sameText(a: string, b: string): boolean {
  const fold = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  return fold(a) === fold(b);
}

/**
 * Throws the refusal a text meets in this memory, if any: empty, too long, a
 * secret, or past the cap (`replacing` is the entry it would take the place
 * of, whose characters are given back).
 */
export function checkMemoryText(scope: string, text: string, replacing?: string, file: MemoryFile = readMemory(scope)): string {
  const clean = cleanMemoryText(text);
  if (!clean) throw new MemoryError("empty");
  if (clean.length > MEMORY_ENTRY_MAX) throw new MemoryError("tooLong", { max: String(MEMORY_ENTRY_MAX) });
  if (looksLikeSecret(clean)) throw new MemoryError("secret");
  const freed = replacing ? (file.entries.find((e) => e.id === replacing)?.text.length ?? 0) : 0;
  const cap = memoryCap(scope);
  const used = memoryUsed(file);
  if (used - freed + clean.length > cap) throw new MemoryError("full", { used: String(used), cap: String(cap) });
  return clean;
}

export interface MemoryOrigin {
  by: MemoryAuthor;
  sessionId?: string;
  agentId?: string;
}

/** Adds a memory. One that already says the same thing is kept as it is and
 *  returned with `existed`: nothing is written twice. */
export function addMemory(scope: string, text: string, origin: MemoryOrigin): { entry: MemoryEntry; existed: boolean } {
  const file = readMemory(scope);
  const same = file.entries.find((e) => sameText(e.text, text));
  if (same) return { entry: same, existed: true };
  const clean = checkMemoryText(scope, text, undefined, file);
  const entry: MemoryEntry = {
    id: `m${file.next}`,
    text: clean,
    at: new Date().toISOString(),
    by: origin.by,
    ...(origin.sessionId && isValidId(origin.sessionId) ? { sessionId: origin.sessionId } : {}),
    ...(origin.agentId && isValidId(origin.agentId) ? { agentId: origin.agentId } : {}),
  };
  file.entries.push(entry);
  file.next += 1;
  writeMemory(scope, file);
  return { entry, existed: false };
}

/** Rewrites a memory, in its place. */
export function updateMemory(scope: string, id: string, text: string, by: MemoryAuthor): { entry: MemoryEntry; before: string } {
  const file = readMemory(scope);
  const entry = file.entries.find((e) => e.id === id);
  if (!entry) throw new MemoryError("unknown", { id });
  const clean = checkMemoryText(scope, text, id, file);
  const before = entry.text;
  entry.text = clean;
  entry.editedAt = new Date().toISOString();
  // Corrected by the user: theirs from now on.
  if (by === "user") entry.by = "user";
  writeMemory(scope, file);
  return { entry, before };
}

export function forgetMemory(scope: string, id: string): MemoryEntry {
  const file = readMemory(scope);
  const index = file.entries.findIndex((e) => e.id === id);
  if (index < 0) throw new MemoryError("unknown", { id });
  const [entry] = file.entries.splice(index, 1);
  writeMemory(scope, file);
  return entry;
}

/** Forgets everything; the numbering goes on, so that an old id names nothing. */
export function clearMemory(scope: string): number {
  const file = readMemory(scope);
  const count = file.entries.length;
  file.entries = [];
  writeMemory(scope, file);
  return count;
}

export function markMemorySeen(scope: string): void {
  const file = readMemory(scope);
  file.seenAt = new Date().toISOString();
  writeMemory(scope, file);
}

/** How many messages a conversation had when the review last read it (0: never). */
export function reviewedMessages(scope: string, sessionId: string): number {
  return readMemory(scope).reviewed?.[sessionId] ?? 0;
}

export function markReviewed(scope: string, sessionId: string, messages: number): void {
  const file = readMemory(scope);
  const reviewed = { ...(file.reviewed ?? {}), [sessionId]: messages };
  const ids = Object.keys(reviewed);
  // The oldest go first (insertion order): the list stays short.
  for (const id of ids.slice(0, Math.max(0, ids.length - REVIEWED_KEPT))) delete reviewed[id];
  file.reviewed = reviewed;
  writeMemory(scope, file);
}

/** A renamed agent (agent-rename.ts): the lines it proposed to the shared
 *  file keep naming it. */
export function renameAgentInUserMemory(oldId: string, newId: string): void {
  const file = readMemory(USER_MEMORY_SCOPE);
  if (!file.entries.some((e) => e.agentId === oldId)) return;
  for (const entry of file.entries) if (entry.agentId === oldId) entry.agentId = newId;
  writeMemory(USER_MEMORY_SCOPE, file);
}

/**
 * An archive's memory (agent-export.ts), made acceptable for this one: the
 * same rules as anything written here, the oldest kept first while the cap
 * allows. Never trusted as it comes: it goes into a prompt.
 */
export function importMemory(scope: string, raw: unknown): number {
  const incoming = sanitize(raw);
  const file: MemoryFile = { next: incoming.next, entries: [] };
  let used = 0;
  const cap = memoryCap(scope);
  for (const entry of incoming.entries) {
    const clean = cleanMemoryText(entry.text);
    if (!clean || clean.length > MEMORY_ENTRY_MAX || looksLikeSecret(clean) || used + clean.length > cap) continue;
    used += clean.length;
    file.entries.push({ ...entry, text: clean });
  }
  writeMemory(scope, file);
  return file.entries.length;
}
