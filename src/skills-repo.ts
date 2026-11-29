/**
 * Skills of the repositories — read from the same catalogue as the plugins
 * (see plugins-repo.ts: one request, one signature) and installed the same
 * way: every file downloaded, its size and digest checked, nothing in place
 * until all of it is there. A local repository (a folder of this machine) is
 * scanned live, and its skills are copied as they are.
 *
 * A skill is downloaded only when it is used (decided on 2026-11-03,
 * reversing 2026-10-14, when a refresh brought every skill of the catalogue):
 * the lists an agent is given skills from show what the repositories offer,
 * and giving one to an agent (`skillIds`, a right) installs it on the way
 * (ensureSkillsInstalled). A refresh only brings the installed ones up to the
 * version of the catalogue (syncSkillsFromCatalogue); nothing is taken away.
 *
 *   catalogue.json → "skills": [{ id, name, version, description, …, files }]
 *   skills/<id>/SKILL.md, skill.json, README*.md, …
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CACHE_DIR } from "./config.js";
import { listFolderFiles, MAX_FILE_BYTES } from "./catalogue-files.js";
import { logEvent } from "./journal.js";
import { currentLanguage, t } from "./i18n.js";
import { ALLKIN_VALIDATION, fetchBytes, fetchPluginCatalogue, pluginsRepoUrl, type CatalogueReadOptions, type PluginCatalogue } from "./plugins-repo.js";
import { compareVersions } from "./plugins-store.js";
import { listExtraRepos, repoValidates, type RepoSource } from "./repos.js";
import {
  ensureSkillsDirs,
  isValidSkillId,
  loadSkill,
  neutraliseSkillFolder,
  readSkillFolder,
  SKILL_MANIFEST_FILE,
  skillDir,
  SkillError,
  skillsTrashDir,
  type SkillCatalogueEntry,
} from "./skills-store.js";
import { PENDING, VALIDATION_FILE } from "./validation-status.js";

const README_MAX_BYTES = 512 * 1024;
const ICON_MAX_BYTES = 256 * 1024;
const ICON_CACHE_DIR = join(CACHE_DIR, "skill-icons");
const ICON_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
};

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot).toLowerCase();
}

/** The skills of a local source, read from disk on every call; one that does
 *  not read is left out (its author sees why in the workshop). */
function scanLocalSkills(repo: RepoSource): SkillCatalogueEntry[] {
  const root = join(repo.path!, "skills");
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return [];
  }
  const out: SkillCatalogueEntry[] = [];
  for (const id of names) {
    const dir = join(root, id);
    try {
      if (!isValidSkillId(id) || !statSync(dir).isDirectory()) continue;
      const { header, manifest } = readSkillFolder(dir, id);
      const files = listFolderFiles(dir);
      if (!files.some((f) => f.path === "README.md")) continue;
      out.push({
        id,
        name: header.name,
        version: manifest.version,
        description: header.description,
        author: manifest.author,
        homepage: manifest.homepage,
        icon: manifest.icon,
        category: manifest.category,
        drawing: manifest.drawing,
        files,
        locales: manifest.locales,
        // A local folder is never one of Allkin's (see repoValidates).
        validation: PENDING,
        repo: repo.id,
        repoName: repo.name,
        dir,
      });
    } catch {
      // Left out: see above.
    }
  }
  return out;
}

export interface SkillCatalogue {
  skills: SkillCatalogueEntry[];
  source: string;
  fetchedAt: string;
  failed: string[];
}

/**
 * Every skill of every source, from a plugin catalogue already read: its
 * remote ones, then those of the local sources, scanned here. First source
 * to list an id wins.
 */
export function skillsOfCatalogue(catalogue: PluginCatalogue): SkillCatalogueEntry[] {
  const skills = [...catalogue.skills];
  for (const repo of listExtraRepos()) {
    if (!repo.path) continue;
    for (const entry of scanLocalSkills(repo)) if (!skills.some((k) => k.id === entry.id)) skills.push(entry);
  }
  return skills;
}

/** Every skill of every source (see skillsOfCatalogue), the catalogue read as `options` say. */
export async function fetchSkillCatalogue(options: CatalogueReadOptions = {}): Promise<SkillCatalogue> {
  const catalogue = await fetchPluginCatalogue(options);
  return { skills: skillsOfCatalogue(catalogue), source: catalogue.source, fetchedAt: catalogue.fetchedAt, failed: catalogue.failed };
}

async function catalogueEntry(id: string, repoId?: string, fresh = false): Promise<SkillCatalogueEntry> {
  if (!isValidSkillId(id)) throw new SkillError(t("stores.skills.invalidId"));
  const local = repoId ? listExtraRepos().find((r) => r.id === repoId && r.path) : undefined;
  if (local) {
    const entry = scanLocalSkills(local).find((k) => k.id === id);
    if (!entry) throw new SkillError(t("stores.skills.notInCatalogue"), 404);
    return entry;
  }
  const catalogue = await fetchSkillCatalogue({ refresh: fresh, strict: fresh });
  const entry = catalogue.skills.find((k) => k.id === id && (!repoId || k.repo === repoId));
  if (!entry) {
    if (fresh && catalogue.failed.length) throw new SkillError(t("stores.pluginsRepo.noAnswerNetwork"), 502);
    throw new SkillError(t("stores.skills.notInCatalogue"), 404);
  }
  return entry;
}

function fileUrl(entry: SkillCatalogueEntry, path: string): string {
  return `${entry.filesUrl ?? entry.repoUrl ?? pluginsRepoUrl()}/skills/${entry.id}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The README of a skill of the catalogue, in the reader's language when it ships one. */
export async function fetchSkillCatalogueReadme(id: string): Promise<string> {
  const entry = await catalogueEntry(id);
  const own = `README-${currentLanguage().toUpperCase()}.md`;
  const name = entry.files.some((f) => f.path === own) ? own : "README.md";
  if (entry.dir) return readFileSync(join(entry.dir, name), "utf-8");
  return (await fetchBytes(fileUrl(entry, name), README_MAX_BYTES)).toString("utf-8");
}

/** The icon of a skill of the catalogue, cached by digest. */
export async function fetchSkillCatalogueIcon(id: string): Promise<{ type: string; data: Buffer } | undefined> {
  const entry = await catalogueEntry(id);
  if (!entry.icon) return undefined;
  const file = entry.files.find((f) => f.path === entry.icon)!;
  const type = ICON_TYPES[extname(entry.icon)]!;
  if (entry.dir) return { type, data: readFileSync(join(entry.dir, entry.icon)) };
  const cachePath = join(ICON_CACHE_DIR, `${id}-${file.sha256}${extname(entry.icon)}`);
  if (existsSync(cachePath)) return { type, data: readFileSync(cachePath) };
  const data = await fetchBytes(fileUrl(entry, entry.icon), ICON_MAX_BYTES);
  if (createHash("sha256").update(data).digest("hex") !== file.sha256) return undefined;
  try {
    mkdirSync(ICON_CACHE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(cachePath, data, { mode: 0o600 });
  } catch {
    // Without a cache the icon is fetched again: harmless.
  }
  return { type, data };
}

/* ---------------------------------------------------------------------------
   Installation
   ------------------------------------------------------------------------- */

const busy = new Set<string>();

function trashFor(id: string, version: string | undefined): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return join(skillsTrashDir(), id, `${version ?? "unknown"}-${stamp}`);
}

function stagingDir(id: string): string {
  return join(skillsTrashDir(), `.installation-${id}-${randomBytes(4).toString("hex")}`);
}

/** Moves the staged folder into place, the previous version into the bin. */
function putInPlace(id: string, staging: string): { previousVersion?: string; version: string } {
  // Before anything reads it — the engine above all: the header of SKILL.md
  // reduced to its name and its description (skills-store.ts).
  if (neutraliseSkillFolder(staging)) {
    console.warn(`[skills] ${id}: header of SKILL.md reduced to its name and description`);
    logEvent("skill.header.cleaned", { target: { kind: "skill", id }, data: { at: "install" } });
  }
  const { manifest } = readSkillFolder(staging, id);
  const previous = loadSkill(id);
  if (previous) {
    const trash = trashFor(id, previous.manifest.version);
    mkdirSync(dirname(trash), { recursive: true, mode: 0o700 });
    renameSync(previous.dir, trash);
  }
  renameSync(staging, skillDir(id));
  return { previousVersion: previous?.manifest.version, version: manifest.version };
}

/**
 * Downloads the skill of `entry` into a provisional folder, checks every
 * file, then puts it in place. `fresh` downloads every file again, cache or
 * not.
 */
async function installSkillEntry(entry: SkillCatalogueEntry, fresh = false): Promise<{ previousVersion?: string; version: string }> {
  const id = entry.id;
  if (entry.dir) return installSkillFromDirectory(id, entry.dir);
  if (busy.has(id)) throw new SkillError(t("stores.pluginsRepo.installBusy"), 409);
  busy.add(id);
  ensureSkillsDirs();
  const staging = stagingDir(id);
  try {
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    for (const file of entry.files) {
      const data = await fetchBytes(fileUrl(entry, file.path), MAX_FILE_BYTES, fresh);
      if (data.length !== file.size || createHash("sha256").update(data).digest("hex") !== file.sha256) {
        throw new SkillError(t("stores.pluginsRepo.fileMismatch", { file: file.path }), 502);
      }
      const target = join(staging, file.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, data, { mode: file.executable ? 0o700 : 0o600 });
      if (file.executable) chmodSync(target, 0o700);
    }
    // The downloaded manifest is the one that counts, not the catalogue's summary.
    const { manifest } = readSkillFolder(staging, id);
    if (manifest.version !== entry.version) throw new SkillError(t("stores.skills.versionMismatch"), 502);
    if (repoValidates(entry.repo)) writeFileSync(join(staging, VALIDATION_FILE), JSON.stringify(ALLKIN_VALIDATION, null, 2) + "\n", { mode: 0o600 });
    else rmSync(join(staging, VALIDATION_FILE), { force: true });
    return putInPlace(id, staging);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  } finally {
    busy.delete(id);
  }
}

/** Installs a skill from a folder of this machine, copied as it is. */
export function installSkillFromDirectory(id: string, sourceDir: string): { previousVersion?: string; version: string } {
  if (!isValidSkillId(id)) throw new SkillError(t("stores.skills.invalidId"));
  ensureSkillsDirs();
  const staging = stagingDir(id);
  try {
    mkdirSync(dirname(staging), { recursive: true, mode: 0o700 });
    // A link is never copied: its target would stay in the hands of whoever
    // owns the source folder, an agent's workshop among them.
    cpSync(sourceDir, staging, { recursive: true, filter: (source) => !lstatSync(source).isSymbolicLink() });
    rmSync(join(staging, VALIDATION_FILE), { force: true }); // a local folder validates nothing
    if (!existsSync(join(staging, "README.md"))) throw new SkillError(t("stores.pluginsRepo.readmeMissing"));
    if (!existsSync(join(staging, SKILL_MANIFEST_FILE))) throw new SkillError(t("stores.skills.fileMissing", { file: SKILL_MANIFEST_FILE }));
    return putInPlace(id, staging);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/** What a refresh did for the skills (see syncSkillsFromCatalogue). */
export interface SkillSync {
  state: "pending" | "running" | "done";
  /** Entries of the catalogue, and how many were looked at so far. */
  total: number;
  done: number;
  /** Ids brought here for the first time, and those replaced by a newer version. */
  downloaded: string[];
  updated: string[];
  failed: { id: string; error: string }[];
}

export function emptySkillSync(): SkillSync {
  return { state: "pending", total: 0, done: 0, downloaded: [], updated: [], failed: [] };
}

/**
 * The skills of `entries` that are installed here, brought to the version of
 * the catalogue: one older than it is replaced (a skill ahead of it is left).
 * A skill not installed is not downloaded: it comes when an agent is given it
 * (ensureSkillsInstalled). `onChange` follows the progress, with a copy of
 * the state each time; `onReplaced` is told of each skill a newer version
 * replaced, so that the agents that own it can be restarted. A failure stops
 * nothing: it is kept in `failed` and the next skill is tried.
 */
export async function syncSkillsFromCatalogue(entries: SkillCatalogueEntry[], onChange?: (sync: SkillSync) => void, onReplaced?: (id: string) => void): Promise<SkillSync> {
  const installed = entries.filter((entry) => loadSkill(entry.id) !== undefined);
  const sync: SkillSync = { ...emptySkillSync(), state: "running", total: installed.length };
  const report = () => onChange?.({ ...sync, downloaded: [...sync.downloaded], updated: [...sync.updated], failed: [...sync.failed] });
  report();
  for (const entry of installed) {
    const local = loadSkill(entry.id);
    if (!local || compareVersions(entry.version, local.manifest.version) > 0) {
      try {
        await installSkillEntry(entry);
        (local ? sync.updated : sync.downloaded).push(entry.id);
        console.log(`[skills] ${entry.id} ${entry.version} ${local ? `replaces ${local.manifest.version}` : "downloaded"} (${entry.repoName})`);
        if (local) onReplaced?.(entry.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[skills] ${entry.id} ${entry.version} not downloaded: ${message}`);
        sync.failed.push({ id: entry.id, error: message });
      }
    }
    sync.done += 1;
    report();
  }
  sync.state = "done";
  report();
  return sync;
}

/**
 * The skills of `ids` that are not here yet, downloaded from the catalogue —
 * what giving a competence to an agent does on the way (2026-11-03: a skill
 * is downloaded only when it is used). Those already here are left as they
 * are. Returns the ids now installed, and those that could not be, each with
 * why; nothing is saved by this function, the caller decides.
 */
export async function ensureSkillsInstalled(ids: readonly string[]): Promise<{ installed: string[]; failed: { id: string; error: string }[] }> {
  const installed: string[] = [];
  const failed: { id: string; error: string }[] = [];
  let catalogue: SkillCatalogue | undefined;
  for (const id of [...new Set(ids)]) {
    if (!isValidSkillId(id)) continue;
    if (loadSkill(id)) {
      installed.push(id);
      continue;
    }
    try {
      catalogue ??= await fetchSkillCatalogue();
      const entry = catalogue.skills.find((k) => k.id === id);
      if (!entry) throw new SkillError(t("stores.skills.notInCatalogue"), 404);
      await installSkillEntry(entry);
      console.log(`[skills] ${id} ${entry.version} downloaded for an agent (${entry.repoName})`);
      installed.push(id);
    } catch (error) {
      failed.push({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { installed, failed };
}
