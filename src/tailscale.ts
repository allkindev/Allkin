/**
 * Tailscale, driven from the Network window (2026-10-17): its state, joining
 * a network — Tailscale's own, a personal Headscale server, or the Allkin
 * network of a subscriber — leaving it, and installing Tailscale.
 *
 * Everything goes through the `tailscale` command, the interface Tailscale
 * keeps stable. Reading (`status`, `debug prefs`, `serve status`) is open to
 * any account; changing the network needs root or the account Tailscale names
 * its "operator". Allkin tries as itself, then through `sudo -n` (which fails
 * rather than wait for a password nobody will type), and makes itself the
 * operator on the way, so the next changes need nothing. Without either, the
 * window gives the one command to type (`sudo tailscale set --operator=…`).
 *
 * Joining. `tailscale up --json` starts the login and prints the address where
 * one signs in, with its QR code; the login then completes in tailscaled
 * whether the command still runs or not (checked on 1.102), so the command is
 * stopped once it has given that address, and the window follows the rest
 * through `status`. With an auth key the machine joins at once. The key goes
 * through a file only Allkin's account can read, removed when the command
 * ends: never on a command line, where `ps` would show it.
 *
 * Three rules of `tailscale up` shape the code (checked on 1.102):
 *   - with any flag it wants every non-default setting mentioned again, and
 *     prints the command line that does it: Allkin runs that one;
 *   - moving a machine that is signed in to another server needs
 *     --force-reauth;
 *   - over an SSH session carried by Tailscale it refuses to go on: the SSH
 *     variables are not passed on (the window warns about what matters to it,
 *     the page itself being reached through Tailscale).
 */
import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failureLine, packagesHolder, packagesLocked } from "./packages-busy.js";
import { systemUserName } from "./system-password.js";

export type ServerKind = "tailscale" | "headscale" | "allkin";

/** Tailscale's own coordination server, what `--login-server` defaults to. */
export const TAILSCALE_CONTROL_URL = "https://controlplane.tailscale.com";
const TAILSCALE_HOSTS = new Set(["controlplane.tailscale.com", "login.tailscale.com"]);
/** The official installer, the way Tailscale documents for Linux: it adds
 *  Tailscale's package repository and installs the package. */
const INSTALL_SCRIPT_URL = "https://tailscale.com/install.sh";

export type TailscaleErrorCode =
  /** The `tailscale` command is not on this machine. */
  | "not-installed"
  /** Changing Tailscale needs root, and neither root nor `sudo -n` is at hand. */
  | "needs-root"
  /** tailscaled does not answer, and could not be started. */
  | "daemon-down"
  /** Another change is under way. */
  | "busy"
  /** The command failed: `detail` says why, in Tailscale's words. */
  | "failed";

export class TailscaleError extends Error {
  constructor(
    readonly code: TailscaleErrorCode,
    readonly detail = "",
  ) {
    super(detail || code);
  }
}

export interface TailscaleJob {
  kind: "install";
  status: "running" | "done" | "failed";
  /** "packages-busy": another program was still installing software on the
   *  machine when Allkin gave up waiting for it. */
  error?: TailscaleErrorCode | "packages-busy";
  detail?: string;
  startedAt: string;
  /** While Allkin waits for another program to be done installing software —
   *  the system's updates, on a new machine: its short name, "" when unknown. */
  waitingFor?: string;
}

export interface TailscaleState {
  installed: boolean;
  /** tailscaled answers. */
  daemon: boolean;
  /** "1.102.2". */
  version: string;
  /** Tailscale's word: NoState, NeedsLogin, NeedsMachineAuth, Stopped, Starting, Running. */
  backendState: string;
  /** Signed in to a network: a node key, not logged out. */
  loggedIn: boolean;
  /** Meant to be up (not `tailscale down`). */
  wantRunning: boolean;
  /** Where to sign in, while a login waits for it. */
  authUrl: string;
  /** Its QR code (a data: URL), when Allkin started that login. */
  qr: string;
  /** The coordination server: which of the three, and its address ("" when
   *  Tailscale's own). */
  server: { kind: ServerKind; url: string };
  self: { name: string; dnsName: string; ips: string[] } | null;
  /** The name of the network (the tailnet). */
  tailnet: string;
  /** `tailscale serve` in front of Allkin: its HTTPS address in the network. */
  serveUrl: string;
  /** The same, opened to the Internet by Tailscale Funnel. */
  funnel: boolean;
  /** Tailscale's own warnings, in its words (English). */
  health: string[];
  /** When this machine's key expires, and Tailscale asks for a new sign-in;
   *  null when it does not expire (or nobody is signed in). */
  keyExpiry: string | null;
  /** How Allkin may change Tailscale. */
  access: "root" | "operator" | "sudo" | "none";
  /** The account Allkin runs under: the operator to name. */
  user: string;
  /** Allkin is changing Tailscale right now (a connection, a disconnection). */
  busy: boolean;
  /** The last installation, while it runs and once it ended. */
  job: TailscaleJob | null;
}

// ---- Running the command ----

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const BIN_DIRS = ["/usr/bin", "/usr/sbin", "/usr/local/bin", "/usr/local/sbin", "/bin", "/sbin", "/snap/bin"];

/** The `tailscale` command: on the PATH, else where packages put it (a
 *  service started by systemd may have a short PATH). */
export function findTailscale(): string | null {
  const dirs = [...(process.env.PATH ?? "").split(":").filter(Boolean), ...BIN_DIRS];
  for (const dir of dirs) {
    const path = join(dir, "tailscale");
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** The environment of every command: Allkin's, without the SSH variables
 *  (see the head of this file). */
function commandEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) delete env[key];
  return env;
}

function run(command: string, args: string[], timeoutMs = 10_000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: commandEnv() }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? Number((error as { code: number }).code) : null) : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: `${String(stderr ?? "")}${error && code === null ? `\n${error.message}` : ""}` });
    });
  });
}

/** The last line of a command's output that says something. */
function lastLine(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? "";
}

const ACCESS_DENIED = /access denied|permission denied|operation not permitted|must be root|use 'sudo/i;

let sudoCache: { ok: boolean; at: number } | null = null;

/** Root through `sudo -n`, without a password. Kept ten minutes: every call
 *  of sudo goes to the system's log. */
async function canSudo(): Promise<boolean> {
  if (process.getuid?.() === 0) return false;
  if (sudoCache && Date.now() - sudoCache.at < 10 * 60_000) return sudoCache.ok;
  const result = await run("sudo", ["-n", "true"], 5000);
  sudoCache = { ok: result.code === 0, at: Date.now() };
  return sudoCache.ok;
}

/** Runs `tailscale …` as Allkin, then through sudo when Tailscale refuses. */
async function tailscale(args: string[], timeoutMs?: number): Promise<RunResult> {
  const bin = findTailscale();
  if (!bin) throw new TailscaleError("not-installed");
  const first = await run(bin, args, timeoutMs);
  if (first.code === 0 || !ACCESS_DENIED.test(first.stderr)) return first;
  if (!(await canSudo())) throw new TailscaleError("needs-root", lastLine(first.stderr));
  return run("sudo", ["-n", bin, ...args], timeoutMs);
}

// ---- Reading ----

type Json = Record<string, unknown>;

function parseJson(text: string): Json | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

async function readStatus(bin: string): Promise<{ daemon: boolean; status: Json | null }> {
  const result = await run(bin, ["status", "--json", "--peers=false"], 8000);
  const status = parseJson(result.stdout);
  // A daemon that does not run makes `status` fail without any JSON.
  return { daemon: Boolean(status), status };
}

async function readPrefs(bin: string): Promise<Json | null> {
  const result = await run(bin, ["debug", "prefs"], 8000);
  return result.code === 0 ? parseJson(result.stdout) : null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** One server, however it is written: no trailing slash, case of the host,
 *  Tailscale's two addresses (and none at all) for the same thing. */
export function sameServer(a: string, b: string): boolean {
  const normal = (url: string) => {
    if (!url || TAILSCALE_HOSTS.has(hostOf(url))) return "tailscale";
    try {
      const parsed = new URL(url);
      return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
    } catch {
      return url.replace(/\/+$/, "");
    }
  };
  return normal(a) === normal(b);
}

export function serverKind(controlUrl: string, allkinServer: string): ServerKind {
  if (!controlUrl || TAILSCALE_HOSTS.has(hostOf(controlUrl))) return "tailscale";
  if (allkinServer && sameServer(controlUrl, allkinServer)) return "allkin";
  return "headscale";
}

/** Does a handler of `tailscale serve` pass to Allkin? Its target is written
 *  `http://127.0.0.1:9191`, `localhost:9191` or a bare `9191`. */
function proxiesTo(proxy: string, port: number): boolean {
  const text = /^[a-z+]+:\/\//i.test(proxy) ? proxy : `http://${/^\d+$/.test(proxy) ? `127.0.0.1:${proxy}` : proxy}`;
  try {
    const url = new URL(text);
    return ["127.0.0.1", "localhost", "[::1]", "0.0.0.0"].includes(url.hostname) && Number(url.port || 80) === port;
  } catch {
    return false;
  }
}

async function readServe(bin: string, port: number): Promise<{ url: string; funnel: boolean }> {
  const result = await run(bin, ["serve", "status", "--json"], 8000);
  const serve = parseJson(result.stdout);
  const web = (serve?.Web && typeof serve.Web === "object" ? serve.Web : {}) as Record<string, { Handlers?: Record<string, { Proxy?: unknown }> }>;
  const funnel = (serve?.AllowFunnel && typeof serve.AllowFunnel === "object" ? serve.AllowFunnel : {}) as Record<string, unknown>;
  for (const [hostPort, config] of Object.entries(web)) {
    const root = config?.Handlers?.["/"];
    if (typeof root?.Proxy !== "string" || !proxiesTo(root.Proxy, port)) continue;
    const at = hostPort.lastIndexOf(":");
    const host = at > 0 ? hostPort.slice(0, at) : hostPort;
    const servedPort = at > 0 ? hostPort.slice(at + 1) : "443";
    return { url: `https://${host}${servedPort === "443" ? "" : `:${servedPort}`}`, funnel: funnel[hostPort] === true };
  }
  return { url: "", funnel: false };
}

function loggedInFrom(status: Json | null, prefs: Json | null): boolean {
  if (!status) return false;
  if (prefs && prefs.LoggedOut === true) return false;
  return status.HaveNodeKey === true;
}

// ---- What Allkin is doing ----

let busy = false;
let job: TailscaleJob | null = null;
/** The QR code of the login Allkin started last, for as long as that login waits. */
let lastLogin: { authUrl: string; qr: string } | null = null;

/** Everything the window shows about Tailscale. Never throws. */
export async function tailscaleState(port: number, allkinServer: string): Promise<TailscaleState> {
  const user = systemUserName();
  const bin = findTailscale();
  const empty: TailscaleState = {
    installed: Boolean(bin),
    daemon: false,
    version: "",
    backendState: "",
    loggedIn: false,
    wantRunning: false,
    authUrl: "",
    qr: "",
    server: { kind: "tailscale", url: "" },
    self: null,
    tailnet: "",
    serveUrl: "",
    funnel: false,
    health: [],
    keyExpiry: null,
    access: process.getuid?.() === 0 ? "root" : "none",
    user,
    busy,
    job,
  };
  if (!bin) {
    if (empty.access === "none" && (await canSudo())) empty.access = "sudo";
    return empty;
  }
  const [{ daemon, status }, prefs, serve] = await Promise.all([readStatus(bin), readPrefs(bin), readServe(bin, port)]);
  if (process.getuid?.() === 0) empty.access = "root";
  else if (prefs && str(prefs.OperatorUser) === user && user) empty.access = "operator";
  else if (await canSudo()) empty.access = "sudo";
  if (!daemon || !status) return empty;

  const controlUrl = str(prefs?.ControlURL);
  const self = status.Self && typeof status.Self === "object" ? (status.Self as Json) : null;
  const ips = Array.isArray(status.TailscaleIPs) ? status.TailscaleIPs.filter((ip): ip is string => typeof ip === "string") : [];
  const loggedIn = loggedInFrom(status, prefs);
  const tailnet = status.CurrentTailnet && typeof status.CurrentTailnet === "object" ? str((status.CurrentTailnet as Json).Name) : "";
  const authUrl = str(status.AuthURL);
  return {
    ...empty,
    daemon: true,
    version: str(status.Version).split("-")[0],
    backendState: str(status.BackendState),
    loggedIn,
    wantRunning: prefs ? prefs.WantRunning === true : str(status.BackendState) === "Running",
    authUrl,
    qr: authUrl && lastLogin?.authUrl === authUrl ? lastLogin.qr : "",
    server: { kind: serverKind(controlUrl, allkinServer), url: TAILSCALE_HOSTS.has(hostOf(controlUrl)) ? "" : controlUrl },
    self:
      loggedIn && self && ips.length > 0
        ? { name: str(self.HostName), dnsName: str(self.DNSName).replace(/\.$/, ""), ips }
        : null,
    tailnet: loggedIn ? tailnet : "",
    serveUrl: serve.url,
    funnel: serve.funnel,
    health: Array.isArray(status.Health) ? status.Health.filter((line): line is string => typeof line === "string") : [],
    // Tailscale leaves the field out when the key does not expire.
    keyExpiry: loggedIn && self && str(self.KeyExpiry) ? str(self.KeyExpiry) : null,
  };
}

/** Makes Allkin's account the operator of Tailscale, through sudo, so that
 *  what follows runs without it. Best effort: the commands still fall back
 *  on sudo one by one. */
async function becomeOperator(bin: string, prefs: Json | null): Promise<void> {
  const user = systemUserName();
  if (!user || process.getuid?.() === 0 || str(prefs?.OperatorUser) === user) return;
  if (!(await canSudo())) return;
  const result = await run("sudo", ["-n", bin, "set", `--operator=${user}`], 15_000);
  if (result.code !== 0) console.warn(`[tailscale] operator not set: ${lastLine(result.stderr)}`);
}

/** Starts tailscaled where systemd runs it. Best effort. */
async function startDaemon(): Promise<void> {
  if (!existsSync("/run/systemd/system")) return;
  const args = ["enable", "--now", "tailscaled"];
  if (process.getuid?.() === 0) await run("systemctl", args, 30_000);
  else if (await canSudo()) await run("sudo", ["-n", "systemctl", ...args], 30_000);
  // The socket appears a moment after the unit starts.
  await new Promise((resolve) => setTimeout(resolve, 1500));
}

// ---- `tailscale up` ----

type UpOutcome =
  /** Running: the command ended well. */
  | { kind: "running" }
  /** A login waits: where to sign in. */
  | { kind: "signin"; authUrl: string; qr: string }
  /** Neither yet: tailscaled carries on (a slow server, a key being checked). */
  | { kind: "waiting" }
  /** Non-default settings to mention again: the command line Tailscale gives. */
  | { kind: "settings"; suggested: string[] }
  /** The server of a machine signed in changes: --force-reauth. */
  | { kind: "reauth" }
  | { kind: "denied"; detail: string }
  | { kind: "error"; detail: string };

/** How long a request waits for the sign-in address or the end. */
const UP_ANSWER_MS = 20_000;

/** The complete JSON objects of a stream where `tailscale up --json` writes
 *  them one after the other, indented over several lines. */
function jsonObjects(text: string): Json[] {
  const objects: Json[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const object = parseJson(text.slice(start, i + 1));
        if (object) objects.push(object);
      }
    }
  }
  return objects;
}

/** Splits the command line Tailscale suggests ("tailscale up --a=b --c")
 *  into its arguments; quotes are only there around a value with a space. */
function splitCommandLine(line: string): string[] {
  const args: string[] = [];
  for (const match of line.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)) args.push(match[1] ?? match[2] ?? match[3]);
  return args;
}

function classifyFailure(output: string): UpOutcome {
  if (/non-default/i.test(output)) {
    const line = output.split("\n").find((text) => /^\s*tailscale up\b/.test(text));
    if (line) return { kind: "settings", suggested: splitCommandLine(line.trim()).slice(2) };
  }
  if (/--force-reauth/.test(output)) return { kind: "reauth" };
  if (ACCESS_DENIED.test(output)) return { kind: "denied", detail: lastLine(output) };
  if (/timeout waiting/i.test(output)) return { kind: "waiting" };
  return { kind: "error", detail: lastLine(output) };
}

/** Runs `tailscale up` until it gives an outcome, then stops it: tailscaled
 *  goes on alone (see the head of this file). `onEnd` runs once the command
 *  is over, whatever happened. */
function runUp(command: string, args: string[], onEnd: () => void): Promise<UpOutcome> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { env: commandEnv(), stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      onEnd();
      resolve({ kind: "error", detail: error instanceof Error ? error.message : String(error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const settle = (outcome: UpOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
      if (child.exitCode === null) child.kill("SIGTERM");
    };
    const timer = setTimeout(() => settle({ kind: "waiting" }), UP_ANSWER_MS);
    const look = () => {
      // With --json: { AuthURL, QR, BackendState }. A bare `up` writes
      // "To authenticate, visit: <url>" instead.
      for (const object of jsonObjects(stdout)) {
        const authUrl = str(object.AuthURL);
        if (authUrl) return settle({ kind: "signin", authUrl, qr: str(object.QR).startsWith("data:image/") ? str(object.QR) : "" });
      }
      const plain = /visit:\s+(https?:\/\/\S+)/.exec(`${stdout}\n${stderr}`);
      if (plain) settle({ kind: "signin", authUrl: plain[1], qr: "" });
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      look();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      look();
    });
    child.on("error", (error) => settle({ kind: "error", detail: error.message }));
    child.on("close", (code) => {
      onEnd();
      if (code === 0) settle({ kind: "running" });
      else settle(classifyFailure(`${stderr}\n${stdout}`));
    });
  });
}

/** Adds to `suggested` our flags it does not carry (the auth key, the forced
 *  re-authentication: Tailscale does not count them as settings). */
function mergeArgs(suggested: string[], ours: string[]): string[] {
  const name = (arg: string) => arg.split("=")[0];
  const present = new Set(suggested.map(name));
  return [...suggested, ...ours.filter((arg) => !present.has(name(arg)))];
}

/** Runs `tailscale up <flags>`, following Tailscale's two corrections (the
 *  settings to mention, the forced re-authentication) and falling back on
 *  sudo when refused. `onEnd` runs once the last command is over. */
async function up(bin: string, firstFlags: string[], onEnd: () => void): Promise<UpOutcome> {
  let flags = firstFlags;
  let viaSudo = false;
  // One more run per correction: settings, re-authentication, sudo.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let ended = false;
    const args = ["up", ...flags];
    const outcome = await runUp(viaSudo ? "sudo" : bin, viaSudo ? ["-n", bin, ...args] : args, () => {
      ended = true;
    });
    if (outcome.kind === "settings" && outcome.suggested.length > 0) {
      flags = mergeArgs(outcome.suggested, flags);
    } else if (outcome.kind === "reauth" && !flags.includes("--force-reauth")) {
      flags = [...flags, "--force-reauth"];
    } else if (outcome.kind === "denied" && !viaSudo && (await canSudo())) {
      viaSudo = true;
      // Through sudo, Allkin's account becomes the operator on the way.
      const user = systemUserName();
      if (user && !flags.some((flag) => flag.startsWith("--operator="))) flags = [...flags, `--operator=${user}`];
    } else {
      // A command stopped once it answered ends a moment later.
      if (ended) onEnd();
      else setTimeout(onEnd, 2000);
      return outcome;
    }
  }
  onEnd();
  return { kind: "error", detail: "" };
}

/** A file holding the auth key, readable by Allkin's account only (and root). */
function keyFile(authKey: string): { path: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "allkin-tailscale-"));
  const path = join(dir, "key");
  writeFileSync(path, authKey, { mode: 0o600 });
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface ConnectRequest {
  /** The coordination server to join ("" = Tailscale's own). */
  url: string;
  /** A pre-authorised key: the machine joins without anyone signing in. */
  authKey?: string;
  /** Sign in again on the same server (Actions on the machine, 2026-10-26):
   *  a machine signed in gets `--force-reauth`, which brings its Tailscale
   *  connection down until the sign-in is done. */
  reauth?: boolean;
}

export type ConnectResult = { status: "running" } | { status: "signin"; authUrl: string } | { status: "waiting" };

/** Puts the machine on the network of `url`: brings Tailscale back up when it
 *  is already signed in there, else starts a login. */
export async function connectTailscale(request: ConnectRequest): Promise<ConnectResult> {
  if (busy || job?.status === "running") throw new TailscaleError("busy");
  const bin = findTailscale();
  if (!bin) throw new TailscaleError("not-installed");
  busy = true;
  const key = request.authKey ? keyFile(request.authKey) : null;
  let cleaned = false;
  let started = false;
  const clean = () => {
    if (cleaned) return;
    cleaned = true;
    key?.remove();
  };
  try {
    let { daemon, status } = await readStatus(bin);
    if (!daemon) {
      await startDaemon();
      ({ daemon, status } = await readStatus(bin));
      if (!daemon) throw new TailscaleError("daemon-down");
    }
    const prefs = await readPrefs(bin);
    await becomeOperator(bin, prefs);
    const target = request.url || TAILSCALE_CONTROL_URL;
    const loggedIn = loggedInFrom(status, prefs);
    const same = sameServer(str(prefs?.ControlURL), target);
    // Signed in there already: a bare `up`, the one form that changes no
    // setting, brings it back. Anything else is a login.
    const flags =
      same && loggedIn && !key && !request.reauth
        ? []
        : [
            "--json",
            `--login-server=${target}`,
            `--timeout=${Math.round(UP_ANSWER_MS / 1000) + 100}s`,
            ...(loggedIn && (!same || request.reauth) ? ["--force-reauth"] : []),
            ...(key ? [`--auth-key=file:${key.path}`] : []),
          ];
    started = true;
    const outcome = await up(bin, flags, clean);
    switch (outcome.kind) {
      case "running":
        return { status: "running" };
      case "signin":
        lastLogin = { authUrl: outcome.authUrl, qr: outcome.qr };
        return { status: "signin", authUrl: outcome.authUrl };
      case "waiting":
        return { status: "waiting" };
      case "denied":
        throw new TailscaleError("needs-root", outcome.detail);
      default:
        throw new TailscaleError("failed", "detail" in outcome ? outcome.detail : "");
    }
  } finally {
    busy = false;
    // No command started (an early error): the key goes now; otherwise when
    // the command ends (it reads the file as it starts).
    if (!started) clean();
  }
}

/** `tailscale down`: off, still signed in — Connect brings it back as it was. */
export async function disconnectTailscale(): Promise<void> {
  if (busy) throw new TailscaleError("busy");
  busy = true;
  try {
    const result = await tailscale(["down"], 20_000);
    if (result.code !== 0) throw new TailscaleError("failed", lastLine(result.stderr));
  } finally {
    busy = false;
  }
}

/** `tailscale logout`: off, and this machine's key expires on the server —
 *  joining again means signing in again. */
export async function logoutTailscale(): Promise<void> {
  if (busy) throw new TailscaleError("busy");
  busy = true;
  try {
    const result = await tailscale(["logout"], 30_000);
    if (result.code !== 0) throw new TailscaleError("failed", lastLine(result.stderr));
    lastLogin = null;
  } finally {
    busy = false;
  }
}

// ---- Installation ----

/** How long an installation waits for the machine's own updates: the first
 *  ones of a new machine take minutes, not seconds. */
const PACKAGES_WAIT_MS = 30 * 60_000;
const PACKAGES_POLL_MS = 3000;
/** Between two tries when only the refusal told that the packages are taken. */
const PACKAGES_RETRY_MS = 10_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs the installer, after whoever is installing software already: waits
 *  while apt's locks are held, and tries again when the package manager
 *  refuses for that reason (the script may be run twice: it writes the same
 *  files again). Null when they are still taken after PACKAGES_WAIT_MS. */
async function runInstaller(script: string, root: boolean, current: TailscaleJob): Promise<RunResult | null> {
  const deadline = Date.now() + PACKAGES_WAIT_MS;
  // LC_ALL=C: the refusal is recognised by its words.
  const command = ["env", "LC_ALL=C", "sh", script];
  if (!root) command.unshift("sudo", "-n");
  for (;;) {
    for (let holder = packagesHolder(); holder !== null; holder = packagesHolder()) {
      if (current.waitingFor === undefined) console.log(`[tailscale] installation: waiting for ${holder || "another program"}, which is installing software`);
      current.waitingFor = holder;
      if (Date.now() > deadline) return null;
      await pause(PACKAGES_POLL_MS);
    }
    delete current.waitingFor;
    const result = await run(command[0], command.slice(1), 15 * 60_000);
    if (result.code === 0 || !packagesLocked(result.stderr)) return result;
    if (Date.now() > deadline) return null;
    current.waitingFor = packagesHolder() ?? "";
    await pause(PACKAGES_RETRY_MS);
  }
}

/** Installs Tailscale with its official script, as root (directly or through
 *  `sudo -n`), then names Allkin's account its operator. Returns at once: the
 *  job runs on, followed through tailscaleState().job. The machine's own
 *  updates are waited for, and the job says so (2026-12-16). */
export async function installTailscale(): Promise<TailscaleJob> {
  if (busy || job?.status === "running") throw new TailscaleError("busy");
  if (findTailscale()) return (job = { kind: "install", status: "done", startedAt: new Date().toISOString() });
  const root = process.getuid?.() === 0;
  if (!root && !(await canSudo())) throw new TailscaleError("needs-root");
  const current: TailscaleJob = { kind: "install", status: "running", startedAt: new Date().toISOString() };
  job = current;
  void (async () => {
    const dir = mkdtempSync(join(tmpdir(), "allkin-tailscale-"));
    try {
      const response = await fetch(INSTALL_SCRIPT_URL, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new TailscaleError("failed", `${INSTALL_SCRIPT_URL}: HTTP ${response.status}`);
      const script = join(dir, "install.sh");
      writeFileSync(script, await response.text(), { mode: 0o700 });
      const result = await runInstaller(script, root, current);
      if (!result) {
        current.status = "failed";
        current.error = "packages-busy";
        console.error("[tailscale] installation given up: another program is still installing software");
        return;
      }
      const bin = findTailscale();
      if (result.code !== 0 || !bin) throw new TailscaleError("failed", failureLine(result.stderr, result.stdout));
      if (!root) {
        // tailscaled takes a moment to open its socket after the package starts it.
        for (let attempt = 0; attempt < 5; attempt += 1) {
          if ((await readStatus(bin)).daemon) break;
          await startDaemon();
        }
        await becomeOperator(bin, await readPrefs(bin));
      }
      current.status = "done";
    } catch (error) {
      current.status = "failed";
      current.error = error instanceof TailscaleError ? error.code : "failed";
      current.detail = error instanceof TailscaleError ? error.detail : error instanceof Error ? error.message : String(error);
      console.error(`[tailscale] installation failed: ${current.detail}`);
    } finally {
      delete current.waitingFor;
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  return current;
}
