/**
 * A search across the conversations — of one agent or of all of them
 * (2026-10-18). The owner chose to read the files rather than keep an index:
 * nothing to maintain, nothing to rebuild, and the conversation files are the
 * one source of truth. Each search reads the session logs of the agents asked
 * (active ones and archived ones), so its time grows with the history: a few
 * milliseconds for the 1.4 MB of the first installation.
 *
 * The query is the History page's: words that must all be in a message
 * (`word`, `+word`), words that must not (`-word`), `*` inside a word for any
 * letters. Case and accents aside: "cafe" finds "Café". Only what was said —
 * the user's messages and the agent's answers — is searched; a compaction's
 * summary repeats what its archived conversation holds already.
 *
 * Used by the interface (GET /api/search/conversations: the History page,
 * the quick switcher) and by an agent in its own conversations
 * (search_conversations, memory-tool.ts).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { agentSessionsDir, agentSessionsHistoryDir } from "./agents-store.js";
import type { HistoryEvent } from "./history.js";

export interface SearchHit {
  timestamp: string;
  role: "user" | "agent";
  /** A piece of the message around the words found. */
  excerpt: string;
  /** Where the words are in the excerpt: [start, end[ pairs. */
  marks: Array<[number, number]>;
}

export interface SearchGroup {
  agentId: string;
  sessionId: string;
  status: "active" | "closed";
  /** Like SessionMeta.title: the start of the first message. */
  title: string;
  updatedAt: string;
  /** Messages found in it (all of them, even past the hits returned). */
  count: number;
  hits: SearchHit[];
}

export interface SearchResult {
  /** Messages found, in every conversation read. */
  total: number;
  groups: SearchGroup[];
  /** More conversations matched than returned. */
  truncated: boolean;
}

export interface SearchOptions {
  agentIds: string[];
  /** Conversations returned, newest first. */
  maxGroups?: number;
  hitsPerGroup?: number;
  /** Length of an excerpt, in characters. */
  excerpt?: number;
  /** Only this conversation (the agent's tool, reading one). */
  sessionId?: string;
}

/** Lower case, accents and combining marks away. */
function foldChar(char: string): string {
  return char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** The folded text, and for each of its characters the index of the
 *  character of `text` it comes from: what puts the marks back in place. */
function fold(text: string): { folded: string; origin: number[] } {
  let folded = "";
  const origin: number[] = [];
  let index = 0;
  for (const char of text) {
    const f = foldChar(char);
    for (let i = 0; i < f.length; i++) origin.push(index);
    folded += f;
    index += char.length;
  }
  origin.push(index);
  return { folded, origin };
}

function escape(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

export interface ParsedQuery {
  include: RegExp[];
  exclude: RegExp[];
}

/** The History page's syntax, folded like the texts it is compared with. */
export function parseQuery(query: string): ParsedQuery | null {
  const include: RegExp[] = [];
  const exclude: RegExp[] = [];
  for (const token of query.trim().split(/\s+/)) {
    if (!token) continue;
    const negated = token.startsWith("-") && token.length > 1;
    const term = foldChar(token.replace(/^[+-]/, ""));
    if (!term.replace(/\*/g, "")) continue;
    // The joker runs to the end of the word: "certif*" marks "certificats".
    const pattern = term.split("*").map(escape).join("[\\p{L}\\p{N}_-]*");
    (negated ? exclude : include).push(new RegExp(pattern, "gu"));
  }
  return include.length > 0 ? { include, exclude } : null;
}

/** Where the words of the query are in a folded text; null when the message
 *  does not match (a word missing, or an excluded one present). */
function matchRanges(folded: string, query: ParsedQuery): Array<[number, number]> | null {
  for (const re of query.exclude) {
    re.lastIndex = 0;
    if (re.test(folded)) return null;
  }
  const ranges: Array<[number, number]> = [];
  for (const re of query.include) {
    re.lastIndex = 0;
    let found = false;
    let match: RegExpExecArray | null;
    while ((match = re.exec(folded))) {
      if (!match[0]) {
        re.lastIndex++;
        continue;
      }
      found = true;
      ranges.push([match.index, match.index + match[0].length]);
    }
    if (!found) return null;
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** A piece of the message around its first mark, cut between words, with
 *  the marks (indexes of the folded text) moved into it through `origin`. */
function excerptOf(flat: string, origin: number[], ranges: Array<[number, number]>, room: number): { excerpt: string; marks: Array<[number, number]> } {
  const marks = ranges.map(([a, b]): [number, number] => [origin[a] ?? 0, origin[b] ?? flat.length]);
  const first = marks[0]?.[0] ?? 0;
  let start = 0;
  if (flat.length > room) {
    start = Math.max(0, Math.min(first - Math.floor(room / 3), flat.length - room));
    if (start > 0) {
      const space = flat.indexOf(" ", start);
      if (space >= 0 && space < first) start = space + 1;
    }
  }
  let end = Math.min(flat.length, start + room);
  if (end < flat.length) {
    const space = flat.lastIndexOf(" ", end);
    if (space > start + room / 2) end = space;
  }
  const prefix = start > 0 ? "…" : "";
  const excerpt = `${prefix}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
  const moved = marks
    .filter(([a, b]) => a >= start && b <= end)
    .map(([a, b]): [number, number] => [a - start + prefix.length, b - start + prefix.length]);
  return { excerpt, marks: moved };
}

interface SessionFile {
  agentId: string;
  sessionId: string;
  status: "active" | "closed";
  path: string;
  mtime: number;
}

function sessionFiles(agentId: string): SessionFile[] {
  const files: SessionFile[] = [];
  for (const [dir, status] of [
    [agentSessionsDir(agentId), "active"],
    [agentSessionsHistoryDir(agentId), "closed"],
  ] as const) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(dir, name);
      try {
        files.push({ agentId, sessionId: name.slice(0, -".jsonl".length), status, path, mtime: statSync(path).mtimeMs });
      } catch {
        // Gone between the listing and now (archived, deleted): skipped.
      }
    }
  }
  return files;
}

/** The said messages of a log, in order. */
function messagesOf(path: string): Array<{ event: HistoryEvent; role: "user" | "agent" }> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  const out: Array<{ event: HistoryEvent; role: "user" | "agent" }> = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let event: HistoryEvent;
    try {
      event = JSON.parse(line) as HistoryEvent;
    } catch {
      continue;
    }
    if (!event.text) continue;
    if (event.type === "user_message") out.push({ event, role: "user" });
    else if (event.type === "assistant_message") out.push({ event, role: "agent" });
  }
  return out;
}

function titleOf(path: string): string {
  // The same rule as agents-store's sessionTitle(): the first thing said.
  let raw = "";
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return "";
  }
  // And the name the user gave it since wins, the latest one.
  let first: string | null = null;
  let given = "";
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    // The only lines a title comes from: the others are not parsed.
    if (first !== null && !line.includes('"session_title"')) continue;
    try {
      const event = JSON.parse(line) as HistoryEvent;
      if (event.type === "session_title") given = event.text ?? "";
      else if (first === null && (event.type === "session_start" || event.type === "user_message")) first = event.context ?? event.text ?? "";
    } catch {
      // A broken line: the next one.
    }
  }
  return (given || first || "").slice(0, 80);
}

/** The title of a conversation of an agent, active or archived; null when
 *  it exists no more (deleted, or forgotten by the retention). */
export function sessionTitleOf(agentId: string, sessionId: string): string | null {
  const file = sessionFiles(agentId).find((f) => f.sessionId === sessionId);
  return file ? titleOf(file.path) : null;
}

export function searchConversations(query: string, options: SearchOptions): SearchResult {
  const parsed = parseQuery(query);
  if (!parsed) return { total: 0, groups: [], truncated: false };
  const maxGroups = options.maxGroups ?? 50;
  const hitsPerGroup = options.hitsPerGroup ?? 5;
  const room = options.excerpt ?? 180;

  const files = options.agentIds.flatMap(sessionFiles).filter((f) => !options.sessionId || f.sessionId === options.sessionId);
  // Newest first: the groups come out in the order they are shown.
  files.sort((a, b) => b.mtime - a.mtime);

  let total = 0;
  const groups: SearchGroup[] = [];
  let truncated = false;
  for (const file of files) {
    let count = 0;
    const hits: SearchHit[] = [];
    for (const { event, role } of messagesOf(file.path)) {
      // One line: an excerpt has no line breaks to show.
      const flat = event.text!.replace(/\s+/g, " ").trim();
      const { folded, origin } = fold(flat);
      const ranges = matchRanges(folded, parsed);
      if (!ranges) continue;
      count += 1;
      if (hits.length < hitsPerGroup) {
        const { excerpt, marks } = excerptOf(flat, origin, ranges, room);
        hits.push({ timestamp: event.timestamp, role, excerpt, marks });
      }
    }
    if (count === 0) continue;
    total += count;
    if (groups.length >= maxGroups) {
      truncated = true;
      continue;
    }
    groups.push({
      agentId: file.agentId,
      sessionId: file.sessionId,
      status: file.status,
      title: titleOf(file.path),
      updatedAt: new Date(file.mtime).toISOString(),
      count,
      hits,
    });
  }
  return { total, groups, truncated };
}

/** A past conversation as a transcript, for an agent reading one of its own
 *  (read_past_conversation): its messages in order, cut to `room` characters
 *  around the first one where `query` is found, or from its start. */
export function conversationTranscript(agentId: string, sessionId: string, room: number, query?: string): { text: string; title: string; updatedAt: string } | null {
  const file = sessionFiles(agentId).find((f) => f.sessionId === sessionId);
  if (!file) return null;
  const lines = messagesOf(file.path).map(({ event, role }) => ({
    line: `[${event.timestamp}] ${role === "user" ? "USER" : "YOU"}: ${event.text!.trim()}`,
    folded: fold(event.text!).folded,
  }));
  const parsed = query ? parseQuery(query) : null;
  let from = 0;
  if (parsed) {
    const first = lines.findIndex((l) => matchRanges(l.folded, parsed) !== null);
    if (first > 0) from = Math.max(0, first - 2);
  }
  let text = "";
  for (const { line } of lines.slice(from)) {
    if (text.length + line.length > room) {
      text += (text ? "\n\n" : "") + line.slice(0, Math.max(0, room - text.length)) + " […]";
      break;
    }
    text += (text ? "\n\n" : "") + line;
  }
  return { text: (from > 0 ? "[…]\n\n" : "") + text, title: titleOf(file.path), updatedAt: new Date(file.mtime).toISOString() };
}
