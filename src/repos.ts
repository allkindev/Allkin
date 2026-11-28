/**
 * Repositories — where agents, integrations, competences and services come
 * from.
 *
 * Allkin reads **four repositories of its own**, on GitHub (decided on
 * 2026-11-03, in place of the Allkin Exchange of 2026-10-27, which was
 * reserved to subscribers and had a page of its own; both are gone):
 *
 *   allkindev/allkin-agents        agents/<id>/     models of agents
 *   allkindev/allkin-integrations  plugins/<id>/    integrations (plugins)
 *   allkindev/allkin-skills        skills/<id>/     competences (skills)
 *   allkindev/allkin-services      services/<id>/   declarative services
 *
 * They are built into Allkin: listed first, read by everyone, never removed
 * nor edited from the interface (Settings › System › Repositories shows them
 * locked). Their catalogues are signed by the owner (catalogue-signature.ts):
 * what comes from them is validated by construction.
 *
 * The user adds others from the same section, of two kinds:
 *
 *   · remote: the root of a repository served as raw files (an https address),
 *     with a `catalogue.json` listing what it holds;
 *   · local: a folder of this machine, read live — no catalogue to generate.
 *     This is what a plugin being written is installed from.
 *
 * Every repository has the same layout, whatever it holds — one, two or all
 * four folders —:
 *
 *   agents/<id>/agent.json     …and the files of an exported agent
 *   plugins/<id>/plugin.json   …and the files of the plugin
 *   skills/<id>/SKILL.md       …skill.json, README files
 *   services/<id>/service.json …and its README files (see services-repo.ts)
 *
 * A plugin can also bring a repository of its own: the workspace of its agent
 * (manifest field `repository`, see server/plugin-agents.ts). Such a source
 * carries the id of the plugin and leaves with it; the folder itself stays.
 *
 * The added ones live in config.json (`repos`). The order is the order of
 * precedence: Allkin's four, then the others as they were added — an id
 * already seen in an earlier source is ignored in the later ones.
 */
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { readConfig, writeConfig } from "./config.js";
import { t } from "./i18n.js";

export class RepoError extends Error {
  constructor(
    message: string,
    public status = 400,
    /** A stable name of the refusal, for the pages (never a text). */
    public readonly code?: string,
  ) {
    super(message);
  }
}

/** What a repository of Allkin's is for (the label of its row, nothing else:
 *  every repository is read for everything it holds). */
export type RepoKind = "agents" | "integrations" | "skills" | "services";

export interface RepoSource {
  /** Stable identifier, used in addresses and in the catalogue entries. */
  id: string;
  name: string;
  /** Remote: root of the raw files, without trailing slash. */
  url?: string;
  /** Local: absolute path of the folder. */
  path?: string;
  /** Brought by this plugin (its agent's workspace): removed with it. */
  plugin?: string;
  /** The workshop of this agent (agent-workshop.ts): there while the agent
   *  holds a workshop competence, removed with it or with the agent. */
  agent?: string;
  /** One of Allkin's four: not stored, not removable, not editable. */
  builtin?: true;
  kind?: RepoKind;
  /** The page of the repository (GitHub), for the row in the settings. */
  homepage?: string;
}

interface BuiltinRepoDefinition {
  id: string;
  kind: RepoKind;
  name: string;
  /** GitHub `owner/name`. */
  github: string;
}

const GITHUB_OWNER = "allkindev";

/** Allkin's four, in their order of precedence. */
const BUILTIN_REPOS: readonly BuiltinRepoDefinition[] = [
  { id: "allkin-agents", kind: "agents", name: "Allkin Agents", github: `${GITHUB_OWNER}/allkin-agents` },
  { id: "allkin-integrations", kind: "integrations", name: "Allkin Integrations", github: `${GITHUB_OWNER}/allkin-integrations` },
  { id: "allkin-skills", kind: "skills", name: "Allkin Skills", github: `${GITHUB_OWNER}/allkin-skills` },
  { id: "allkin-services", kind: "services", name: "Allkin Services", github: `${GITHUB_OWNER}/allkin-services` },
];

export const BUILTIN_REPO_IDS: readonly string[] = BUILTIN_REPOS.map((r) => r.id);

/** The ids of the sources of before — the Exchange (`allkin`, also the two
 *  repositories' before it) and the experimental repository —: still reserved,
 *  so that an added source never takes them. */
const LEGACY_REPO_IDS: readonly string[] = ["allkin", "experimental"];

const rawRoot = (github: string) => `https://raw.githubusercontent.com/${github}/main`;

/** The address a built-in repository is read at: its GitHub root, unless the
 *  configuration puts another in its place (`repoUrls`, a test bench). */
function builtinUrl(def: BuiltinRepoDefinition): string {
  const override = readConfig().repoUrls?.[def.id];
  return typeof override === "string" && override.trim() ? override.trim().replace(/\/+$/, "") : rawRoot(def.github);
}

/** Allkin's four repositories, as sources. */
export function builtinRepos(): (RepoSource & { url: string; builtin: true; kind: RepoKind })[] {
  return BUILTIN_REPOS.map((def) => ({
    id: def.id,
    name: def.name,
    url: builtinUrl(def),
    builtin: true,
    kind: def.kind,
    homepage: `https://github.com/${def.github}`,
  }));
}

export function isBuiltinRepoId(id: string): boolean {
  return BUILTIN_REPO_IDS.includes(id);
}

/**
 * May this source say "validated"? Only one of Allkin's four, at its built-in
 * address: everything there was published by the owner. Elsewhere the status
 * is a claim written by whoever holds the files — a third-party repository, a
 * local folder, a workspace an agent writes in: taken from them, anyone would
 * grant themselves the owner's approval. Everything else is pending, whatever
 * it says.
 */
export function repoValidates(repoId: string): boolean {
  const def = BUILTIN_REPOS.find((r) => r.id === repoId);
  return Boolean(def) && builtinUrl(def!) === rawRoot(def!.github);
}

/**
 * Is the catalogue of this source signed by the owner of Allkin (see
 * catalogue-signature.ts)? Allkin's four are, at their built-in address; an
 * address put in their place by the configuration is someone else's
 * repository, and so is anything the user added.
 */
export function repoIsSigned(repoId: string): boolean {
  return repoValidates(repoId);
}

/** Every source, in the order of precedence: Allkin's four, then the added ones. */
export function allRepos(): RepoSource[] {
  return [...builtinRepos(), ...listExtraRepos()];
}

const isReservedId = (id: string) => isBuiltinRepoId(id) || LEGACY_REPO_IDS.includes(id);

const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MAX_REPOS = 20;

export function isValidRepoId(id: unknown): id is string {
  return typeof id === "string" && ID_PATTERN.test(id);
}

function parseStored(raw: unknown): RepoSource | null {
  const r = raw as Record<string, unknown>;
  if (!r || typeof r !== "object" || !isValidRepoId(r.id) || isReservedId(r.id)) return null;
  const url = typeof r.url === "string" && /^https?:\/\//.test(r.url) ? r.url.replace(/\/+$/, "") : undefined;
  const path = typeof r.path === "string" && isAbsolute(r.path) ? r.path : undefined;
  if (!url === !path) return null;
  return {
    id: r.id,
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 60) : r.id,
    ...(url ? { url } : { path }),
    ...(typeof r.plugin === "string" ? { plugin: r.plugin } : {}),
    ...(typeof r.agent === "string" ? { agent: r.agent } : {}),
  };
}

/** The sources added by hand or by a plugin, in their order of precedence. */
export function listExtraRepos(): RepoSource[] {
  const stored = readConfig().repos;
  if (!Array.isArray(stored)) return [];
  const out: RepoSource[] = [];
  for (const raw of stored) {
    const repo = parseStored(raw);
    if (repo && !out.some((r) => r.id === repo.id)) out.push(repo);
  }
  return out;
}

export function getExtraRepo(id: string): RepoSource | undefined {
  return listExtraRepos().find((r) => r.id === id);
}

function save(repos: RepoSource[]): void {
  const config = readConfig();
  if (repos.length) config.repos = repos;
  else delete config.repos;
  writeConfig(config);
}

function slug(text: string): string {
  const base = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return ID_PATTERN.test(base) ? base : "repo";
}

/** `~/folder` as typed by a user. */
function expandHome(location: string): string {
  if (location === "~") return homedir();
  return location.startsWith("~/") ? resolve(homedir(), location.slice(2)) : location;
}

/**
 * Adds a source. `location` is an http(s) address or a folder of this machine;
 * the folder must exist — a typo would otherwise sit there as an empty source.
 * The page of a GitHub repository (`https://github.com/owner/name`) is
 * accepted as its root of raw files: that is what a user pastes.
 */
export function addRepo(input: { name?: string; location: string; plugin?: string; id?: string }): RepoSource {
  const location = input.location.trim();
  if (!location) throw new RepoError(t("stores.repos.locationRequired"));
  const repos = listExtraRepos();
  if (repos.length >= MAX_REPOS) throw new RepoError(t("stores.repos.tooMany", { max: MAX_REPOS }));

  let source: Pick<RepoSource, "url" | "path">;
  if (/^https?:\/\//i.test(location)) {
    // What is read there ends up running on this machine: over plain HTTP,
    // anyone on the way could answer in the repository's place. Only this
    // machine itself may be read without encryption.
    const { protocol, hostname } = new URL(location);
    if (protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
      throw new RepoError(t("stores.repos.httpsRequired"));
    }
    source = { url: githubRawRoot(location) ?? location.replace(/\/+$/, "") };
  } else {
    const path = resolve(expandHome(location));
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new RepoError(t("stores.repos.folderNotFound", { path }));
    source = { path };
  }
  // One of Allkin's four, at its GitHub address or at the one put in its place: already read.
  if (source.url && (builtinRepos().some((r) => r.url === source.url) || BUILTIN_REPOS.some((def) => rawRoot(def.github) === source.url))) {
    throw new RepoError(t("stores.repos.builtinAlready"), 409);
  }
  const same = repos.find((r) => (source.url ? r.url === source.url : r.path === source.path));
  if (same) throw new RepoError(t("stores.repos.alreadyAdded", { name: same.name }), 409);

  const name = (input.name ?? "").trim().slice(0, 60) || defaultName(source);
  let id = input.id && isValidRepoId(input.id) ? input.id : slug(name);
  if (isReservedId(id) || repos.some((r) => r.id === id)) {
    let n = 2;
    while (repos.some((r) => r.id === `${id}-${n}`)) n += 1;
    id = `${id}-${n}`;
  }
  const repo: RepoSource = { id, name, ...source, ...(input.plugin ? { plugin: input.plugin } : {}) };
  save([...repos, repo]);
  return repo;
}

/** `https://github.com/owner/name[/tree/branch]` → the root of its raw files; null for any other address. */
function githubRawRoot(location: string): string | null {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?:tree\/([\w./-]+?)\/?)?$/.exec(location);
  if (!match) return null;
  const [, owner, name, branch] = match;
  return `https://raw.githubusercontent.com/${owner}/${name}/${branch ?? "main"}`;
}

/** The name a source gets when none is given: `owner/name` on GitHub, the host elsewhere, the folder's name locally. */
function defaultName(source: Pick<RepoSource, "url" | "path">): string {
  if (source.path) return source.path.split("/").pop() ?? "repo";
  const github = /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\//.exec(source.url!);
  return github ? `${github[1]}/${github[2]}` : new URL(source.url!).hostname;
}

/** Removes a source from the list. Nothing is deleted on disk, and what was
 *  installed from it stays installed. One of Allkin's four is refused. */
export function removeRepo(id: string, options: { byPlugin?: boolean } = {}): void {
  if (isBuiltinRepoId(id)) throw new RepoError(t("stores.repos.builtinLocked"), 403);
  const repos = listExtraRepos();
  const repo = repos.find((r) => r.id === id);
  if (!repo) throw new RepoError(t("stores.repos.unknown"), 404);
  if (repo.plugin && !options.byPlugin) throw new RepoError(t("stores.repos.pluginOwned", { plugin: repo.plugin }), 409);
  if (repo.agent) throw new RepoError(t("stores.repos.agentOwned", { name: repo.name }), 409);
  save(repos.filter((r) => r.id !== id));
}

/**
 * The repository of a plugin (its agent's workspace): present, at this path,
 * under this name. Returns true when the list changed.
 */
export function ensurePluginRepo(pluginId: string, name: string, path: string): boolean {
  const repos = listExtraRepos();
  const existing = repos.find((r) => r.plugin === pluginId);
  if (existing && existing.path === path && existing.name === name) return false;
  const others = repos.filter((r) => r.plugin !== pluginId);
  const id = existing?.id ?? (others.some((r) => r.id === pluginId) || isReservedId(pluginId) ? `${pluginId}-plugin` : pluginId);
  save([...others, { id, name, path, plugin: pluginId }]);
  return true;
}

/** The repository of an uninstalled plugin leaves the list. True when it did. */
export function removePluginRepo(pluginId: string): boolean {
  const repos = listExtraRepos();
  if (!repos.some((r) => r.plugin === pluginId)) return false;
  save(repos.filter((r) => r.plugin !== pluginId));
  return true;
}

/**
 * The workshop of an agent (agent-workshop.ts): present, at this path, under
 * this name. Returns true when the list changed. Its id is never one a
 * plugin's repository or the user's own already took.
 */
export function ensureAgentRepo(agentId: string, name: string, path: string): boolean {
  const repos = listExtraRepos();
  const existing = repos.find((r) => r.agent === agentId);
  if (existing && existing.path === path && existing.name === name) return false;
  const others = repos.filter((r) => r.agent !== agentId);
  // A repository's id keeps to small letters, digits and "-": an agent's id
  // (its name, since 2026-11-21) may hold capitals, accents and "_".
  let id = existing?.id ?? `workshop-${slug(agentId) || "agent"}`.slice(0, 64).replace(/-+$/, "");
  if (!existing) {
    const base = id;
    for (let n = 2; isReservedId(id) || others.some((r) => r.id === id); n++) id = `${base.slice(0, 60)}-${n}`;
  }
  save([...others, { id, name: name.slice(0, 60), path, agent: agentId }]);
  return true;
}

/** The workshop of an agent leaves the list. True when it did. */
export function removeAgentRepo(agentId: string): boolean {
  const repos = listExtraRepos();
  if (!repos.some((r) => r.agent === agentId)) return false;
  save(repos.filter((r) => r.agent !== agentId));
  return true;
}
