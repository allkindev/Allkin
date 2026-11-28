/**
 * Open windows — the tabs open in the interface, kept on the server
 * (~/.allkin/open-tabs.json) so that they follow the user from one device to
 * the other and survive a cleared browser. Asked on 2026-10-12: the open tabs
 * are always saved, on their own, whether they belong to a workspace or not;
 * a workspace stays a named snapshot of the windows added to it, saved by
 * hand or on its own (workspaces-store.ts).
 *
 * One list per workspace (2026-10-14, asked again: changing workspace must
 * bring every window back as it was): the file holds the list of each
 * workspace under its id — "" for the windows outside any — and says which
 * one was shown last. The interface sends the list it shows a second after
 * each change, the newest write wins, and at start the interface takes the
 * list shown last when it is newer than the copy its browser kept
 * (`updatedAt` is the server's clock, so the two copies compare); restoring
 * a workspace asks for its list, and gets its windows as they were left. The
 * server knows nothing of what a tab is — same posture as
 * workspaces-store.ts: it keeps the description the interface gives, bounded
 * and cleaned, and the interface decides what can still open.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { ensureAllkinDir, OPEN_TABS_PATH } from "./config.js";
import { isValidId } from "./agents-store.js";

const MAX_TABS = 120;
const MAX_CLOSED = 15;
const FIELD_MAX = 500;
/** Lists kept: one per workspace (50 at most, workspaces-store.ts) and the
 *  windows outside any; past that, the ones left the longest ago go. */
const MAX_LISTS = 60;
/** The key of the windows outside any workspace. */
const NO_WORKSPACE = "";

export interface OpenTab {
  agentId: string | null;
  kind: string;
  path: string | null;
  name: string;
  mode?: string;
  /** Its rank in the tab bar of the header, if it is there. */
  bar?: number;
  /** Pinned at the left of the tab bar (2026-10-22); only ever true. */
  pinned?: true;
  /** In the workspace (kept there), or only in the bar. */
  ws: boolean;
  /** A conversation: the session it showed (2026-10-13). */
  sessionId?: string;
  openedAt?: number;
  lastActiveAt?: number;
}

export interface ClosedTab {
  agentId: string | null;
  kind: string;
  path: string | null;
  name: string;
  closedAt?: number;
}

export interface OpenTabsState {
  tabs: OpenTab[];
  /** The tab shown, by its description; null on the home or a global page. */
  active: { agentId: string | null; kind: string; path: string | null } | null;
  /** Recently closed, oldest first. */
  closed: ClosedTab[];
  /** The workspace these windows are (2026-10-13), null when they are saved
   *  in none; absent from copies written before. */
  workspace?: { id: string; name: string } | null;
  /** The split screen (2026-10-14): the pane open or not, and the window on
   *  its right, if one; null when the pane is folded with no window chosen;
   *  absent from copies written before. */
  split?: { open: boolean; kind: string | null; agentId: string | null; path: string | null } | null;
  /** Server time of the last write (ms since the epoch). */
  updatedAt: number;
}

/** The file: the list of each workspace, and which one was shown last. */
interface OpenTabsFile {
  /** A workspace's id, or NO_WORKSPACE. */
  current: string;
  lists: Record<string, OpenTabsState>;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= FIELD_MAX ? value : null;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cleanTab(entry: unknown): OpenTab | null {
  if (!entry || typeof entry !== "object") return null;
  const e = entry as Record<string, unknown>;
  const kind = text(e.kind);
  if (!kind) return null;
  const tab: OpenTab = { agentId: text(e.agentId), kind, path: text(e.path), name: text(e.name) ?? "", ws: e.ws === true };
  const mode = text(e.mode);
  if (mode) tab.mode = mode;
  const bar = number(e.bar);
  if (bar !== undefined) tab.bar = bar;
  if (e.pinned === true) tab.pinned = true;
  const openedAt = number(e.openedAt);
  if (openedAt !== undefined) tab.openedAt = openedAt;
  const lastActiveAt = number(e.lastActiveAt);
  if (lastActiveAt !== undefined) tab.lastActiveAt = lastActiveAt;
  const sessionId = text(e.sessionId);
  if (sessionId && isValidId(sessionId)) tab.sessionId = sessionId;
  return tab;
}

function cleanClosed(entry: unknown): ClosedTab | null {
  if (!entry || typeof entry !== "object") return null;
  const e = entry as Record<string, unknown>;
  const kind = text(e.kind);
  if (!kind) return null;
  const tab: ClosedTab = { agentId: text(e.agentId), kind, path: text(e.path), name: text(e.name) ?? "" };
  const closedAt = number(e.closedAt);
  if (closedAt !== undefined) tab.closedAt = closedAt;
  return tab;
}

function cleanActive(raw: unknown): OpenTabsState["active"] {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const kind = text(e.kind);
  return kind ? { agentId: text(e.agentId), kind, path: text(e.path) } : null;
}

/** The id is the key its list is kept under: an id of the store's own make
 *  (workspaces-store.ts), nothing else. */
function cleanWorkspace(raw: unknown): OpenTabsState["workspace"] {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const e = raw as Record<string, unknown>;
  const id = text(e.id);
  const name = text(e.name);
  return id && isValidId(id) && name ? { id, name } : undefined;
}

function cleanSplit(raw: unknown): OpenTabsState["split"] {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const e = raw as Record<string, unknown>;
  return { open: e.open === true, kind: text(e.kind), agentId: text(e.agentId), path: text(e.path) };
}

function clean(input: unknown, updatedAt: number): OpenTabsState {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const tabs = Array.isArray(raw.tabs) ? raw.tabs.slice(0, MAX_TABS).map(cleanTab).filter((t): t is OpenTab => t !== null) : [];
  const closed = Array.isArray(raw.closed) ? raw.closed.slice(-MAX_CLOSED).map(cleanClosed).filter((t): t is ClosedTab => t !== null) : [];
  const state: OpenTabsState = { tabs, active: cleanActive(raw.active), closed, updatedAt };
  const workspace = cleanWorkspace(raw.workspace);
  if (workspace !== undefined) state.workspace = workspace;
  const split = cleanSplit(raw.split);
  if (split !== undefined) state.split = split;
  return state;
}

function listKey(workspace: OpenTabsState["workspace"]): string {
  return workspace?.id ?? NO_WORKSPACE;
}

function isListKey(key: string): boolean {
  return key === NO_WORKSPACE || isValidId(key);
}

function emptyFile(): OpenTabsFile {
  return { current: NO_WORKSPACE, lists: {} };
}

function readFile(): OpenTabsFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(OPEN_TABS_PATH, "utf-8"));
  } catch {
    return emptyFile();
  }
  if (!parsed || typeof parsed !== "object") return emptyFile();
  const raw = parsed as Record<string, unknown>;
  // Written before 2026-10-14: a single list, the one shown last.
  if (Array.isArray(raw.tabs)) {
    const state = clean(raw, number(raw.updatedAt) ?? 0);
    return { current: listKey(state.workspace), lists: { [listKey(state.workspace)]: state } };
  }
  const file = emptyFile();
  const lists = raw.lists && typeof raw.lists === "object" ? (raw.lists as Record<string, unknown>) : {};
  for (const [key, value] of Object.entries(lists)) {
    if (!isListKey(key) || !value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    if (!Array.isArray(entry.tabs)) continue;
    file.lists[key] = clean(entry, number(entry.updatedAt) ?? 0);
  }
  if (typeof raw.current === "string" && isListKey(raw.current)) file.current = raw.current;
  return file;
}

function writeFile(file: OpenTabsFile): void {
  // Bounded: past MAX_LISTS, the lists left the longest ago go — never the
  // one shown last.
  const oldestFirst = Object.keys(file.lists)
    .filter((key) => key !== file.current)
    .sort((a, b) => file.lists[a].updatedAt - file.lists[b].updatedAt);
  while (Object.keys(file.lists).length > MAX_LISTS && oldestFirst.length > 0) delete file.lists[oldestFirst.shift() as string];
  ensureAllkinDir();
  writeFileSync(OPEN_TABS_PATH, JSON.stringify(file) + "\n", { mode: 0o600 });
}

/** The list shown last — or, given a workspace (null: the windows outside
 *  any), its own —; null when nothing was ever saved there. */
export function readOpenTabs(workspaceId?: string | null): OpenTabsState | null {
  const file = readFile();
  const key = workspaceId === undefined ? file.current : (workspaceId ?? NO_WORKSPACE);
  if (!isListKey(key) || !Object.hasOwn(file.lists, key)) return null;
  return file.lists[key];
}

/** Replaces the list of the workspace the interface names (none: the windows
 *  outside any), now the one shown last; returns it stamped with the
 *  server's time. */
export function writeOpenTabs(input: unknown): OpenTabsState {
  const state = clean(input, Date.now());
  const key = listKey(state.workspace);
  const file = readFile();
  file.lists[key] = state;
  file.current = key;
  writeFile(file);
  return state;
}

/** A workspace removed: its list goes with it — unless it is the one shown,
 *  whose windows are now outside any workspace, as the interface has them. */
export function forgetOpenTabs(workspaceId: string): void {
  if (!isValidId(workspaceId)) return;
  const file = readFile();
  if (!Object.hasOwn(file.lists, workspaceId)) return;
  const list = file.lists[workspaceId];
  delete file.lists[workspaceId];
  if (file.current === workspaceId) {
    file.lists[NO_WORKSPACE] = { ...list, workspace: null };
    file.current = NO_WORKSPACE;
  }
  writeFile(file);
}

/**
 * An agent renamed (agent-rename.ts): its windows follow it, in every list.
 * The interface does the same for its own copy when it is open; this one is
 * for the copy it will read at its next start (an agent moved at the start of
 * the server, no page open).
 */
export function renameAgentInOpenTabs(oldId: string, newId: string): void {
  const file = readFile();
  let changed = false;
  const follow = <T extends { agentId: string | null }>(entry: T | null | undefined): void => {
    if (entry && entry.agentId === oldId) {
      entry.agentId = newId;
      changed = true;
    }
  };
  for (const list of Object.values(file.lists)) {
    list.tabs.forEach(follow);
    list.closed.forEach(follow);
    follow(list.active);
    follow(list.split);
  }
  if (changed) writeFile(file);
}
