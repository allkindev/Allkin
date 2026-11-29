/**
 * Profiles: whole data folders, switched by exchange (2026-11-25): several
 * data folders on one machine, each saved, copied or imported as a whole.
 *
 * The profile in use is always ~/.allkin; the others rest beside it, in
 * ~/.allkin-profiles/<folder>/. Switching renames folders and restarts
 * Allkin — never a pointer to another path: nothing kept inside a profile (an
 * agent's work folder, a shortcut to a file, a crontab line) changes when the
 * profile is duplicated or switched to.
 *
 * What a profile is made of:
 *
 *   exchanged, a folder renamed whole (PLACES):
 *     · the data folder        ~/.allkin           ↔ <folder>/data
 *     · the private folder     ~/private           ↔ <folder>/private   (one per profile)
 *     · the automatic backups  ~/.allkin-backups   ↔ <folder>/backups
 *   carried, because it lives in something shared:
 *     · Allkin's block of the crontab, whose lines wake this profile's agents
 *                                                  ↔ <folder>/crontab
 *     · the engine's transcripts of this profile's conversations
 *       (~/.claude/projects/<the server's folder>/<session>.jsonl)
 *                                                  ↔ <folder>/transcripts/
 *
 * The exchange is done at the start of the server, before anything reads the
 * data folder (applyPendingSwitch, called by the `serve` command): the server
 * that was asked only writes the request and restarts. Each step is recorded
 * in the request as it is done, so a start interrupted half-way goes on where
 * it stopped.
 *
 * The name of a profile follows the rule of an agent's (agents-store.ts): its
 * folder is the name in small letters without accents, and two profiles never
 * share a folder. The name of the profile in use is kept in its data folder
 * (profile.json).
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { AGENT_NAME_MAX, agentFolderName, isAgentNameShape } from "./agents-store.js";
import { ALLKIN_DIR, CONFIG_PATH } from "./config.js";
import { hasCrontab, readManagedBlock, writeManagedBlock } from "./crontab-store.js";
import { t } from "./i18n.js";
import { PRIVATE_DIR } from "./private-dir.js";
import { AUTO_BACKUP_DIR, PROFILES_DIR } from "./allkin-places.js";

// Where the profiles at rest and the automatic backups of the profile in use
// are: named in allkin-places.ts, the list every guard reads.
export { PROFILES_DIR, AUTO_BACKUP_DIR };

const SWITCH_PATH = join(PROFILES_DIR, "switch.json");
const PROFILE_FILE = "profile.json";

/** The folders exchanged whole: where each is while its profile is in use,
 *  and its name in the folder of a profile at rest. */
const PLACES = [
  { name: "data", active: ALLKIN_DIR },
  { name: "private", active: PRIVATE_DIR },
  { name: "backups", active: AUTO_BACKUP_DIR },
] as const;

export type ProfileErrorCode = "name" | "not-found" | "active" | "busy" | "pending" | "conflict" | "cross-device";

export class ProfileError extends Error {
  /** `field`: the field of the page at fault, the message shown under it. */
  constructor(
    public code: ProfileErrorCode,
    message: string,
    public field?: string,
  ) {
    super(message);
  }
}

export interface ProfileInfo {
  /** Its folder: the name in small letters without accents. */
  id: string;
  name: string;
  active: boolean;
  createdAt: string | null;
  /** When it was last left for another one; null for the one in use. */
  lastUsedAt: string | null;
  agents: number;
  /** The name of the user of its account (its own config.json). */
  user: string | null;
}

interface ProfileFile {
  name?: string;
  createdAt?: string;
  lastUsedAt?: string;
}

/* ---- Reading -------------------------------------------------------------- */

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch {
    return null;
  }
}

function writeJson(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

function restDir(id: string): string {
  return join(PROFILES_DIR, id);
}

/** The folders of the profiles at rest: one with a data folder, not a
 *  hidden name (a copy under way, what was moved aside). */
function restingIds(): string[] {
  if (!existsSync(PROFILES_DIR)) return [];
  return readdirSync(PROFILES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && existsSync(join(PROFILES_DIR, entry.name, "data")))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function describe(dataDir: string, id: string, active: boolean): ProfileInfo {
  const file = readJson<ProfileFile>(join(dataDir, PROFILE_FILE)) ?? {};
  const config = readJson<{ userName?: unknown }>(join(dataDir, "config.json"));
  let agents = 0;
  try {
    agents = readdirSync(join(dataDir, "agents"), { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() && existsSync(join(dataDir, "agents", entry.name, "agent.json")),
    ).length;
  } catch {
    // No agents folder yet.
  }
  return {
    id,
    name: typeof file.name === "string" && file.name ? file.name : id,
    active,
    createdAt: file.createdAt ?? null,
    lastUsedAt: active ? null : (file.lastUsedAt ?? null),
    agents,
    user: typeof config?.userName === "string" ? config.userName : null,
  };
}

/**
 * The profile in use. A machine set up before the profiles has no name for
 * it: it gets the default one, written once.
 */
export function activeProfile(): ProfileInfo {
  const path = join(ALLKIN_DIR, PROFILE_FILE);
  if (existsSync(ALLKIN_DIR) && !readJson<ProfileFile>(path)?.name) {
    const taken = new Set(restingIds());
    const base = t("server.profiles.defaultName");
    let name = base;
    for (let n = 2; taken.has(agentFolderName(name)); n++) name = `${base} ${n}`;
    const created = readJson<{ createdAt?: string }>(CONFIG_PATH)?.createdAt;
    try {
      writeJson(path, { name, createdAt: created ?? new Date().toISOString() } satisfies ProfileFile);
    } catch {
      // Read-only for now: named again at the next call.
    }
  }
  const info = describe(ALLKIN_DIR, "", true);
  return { ...info, id: agentFolderName(info.name) };
}

/** Every profile of this machine: the one in use first, then the others by name. */
export function listProfiles(): ProfileInfo[] {
  return [activeProfile(), ...restingIds().map((id) => describe(join(restDir(id), "data"), id, false))];
}

function resting(id: string): ProfileInfo {
  if (!restingIds().includes(id)) throw new ProfileError("not-found", t("server.profiles.notFound"));
  return describe(join(restDir(id), "data"), id, false);
}

/* ---- Names ---------------------------------------------------------------- */

/** A typed name, checked: the rule of an agent's name, and no other profile
 *  in the folder it gives (`selfId`: the one being renamed). */
function checkName(raw: unknown, selfId?: string): string {
  const name = typeof raw === "string" ? raw.normalize("NFC").replace(/\s+/gu, " ").trim() : "";
  if (!name) throw new ProfileError("name", t("server.profiles.nameRequired"), "name");
  if (!isAgentNameShape(name) || !agentFolderName(name)) {
    throw new ProfileError("name", t("server.profiles.nameShape", { max: AGENT_NAME_MAX }), "name");
  }
  const id = agentFolderName(name);
  if (id !== selfId && (id === activeProfile().id || existsSync(restDir(id)))) {
    throw new ProfileError("name", t("server.profiles.nameTaken", { name }), "name");
  }
  return name;
}

/* ---- One thing at a time -------------------------------------------------- */

export interface ProfileJob {
  kind: "copy" | "import";
  name: string;
  state: "running" | "done" | "error";
  error?: string;
}

let job: ProfileJob | null = null;

/** The copy or the import under way, or the last one's result. */
export function profileJob(): ProfileJob | null {
  return job;
}

interface SwitchRequest {
  from: string;
  to: string;
  requestedAt: string;
  /** The steps done, in the order of SWITCH_STEPS. */
  done: string[];
}

/** The switch waiting for the next start of the server, if any. */
export function pendingSwitch(): { from: string; to: string } | null {
  const request = readJson<SwitchRequest>(SWITCH_PATH);
  return request && typeof request.from === "string" && typeof request.to === "string" ? { from: request.from, to: request.to } : null;
}

function refuseWhileBusy(): void {
  if (job?.state === "running") throw new ProfileError("busy", t("server.profiles.busy"));
  if (pendingSwitch()) throw new ProfileError("pending", t("server.profiles.switchPending"));
}

/* ---- What lives outside the folders --------------------------------------- */

/** Where the engine keeps the transcripts of the server's conversations: the
 *  project of the folder the server runs in (its workers inherit it). */
function engineProjectDir(): string {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  return join(root, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
}

/** The conversations of a data folder: the engine's transcript of each one
 *  wears the session's own id (runtime/agent-session.ts). */
function sessionIds(dataDir: string): string[] {
  const ids: string[] = [];
  let agents: string[] = [];
  try {
    agents = readdirSync(join(dataDir, "agents"));
  } catch {
    return ids;
  }
  for (const agent of agents) {
    for (const folder of [join(dataDir, "agents", agent, "sessions"), join(dataDir, "agents", agent, "sessions", "history")]) {
      try {
        for (const file of readdirSync(folder)) if (file.endsWith(".jsonl")) ids.push(file.slice(0, -".jsonl".length));
      } catch {
        // No such folder for this agent.
      }
    }
  }
  return ids;
}

/** Moves a file or a folder, across disks when a rename cannot. What is at
 *  the destination is replaced. */
function move(from: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** The engine's transcripts of these conversations, moved (or copied) to a
 *  profile's folder: a transcript is a file and, for some, a folder beside it. */
function takeTranscripts(ids: readonly string[], into: string, copy = false): void {
  const project = engineProjectDir();
  if (!existsSync(project)) return;
  for (const id of ids) {
    for (const name of [`${id}.jsonl`, id]) {
      const source = join(project, name);
      if (!existsSync(source)) continue;
      mkdirSync(into, { recursive: true, mode: 0o700 });
      if (copy) cpSync(source, join(into, name), { recursive: true, preserveTimestamps: true });
      else move(source, join(into, name));
    }
  }
}

/** The transcripts a profile kept, given back to the engine. */
function giveTranscripts(from: string): void {
  if (!existsSync(from)) return;
  const project = engineProjectDir();
  mkdirSync(project, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(from)) move(join(from, name), join(project, name));
  rmSync(from, { recursive: true, force: true });
}

/* ---- Creating ------------------------------------------------------------- */

/** What a new profile takes from this machine's config.json: all of it but
 *  the state of the moment. The account, the AI accounts and the port are the
 *  same, so the new profile is usable at once. */
function configForNewProfile(): Record<string, unknown> {
  const config = readJson<Record<string, unknown>>(CONFIG_PATH) ?? {};
  for (const key of ["emergencyStop", "onboarding", "webInitialPassword", "webInitialPasswordAt"]) delete config[key];
  return config;
}

/** The folder a profile is built in before it takes its place: a profile half
 *  made is never listed. */
function buildDir(id: string): string {
  const dir = join(PROFILES_DIR, `.new-${id}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "data"), { recursive: true, mode: 0o700 });
  return dir;
}

/** A new profile starts with this machine's configuration and the devices
 *  signed in here: the account is the same, so the page that switches to it
 *  is not sent back to the sign-in window. */
function startFromThisMachine(dataDir: string): void {
  writeJson(join(dataDir, "config.json"), configForNewProfile());
  try {
    copyFileSync(join(ALLKIN_DIR, "sessions.json"), join(dataDir, "sessions.json"));
    chmodSync(join(dataDir, "sessions.json"), 0o600);
  } catch {
    // Nobody signed in yet, or unreadable: one signs in again.
  }
}

function settle(building: string, id: string, name: string): ProfileInfo {
  writeJson(join(building, "data", PROFILE_FILE), { name, createdAt: new Date().toISOString() } satisfies ProfileFile);
  renameSync(building, restDir(id));
  return describe(join(restDir(id), "data"), id, false);
}

/** A new profile with nothing in it but this machine's configuration. */
export function createEmptyProfile(rawName: unknown): ProfileInfo {
  refuseWhileBusy();
  const name = checkName(rawName);
  const id = agentFolderName(name);
  mkdirSync(PROFILES_DIR, { recursive: true, mode: 0o700 });
  const building = buildDir(id);
  startFromThisMachine(join(building, "data"));
  return settle(building, id, name);
}

/**
 * A new profile for an archive to fill (server/restore.ts, `into`): returns
 * the data folder to fill and what settles the profile once it is — or
 * removes it when the restore fails.
 */
export function beginImportedProfile(rawName: unknown): { dataDir: string; done: () => ProfileInfo; failed: (error: string) => void } {
  refuseWhileBusy();
  const name = checkName(rawName);
  const id = agentFolderName(name);
  mkdirSync(PROFILES_DIR, { recursive: true, mode: 0o700 });
  const building = buildDir(id);
  startFromThisMachine(join(building, "data"));
  job = { kind: "import", name, state: "running" };
  return {
    dataDir: join(building, "data"),
    done: () => {
      const info = settle(building, id, name);
      job = { kind: "import", name, state: "done" };
      return info;
    },
    failed: (error) => {
      rmSync(building, { recursive: true, force: true });
      job = { kind: "import", name, state: "error", error };
    },
  };
}

/**
 * A copy of a profile — the one in use (copied while it runs: what an agent
 * writes meanwhile may be missing) or one at rest —, under a new name. Its
 * automatic backups are not copied: they are the source's. Returns at once;
 * the copy is followed by profileJob(), `onDone` called when it is there.
 */
export function duplicateProfile(sourceId: string, rawName: unknown, onDone: (info: ProfileInfo, source: ProfileInfo) => void): void {
  refuseWhileBusy();
  const active = activeProfile();
  const source = sourceId === active.id ? active : resting(sourceId);
  const name = checkName(rawName);
  const id = agentFolderName(name);
  mkdirSync(PROFILES_DIR, { recursive: true, mode: 0o700 });
  const building = buildDir(id);
  job = { kind: "copy", name, state: "running" };

  void (async () => {
    try {
      const from = source.active ? { data: ALLKIN_DIR, private: PRIVATE_DIR } : { data: join(restDir(source.id), "data"), private: join(restDir(source.id), "private") };
      // The socket is the running server's; everything else is the profile.
      await cp(from.data, join(building, "data"), {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        filter: (path) => path !== join(from.data, "allkin.sock"),
      });
      if (existsSync(from.private)) {
        await cp(from.private, join(building, "private"), { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
      }
      if (source.active) {
        const block = hasCrontab() ? readManagedBlock() : [];
        if (block.length > 0) writeFileSync(join(building, "crontab"), block.join("\n") + "\n", { mode: 0o600 });
        takeTranscripts(sessionIds(ALLKIN_DIR), join(building, "transcripts"), true);
      } else {
        for (const name of ["crontab", "transcripts"]) {
          const kept = join(restDir(source.id), name);
          if (existsSync(kept)) await cp(kept, join(building, name), { recursive: true, preserveTimestamps: true });
        }
      }
      const info = settle(building, id, name);
      job = { kind: "copy", name, state: "done" };
      onDone(info, source);
    } catch (error) {
      rmSync(building, { recursive: true, force: true });
      job = { kind: "copy", name, state: "error", error: error instanceof Error ? error.message : String(error) };
    }
  })();
}

/* ---- Renaming, deleting --------------------------------------------------- */

/** Renames a profile. The one in use only changes its name; one at rest
 *  moves to the folder of its new name. */
export function renameProfile(id: string, rawName: unknown): { profile: ProfileInfo; previous: string } {
  refuseWhileBusy();
  const active = activeProfile();
  if (id === active.id) {
    const name = checkName(rawName, id);
    const path = join(ALLKIN_DIR, PROFILE_FILE);
    writeJson(path, { ...(readJson<ProfileFile>(path) ?? {}), name });
    return { profile: activeProfile(), previous: active.name };
  }
  const profile = resting(id);
  const name = checkName(rawName, id);
  const nextId = agentFolderName(name);
  if (nextId !== id) renameSync(restDir(id), restDir(nextId));
  const path = join(restDir(nextId), "data", PROFILE_FILE);
  writeJson(path, { ...(readJson<ProfileFile>(path) ?? {}), name });
  return { profile: describe(join(restDir(nextId), "data"), nextId, false), previous: profile.name };
}

/** Deletes a profile at rest, with everything it holds: its data, its
 *  private folder, its automatic backups. Never the one in use. */
export function deleteProfile(id: string): ProfileInfo {
  refuseWhileBusy();
  if (id === activeProfile().id) throw new ProfileError("active", t("server.profiles.deleteActive"));
  const profile = resting(id);
  rmSync(restDir(id), { recursive: true, force: true });
  return profile;
}

/* ---- Switching ------------------------------------------------------------ */

function device(path: string): number | null {
  try {
    return statSync(path).dev;
  } catch {
    return null;
  }
}

/**
 * Records the wish to switch to a profile at rest: the exchange is done at
 * the next start of the server, which the caller brings about. Refused when a
 * folder to exchange is on another disk than the profiles' (a rename would
 * not move it whole) or when something already sits where the profile in use
 * would rest.
 */
export function requestSwitch(id: string): { from: ProfileInfo; to: ProfileInfo } {
  refuseWhileBusy();
  const from = activeProfile();
  if (id === from.id) throw new ProfileError("active", t("server.profiles.alreadyActive"));
  const to = resting(id);
  mkdirSync(PROFILES_DIR, { recursive: true, mode: 0o700 });
  const here = device(PROFILES_DIR);
  for (const place of PLACES) {
    if (existsSync(join(restDir(from.id), place.name))) {
      throw new ProfileError("conflict", t("server.profiles.conflict", { folder: join(restDir(from.id), place.name) }));
    }
    const own = device(place.active);
    if (own !== null && (own !== here || device(dirname(place.active)) !== here)) {
      throw new ProfileError("cross-device", t("server.profiles.crossDevice", { folder: place.active }));
    }
  }
  writeJson(SWITCH_PATH, { from: from.id, to: to.id, requestedAt: new Date().toISOString(), done: [] } satisfies SwitchRequest);
  return { from, to };
}

/** Withdraws a switch that has not started (the caller could not restart). */
export function cancelSwitch(): void {
  const request = readJson<SwitchRequest>(SWITCH_PATH);
  if (request && request.done.length === 0) rmSync(SWITCH_PATH, { force: true });
}

export interface AppliedSwitch {
  from: string;
  to: string;
  /** False when nothing was exchanged: the server starts on the profile it left. */
  switched: boolean;
  /** The steps that failed, each with why: retried at the next start. */
  problems: Array<{ step: string; error: string }>;
}

let applied: AppliedSwitch | null = null;

/** What the start of this server did about a switch, read once: for the
 *  line of the journal, written when the journal is ready. */
export function takeAppliedSwitch(): AppliedSwitch | null {
  const result = applied;
  applied = null;
  return result;
}

/**
 * Does the exchange a server asked for before it restarted. Called by the
 * `serve` command before anything reads the data folder; no agent, no
 * service of an integration runs then.
 *
 * The first steps — saving the crontab's block, moving the data folder out
 * and the other one in — are all or nothing: if one fails, what was done is
 * undone and the server starts on the profile it left. The steps after them
 * cannot leave the machine without a data folder; one that fails is said and
 * tried again at the next start.
 */
export function applyPendingSwitch(): AppliedSwitch | null {
  const request = readJson<SwitchRequest>(SWITCH_PATH);
  if (!request || typeof request.from !== "string" || typeof request.to !== "string") return null;
  const done = new Set(Array.isArray(request.done) ? request.done : []);
  const from = restDir(request.from);
  const to = restDir(request.to);
  const problems: AppliedSwitch["problems"] = [];
  const record = (step: string): void => {
    done.add(step);
    writeJson(SWITCH_PATH, { ...request, done: [...done] });
  };
  const result = (switched: boolean): AppliedSwitch => (applied = { from: request.from, to: request.to, switched, problems });

  const cron = hasCrontab();
  const crontabFile = (dir: string) => join(dir, "crontab");
  const readBlockFile = (dir: string): string[] => {
    try {
      return readFileSync(crontabFile(dir), "utf-8").split("\n").filter((line) => line.trim() !== "");
    } catch {
      return [];
    }
  };

  /* ---- All or nothing: the crontab's block out, the data folders exchanged. */
  if (!done.has("in:data")) {
    if (!existsSync(join(to, "data")) && !done.has("out:data")) {
      // The profile asked for is gone: nothing to switch to.
      rmSync(SWITCH_PATH, { force: true });
      problems.push({ step: "in:data", error: "the profile to switch to is not there any more" });
      return result(false);
    }
    try {
      if (!done.has("out:crontab")) {
        mkdirSync(from, { recursive: true, mode: 0o700 });
        if (cron) {
          const block = readManagedBlock();
          if (block.length > 0) writeFileSync(crontabFile(from), block.join("\n") + "\n", { mode: 0o600 });
          // Out of the crontab at once: its lines must not wake agents of
          // the same name in the profile that comes.
          writeManagedBlock([]);
        }
        record("out:crontab");
      }
      if (!done.has("out:data")) {
        // Already there: the start before this one stopped right after the rename.
        if (!existsSync(join(from, "data"))) {
          const stamp = join(ALLKIN_DIR, PROFILE_FILE);
          try {
            writeJson(stamp, { ...(readJson<ProfileFile>(stamp) ?? {}), lastUsedAt: new Date().toISOString() });
          } catch {
            // The date of its last use is not worth a failed switch.
          }
          try {
            takeTranscripts(sessionIds(ALLKIN_DIR), join(from, "transcripts"));
          } catch (error) {
            problems.push({ step: "out:transcripts", error: error instanceof Error ? error.message : String(error) });
          }
          // The same account on both sides (the same password): the devices
          // signed in here stay signed in there, the page that asked first.
          try {
            const hash = (dir: string) => readJson<{ webPasswordHash?: unknown }>(join(dir, "config.json"))?.webPasswordHash;
            if (typeof hash(ALLKIN_DIR) === "string" && hash(ALLKIN_DIR) === hash(join(to, "data"))) {
              copyFileSync(join(ALLKIN_DIR, "sessions.json"), join(to, "data", "sessions.json"));
              chmodSync(join(to, "data", "sessions.json"), 0o600);
            }
          } catch {
            // One signs in again.
          }
          renameSync(ALLKIN_DIR, join(from, "data"));
        }
        record("out:data");
      }
      // Something made a data folder meanwhile (a command of the crontab's
      // minute): it is not the profile's, and is moved aside, never deleted.
      if (existsSync(ALLKIN_DIR)) renameSync(ALLKIN_DIR, join(PROFILES_DIR, `.stray-${Date.now()}`));
      renameSync(join(to, "data"), ALLKIN_DIR);
      record("in:data");
    } catch (error) {
      problems.push({ step: "data", error: error instanceof Error ? error.message : String(error) });
      // Back to the profile that was in use, as it was.
      try {
        if (!existsSync(ALLKIN_DIR) && existsSync(join(from, "data"))) renameSync(join(from, "data"), ALLKIN_DIR);
        giveTranscripts(join(from, "transcripts"));
        if (cron && done.has("out:crontab")) writeManagedBlock(readBlockFile(from));
        rmSync(crontabFile(from), { force: true });
      } catch (undo) {
        problems.push({ step: "undo", error: undo instanceof Error ? undo.message : String(undo) });
      }
      rmSync(SWITCH_PATH, { force: true });
      return result(false);
    }
  }

  /* ---- The rest: each step on its own, tried again at the next start. */
  const attempt = (step: string, run: () => void): void => {
    if (done.has(step)) return;
    try {
      run();
      record(step);
    } catch (error) {
      problems.push({ step, error: error instanceof Error ? error.message : String(error) });
    }
  };
  for (const place of PLACES.filter((one) => one.name !== "data")) {
    attempt(`out:${place.name}`, () => {
      if (!existsSync(join(from, place.name)) && existsSync(place.active)) renameSync(place.active, join(from, place.name));
    });
    // Never in while the other profile's is still there.
    if (!done.has(`out:${place.name}`)) continue;
    attempt(`in:${place.name}`, () => {
      if (!existsSync(join(to, place.name))) return;
      if (existsSync(place.active)) renameSync(place.active, join(PROFILES_DIR, `.stray-${place.name}-${Date.now()}`));
      renameSync(join(to, place.name), place.active);
    });
  }
  attempt("in:crontab", () => {
    if (cron) writeManagedBlock(readBlockFile(to));
    rmSync(crontabFile(to), { force: true });
  });
  attempt("in:transcripts", () => giveTranscripts(join(to, "transcripts")));

  if (problems.every((problem) => problem.step === "out:transcripts")) {
    rmSync(SWITCH_PATH, { force: true });
    try {
      rmdirSync(to); // only when nothing is left in it
    } catch {
      // Something of the profile is still there: kept.
    }
  }
  return result(true);
}
