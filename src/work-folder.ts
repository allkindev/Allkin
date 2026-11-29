/**
 * The work folder of a conversation (2026-10-30): a folder of the machine the
 * user chooses, in the conversation, for the agent to work in during that
 * session — a project, a site, a repository — beyond its own folder.
 *
 *   · Only a human chooses it, from the conversation's pill (server/http.ts):
 *     no tool sets it, and no right is needed for it — the choice is the
 *     grant (the owner's decision). Never for a tool's agent; never in a
 *     supervised session (a delegation, an action, a task run by program),
 *     whose session ids are not the user's anyway.
 *   · It belongs to the session, kept in the agent's folder
 *     (work-folders.json, one entry per session), and is read again at every
 *     call of a file tool: a change holds from the next call, a session
 *     resumed finds its folder again.
 *   · It becomes the first root of the file tools (file-tools-hook.ts): a
 *     relative path lands there, the agent's own folder and the shared one
 *     stay reachable by their absolute paths. `run_command` starts there,
 *     still on its card. The Office tools follow the same roots.
 *   · Read only, or read and write: in read only, writing tools are refused.
 *
 * What is never a work folder, and never reached inside one: Allkin's folder
 * (~/.allkin: the agents, their conversations, the secrets), the private
 * folder (~/private), Allkin's own code, the secrets and the system's files
 * the machine's explorer keeps out of reach (allkin-files.ts) — and folders
 * too wide to mean a project (/, /home, the home of Allkin's user, /etc…).
 * Checked when the folder is chosen and again at every use.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { agentDir } from "./agents-store.js";
import { allkinHolds, allkinLock, systemRefusesReading } from "./allkin-files.js";
import { PRIVATE_DIR } from "./private-dir.js";
import { allkinPlaces } from "./allkin-places.js";
import { fileURLToPath } from "node:url";

/** The installation folder of Allkin (src/ or dist/ sits right under it): its code is never a work folder. */
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));

export type WorkFolderMode = "read" | "write";

export interface WorkFolder {
  /** Where the folder is: this server (the PC, through Allkin Client, comes later). */
  place: "server";
  /** Absolute, links followed. */
  path: string;
  mode: WorkFolderMode;
  setAt: string;
}

/** Why a folder cannot be the work folder. */
export type WorkFolderRefusal = "not-absolute" | "not-found" | "not-folder" | "too-wide" | "protected" | "no-read";

export class WorkFolderError extends Error {
  constructor(readonly code: WorkFolderRefusal) {
    super(`work folder refused: ${code}`);
  }
}

const FILE_NAME = "work-folders.json";

/** Folders too wide to be one piece of work: the root, the system's tree, the homes. */
function tooWide(): string[] {
  return ["/", "/home", "/root", "/etc", "/usr", "/var", "/boot", "/bin", "/sbin", "/lib", "/lib64", "/opt", "/srv", "/mnt", "/media", "/tmp", "/proc", "/sys", "/dev", "/run", homedir()];
}

const within = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The places of Allkin a work folder never reaches, links followed. */
function reserved(): string[] {
  return [...allkinPlaces(), PACKAGE_ROOT].map(realOrSelf);
}

/** Why an absolute path inside a work folder is out of reach — or null. */
export function workFolderBlocks(absolute: string): boolean {
  const real = realOrSelf(absolute);
  return reserved().some((place) => within(real, place)) || allkinLock(absolute) !== null;
}

/** What a search from a folder was found to walk into, for a little while. */
const searchVerdicts = new Map<string, { blocked: boolean; at: number }>();
const SEARCH_VERDICT_MS = 30_000;
/** Entries looked at under a folder before giving up the walk. */
const SEARCH_WALK_LIMIT = 20_000;
/** Folders a walk does not enter: big, and never where a key is kept. */
const SEARCH_WALK_SKIP = new Set(["node_modules", ".git", "vendor", "__pycache__", ".venv", "venv", "dist", "build", "target"]);

/** Whether a search started at `absolute` would walk into a place out of
 *  reach: Allkin's own, a secret (by its place, or by its name anywhere
 *  under it: a .ssh, a .netrc, an .aws/credentials), the system's files. A
 *  tree too large to walk is let through: its reads stay checked one by one. */
export function workFolderSearchBlocked(absolute: string): boolean {
  const real = realOrSelf(absolute);
  if (reserved().some((place) => within(place, real)) || allkinHolds(absolute) !== null) return true;
  const known = searchVerdicts.get(real);
  if (known && Date.now() - known.at < SEARCH_VERDICT_MS) return known.blocked;
  let seen = 0;
  let blocked = false;
  const stack = [real];
  while (stack.length > 0 && !blocked && seen < SEARCH_WALK_LIMIT) {
    const folder = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      const path = join(folder, entry.name);
      if (allkinLock(path, { entry: true }) === "secret") {
        blocked = true;
        break;
      }
      if (entry.isDirectory() && !SEARCH_WALK_SKIP.has(entry.name)) stack.push(path);
    }
  }
  searchVerdicts.set(real, { blocked, at: Date.now() });
  return blocked;
}

/** The folder `given` names, checked: its real path, or the reason it is refused. */
export function checkWorkFolder(given: string): string {
  if (typeof given !== "string" || !isAbsolute(given) || given.includes("\0")) throw new WorkFolderError("not-absolute");
  if (!existsSync(given)) throw new WorkFolderError("not-found");
  const real = realOrSelf(given);
  let folder = false;
  try {
    folder = statSync(real).isDirectory();
  } catch {
    throw new WorkFolderError("not-found");
  }
  if (!folder) throw new WorkFolderError("not-folder");
  if (tooWide().map(realOrSelf).includes(real)) throw new WorkFolderError("too-wide");
  const places = reserved();
  // Inside one of Allkin's places, or holding one (a parent of ~/.allkin).
  if (places.some((place) => within(real, place) || within(place, real))) throw new WorkFolderError("protected");
  if (allkinLock(real) !== null || allkinHolds(real) !== null) throw new WorkFolderError("protected");
  if (systemRefusesReading(real, true)) throw new WorkFolderError("no-read");
  return real;
}

/* ---- The store: one file per agent, one entry per session ---- */

function storePath(agentId: string): string {
  return join(agentDir(agentId), FILE_NAME);
}

function readStore(agentId: string): Record<string, WorkFolder> {
  try {
    const parsed = JSON.parse(readFileSync(storePath(agentId), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, WorkFolder>) : {};
  } catch {
    return {};
  }
}

function writeStore(agentId: string, store: Record<string, WorkFolder>): void {
  const path = storePath(agentId);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, path);
}

/** The work folder of a session, still valid — or null. A folder gone, or
 *  that became out of reach since, counts as none. */
export function getWorkFolder(agentId: string, sessionId: string): WorkFolder | null {
  const entry = readStore(agentId)[sessionId];
  if (!entry || entry.place !== "server" || typeof entry.path !== "string") return null;
  try {
    const path = checkWorkFolder(entry.path);
    return { place: "server", path, mode: entry.mode === "read" ? "read" : "write", setAt: entry.setAt };
  } catch {
    return null;
  }
}

/** Sets the work folder of a session; throws a WorkFolderError when refused. */
export function setWorkFolder(agentId: string, sessionId: string, given: string, mode: WorkFolderMode): WorkFolder {
  const path = checkWorkFolder(given);
  const entry: WorkFolder = { place: "server", path, mode, setAt: new Date().toISOString() };
  const store = readStore(agentId);
  store[sessionId] = entry;
  writeStore(agentId, store);
  return entry;
}

/** Removes the work folder of a session; true when there was one. */
export function clearWorkFolder(agentId: string, sessionId: string): boolean {
  const store = readStore(agentId);
  if (!store[sessionId]) return false;
  delete store[sessionId];
  writeStore(agentId, store);
  return true;
}

/* ---- The folders a picker shows ---- */

export interface WorkFolderEntry {
  name: string;
  path: string;
  /** Why it cannot be chosen nor opened, when it cannot. */
  refused?: WorkFolderRefusal;
}

/** The sub-folders of a folder of the server, for the picker: names only,
 *  each with why it cannot be chosen. Hidden folders are listed after. */
export function listWorkFolderChoices(given: string): { path: string; parent: string | null; refused?: WorkFolderRefusal; entries: WorkFolderEntry[] } {
  if (!isAbsolute(given)) throw new WorkFolderError("not-absolute");
  const path = realOrSelf(given);
  let names: string[];
  try {
    if (!statSync(path).isDirectory()) throw new WorkFolderError("not-folder");
    if (systemRefusesReading(path, true)) throw new WorkFolderError("no-read");
    if (reserved().some((place) => within(path, place)) || allkinLock(path) !== null) throw new WorkFolderError("protected");
    names = readdirSync(path);
  } catch (error) {
    if (error instanceof WorkFolderError) throw error;
    throw new WorkFolderError("not-found");
  }
  const entries: WorkFolderEntry[] = [];
  for (const name of names) {
    const child = join(path, name);
    try {
      if (!statSync(child).isDirectory()) continue;
    } catch {
      continue;
    }
    let refused: WorkFolderRefusal | undefined;
    try {
      checkWorkFolder(child);
    } catch (error) {
      refused = error instanceof WorkFolderError ? error.code : "not-found";
    }
    entries.push({ name, path: child, ...(refused ? { refused } : {}) });
  }
  entries.sort((a, b) => Number(a.name.startsWith(".")) - Number(b.name.startsWith(".")) || a.name.localeCompare(b.name));
  const parent = path === sep ? null : dirname(path);
  // Whether the folder shown may be chosen itself ("Work here").
  let refused: WorkFolderRefusal | undefined;
  try {
    checkWorkFolder(path);
  } catch (error) {
    refused = error instanceof WorkFolderError ? error.code : "not-found";
  }
  return { path, parent, ...(refused ? { refused } : {}), entries };
}
