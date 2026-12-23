/**
 * Catalogue of plugins — Allkin's own repository and the sources the user
 * adds (see repos.ts), read as one catalogue.
 *
 * Même contrat que le dépôt de modèles (voir agent-models-repo.ts) : le
 * catalogue peuple une liste, et rien n'arrive sur le disque tant que
 * l'utilisateur n'a pas choisi « Installer ». Installer ne lance rien non plus :
 * un plugin installé n'a aucun droit accordé et aucune autorisation de service
 * — c'est sa page, ensuite, qui les donne.
 *
 * FORMAT DU DÉPÔT
 * ---------------
 *   catalogue.json            généré par scripts/catalogue.mjs dans le dépôt
 *   plugins/<id>/plugin.json  …et tous les fichiers du plugin
 *
 * Le dépôt est servi en fichiers bruts (raw.githubusercontent.com), qui ne
 * savent pas lister un dossier : c'est donc le catalogue qui énumère les
 * fichiers de chaque plugin, avec leur taille et leur empreinte SHA-256.
 * Allkin télécharge chaque fichier, vérifie les deux, et refuse le plugin
 * entier au moindre écart — un plugin à moitié téléchargé est un plugin qui
 * démarre de travers.
 *
 * Le réseau n'est pas un préalable à l'usage : un catalogue injoignable
 * retombe sur le dernier cache, et les plugins déjà installés tournent sans lui.
 */
import { createHash, randomBytes } from "node:crypto";
import AdmZip from "adm-zip";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CACHE_DIR, PLUGINS_DIR, readConfig } from "./config.js";
import { listFolderFiles, MAX_FILE_BYTES, parseCatalogueFiles, type CatalogueFile } from "./catalogue-files.js";
import { parseAvatarLibrary, type AvatarLibraryEntry } from "./avatars-store.js";
import { parseSkillCatalogueEntry, type SkillCatalogueEntry } from "./skills-store.js";
import { t, currentLanguage } from "./i18n.js";
import {
  ensurePluginsDirs,
  isNativePlugin,
  isValidPluginId,
  loadPlugin,
  parseManifestLocales,
  parsePluginManifest,
  pluginDataDir,
  pluginDir,
  PluginError,
  savePluginSettings,
  type PluginManifestLocale,
  type PluginPermission,
} from "./plugins-store.js";
import { parseValidation, PENDING, VALIDATION_FILE, type Validation } from "./validation-status.js";
import { allRepos, listExtraRepos, repoIsSigned, repoValidates, type RepoSource } from "./repos.js";
import { CATALOGUE_SIGNATURE_SUFFIX, isCatalogueSignatureValid } from "./catalogue-signature.js";

const ICON_CACHE_DIR = join(CACHE_DIR, "plugin-icons");

const CACHE_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
const CATALOGUE_MAX_BYTES = 4 * 1024 * 1024;
const README_MAX_BYTES = 512 * 1024;
const ICON_MAX_BYTES = 256 * 1024;

const ICON_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
};

export type { CatalogueFile };

export interface PluginCatalogueEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  /** When the entry last changed in its repository (ISO), when the catalogue says. */
  updatedAt?: string;
  homepage?: string;
  permissions: PluginPermission[];
  hasService: boolean;
  hasWeb: boolean;
  hasUi: boolean;
  icon?: string;
  /** Ids of the plugins it requires (see PluginManifest.requires). */
  requires?: string[];
  files: CatalogueFile[];
  /** Translations of the texts above (see PluginManifestLocale). */
  locales?: Record<string, PluginManifestLocale>;
  /** Checked by the owner of Allkin, or still pending (see validation-status.ts). */
  validation: Validation;
  /** The source it comes from (see repos.ts): its id and its name. */
  repo: string;
  repoName: string;
  /** Root of the raw files of a remote source. */
  repoUrl?: string;
  /** The same root at the commit the catalogue was read at (see pinnedRoot):
   *  where its files are downloaded from, so that they are the ones it lists. */
  filesUrl?: string;
  /** Folder of the plugin, in a local source: read from disk, nothing to check. */
  dir?: string;
}

export type CatalogueSource = "reseau" | "cache" | "cache-repli";

/** What an entry of one of Allkin's repositories says of itself: published by
 *  the owner, validated by construction (no validation.json there). */
export const ALLKIN_VALIDATION: Validation = { status: "validated", by: "Allkin" };

export interface PluginCatalogue {
  plugins: PluginCatalogueEntry[];
  /** The skills the same catalogue lists (see skills-store.ts): read and
   *  verified with the plugins, one request and one signature for both. */
  skills: SkillCatalogueEntry[];
  /** The agents the same catalogue lists (2026-10-27), read the same way. */
  agents: AgentCatalogueEntry[];
  /** The libraries of avatars the same catalogue lists (2026-12-22). */
  avatars: AvatarLibraryEntry[];
  source: CatalogueSource;
  fetchedAt: string;
  /** Root of the raw files of the source — the first one, for a merged catalogue. */
  repoUrl: string;
  /** Root of the files at the commit read, when the source could be pinned. */
  filesUrl?: string;
}

/** Root of the raw files of the first of Allkin's repositories: the fallback
 *  of an entry that names no source of its own (a cache from before them). */
export function pluginsRepoUrl(): string {
  return allRepos()[0]!.url!;
}

export async function fetchBytes(url: string, maxBytes: number, fresh = false): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
      // A reinstall wants the files as the repository holds them now, not as
      // something on the way remembers them.
      ...(fresh ? { cache: "no-store" as const, headers: { "Cache-Control": "no-cache", Pragma: "no-cache" } } : {}),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new PluginError(timedOut ? t("stores.pluginsRepo.noAnswerTimeout") : t("stores.pluginsRepo.noAnswerNetwork"), 502);
  }
  if (!response.ok) {
    throw new PluginError(
      response.status === 404 ? t("stores.pluginsRepo.notFound") : t("stores.pluginsRepo.httpError", { status: response.status }),
      502,
    );
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new PluginError(t("stores.pluginsRepo.fileTooLarge"), 502);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) throw new PluginError(t("stores.pluginsRepo.fileTooLarge"), 502);
  return buffer;
}

const PIN_TIMEOUT_MS = 8_000;

/**
 * The root of a GitHub repository at its latest commit, instead of at its
 * branch. raw.githubusercontent.com keeps a file of a branch for five minutes
 * and nothing asked of it shortens that (neither a header nor a query): a
 * catalogue read right after a publication is the old one, or worse, the new
 * one with the old files. A commit never changes, so its address is never
 * stale — and the catalogue and its files come from the same state.
 *
 * The commit is asked to the repository itself, the way `git ls-remote` does
 * (the list of its references, not cached, outside the quota of the API).
 * Null for any other host, and whenever the answer is not understood: the
 * branch is read then, as before.
 */
async function pinnedRoot(repoUrl: string): Promise<string | null> {
  const match = /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/([\w./-]+)$/.exec(repoUrl);
  if (!match) return null;
  const [, owner, name, ref] = match;
  if (/^[0-9a-f]{40}$/.test(ref!)) return repoUrl;
  try {
    const response = await fetch(`https://github.com/${owner}/${name}.git/info/refs?service=git-upload-pack`, {
      signal: AbortSignal.timeout(PIN_TIMEOUT_MS),
      headers: { "User-Agent": "git/2.0 (allkin)" },
    });
    if (!response.ok) return null;
    const refs = await response.text();
    const line = refs.split("\n").find((l) => l.split("\0")[0]!.endsWith(` refs/heads/${ref}`));
    const sha = line && /([0-9a-f]{40}) refs\/heads\//.exec(line)?.[1];
    return sha ? `https://raw.githubusercontent.com/${owner}/${name}/${sha}` : null;
  } catch {
    return null;
  }
}

/** Une entrée de catalogue, validée. Lève sur la moindre incohérence. */
function parseCatalogueEntry(raw: unknown): Omit<PluginCatalogueEntry, "repo" | "repoName" | "repoUrl" | "dir"> {
  const e = raw as Record<string, unknown>;
  if (!e || typeof e !== "object") throw new Error("invalid entry");
  if (typeof e.id !== "string" || !isValidPluginId(e.id)) throw new Error("invalid id");
  if (typeof e.name !== "string" || !e.name.trim()) throw new Error("missing name");
  if (typeof e.version !== "string" || !e.version.trim()) throw new Error("missing version");
  const files = parseCatalogueFiles(e.files);
  const seen = new Set(files.map((f) => f.path));
  if (!seen.has("plugin.json") || !seen.has("README.md")) throw new Error("plugin.json and README.md are required");

  const permissions: PluginPermission[] = Array.isArray(e.permissions)
    ? (e.permissions as unknown[])
        .map((p) => (typeof p === "string" ? { id: p } : (p as Record<string, unknown>)))
        .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p.id === "string")
        .map((p) => ({ id: p.id as string, reason: typeof p.reason === "string" ? p.reason : undefined }))
    : [];
  const icon = typeof e.icon === "string" && seen.has(e.icon) && ICON_TYPES[extname(e.icon)] ? e.icon : undefined;

  return {
    id: e.id,
    name: e.name.trim(),
    version: e.version.trim(),
    description: typeof e.description === "string" ? e.description : "",
    author: typeof e.author === "string" ? e.author : undefined,
    homepage: typeof e.homepage === "string" && /^https?:\/\//.test(e.homepage) ? e.homepage : undefined,
    permissions,
    hasService: e.service === true,
    hasWeb: e.web === true,
    hasUi: e.ui === true,
    icon,
    requires: Array.isArray(e.requires) ? e.requires.filter((r): r is string => typeof r === "string" && isValidPluginId(r)) : [],
    updatedAt: isoDate(e.updatedAt),
    files,
    locales: parseManifestLocales(e.locales),
    validation: parseValidation(e.validation),
  };
}

const isoDate = (value: unknown): string | undefined => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : undefined);

/**
 * An agent of a repository (2026-10-27; the models of agents of
 * Allkin's own repository since 2026-11-03): the content of an export, unzipped in
 * agents/<id>/ of the repository — agent.json (the card), CLAUDE.md (the
 * role), READMEs, optionally memory, dependencies and a picture. Installed
 * through the identity card of an import (fetchCatalogueAgentArchive zips the
 * files again), never granted anything.
 */
export interface AgentCatalogueEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  job?: string;
  icon?: string;
  updatedAt?: string;
  files: CatalogueFile[];
  locales?: Record<string, { name?: string; description?: string }>;
  repo: string;
  repoName: string;
  repoUrl?: string;
  filesUrl?: string;
}

function parseAgentCatalogueEntry(raw: unknown): Omit<AgentCatalogueEntry, "repo" | "repoName" | "repoUrl"> {
  const e = raw as Record<string, unknown>;
  if (!e || typeof e !== "object") throw new Error("invalid entry");
  if (typeof e.id !== "string" || !isValidPluginId(e.id)) throw new Error("invalid id");
  if (typeof e.name !== "string" || !e.name.trim()) throw new Error("missing name");
  if (typeof e.version !== "string" || !e.version.trim()) throw new Error("missing version");
  const files = parseCatalogueFiles(e.files);
  const seen = new Set(files.map((f) => f.path));
  if (!seen.has("agent.json") || !seen.has("CLAUDE.md") || !seen.has("README.md")) throw new Error("agent.json, CLAUDE.md and README.md are required");
  const icon = typeof e.icon === "string" && seen.has(e.icon) && ICON_TYPES[extname(e.icon)] ? e.icon : undefined;
  const locales: AgentCatalogueEntry["locales"] = {};
  for (const [language, l] of Object.entries(e.locales && typeof e.locales === "object" ? (e.locales as Record<string, unknown>) : {})) {
    const own = l as Record<string, unknown>;
    if (!/^[a-z]{2}$/.test(language) || !own || typeof own !== "object") continue;
    locales[language] = {
      ...(typeof own.name === "string" ? { name: own.name } : {}),
      ...(typeof own.description === "string" ? { description: own.description } : {}),
    };
  }
  return {
    id: e.id,
    name: e.name.trim(),
    version: e.version.trim(),
    description: typeof e.description === "string" ? e.description : "",
    author: typeof e.author === "string" ? e.author : undefined,
    job: typeof e.job === "string" ? e.job : undefined,
    icon,
    updatedAt: isoDate(e.updatedAt),
    files,
    ...(Object.keys(locales).length ? { locales } : {}),
  };
}

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot).toLowerCase();
}

/** The cache of one remote source. */
export function cachePath(repoId: string): string {
  return join(CACHE_DIR, `allkin-plugins-${repoId}.json`);
}

function readCache(repo: RemoteRepo, source: CatalogueSource): { result: PluginCatalogue; ageMs: number } | undefined {
  try {
    const cached = JSON.parse(readFileSync(cachePath(repo.id), "utf-8")) as PluginCatalogue;
    if (!Array.isArray(cached.plugins) || cached.repoUrl !== repo.url) return undefined;
    // A copy kept from before catalogues were signed was never checked.
    if (repoIsSigned(repo.id) && (cached as { verified?: boolean }).verified !== true) return undefined;
    // Entries cached before the sources existed carry no repo: stamped here.
    const plugins = cached.plugins.map((p) => ({
      ...p,
      repo: repo.id,
      repoName: repo.name,
      repoUrl: repo.url,
      validation: repoValidates(repo.id) ? ALLKIN_VALIDATION : PENDING,
    }));
    const skills = (Array.isArray(cached.skills) ? cached.skills : []).map((k) => ({
      ...k,
      repo: repo.id,
      repoName: repo.name,
      repoUrl: repo.url,
      validation: repoValidates(repo.id) ? ALLKIN_VALIDATION : PENDING,
    }));
    const agents = (Array.isArray(cached.agents) ? cached.agents : []).map((a) => ({ ...a, repo: repo.id, repoName: repo.name, repoUrl: repo.url }));
    const avatars = (Array.isArray(cached.avatars) ? cached.avatars : []).map((l) => ({ ...l, repo: repo.id, repoUrl: repo.url }));
    return { result: { ...cached, plugins, skills, agents, avatars, source }, ageMs: Date.now() - Date.parse(cached.fetchedAt) };
  } catch {
    return undefined;
  }
}

type RemoteRepo = { id: string; name: string; url: string };

/** The files of a local plugin, as a catalogue would list them (see catalogue-files.ts). */
export const listPluginFiles = listFolderFiles;

/**
 * The plugins of a local source, read from disk on every call: a folder being
 * worked on changes at any time, and reading a few manifests costs nothing.
 * A plugin that does not parse is left out — its author sees why in the tool
 * that writes it (see plugin-lint.ts), not in the gallery.
 */
function scanLocalPlugins(repo: RepoSource): PluginCatalogueEntry[] {
  const root = join(repo.path!, "plugins");
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return [];
  }
  const out: PluginCatalogueEntry[] = [];
  for (const id of names) {
    const dir = join(root, id);
    try {
      if (!isValidPluginId(id) || !statSync(dir).isDirectory()) continue;
      const raw = JSON.parse(readFileSync(join(dir, "plugin.json"), "utf-8"));
      const manifest = parsePluginManifest(raw);
      const files = listPluginFiles(dir);
      if (!files.some((f) => f.path === "README.md")) continue;
      const icon = ["icon.svg", "icon.png", "icon.webp", "icon.jpg"].find((f) => files.some((x) => x.path === f));
      out.push({
        id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description ?? "",
        author: manifest.author,
        homepage: manifest.homepage,
        permissions: manifest.permissions,
        hasService: Boolean(manifest.service),
        hasWeb: Boolean(manifest.web),
        hasUi: Boolean(manifest.ui),
        icon,
        requires: manifest.requires ?? [],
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

/** `strict`: the catalogue must come from the network — no cached copy stands
 *  in for a repository that does not answer. */
async function fetchRemoteCatalogue(repo: RemoteRepo, refresh: boolean, strict = false): Promise<PluginCatalogue> {
  const fresh = readCache(repo, "cache");
  if (!refresh && fresh && fresh.ageMs < CACHE_TTL_MS) return fresh.result;
  const fallback = strict ? undefined : readCache(repo, "cache-repli");

  // Read at the latest commit when the source allows it: see pinnedRoot.
  const filesUrl = (await pinnedRoot(repo.url)) ?? undefined;
  let container: { schemaVersion?: unknown; plugins?: unknown; skills?: unknown; agents?: unknown; avatars?: unknown };
  try {
    const catalogueUrl = `${filesUrl ?? repo.url}/catalogue.json`;
    const bytes = await fetchBytes(catalogueUrl, CATALOGUE_MAX_BYTES, strict);
    // Before a single byte of it is believed: see catalogue-signature.ts.
    if (repoIsSigned(repo.id)) {
      const signature = await fetchBytes(catalogueUrl + CATALOGUE_SIGNATURE_SUFFIX, 1024, strict).catch(() => null);
      if (!signature || !isCatalogueSignatureValid(bytes, signature.toString("utf-8"))) {
        throw new PluginError(t("stores.pluginsRepo.catalogueSignature", { name: repo.name }), 502);
      }
    }
    container = JSON.parse(bytes.toString("utf-8"));
  } catch (error) {
    if (fallback) return fallback.result;
    throw error instanceof SyntaxError ? new PluginError(t("stores.pluginsRepo.catalogueNotJson"), 502) : error;
  }
  if (container.schemaVersion !== 1 || !Array.isArray(container.plugins)) {
    if (fallback) return fallback.result;
    throw new PluginError(t("stores.pluginsRepo.catalogueFormat"), 502);
  }

  const plugins: PluginCatalogueEntry[] = [];
  for (const raw of container.plugins) {
    try {
      const entry = parseCatalogueEntry(raw);
      if (!plugins.some((p) => p.id === entry.id)) {
        plugins.push({
          ...entry,
          validation: repoValidates(repo.id) ? ALLKIN_VALIDATION : PENDING,
          repo: repo.id,
          repoName: repo.name,
          repoUrl: repo.url,
          ...(filesUrl ? { filesUrl } : {}),
        });
      }
    } catch {
      // Entrée écartée : une entrée mal formée ne vide pas la liste des autres.
    }
  }

  // The skills of the same file, stamped the same way (see skills-store.ts).
  const skills: SkillCatalogueEntry[] = [];
  if (Array.isArray(container.skills)) {
    for (const raw of container.skills) {
      try {
        const entry = parseSkillCatalogueEntry(raw);
        if (!skills.some((k) => k.id === entry.id)) {
          skills.push({
            ...entry,
            validation: repoValidates(repo.id) ? ALLKIN_VALIDATION : PENDING,
            repo: repo.id,
            repoName: repo.name,
            repoUrl: repo.url,
            ...(filesUrl ? { filesUrl } : {}),
          });
        }
      } catch {
        // Left out, like a malformed plugin entry.
      }
    }
  }

  // The agents of the same file, stamped like the rest.
  const agents: AgentCatalogueEntry[] = [];
  if (Array.isArray(container.agents)) {
    for (const raw of container.agents) {
      try {
        const entry = parseAgentCatalogueEntry(raw);
        if (!agents.some((a) => a.id === entry.id)) agents.push({ ...entry, repo: repo.id, repoName: repo.name, repoUrl: repo.url, ...(filesUrl ? { filesUrl } : {}) });
      } catch {
        // Left out, like a malformed plugin entry.
      }
    }
  }

  // The libraries of avatars of the same file.
  const avatars: AvatarLibraryEntry[] = [];
  for (const raw of Array.isArray(container.avatars) ? container.avatars : []) {
    try {
      const library = parseAvatarLibrary(raw);
      if (!avatars.some((l) => l.id === library.id)) avatars.push({ ...library, repo: repo.id, repoUrl: repo.url, ...(filesUrl ? { filesUrl } : {}) });
    } catch {
      // Left out, like a malformed plugin entry.
    }
  }

  const result: PluginCatalogue & { verified?: boolean } = {
    plugins,
    skills,
    agents,
    avatars,
    source: "reseau",
    fetchedAt: new Date().toISOString(),
    repoUrl: repo.url,
    ...(filesUrl ? { filesUrl } : {}),
    ...(repoIsSigned(repo.id) ? { verified: true } : {}),
  };
  try {
    mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(cachePath(repo.id), JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
  } catch {
    // Pas de cache : un aller-retour réseau de plus la prochaine fois, rien d'autre.
  }
  return result;
}

/**
 * The catalogue of every source, merged: Allkin's own first, then the added
 * ones, in their order. A source that does not answer is skipped and named in
 * `failed` — it must not hide the others —, unless nothing at all could be
 * read: the first failure is then the error of the catalogue. An id already
 * seen in an earlier source is ignored in the later ones.
 */
/** Where the reading of one source stands, for the window that follows a refresh. */
export interface CatalogueReadStep {
  repo: string;
  name: string;
  state: "pending" | "reading" | "done" | "failed";
  /** Entries found, once read. */
  count?: number;
  error?: string;
}

export interface CatalogueReadOptions {
  refresh?: boolean;
  strict?: boolean;
  /** Called with every source, each time one of them changes state. */
  onProgress?: (steps: CatalogueReadStep[]) => void;
}

export async function fetchPluginCatalogue({ refresh = false, strict = false, onProgress }: CatalogueReadOptions = {}): Promise<PluginCatalogue & { failed: string[] }> {
  const repos = allRepos();
  const steps: CatalogueReadStep[] = repos.map((r) => ({ repo: r.id, name: r.name, state: "pending" }));
  const mark = (index: number, change: Partial<CatalogueReadStep>) => {
    steps[index] = { ...steps[index], ...change };
    onProgress?.(steps.map((s) => ({ ...s })));
  };
  const plugins: PluginCatalogueEntry[] = [];
  const skills: SkillCatalogueEntry[] = [];
  const agents: AgentCatalogueEntry[] = [];
  const avatars: AvatarLibraryEntry[] = [];
  const failed: string[] = [];
  let firstError: unknown;
  let read = 0;
  // The freshest reading wins the label: one source read over the network
  // makes the catalogue "reseau"; one served from a stale cache, "cache-repli".
  let source: CatalogueSource | undefined;
  let fetchedAt = "";
  // Every source is read at the same time — each remote one is several
  // requests, and one after the other they made the catalogue wait seconds —,
  // then merged in the order of the list: the first source to name an entry
  // keeps it, as when they were read in turn.
  const readings = await Promise.all(
    repos.map(async (repo, index) => {
      mark(index, { state: "reading" });
      try {
        // The skills of a local source are scanned by skills-repo.ts, which
        // reads this merged result and adds them: only the remote ones travel
        // here.
        const remote = repo.path ? undefined : await fetchRemoteCatalogue({ id: repo.id, name: repo.name, url: repo.url! }, refresh, strict);
        const found = remote ? remote.plugins : scanLocalPlugins(repo);
        const foundSkills: SkillCatalogueEntry[] = remote?.skills ?? [];
        const foundAgents: AgentCatalogueEntry[] = remote?.agents ?? [];
        mark(index, { state: "done", count: found.length + foundSkills.length + foundAgents.length });
        return { found, foundSkills, foundAgents, remote };
      } catch (error) {
        mark(index, { state: "failed", error: error instanceof Error ? error.message : String(error) });
        return { error };
      }
    }),
  );
  for (const [index, reading] of readings.entries()) {
    if ("error" in reading) {
      failed.push(repos[index]!.name);
      firstError ??= reading.error;
      continue;
    }
    const { found, foundSkills, foundAgents, remote } = reading;
    if (remote) {
      if (!source || remote.source === "reseau" || (source === "cache-repli" && remote.source === "cache")) source = remote.source;
      if (remote.fetchedAt > fetchedAt) fetchedAt = remote.fetchedAt;
    }
    read += 1;
    for (const entry of found) if (!plugins.some((p) => p.id === entry.id)) plugins.push(entry);
    for (const entry of foundSkills) if (!skills.some((k) => k.id === entry.id)) skills.push(entry);
    for (const entry of remote?.avatars ?? []) if (!avatars.some((l) => l.id === entry.id)) avatars.push(entry);
    for (const entry of foundAgents) if (!agents.some((a) => a.id === entry.id)) agents.push(entry);
  }
  if (read === 0 && firstError) throw firstError;
  return { plugins, skills, agents, avatars, source: source ?? "cache", fetchedAt: fetchedAt || new Date().toISOString(), repoUrl: repos[0]!.url ?? repos[0]!.path!, failed };
}

/**
 * The entry of a plugin. `repoId` names the source to take it from — what a
 * tool working in a local repository asks for, so that its own copy is the
 * one installed even when another source holds a plugin of the same name.
 */
async function catalogueEntry(id: string, repoId?: string, fresh = false): Promise<PluginCatalogueEntry> {
  if (!isValidPluginId(id)) throw new PluginError(t("stores.pluginsRepo.invalidId"));
  const local = repoId ? listExtraRepos().find((r) => r.id === repoId && r.path) : undefined;
  if (local) {
    const entry = scanLocalPlugins(local).find((p) => p.id === id);
    if (!entry) throw new PluginError(t("stores.pluginsRepo.notInCatalogue"), 404);
    return entry;
  }
  // `fresh`: the catalogues are read again from their repositories, whatever
  // the cache holds.
  const catalogue = await fetchPluginCatalogue({ refresh: fresh, strict: fresh });
  const entry = catalogue.plugins.find((p) => p.id === id && (!repoId || p.repo === repoId));
  if (!entry) {
    // Not found, and a repository did not answer: it may well be there.
    if (fresh && catalogue.failed.length) throw new PluginError(t("stores.pluginsRepo.noAnswerNetwork"), 502);
    throw new PluginError(t("stores.pluginsRepo.notInCatalogue"), 404);
  }
  return entry;
}

/**
 * The plugins `id` requires that are not installed here, and those they
 * require in turn — the deepest first, which is the order to install them in.
 * A required plugin is looked for in every source. One that no catalogue
 * holds refuses the whole installation: better nothing than a plugin that
 * cannot work.
 */
export async function missingDependencies(id: string, repoId?: string): Promise<PluginCatalogueEntry[]> {
  const missing: PluginCatalogueEntry[] = [];
  const seen = new Set([id]);
  const visit = async (entry: PluginCatalogueEntry): Promise<void> => {
    for (const required of entry.requires ?? []) {
      if (seen.has(required)) continue;
      seen.add(required);
      if (loadPlugin(required)) continue;
      let dependency: PluginCatalogueEntry;
      try {
        dependency = await catalogueEntry(required);
      } catch {
        throw new PluginError(t("stores.pluginsRepo.dependencyMissing", { id: required }), 424);
      }
      await visit(dependency);
      missing.push(dependency);
    }
  };
  await visit(await catalogueEntry(id, repoId));
  return missing;
}

function fileUrl(entry: PluginCatalogueEntry, path: string): string {
  return `${entry.filesUrl ?? entry.repoUrl ?? pluginsRepoUrl()}/plugins/${entry.id}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/* ---------------------------------------------------------------------------
   The agents of the repositories (the models of agents)
   ------------------------------------------------------------------------- */

const agentFileUrl = (entry: AgentCatalogueEntry, path: string): string =>
  `${entry.filesUrl ?? entry.repoUrl ?? pluginsRepoUrl()}/agents/${entry.id}/${path.split("/").map(encodeURIComponent).join("/")}`;

async function catalogueAgentEntry(id: string): Promise<AgentCatalogueEntry> {
  if (!isValidPluginId(id)) throw new PluginError(t("stores.pluginsRepo.invalidId"));
  const catalogue = await fetchPluginCatalogue();
  const entry = catalogue.agents.find((a) => a.id === id);
  if (!entry) throw new PluginError(t("stores.pluginsRepo.notInCatalogue"), 404);
  return entry;
}

/** A file of an agent of a repository, checked against the catalogue's digest. */
async function fetchAgentFile(entry: AgentCatalogueEntry, path: string, max = MAX_FILE_BYTES): Promise<Buffer> {
  const file = entry.files.find((f) => f.path === path);
  if (!file) throw new PluginError(t("stores.pluginsRepo.notInCatalogue"), 404);
  const data = await fetchBytes(agentFileUrl(entry, path), max);
  if (data.length !== file.size || createHash("sha256").update(data).digest("hex") !== file.sha256) {
    throw new PluginError(t("stores.pluginsRepo.fileMismatch", { file: path }), 502);
  }
  return data;
}

/**
 * The agent as an archive, as the Agent page exports one: every file of its
 * folder, downloaded and checked, zipped again. The import then goes on as
 * for an archive the user chose — the identity card, Verify, the agent
 * created without any right.
 */
export async function fetchCatalogueAgentArchive(id: string): Promise<{ buffer: Buffer; fileName: string; entry: AgentCatalogueEntry }> {
  const entry = await catalogueAgentEntry(id);
  const zip = new AdmZip();
  for (const file of entry.files) zip.addFile(file.path, await fetchAgentFile(entry, file.path));
  return { buffer: zip.toBuffer(), fileName: `allkin-agent-${id}.allkin`, entry };
}

export async function fetchCatalogueAgentIcon(id: string): Promise<{ type: string; data: Buffer } | undefined> {
  const entry = await catalogueAgentEntry(id);
  if (!entry.icon) return undefined;
  const file = entry.files.find((f) => f.path === entry.icon)!;
  const type = ICON_TYPES[extname(entry.icon)];
  const cachePath = join(ICON_CACHE_DIR, `agent-${id}-${file.sha256}${extname(entry.icon)}`);
  if (existsSync(cachePath)) return { type, data: readFileSync(cachePath) };
  const data = await fetchAgentFile(entry, entry.icon, ICON_MAX_BYTES);
  try {
    mkdirSync(ICON_CACHE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(cachePath, data, { mode: 0o600 });
  } catch {
    // Without the cache the icon is downloaded again: harmless.
  }
  return { type, data };
}

/** The README of an agent of a repository, in `language` when it has one, else the English base. */
export async function fetchCatalogueAgentReadme(id: string, language: string): Promise<{ markdown: string; base: boolean }> {
  const entry = await catalogueAgentEntry(id);
  const own = language ? `README-${language.toUpperCase()}.md` : "";
  const path = own && entry.files.some((f) => f.path === own) ? own : "README.md";
  return { markdown: (await fetchAgentFile(entry, path, README_MAX_BYTES)).toString("utf-8"), base: path === "README.md" };
}

/** Le README d'un plugin du catalogue, pour le lire avant d'installer. */
export async function fetchCatalogueReadme(id: string): Promise<string> {
  const entry = await catalogueEntry(id);
  // The README in the reader's language when the plugin ships one.
  const own = `README-${currentLanguage().toUpperCase()}.md`;
  const name = entry.files.some((f) => f.path === own) ? own : "README.md";
  if (entry.dir) return readFileSync(join(entry.dir, name), "utf-8");
  return (await fetchBytes(fileUrl(entry, name), README_MAX_BYTES)).toString("utf-8");
}

/** La vignette d'un plugin du catalogue, mise en cache par version. */
export async function fetchCatalogueIcon(id: string): Promise<{ type: string; data: Buffer } | undefined> {
  const entry = await catalogueEntry(id);
  if (!entry.icon) return undefined;
  const file = entry.files.find((f) => f.path === entry.icon)!;
  const type = ICON_TYPES[extname(entry.icon)];
  if (entry.dir) return { type, data: readFileSync(join(entry.dir, entry.icon)) };
  const cachePath = join(ICON_CACHE_DIR, `${id}-${file.sha256}${extname(entry.icon)}`);
  if (existsSync(cachePath)) return { type, data: readFileSync(cachePath) };
  const data = await fetchBytes(fileUrl(entry, entry.icon), ICON_MAX_BYTES);
  if (createHash("sha256").update(data).digest("hex") !== file.sha256) return undefined;
  try {
    mkdirSync(ICON_CACHE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(cachePath, data, { mode: 0o600 });
  } catch {
    // Sans cache, l'icône sera retéléchargée : sans gravité.
  }
  return { type, data };
}

/* ---------------------------------------------------------------------------
   Installation
   ------------------------------------------------------------------------- */

const busy = new Set<string>();

/** Où part une version remplacée ou désinstallée : rien ne s'efface. */
function trashFor(id: string, version: string | undefined): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return join(pluginDataDir(id), "trash", `${version ?? "inconnue"}-${stamp}`);
}

/**
 * Télécharge le plugin dans un dossier provisoire, vérifie tout, puis le met en
 * place — l'ancienne version, s'il y en a une, part dans la corbeille du plugin.
 * Les réglages et droits accordés (plugin-data/) ne sont pas touchés.
 *
 * L'appelant se charge d'arrêter le service avant et de le relancer après.
 */
/** Where an installation stands, for the window that follows it. */
export interface InstallStep {
  step: "catalogue" | "download" | "setup";
  /** Files downloaded and checked so far, out of `total`. */
  done: number;
  total: number;
  /** The file being downloaded. */
  file?: string;
}

export interface InstallOptions {
  /** A reinstall: see below. */
  fresh?: boolean;
  onProgress?: (step: InstallStep) => void;
  /** Aborted: the installation stops before the next file, nothing replaced. */
  signal?: AbortSignal;
}

export async function installPluginFromCatalogue(
  id: string,
  repoId?: string,
  { fresh = false, onProgress, signal }: InstallOptions = {},
): Promise<{ previousVersion?: string; version: string }> {
  // `fresh` is a reinstall: the catalogue is read again from its repository,
  // then every file is downloaded again — as for any installation, nothing
  // already on this machine is reused.
  onProgress?.({ step: "catalogue", done: 0, total: 0 });
  const entry = await catalogueEntry(id, repoId, fresh);
  const cancelled = () => {
    if (signal?.aborted) throw new PluginError(t("stores.pluginsRepo.installCancelled"), 409);
  };
  cancelled();
  // A local source: the folder is the plugin, copied as it is.
  if (entry.dir) {
    onProgress?.({ step: "setup", done: 0, total: 0 });
    return installPluginFromDirectory(id, entry.dir);
  }
  if (busy.has(id)) throw new PluginError(t("stores.pluginsRepo.installBusy"), 409);
  busy.add(id);
  ensurePluginsDirs();
  const staging = join(PLUGINS_DIR, `.installation-${id}-${randomBytes(4).toString("hex")}`);
  try {
    mkdirSync(staging, { mode: 0o700 });
    const total = entry.files.length;
    for (const [index, file] of entry.files.entries()) {
      cancelled();
      onProgress?.({ step: "download", done: index, total, file: file.path });
      const data = await fetchBytes(fileUrl(entry, file.path), MAX_FILE_BYTES, fresh);
      if (data.length !== file.size || createHash("sha256").update(data).digest("hex") !== file.sha256) {
        throw new PluginError(t("stores.pluginsRepo.fileMismatch", { file: file.path }), 502);
      }
      const target = join(staging, file.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, data, { mode: file.executable ? 0o700 : 0o600 });
      if (file.executable) chmodSync(target, 0o700);
    }

    cancelled();
    onProgress?.({ step: "setup", done: total, total });
    // Le manifeste téléchargé fait foi, pas le résumé du catalogue.
    const manifest = parsePluginManifest(JSON.parse(readFileSync(join(staging, "plugin.json"), "utf-8")));
    if (manifest.version !== entry.version) {
      throw new PluginError(t("stores.pluginsRepo.versionMismatch"), 502);
    }
    // The installed copy says where it stands: validated when it comes from
    // one of Allkin's repositories (which carry no validation file), pending
    // from any other source, whatever file that source holds (see repoValidates).
    if (repoValidates(entry.repo)) writeFileSync(join(staging, VALIDATION_FILE), JSON.stringify(ALLKIN_VALIDATION, null, 2) + "\n", { mode: 0o600 });
    else rmSync(join(staging, VALIDATION_FILE), { force: true });

    const dir = pluginDir(id);
    const previous = loadPlugin(id);
    if (previous) {
      const trash = trashFor(id, previous.manifest?.version);
      mkdirSync(dirname(trash), { recursive: true, mode: 0o700 });
      renameSync(dir, trash);
    }
    renameSync(staging, dir);
    return { previousVersion: previous?.manifest?.version, version: manifest.version };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (error instanceof SyntaxError) throw new PluginError(t("stores.pluginsRepo.manifestUnreadable"), 502);
    throw error;
  } finally {
    busy.delete(id);
  }
}

/**
 * Installs a plugin from a local folder (a repository kept on this machine). Même
 * mise en place que depuis le catalogue : copie provisoire, vérification du
 * manifeste, ancienne version dans la corbeille.
 */
export function installPluginFromDirectory(id: string, sourceDir: string): { previousVersion?: string; version: string } {
  if (!isValidPluginId(id)) throw new PluginError(t("stores.pluginsRepo.invalidId"));
  ensurePluginsDirs();
  const staging = join(PLUGINS_DIR, `.installation-${id}-${randomBytes(4).toString("hex")}`);
  try {
    cpSync(sourceDir, staging, { recursive: true });
    rmSync(join(staging, VALIDATION_FILE), { force: true }); // a local folder validates nothing
    const manifest = parsePluginManifest(JSON.parse(readFileSync(join(staging, "plugin.json"), "utf-8")));
    if (!existsSync(join(staging, "README.md"))) throw new PluginError(t("stores.pluginsRepo.readmeMissing"));
    const previous = loadPlugin(id);
    if (previous) {
      const trash = trashFor(id, previous.manifest?.version);
      mkdirSync(dirname(trash), { recursive: true, mode: 0o700 });
      renameSync(previous.dir, trash);
    }
    renameSync(staging, pluginDir(id));
    return { previousVersion: previous?.manifest?.version, version: manifest.version };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Désinstalle : le dossier du plugin part dans sa corbeille. Réglages et droits
 * restent, pour qu'une réinstallation reprenne là où on en était.
 */
export function uninstallPlugin(id: string): void {
  if (isNativePlugin(id)) throw new PluginError(t("stores.plugins.nativeUninstall"), 403);
  const plugin = loadPlugin(id);
  if (!plugin) throw new PluginError(t("stores.plugins.notFound"), 404);
  const trash = trashFor(id, plugin.manifest?.version);
  mkdirSync(dirname(trash), { recursive: true, mode: 0o700 });
  renameSync(plugin.dir, trash);
}

