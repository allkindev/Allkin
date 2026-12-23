/**
 * Updating Allkin, from the web interface and from `allkin update`.
 *
 * Two channels, told apart by how Allkin was installed — nothing to set:
 *
 *   - `git`     : the install directory is a clone (a `.git` inside). The
 *                 update follows the branch: fetch, fast-forward, dependencies,
 *                 build. What developers run.
 *   - `release` : the directory came out of a release archive (no `.git`).
 *                 The update takes the latest release published on GitHub: a
 *                 download, an extraction next to the install, dependencies and
 *                 build there, then the two directories are swapped. What the
 *                 install script sets up by default.
 *
 * Both end the same way: under systemd the process exits so the service comes
 * back on the new code; elsewhere the restart is left to the user.
 *
 * Done here rather than by a script: an HTTP request can answer neither a
 * confirmation nor a sudo prompt, and the browser wants the progress step by
 * step. (The install script never updates: run again, it only repairs.)
 *
 * Nothing is written to disk about a running update: its state does not
 * survive the restart that ends it, and has no reason to.
 */
import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { addNotification } from "../notifications-store.js";
import { logEvent } from "../journal.js";
import { t, tn } from "../i18n.js";
import { ALLKIN_DIR } from "../config.js";
import { preferences } from "../preferences.js";
import { DISTRIBUTION_LOCAL_CONFIG_PATH } from "../distribution.js";

/** Install directory: two levels above this file, in source (src/server/)
 *  as in compiled (dist/server/) form. Without the trailing slash: it is
 *  renamed as a whole in release mode. */
const REPO_DIR = resolve(fileURLToPath(new URL("../../", import.meta.url)));

/** Release mode: the new version is built here, then swapped in; the version
 *  it replaces is kept there until the next update — a manual way back. */
const STAGE_DIR = `${REPO_DIR}.new`;
const PREVIOUS_DIR = `${REPO_DIR}.previous`;
const ARCHIVE_PATH = `${REPO_DIR}.new.tar.gz`;

/** The agent engine: the SDK that carries its own copy of Claude Code. A new
 *  model can ask for a newer copy than the one package-lock.json pins, between
 *  two versions of Allkin — so the engine is checked and updated on its own. */
const ENGINE_PACKAGE = "@anthropic-ai/claude-agent-sdk";
const ENGINE_REGISTRY_URL = `https://registry.npmjs.org/${ENGINE_PACKAGE}/latest`;
const REGISTRY_TIMEOUT_MS = 15_000;

const GIT_TIMEOUT_MS = 60_000;
const NPM_TIMEOUT_MS = 10 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
/** Past this, the log only inflates the response. */
const MAX_LOG_LINES = 300;
/** A catch-up `git log` after six months away need not list everything. */
const MAX_COMMITS = 50;

export type UpdateChannel = "git" | "release";

export interface UpdateCommit {
  hash: string;
  date: string;
  subject: string;
}

export interface UpdateCheck {
  checkedAt: string;
  upToDate: boolean;
  version: string | null;
  commit: string | null;
  date: string | null;
  /** git channel: the commits missing locally, newest first. */
  commits: UpdateCommit[];
  compareUrl: string | null;
  /** release channel: the release notes (markdown) and the release page. */
  notes: string | null;
  releaseUrl: string | null;
  /** A newer agent engine on npm than the one installed; null when the engine
   *  is up to date or could not be checked. Independent of `upToDate`, which
   *  speaks of Allkin's own code. */
  engineVersion: string | null;
}

export type UpdateJobStatus = "idle" | "running" | "done" | "error";

export type UpdateStepStatus = "pending" | "running" | "done" | "error";

/** One step of the update, as the interface shows it. */
export interface UpdateStepState {
  key: string;
  label: string;
  status: UpdateStepStatus;
}

export interface UpdateJob {
  status: UpdateJobStatus;
  /** The steps in order, with their progress: the readable summary of the
   *  log, and what feeds the progress bar. */
  steps: UpdateStepState[];
  log: string[];
  error: string | null;
  /** True once built, when the service is about to restart by itself. */
  restarting: boolean;
  /** Started from the Updates window of the tab bar: it is followed there,
   *  the page stays free (no window over it). */
  background: boolean;
  /** How many agents at work the end of the installation waits for; 0 when it
   *  waits for nobody. */
  waitingFor: number;
  startedAt: string | null;
  finishedAt: string | null;
}

interface StepDef {
  key: string;
  readonly label: string;
}

// Getters: a label is read when the job starts, in the language in force then.
const STEP = {
  fetch: { key: "fetch", get label() { return t("server.update.step.fetch"); } },
  merge: { key: "merge", get label() { return t("server.update.step.merge"); } },
  download: { key: "download", get label() { return t("server.update.step.download"); } },
  unpack: { key: "unpack", get label() { return t("server.update.step.unpack"); } },
  deps: { key: "deps", get label() { return t("server.update.step.deps"); } },
  build: { key: "build", get label() { return t("server.update.step.build"); } },
  switch: { key: "switch", get label() { return t("server.update.step.switch"); } },
  engine: { key: "engine", get label() { return t("server.update.step.engine"); } },
  restart: { key: "restart", get label() { return t("server.update.step.restart"); } },
} satisfies Record<string, StepDef>;

const GIT_STEPS: StepDef[] = [STEP.fetch, STEP.merge, STEP.deps, STEP.engine, STEP.build];
const RELEASE_STEPS: StepDef[] = [STEP.download, STEP.unpack, STEP.deps, STEP.engine, STEP.build, STEP.switch];

export interface UpdateState {
  channel: UpdateChannel;
  /** False = an install that cannot update itself; the interface says why
   *  instead of showing an inert button. */
  updatable: boolean;
  reason: string | null;
  dir: string;
  /** git channel only. */
  branch: string | null;
  /** git channel: uncommitted local changes — a fast-forward would fail or
   *  lose them, so the update is refused upstream. */
  dirty: boolean;
  /** Under systemd: the service restarts by itself after the update. */
  service: boolean;
  version: string;
  commit: string | null;
  date: string | null;
  /** The agent engine installed (see ENGINE_PACKAGE); null when not found. */
  engine: string | null;
  /** release channel: the version kept aside by the last update, if any. */
  previousDir: string | null;
  check: UpdateCheck | null;
  job: UpdateJob;
}

let job: UpdateJob = {
  status: "idle",
  steps: [],
  log: [],
  error: null,
  restarting: false,
  background: false,
  waitingFor: 0,
  startedAt: null,
  finishedAt: null,
};

let lastCheck: UpdateCheck | null = null;

/** systemd sets INVOCATION_ID on every service it starts: the simplest sign
 *  that someone will start us again. */
function runsAsService(): boolean {
  return Boolean(process.env.INVOCATION_ID);
}

export function updateChannel(): UpdateChannel {
  return existsSync(join(REPO_DIR, ".git")) ? "git" : "release";
}

/**
 * Every command goes through here: never a shell (no user input ever enters
 * these command lines, and it stays that way), always a timeout, and a PATH
 * holding at least node's directory — under systemd, npm is not always
 * elsewhere.
 */
function run(cmd: string, args: string[], timeout = GIT_TIMEOUT_MS, cwd = REPO_DIR): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
          // The repository is public: should git still ask for credentials
          // (URL changed, repository made private), it must fail at once with
          // a message rather than wait for an input that will never come.
          GIT_TERMINAL_PROMPT: "0",
          // Playwright is a test tool only: no need to download whole
          // browsers on the way (same choice as the install script).
          PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || error.message).trim().split("\n").slice(-5).join("\n");
          reject(new Error(`${cmd} ${args.join(" ")} :\n${detail}`));
          return;
        }
        resolvePromise(String(stdout).trim());
      },
    );
  });
}

function readPackage(dir: string): { version?: string; repository?: { url?: string } | string } {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return {};
  }
}

/** Installed version, read from the install's package.json. Exported because
 *  the interface shows it at all times (sidebar) and cannot wait for the full
 *  update state, which asks git, for that. */
export function localVersion(): string {
  return readPackage(REPO_DIR).version ?? "?";
}

/* ---- Agent engine (npm) ---------------------------------------------------- */

/** The engine installed in `dir`'s node_modules, or null when absent. */
function engineVersion(dir: string): string | null {
  return readPackage(join(dir, "node_modules", ENGINE_PACKAGE)).version ?? null;
}

/** The latest engine published on npm; null when the registry does not
 *  answer — the engine is then simply not checked this time, and the check
 *  of Allkin itself stands. */
async function fetchLatestEngine(): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REGISTRY_TIMEOUT_MS);
  try {
    const response = await fetch(ENGINE_REGISTRY_URL, { headers: { Accept: "application/json" }, signal: controller.signal });
    if (!response.ok) return null;
    const version = (await response.json())?.version;
    return typeof version === "string" ? version : null;
  } catch (error) {
    console.error(`[update] engine check failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The engine to install, remembered between the check and the install. */
let pendingEngine: string | null = null;

function announceEngine(version: string): void {
  journalAvailable({ engine: version });
  addNotification({
    kind: "update_available",
    level: "info",
    title: t("server.update.engine.available.title"),
    body: t("server.update.engine.available.body", { version }),
    target: { view: "settings-system" },
    key: "update",
  });
}

/* ---- Releases (GitHub) ----------------------------------------------------- */

/** Where the releases live, from package.json's repository field. Overridable
 *  for tests, to point at a local server. */
function releasesApiUrl(): string | null {
  const override = process.env.ALLKIN_RELEASE_API;
  if (override) return override;
  const repository = readPackage(REPO_DIR).repository;
  const raw = typeof repository === "string" ? repository : repository?.url ?? "";
  const web = raw.trim().replace(/\.git$/, "").replace(/^git@github\.com:/, "https://github.com/").replace(/^git\+/, "");
  const match = web.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)$/);
  if (!match) return null;
  return `https://api.github.com/repos/${match[1]}/${match[2]}/releases/latest`;
}

interface Release {
  version: string;
  tag: string;
  notes: string;
  url: string | null;
  publishedAt: string | null;
  tarballUrl: string;
}

/** The latest release as GitHub describes it. */
async function fetchLatestRelease(): Promise<Release> {
  const url = releasesApiUrl();
  if (!url) throw new Error(t("server.update.release.noRepository"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GIT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "allkin-updater" },
      signal: controller.signal,
    });
  } catch (error) {
    throw new Error(t("server.update.release.unreachable", { address: url, detail: error instanceof Error ? error.message : String(error) }));
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 404) throw new Error(t("server.update.release.none"));
  if (!response.ok) throw new Error(t("server.update.release.apiFailed", { status: response.status, address: url }));
  const data = (await response.json()) as Record<string, unknown>;
  const tag = typeof data.tag_name === "string" ? data.tag_name : "";
  // The archive attached by the release script, the same one the install
  // script takes; GitHub's own source archive as a fallback.
  const assets = Array.isArray(data.assets) ? (data.assets as Array<Record<string, unknown>>) : [];
  const asset = assets.find((a) => a.name === "allkin.tar.gz");
  const tarballUrl =
    typeof asset?.browser_download_url === "string" ? asset.browser_download_url : typeof data.tarball_url === "string" ? data.tarball_url : "";
  if (!tag || !tarballUrl) throw new Error(t("server.update.release.malformed", { address: url }));
  /* The address of the archive comes from the answer: it is only followed
     when it is the release of this very repository, on GitHub — the code it
     holds is installed and run. (A test server named by ALLKIN_RELEASE_API
     serves its archive from wherever it likes.) */
  if (!process.env.ALLKIN_RELEASE_API) {
    const project = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\//)?.[1];
    const fromProject =
      project !== undefined &&
      (tarballUrl.startsWith(`https://github.com/${project}/releases/download/`) ||
        tarballUrl.startsWith(`https://api.github.com/repos/${project}/tarball/`));
    if (!fromProject) throw new Error(t("server.update.release.malformed", { address: url }));
  }
  return {
    version: tag.replace(/^v/, ""),
    tag,
    notes: typeof data.body === "string" ? data.body : "",
    url: typeof data.html_url === "string" ? data.html_url : null,
    publishedAt: typeof data.published_at === "string" ? data.published_at : null,
    tarballUrl,
  };
}

/** Like npm (semver): number by number, 0.10.0 comes after 0.9.3; a
 *  pre-release comes before its version, its labels compared one by one,
 *  numbers as numbers — 1.0.0-alpha.2 < 1.0.0-alpha.10 < 1.0.0-beta.1 < 1.0.0.
 *  Anything that is not a number ranks lowest, so a "?" install always sees a
 *  release as newer. */
function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const dash = v.indexOf("-");
    return dash < 0 ? { numbers: v, labels: "" } : { numbers: v.slice(0, dash), labels: v.slice(dash + 1) };
  };
  const va = split(a);
  const vb = split(b);
  const pa = va.numbers.split(".").map((part) => Number.parseInt(part, 10));
  const pb = vb.numbers.split(".").map((part) => Number.parseInt(part, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : -1;
    const y = Number.isFinite(pb[i]) ? pb[i] : -1;
    if (x !== y) return x - y;
  }
  // Same numbers: the version itself comes after its pre-releases.
  if (!va.labels || !vb.labels) return Number(!va.labels) - Number(!vb.labels);
  const la = va.labels.split(".");
  const lb = vb.labels.split(".");
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] === lb[i]) continue;
    if (la[i] === undefined) return -1;
    if (lb[i] === undefined) return 1;
    const na = /^\d+$/.test(la[i]);
    const nb = /^\d+$/.test(lb[i]);
    if (na && nb) return Number(la[i]) - Number(lb[i]);
    if (na !== nb) return na ? -1 : 1;
    return la[i] < lb[i] ? -1 : 1;
  }
  return 0;
}

/** Streams the archive to disk: it can weigh several megabytes, and a body
 *  read whole would sit in memory for nothing. */
async function download(url: string, target: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { "User-Agent": "allkin-updater" }, signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(t("server.update.release.downloadFailed", { status: response.status, address: url }));
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(target, { mode: 0o600 }));
  } finally {
    clearTimeout(timer);
  }
}

/* ---- State ----------------------------------------------------------------- */

/** "See the comparison on GitHub" link, when the remote is one. */
function compareUrl(remoteUrl: string, from: string, to: string): string | null {
  const web = remoteUrl.trim().replace(/\.git$/, "").replace(/^git@github\.com:/, "https://github.com/");
  if (!web.startsWith("https://github.com/")) return null;
  return `${web}/compare/${from}...${to}`;
}

export async function readUpdateState(): Promise<UpdateState> {
  const channel = updateChannel();
  const base: UpdateState = {
    channel,
    updatable: false,
    reason: null,
    dir: REPO_DIR,
    branch: null,
    dirty: false,
    service: runsAsService(),
    version: localVersion(),
    commit: null,
    date: null,
    engine: engineVersion(REPO_DIR),
    previousDir: null,
    check: lastCheck,
    job,
  };

  if (channel === "release") {
    if (!base.check) base.check = restoredCheck(base);
    base.updatable = releasesApiUrl() !== null;
    if (!base.updatable) base.reason = t("server.update.release.noRepository");
    if (existsSync(PREVIOUS_DIR)) base.previousDir = PREVIOUS_DIR;
    return base;
  }

  try {
    base.branch = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
    base.commit = await run("git", ["rev-parse", "--short", "HEAD"]);
    base.date = await run("git", ["log", "-1", "--format=%cI"]);
    base.dirty = (await run("git", ["status", "--porcelain"])) !== "";
    base.updatable = true;
    if (!base.check) base.check = restoredCheck(base);
    if (base.dirty) {
      base.reason = t("server.update.dirty");
    }
  } catch (error) {
    base.reason = error instanceof Error ? error.message : String(error);
  }
  return base;
}

/**
 * Turns a failed `git fetch` into an actionable sentence.
 *
 * When the origin repository moves — account renamed, project moved — every
 * install in place keeps the old address in its `origin`, which no longer
 * answers. Git then says "Repository not found", which reads like a GitHub
 * outage when it is an address to fix, in one command, on the machine. The
 * message therefore names the address actually configured.
 */
async function explainFetchFailure(error: unknown): Promise<string> {
  const raw = error instanceof Error ? error.message : String(error);

  /* git's wordings by transport and version: repository missing, access
     denied, or a prompt for credentials that cannot happen here
     (GIT_TERMINAL_PROMPT=0 cuts it short, see run()). */
  const missing = /repository not found|does not appear to be a git repository|could not read from remote|authentication failed|terminal prompts disabled/i.test(raw);
  if (!missing) return raw;

  let address = "?";
  try {
    address = await run("git", ["remote", "get-url", "origin"]);
  } catch {
    return t("server.update.noOrigin");
  }

  return t("server.update.originUnreachable", { address, detail: raw });
}

/** What the journal already said is available, in this run: a periodic
 *  check finds the same version again, the journal says it once. */
const journaledAvailable = new Set<string>();

function journalAvailable(data: Record<string, unknown>): void {
  const key = JSON.stringify(data);
  if (journaledAvailable.has(key)) return;
  journaledAvailable.add(key);
  logEvent("update.available", { actor: { kind: "system" }, data: { current: localVersion(), ...data } });
}

function announce(version: string | null, commits: number): void {
  journalAvailable({ version, commits });
  addNotification({
    kind: "update_available",
    level: "info",
    title: t("server.update.available.title"),
    body:
      commits === 0 && version
        ? t("server.update.available.release", { version })
        : version
          ? tn("server.update.available.bodyWithVersion", commits, { version })
          : tn("server.update.available.body", commits),
    target: { view: "settings-system" },
    key: "update",
  });
}

async function checkGit(state: UpdateState): Promise<UpdateState> {
  const branch = state.branch as string;
  try {
    await run("git", ["fetch", "--quiet", "origin", branch]);
  } catch (error) {
    throw new Error(await explainFetchFailure(error));
  }
  const local = await run("git", ["rev-parse", "HEAD"]);
  const remote = await run("git", ["rev-parse", `origin/${branch}`]);

  if (local === remote) {
    lastCheck = {
      checkedAt: new Date().toISOString(),
      upToDate: true,
      version: state.version,
      commit: state.commit,
      date: state.date,
      commits: [],
      compareUrl: null,
      notes: null,
      releaseUrl: null,
      engineVersion: null,
    };
    return { ...state, check: lastCheck };
  }

  // %x1f (unit separator) rather than a character a commit message could hold.
  const raw = await run("git", [
    "log",
    `--max-count=${MAX_COMMITS}`,
    "--pretty=format:%h%x1f%cI%x1f%s",
    `HEAD..origin/${branch}`,
  ]);
  const commits: UpdateCommit[] = raw
    ? raw.split("\n").map((line) => {
        const [hash, date, subject] = line.split("\x1f");
        return { hash, date, subject };
      })
    : [];

  let version: string | null = null;
  try {
    version = JSON.parse(await run("git", ["show", `origin/${branch}:package.json`])).version ?? null;
  } catch {
    version = null;
  }

  let url: string | null = null;
  try {
    url = compareUrl(await run("git", ["remote", "get-url", "origin"]), local.slice(0, 7), remote.slice(0, 7));
  } catch {
    url = null;
  }

  lastCheck = {
    checkedAt: new Date().toISOString(),
    upToDate: false,
    version,
    commit: remote.slice(0, 7),
    date: await run("git", ["log", "-1", "--format=%cI", `origin/${branch}`]),
    commits,
    compareUrl: url,
    notes: null,
    releaseUrl: null,
    engineVersion: null,
  };
  announce(version, commits.length);
  return { ...state, check: lastCheck };
}

/** The release to install, remembered between the check and the install:
 *  what the user read is what gets installed, not a release published in
 *  between. */
let pendingRelease: Release | null = null;

async function checkRelease(state: UpdateState): Promise<UpdateState> {
  const release = await fetchLatestRelease();
  const upToDate = compareVersions(release.version, state.version) <= 0;
  pendingRelease = upToDate ? null : release;
  lastCheck = {
    checkedAt: new Date().toISOString(),
    upToDate,
    version: release.version,
    commit: null,
    date: release.publishedAt,
    commits: [],
    compareUrl: null,
    notes: upToDate ? null : release.notes,
    releaseUrl: release.url,
    engineVersion: null,
  };
  if (!upToDate) announce(release.version, 0);
  return { ...state, check: lastCheck };
}

/**
 * Asks where the code comes from what has changed since the installed
 * version. The changelog is the commit messages missing locally (git), or
 * the notes of the latest release.
 */
export async function checkForUpdate(): Promise<UpdateState> {
  const state = await readUpdateState();
  if (!state.updatable) return state;
  const checked = state.channel === "git" ? await checkGit(state) : await checkRelease(state);
  // The engine, on its own: an install up to date on Allkin's side may still
  // run an engine too old for a new model.
  pendingEngine = null;
  const latest = await fetchLatestEngine();
  if (lastCheck && latest && state.engine && compareVersions(latest, state.engine) > 0) {
    pendingEngine = latest;
    lastCheck.engineVersion = latest;
    if (lastCheck.upToDate) announceEngine(latest);
  }
  storeCheck();
  return { ...checked, check: lastCheck };
}

/** The answer of the last check, kept across restarts: without it, the
 *  interface knew nothing after each restart until the next check — and the
 *  periodic one is off by default. */
function storeCheck(): void {
  try {
    writeFileSync(CHECK_STATE_PATH, JSON.stringify({ at: new Date().toISOString(), check: lastCheck }) + "\n", { mode: 0o600 });
  } catch {
    // Not kept: the next check will tell again.
  }
}

/** The stored answer, true again for the version now installed: an update
 *  made since the check makes it up to date. */
function restoredCheck(state: UpdateState): UpdateCheck | null {
  let stored: UpdateCheck | null = null;
  try {
    stored = JSON.parse(readFileSync(CHECK_STATE_PATH, "utf-8")).check ?? null;
  } catch {
    return null;
  }
  if (!stored || typeof stored.upToDate !== "boolean") return null;
  if (typeof stored.engineVersion !== "string") stored.engineVersion = null;
  // An engine installed since the check (by the update or by hand) is up to date.
  if (stored.engineVersion && state.engine && compareVersions(stored.engineVersion, state.engine) <= 0) {
    stored = { ...stored, engineVersion: null };
  } else if (stored.engineVersion) {
    pendingEngine = stored.engineVersion;
  }
  if (!stored.upToDate) {
    const reached =
      state.channel === "git"
        ? Boolean(stored.commit && state.commit && stored.commit === state.commit)
        : Boolean(stored.version && compareVersions(stored.version, state.version) <= 0);
    if (reached) return { ...stored, upToDate: true, commits: [], notes: null };
  }
  return stored;
}

/* ---- The job --------------------------------------------------------------- */

function log(line: string): void {
  for (const part of line.split("\n")) job.log.push(part);
  if (job.log.length > MAX_LOG_LINES) job.log.splice(0, job.log.length - MAX_LOG_LINES);
}

function markStep(key: string, status: UpdateStepStatus): UpdateStepState | undefined {
  const entry = job.steps.find((s) => s.key === key);
  if (entry) entry.status = status;
  return entry;
}

/** Runs one step; a failure leaves it marked as such — it is the one the
 *  interface shows in red, so the user knows where the update stopped. */
async function step(key: string, work: () => Promise<string | void>): Promise<void> {
  const entry = markStep(key, "running");
  try {
    const out = await work();
    if (out) log(out);
  } catch (error) {
    markStep(key, "error");
    throw error;
  }
  markStep(key, "done");
  log(`✔ ${entry?.label ?? key}`);
}

/** A command as a step: logged, and only its last lines kept — npm install
 *  spits hundreds, and only the end says how it went. */
function command(cmd: string, args: string[], timeout: number, cwd = REPO_DIR): () => Promise<string> {
  return async () => {
    log(`$ ${cmd} ${args.join(" ")}`);
    const out = await run(cmd, args, timeout, cwd);
    return out.split("\n").slice(-12).join("\n");
  };
}

/**
 * Installs the engine `version` in `dir`, next to what package-lock.json
 * pins — `--no-save`: package.json and the lock stay as the repository holds
 * them, so a git install stays clean. The next `npm install` would put the
 * pinned engine back, which is why every update of Allkin ends with this
 * step whenever a newer engine is known (see wantedEngine).
 */
function installEngine(version: string, dir = REPO_DIR): () => Promise<string> {
  return command("npm", ["install", "--no-save", "--no-audit", "--no-fund", `${ENGINE_PACKAGE}@${version}`], NPM_TIMEOUT_MS, dir);
}

/** After the dependencies of an update: the engine to install there, if the
 *  one the lock brought is older than the one known (checked on npm, or
 *  simply installed before the update). Null: nothing to do. */
function wantedEngine(dir: string, before: string | null): string | null {
  const candidates = [pendingEngine, before].filter((v): v is string => Boolean(v));
  if (candidates.length === 0) return null;
  const wanted = candidates.sort(compareVersions).at(-1) as string;
  const now = engineVersion(dir);
  return !now || compareVersions(wanted, now) > 0 ? wanted : null;
}

/* Asked from the Updates window, an installation lets the agents finish
   (2026-12-22): everything is made ready while they work, and what cuts them —
   the swap of the folders, the restart — waits until none is at work. The user
   may stop waiting (finishUpdateNow). */
const IDLE_POLL_MS = 2_000;
let agentsAtWork: (() => number) | null = null;
let waitNoMore = false;

async function waitForAgents(): Promise<void> {
  if (!agentsAtWork) return;
  while (!waitNoMore && (job.waitingFor = agentsAtWork()) > 0) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, IDLE_POLL_MS));
  }
  job.waitingFor = 0;
}

/** Ends the wait for the agents at work. False: nothing was waiting. */
export function finishUpdateNow(): boolean {
  if (job.status !== "running" || job.waitingFor === 0) return false;
  waitNoMore = true;
  return true;
}

async function runEngineUpdate(version: string): Promise<void> {
  await step("engine", installEngine(version));
}

async function runGitUpdate(branch: string, engineBefore: string | null): Promise<void> {
  await step("fetch", command("git", ["fetch", "origin", branch], GIT_TIMEOUT_MS));
  await step("merge", command("git", ["merge", "--ff-only", `origin/${branch}`], GIT_TIMEOUT_MS));
  await step("deps", command("npm", ["install", "--no-audit", "--no-fund"], NPM_TIMEOUT_MS));
  const engine = wantedEngine(REPO_DIR, engineBefore);
  if (engine) await step("engine", installEngine(engine));
  else markStep(STEP.engine.key, "done");
  await step("build", command("npm", ["run", "build"], NPM_TIMEOUT_MS));
}

/**
 * Release mode: everything happens next to the install until the very last
 * step. A failure before the swap leaves the running version untouched; the
 * swap itself is two renames on the same file system.
 */
async function runReleaseUpdate(release: Release, engineBefore: string | null): Promise<void> {
  await step("download", async () => {
    log(`↓ ${release.tarballUrl}`);
    await rm(ARCHIVE_PATH, { force: true });
    await download(release.tarballUrl, ARCHIVE_PATH);
    const size = (await stat(ARCHIVE_PATH)).size;
    return t("server.update.log.downloaded", { size: `${Math.round(size / 1024)} KB` });
  });
  await step("unpack", async () => {
    await rm(STAGE_DIR, { recursive: true, force: true });
    await mkdir(STAGE_DIR, { recursive: true });
    // The archive wraps everything in one folder ("allkin-<version>/", or
    // GitHub's "<owner>-<repo>-<sha>/").
    log(`$ tar -xzf ${ARCHIVE_PATH} --strip-components=1 -C ${STAGE_DIR}`);
    await run("tar", ["-xzf", ARCHIVE_PATH, "--strip-components=1", "-C", STAGE_DIR], GIT_TIMEOUT_MS);
    await rm(ARCHIVE_PATH, { force: true });
    if (!existsSync(join(STAGE_DIR, "package.json"))) throw new Error(t("server.update.release.badArchive"));
  });
  await step("deps", command("npm", ["install", "--no-audit", "--no-fund"], NPM_TIMEOUT_MS, STAGE_DIR));
  const engine = wantedEngine(STAGE_DIR, engineBefore);
  if (engine) await step("engine", installEngine(engine, STAGE_DIR));
  else markStep(STEP.engine.key, "done");
  await step("build", command("npm", ["run", "build"], NPM_TIMEOUT_MS, STAGE_DIR));
  await waitForAgents();
  await step("switch", async () => {
    // The machine's own distribution settings travel with it; nothing else
    // in the install directory belongs to the user.
    if (existsSync(DISTRIBUTION_LOCAL_CONFIG_PATH)) {
      await copyFile(DISTRIBUTION_LOCAL_CONFIG_PATH, join(STAGE_DIR, "allkin.config.local.json"));
    }
    await rm(PREVIOUS_DIR, { recursive: true, force: true });
    await rename(REPO_DIR, PREVIOUS_DIR);
    try {
      await rename(STAGE_DIR, REPO_DIR);
    } catch (error) {
      // Put the running version back where it was: nothing must stay in
      // between two states.
      await rename(PREVIOUS_DIR, REPO_DIR);
      throw error;
    }
    return t("server.update.log.previousKept", { path: PREVIOUS_DIR });
  });
}

async function runUpdate(state: UpdateState, engineOnly: boolean): Promise<void> {
  const from = engineOnly ? state.engine : localVersion();
  const engineTo = pendingEngine;
  try {
    if (engineOnly) await runEngineUpdate(pendingEngine as string);
    else if (state.channel === "git") await runGitUpdate(state.branch as string, state.engine);
    else await runReleaseUpdate(pendingRelease as Release, state.engine);
    // The release channel waited before its swap; the two others change the
    // files in place, and wait for the restart alone.
    if (runsAsService() && (engineOnly || state.channel === "git")) await waitForAgents();

    job.status = "done";
    job.finishedAt = new Date().toISOString();
    // The version on the disk now: what the restart brings.
    logEvent("update.completed", {
      actor: { kind: "system" },
      data: { channel: state.channel, engineOnly, versionFrom: from, versionTo: engineOnly ? engineTo : localVersion() },
    });
    pendingRelease = null;
    pendingEngine = null;
    lastCheck = null;
    // Written before the restart: it greets the user when the page reloads
    // on the new version.
    addNotification({
      kind: "update_done",
      level: "success",
      title: t("server.update.done.title"),
      body: t("server.update.done.body"),
      target: { view: "settings-system" },
      key: "update",
    });

    if (runsAsService()) {
      job.restarting = true;
      markStep(STEP.restart.key, "running");
      log(t("server.update.log.restarting"));
      // The service runs under systemd with Restart=on-failure: exiting with
      // an error is the only way to be started again without sudo (systemctl
      // restart would ask for a password an HTTP request does not have). Exit
      // code 1 is therefore deliberate, not an update failure — the update is
      // complete by then.
      setTimeout(() => {
        logEvent("system.restarting", { actor: { kind: "system" }, data: { reason: "update" } });
        process.exit(1);
      }, 1000);
    } else {
      log(t("server.update.log.notAService"));
    }
  } catch (error) {
    job.status = "error";
    job.error = error instanceof Error ? error.message : String(error);
    job.finishedAt = new Date().toISOString();
    logEvent("update.failed", {
      actor: { kind: "system" },
      data: {
        channel: state.channel,
        engineOnly,
        versionFrom: from,
        // The step it stopped at, as the update window names it.
        step: job.steps.find((step) => step.status === "error" || step.status === "running")?.key ?? null,
        message: job.error,
      },
    });
    addNotification({
      kind: "update_failed",
      level: "error",
      title: t("server.update.failed.title"),
      body: job.error,
      target: { view: "settings-system" },
      key: "update",
    });
    log(`✖ ${job.error}`);
  }
}

/** A release is installed as read, and what was read is forgotten when Allkin
 *  restarts while the answer of the check is kept: it is read again before an
 *  installation asked on that answer. False when another version came out
 *  since — the user has not seen it yet. */
export async function readReleaseAgain(): Promise<boolean> {
  const state = await readUpdateState();
  if (state.channel !== "release" || pendingRelease || !state.check || state.check.upToDate) return true;
  const seen = state.check.version;
  await checkForUpdate();
  return lastCheck?.version === seen;
}

/** `atWork`: how many agents are working right now. Given, the installation
 *  runs in the background and waits for them before it cuts anything. */
export async function startUpdate({ atWork = null }: { atWork?: (() => number) | null } = {}): Promise<UpdateState> {
  if (job.status === "running") throw new Error(t("server.update.alreadyRunning"));
  const state = await readUpdateState();
  // Only the engine to update: npm works in place, whatever the state of the
  // repository — no code of Allkin changes, so a dirty tree is no obstacle.
  const engineOnly = Boolean(pendingEngine) && (!state.check || state.check.upToDate);
  if (!engineOnly) {
    if (!state.updatable) throw new Error(state.reason ?? t("server.update.impossible"));
    if (state.dirty) throw new Error(state.reason ?? t("server.update.dirtyShort"));
    // A release is installed as read: without a check, or already up to date,
    // there is nothing to install.
    if (state.channel === "release" && !pendingRelease) throw new Error(t("server.update.release.checkFirst"));
  }

  // The restart step only exists under systemd: elsewhere it would wait in
  // the list forever, and the bar would never reach its end although the
  // update itself would be done.
  const base = engineOnly ? [STEP.engine] : state.channel === "git" ? GIT_STEPS : RELEASE_STEPS;
  const planned = runsAsService() ? [...base, STEP.restart] : base;

  agentsAtWork = atWork;
  waitNoMore = false;
  job = {
    status: "running",
    steps: planned.map((s) => ({ key: s.key, label: s.label, status: "pending" as UpdateStepStatus })),
    log: [],
    error: null,
    restarting: false,
    background: atWork !== null,
    waitingFor: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  // Signed by who asked (the page; the terminal's `allkin update` writes nothing: only the server does).
  logEvent("update.started", {
    data: {
      channel: state.channel,
      engineOnly,
      // The engine alone: its version, not Allkin's.
      versionFrom: engineOnly ? state.engine : localVersion(),
      versionTo: engineOnly ? pendingEngine : (pendingRelease?.version ?? state.check?.version ?? null),
    },
  });
  // Deliberately not awaited: the work takes tens of seconds, the browser
  // follows it by reading the state again (GET /api/system/update).
  void runUpdate(state, engineOnly);
  return { ...state, job };
}

/* ---- Periodic check (preference `updateCheck`) ---------------------------
   The checks between two sign-ins (those: updates-routes.ts), off by default:
   a check goes to the network. When on, it runs at most once
   a day or a week, counted from the last check — made by hand or not, and
   remembered across restarts. A new version arrives as the usual notification
   (see checkForUpdate); nothing is ever installed without the user. */

const CHECK_STATE_PATH = join(ALLKIN_DIR, "update-check.json");
const PERIOD_MS = { daily: 24 * 3_600_000, weekly: 7 * 24 * 3_600_000 } as const;

function lastCheckTime(): number {
  if (lastCheck) return Date.parse(lastCheck.checkedAt);
  try {
    return Date.parse(JSON.parse(readFileSync(CHECK_STATE_PATH, "utf-8")).at) || 0;
  } catch {
    return 0;
  }
}

async function periodicCheck(): Promise<void> {
  const every = preferences().updateCheck;
  if (every === "never") return;
  if (Date.now() - lastCheckTime() < PERIOD_MS[every]) return;
  try {
    await checkForUpdate();
  } catch (error) {
    console.error(`[update] periodic check failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  // checkForUpdate() has stored the answer and its time (storeCheck).
}

let watchTimer: NodeJS.Timeout | null = null;

export function startUpdateWatch(): void {
  if (watchTimer) return;
  setTimeout(() => void periodicCheck(), 10 * 60_000).unref();
  watchTimer = setInterval(() => void periodicCheck(), 3_600_000);
  watchTimer.unref();
}
