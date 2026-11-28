/**
 * Shortcuts: what the user keeps one click away, on every device.
 *
 * A shortcut is one of three things:
 *   · `link`   — a web address, opened in a new tab of the browser;
 *   · `tab`    — an element of Allkin: a window the tab bar can open (a
 *                conversation, a page, a tool, a file), kept as the same
 *                descriptor as a tab (agentId, kind, path, name);
 *   · `script` — a file an agent wrote, in its `data/` folder or in the shared
 *                folder, run by the server on request (script-run.ts: the same
 *                runner as the file explorer's, confined to those folders).
 *
 * One list for every device, in ~/.allkin/shortcuts.json, in the order the
 * user keeps them. Until 2026-10-16 the shortcuts (then "favourites") lived in
 * the browser, per device, and could only be tabs; the interface moves what a
 * browser still holds into this list the first time it sees it.
 */
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { ALLKIN_DIR, ensureAllkinDir } from "./config.js";
import { isValidId } from "./agents-store.js";
import { agentDataDir, DataPathError, resolveDataPath } from "./agent-data.js";
import { SHARE_SCOPE } from "./share.js";
import { ALLKIN_SCOPE } from "./allkin-files.js";
import { t } from "./i18n.js";

export const SHORTCUTS_PATH = join(ALLKIN_DIR, "shortcuts.json");

export type ShortcutKind = "link" | "tab" | "script";
const KINDS: ShortcutKind[] = ["link", "tab", "script"];

/** The descriptor of a window, as the tab bar keeps it (see openTab in web/app.js). */
export interface ShortcutTab {
  agentId: string | null;
  kind: string;
  path: string | null;
  name: string;
}

export interface ShortcutScript {
  /** An agent id, or "share" for the shared folder. */
  agentId: string;
  /** Relative to that folder, as the file explorer shows it. */
  path: string;
}

export interface Shortcut {
  id: string;
  kind: ShortcutKind;
  /** The label shown. Empty for a tab: the interface then follows the label
   *  of the window, which moves with the agent's name. */
  name: string;
  url?: string;
  tab?: ShortcutTab;
  script?: ShortcutScript;
  /** A link's site icon (shortcut-pictures.ts): its stamp, `false` when the
   *  site has none Allkin keeps, absent until it is looked for. */
  favicon?: string | false;
  /** A picture the user chose and framed, worn in place of any icon: its stamp. */
  picture?: string;
  createdAt: string;
  updatedAt: string;
}

export class ShortcutError extends Error {
  constructor(
    message: string,
    public status = 400,
    /** The field at fault, shown under it by the interface. */
    public field?: string,
  ) {
    super(message);
  }
}

export const MAX_SHORTCUTS = 100;
const NAME_MAX = 80;
const URL_MAX = 2048;
const PATH_MAX = 1024;
const TAB_KIND_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const ID_PATTERN = /^s-[a-f0-9]{10}$/;

export const isValidShortcutId = (id: unknown): id is string => typeof id === "string" && ID_PATTERN.test(id);

/** What tells two tab shortcuts apart: the same key as two tabs (findTab in web/app.js). */
export const tabKey = (tab: ShortcutTab): string => `${tab.agentId ?? ""}|${tab.kind}|${tab.path ?? ""}`;

interface StoreFile {
  version: 1;
  shortcuts: Shortcut[];
}

function readAll(): Shortcut[] {
  try {
    const parsed = JSON.parse(readFileSync(SHORTCUTS_PATH, "utf-8")) as Partial<StoreFile>;
    return Array.isArray(parsed.shortcuts) ? parsed.shortcuts.filter((s) => s && typeof s === "object" && isValidShortcutId(s.id)) : [];
  } catch {
    return [];
  }
}

function writeAll(shortcuts: Shortcut[]): void {
  ensureAllkinDir();
  const file: StoreFile = { version: 1, shortcuts };
  // In one move: a page reading the list meanwhile sees the old one or the new one, never a torn file.
  writeFileSync(`${SHORTCUTS_PATH}.tmp`, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  renameSync(`${SHORTCUTS_PATH}.tmp`, SHORTCUTS_PATH);
}

export function listShortcuts(): Shortcut[] {
  return readAll();
}

export function getShortcut(id: string): Shortcut | undefined {
  return readAll().find((s) => s.id === id);
}

/** The tab shortcut of this window, if any. */
export function findTabShortcut(tab: ShortcutTab): Shortcut | undefined {
  const key = tabKey(tab);
  return readAll().find((s) => s.kind === "tab" && s.tab && tabKey(s.tab) === key);
}

function newId(existing: Shortcut[]): string {
  for (;;) {
    const id = `s-${randomBytes(5).toString("hex")}`;
    if (!existing.some((s) => s.id === id)) return id;
  }
}

const fail = (field: string, message: string): never => {
  throw new ShortcutError(message, 400, field);
};

function parseName(raw: unknown, required: boolean): string {
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!name && required) fail("name", t("stores.shortcuts.nameRequired"));
  if (name.length > NAME_MAX) fail("name", t("stores.shortcuts.nameTooLong", { max: String(NAME_MAX) }));
  return name;
}

function parseUrl(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) fail("url", t("stores.shortcuts.urlRequired"));
  if (text.length > URL_MAX) fail("url", t("stores.shortcuts.urlInvalid"));
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    // "example.org/page" is what one types: the scheme is added for them.
    try {
      url = new URL(`https://${text}`);
    } catch {
      return fail("url", t("stores.shortcuts.urlInvalid"));
    }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") fail("url", t("stores.shortcuts.urlScheme"));
  return url.toString();
}

function parseTab(raw: unknown): ShortcutTab {
  if (!raw || typeof raw !== "object") return fail("tab", t("stores.shortcuts.tabInvalid"));
  const r = raw as Record<string, unknown>;
  const kind = typeof r.kind === "string" ? r.kind : "";
  if (!TAB_KIND_PATTERN.test(kind)) fail("tab", t("stores.shortcuts.tabInvalid"));
  const agentId = r.agentId === null || r.agentId === undefined || r.agentId === "" ? null : r.agentId;
  if (agentId !== null && (typeof agentId !== "string" || !(isValidId(agentId) || agentId === SHARE_SCOPE))) fail("tab", t("stores.shortcuts.tabInvalid"));
  const path = r.path === null || r.path === undefined || r.path === "" ? null : r.path;
  if (path !== null && (typeof path !== "string" || path.length > PATH_MAX || path.includes("\0"))) fail("tab", t("stores.shortcuts.tabInvalid"));
  const name = typeof r.name === "string" ? r.name.slice(0, 200) : "";
  return { agentId: agentId as string | null, kind, path: path as string | null, name };
}

function parseScript(raw: unknown): ShortcutScript {
  if (!raw || typeof raw !== "object") return fail("path", t("stores.shortcuts.scriptInvalid"));
  const r = raw as Record<string, unknown>;
  const agentId = typeof r.agentId === "string" ? r.agentId : "";
  // ~/.allkin is a folder of files too, but nothing runs from it (allkin-files.ts).
  if (!(isValidId(agentId) || agentId === SHARE_SCOPE) || agentId === ALLKIN_SCOPE) fail("agentId", t("stores.shortcuts.scriptAgent"));
  const path = typeof r.path === "string" ? r.path.trim().replace(/^\/+/, "") : "";
  if (!path) fail("path", t("stores.shortcuts.scriptRequired"));
  if (path.length > PATH_MAX || path.includes("\0")) fail("path", t("stores.shortcuts.scriptInvalid"));
  // The file must be there, inside that folder: a shortcut to nothing would
  // only fail at the click, when the user no longer remembers why.
  let absolute: string;
  try {
    absolute = resolveDataPath(agentId, path);
  } catch (error) {
    throw new ShortcutError(error instanceof DataPathError ? error.message : t("stores.shortcuts.scriptInvalid"), 400, "path");
  }
  let isFile = false;
  try {
    isFile = statSync(absolute).isFile();
  } catch {
    // Missing: said below.
  }
  if (!isFile) fail("path", t("stores.shortcuts.scriptMissing"));
  return { agentId, path };
}

/** Reads a definition; `previous` keeps the kind, which never changes. */
function parseInput(raw: unknown, previous?: Shortcut): Pick<Shortcut, "kind" | "name" | "url" | "tab" | "script"> {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const kind = previous ? previous.kind : (r.kind as ShortcutKind);
  if (!KINDS.includes(kind)) fail("kind", t("stores.shortcuts.kindInvalid"));
  const name = parseName(r.name ?? previous?.name ?? "", kind !== "tab");
  switch (kind) {
    case "link":
      return { kind, name, url: parseUrl(r.url ?? previous?.url) };
    case "tab":
      return { kind, name, tab: parseTab(r.tab ?? previous?.tab) };
    case "script":
      return { kind, name, script: parseScript(r.script ?? previous?.script) };
  }
}

export function createShortcut(raw: unknown): Shortcut {
  const all = readAll();
  if (all.length >= MAX_SHORTCUTS) throw new ShortcutError(t("stores.shortcuts.tooMany", { max: String(MAX_SHORTCUTS) }), 409);
  const input = parseInput(raw);
  if (input.kind === "tab" && input.tab && all.some((s) => s.kind === "tab" && s.tab && tabKey(s.tab) === tabKey(input.tab!))) {
    throw new ShortcutError(t("stores.shortcuts.tabExists"), 409, "tab");
  }
  const now = new Date().toISOString();
  const shortcut: Shortcut = { id: newId(all), ...input, createdAt: now, updatedAt: now };
  all.push(shortcut);
  writeAll(all);
  return shortcut;
}

export function updateShortcut(id: string, raw: unknown): Shortcut {
  const all = readAll();
  const index = all.findIndex((s) => s.id === id);
  if (index < 0) throw new ShortcutError(t("stores.shortcuts.notFound"), 404);
  const previous = all[index]!;
  const input = parseInput(raw, previous);
  if (input.kind === "tab" && input.tab && all.some((s) => s.id !== id && s.kind === "tab" && s.tab && tabKey(s.tab) === tabKey(input.tab!))) {
    throw new ShortcutError(t("stores.shortcuts.tabExists"), 409, "tab");
  }
  const updated: Shortcut = { ...previous, ...input, updatedAt: new Date().toISOString() };
  // Another address, another site: its icon is looked for again.
  if (updated.kind === "link" && updated.url !== previous.url) delete updated.favicon;
  // The fields of another kind never linger (the kind does not change, but a
  // stale file could carry them).
  if (updated.kind !== "link") delete updated.url;
  if (updated.kind !== "tab") delete updated.tab;
  if (updated.kind !== "script") delete updated.script;
  all[index] = updated;
  writeAll(all);
  return updated;
}

/** Records which pictures a shortcut has (shortcut-pictures.ts): a stamp, or
 *  `false` for a site without an icon; null forgets the field. Returns the
 *  shortcut, or undefined when it is gone meanwhile. */
export function setShortcutPictures(id: string, patch: { favicon?: string | false | null; picture?: string | null }): Shortcut | undefined {
  const all = readAll();
  const shortcut = all.find((s) => s.id === id);
  if (!shortcut) return undefined;
  if (patch.favicon === null) delete shortcut.favicon;
  else if (patch.favicon !== undefined) shortcut.favicon = patch.favicon;
  if (patch.picture === null) delete shortcut.picture;
  else if (patch.picture !== undefined) shortcut.picture = patch.picture;
  writeAll(all);
  return shortcut;
}

export function removeShortcut(id: string): boolean {
  const all = readAll();
  const kept = all.filter((s) => s.id !== id);
  if (kept.length === all.length) return false;
  writeAll(kept);
  return true;
}

/** The new order: every id once; one left out keeps its place at the end. */
export function reorderShortcuts(ids: unknown): Shortcut[] {
  if (!Array.isArray(ids) || !ids.every((id) => isValidShortcutId(id))) throw new ShortcutError(t("stores.shortcuts.orderInvalid"));
  const all = readAll();
  const byId = new Map(all.map((s) => [s.id, s]));
  const ordered: Shortcut[] = [];
  for (const id of ids as string[]) {
    const s = byId.get(id);
    if (s && !ordered.includes(s)) ordered.push(s);
  }
  for (const s of all) if (!ordered.includes(s)) ordered.push(s);
  writeAll(ordered);
  return ordered;
}

/** An agent renamed takes a new id: the shortcuts that name it follow
 *  (agent-rename.ts). */
export function renameAgentInShortcuts(oldId: string, newId: string): boolean {
  if (!existsSync(SHORTCUTS_PATH)) return false;
  const all = readAll();
  let changed = false;
  for (const s of all) {
    if (s.tab?.agentId === oldId) {
      s.tab.agentId = newId;
      changed = true;
    }
    if (s.script?.agentId === oldId) {
      s.script.agentId = newId;
      changed = true;
    }
  }
  if (changed) writeAll(all);
  return changed;
}

/* ---- The scripts an agent left ---- */

export interface ScriptCandidate {
  agentId: string;
  path: string;
}

/** What is offered as a script: by its extension, or because it is executable. */
const SCRIPT_EXTENSIONS = new Set([".sh", ".bash", ".py", ".js", ".mjs", ".cjs", ".rb", ".pl"]);
/** Folders never walked: the bins, what the outside drops, dependencies. */
const SKIPPED_DIRS = new Set(["Trash", "Upload", "node_modules"]);
const WALK_DEPTH = 4;

/** The files that look like scripts in the folders `scopes` name (agent ids,
 *  or "share"), at most `limit` in all, each path relative to its folder. */
export function listScriptCandidates(scopes: string[], limit = 300): ScriptCandidate[] {
  const found: ScriptCandidate[] = [];
  const walk = (agentId: string, root: string, relative: string, depth: number): void => {
    if (found.length >= limit || depth > WALK_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(join(root, relative), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= limit) return;
      if (entry.name.startsWith(".")) continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!(depth === 0 && SKIPPED_DIRS.has(entry.name)) && !SKIPPED_DIRS.has(entry.name)) walk(agentId, root, path, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const dot = entry.name.lastIndexOf(".");
      const extension = dot > 0 ? entry.name.slice(dot).toLowerCase() : "";
      let executable = false;
      if (!SCRIPT_EXTENSIONS.has(extension)) {
        try {
          const stat = statSync(join(root, path));
          executable = stat.size > 0 && (stat.mode & 0o111) !== 0;
        } catch {
          continue;
        }
      }
      if (SCRIPT_EXTENSIONS.has(extension) || executable) found.push({ agentId, path });
    }
  };
  for (const agentId of scopes) {
    let root: string;
    try {
      root = agentDataDir(agentId);
    } catch {
      continue;
    }
    if (existsSync(root)) walk(agentId, root, "", 0);
  }
  return found;
}
