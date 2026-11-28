/**
 * Actions on the machine (2026-10-26, styles A + D,
 * the owner's choice): restart the machine, restart Allkin, restart the
 * machine's network, restart Tailscale and sign in to it again — from the
 * interface, and from the member area of the Allkin site (machine-sync.ts).
 * There is deliberately no way to shut the machine down: nobody could switch a
 * remote server back on (the owner's rule).
 *
 * Reading needs no root: the restart the system waits for
 * (/var/run/reboot-required on Debian and Ubuntu, a kernel whose modules are
 * gone elsewhere), the service that runs the network (`systemctl is-active`),
 * whether the machine is online (a default route), Tailscale's state. Acting
 * needs root, through the helper (allkin-system-helper.ts, `sudo -n -k`), but
 * restarting Allkin itself: under systemd, leaving with an error is enough
 * (Restart=on-failure), as after an update.
 *
 * Each action answers before it acts — the page that asked would otherwise
 * lose its answer with the machine, the network or Allkin — and leaves its
 * line in the journal, with where it came from (`via`: the page, the member
 * area, or the network's own safety net).
 *
 * The network's safety net: when the network was up before a restart and
 * neither it nor Tailscale (if it was connected) is back within
 * NETWORK_GRACE_MS, the machine restarts — a remote server whose network
 * stays down can be reached no other way.
 */
import { execFile } from "node:child_process";
import { promises as dns } from "node:dns";
import { existsSync, readFileSync, statSync } from "node:fs";
import { connect } from "node:net";
import { hostname, release, uptime } from "node:os";
import { join } from "node:path";

import { readDistributionConfig } from "./distribution.js";
import { logEvent } from "./journal.js";
import { systemAccess, systemHelper, SystemHelperError } from "./system-helper.js";
import { osName } from "./system-info.js";
import { connectTailscale, findTailscale, TailscaleError, tailscaleState, type TailscaleState } from "./tailscale.js";

/** What can be asked of the machine — the same names on the site. */
export const MACHINE_ACTIONS = ["reboot", "restart-allkin", "restart-network", "restart-tailscale", "reconnect-tailscale"] as const;
export type MachineAction = (typeof MACHINE_ACTIONS)[number];

/** Who asked: the page, the member area of the site, or the safety net. */
export type ActionVia = "page" | "account" | "watchdog";

export type MachineErrorCode =
  /** Root is needed and neither root nor `sudo -n` is at hand. */
  | "needs-root"
  /** Allkin is not a service of systemd: nothing would start it again. */
  | "not-service"
  /** No service of the machine runs its network (or systemd is not there). */
  | "no-network-service"
  /** Tailscale is not on this machine. */
  | "no-tailscale"
  /** Another action is under way. */
  | "busy"
  /** The command refused: `detail` says why. */
  | "failed";

export class MachineError extends Error {
  constructor(
    readonly code: MachineErrorCode,
    readonly detail = "",
  ) {
    super(detail || code);
  }
}

/** How long a restarted network has to come back before the machine restarts. */
export const NETWORK_GRACE_MS = 5 * 60_000;
const NETWORK_CHECK_MS = 15_000;
/** An action answers first, then acts. */
const ACT_AFTER_MS = 1200;

// ---- Reading ----

export interface RebootRequired {
  since: string;
  /** The packages that ask for it, when the system says (Debian, Ubuntu). */
  packages: string[];
}

const REBOOT_FILES = ["/var/run/reboot-required", "/run/reboot-required"];

/** The restart the system waits for after an update, or null. */
export function rebootRequired(): RebootRequired | null {
  for (const file of REBOOT_FILES) {
    try {
      const since = statSync(file).mtime.toISOString();
      let packages: string[] = [];
      try {
        packages = [...new Set(readFileSync(`${file}.pkgs`, "utf8").split("\n").map((line) => line.trim()).filter(Boolean))].slice(0, 12);
      } catch {
        // No list of packages: the restart is still asked for.
      }
      return { since, packages };
    } catch {
      // Not this file.
    }
  }
  // Elsewhere (Arch, Fedora…): the kernel running had its modules removed by
  // an update — the new one only starts with the machine.
  const modules = ["/usr/lib/modules", "/lib/modules"];
  const kernel = release();
  if (modules.some((dir) => existsSync(dir)) && !modules.some((dir) => existsSync(join(dir, kernel)))) {
    return { since: new Date(Date.now() - uptime() * 1000).toISOString(), packages: [] };
  }
  return null;
}

function run(command: string, args: string[], timeoutMs = 10_000): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, encoding: "utf8" }, (error, stdout) => {
      const code = error ? (typeof (error as NodeJS.ErrnoException).code === "number" ? Number((error as NodeJS.ErrnoException).code) : 1) : 0;
      resolve({ code, stdout: stdout ?? "" });
    });
  });
}

/** The services that may run the network, in the order they are asked. */
const NETWORK_UNITS = ["NetworkManager", "systemd-networkd", "networking"] as const;
export type NetworkUnit = (typeof NETWORK_UNITS)[number];

let unitCache: { unit: NetworkUnit | null; at: number } | null = null;

/** The service that runs the machine's network now, or null. Kept a minute. */
export async function networkService(): Promise<NetworkUnit | null> {
  if (unitCache && Date.now() - unitCache.at < 60_000) return unitCache.unit;
  let unit: NetworkUnit | null = null;
  if (existsSync("/run/systemd/system")) {
    for (const candidate of NETWORK_UNITS) {
      if ((await run("systemctl", ["is-active", "--quiet", candidate])).code === 0) {
        unit = candidate;
        break;
      }
    }
  }
  unitCache = { unit, at: Date.now() };
  return unit;
}

/** A default route, IPv4 or IPv6: the machine can leave its network. */
export function networkOnline(): boolean {
  try {
    const v4 = readFileSync("/proc/net/route", "utf8").split("\n").slice(1);
    if (v4.some((line) => line.split(/\s+/)[1] === "00000000" && line.split(/\s+/)[0] !== "lo")) return true;
  } catch {
    // Not Linux, or /proc hidden.
  }
  try {
    const v6 = readFileSync("/proc/net/ipv6_route", "utf8").split("\n");
    // Destination ::/0 through a gateway that is not ::, not on the loopback.
    if (v6.some((line) => /^0{32} 00 /.test(line) && !line.trim().endsWith(" lo") && line.split(/\s+/)[4] !== "0".repeat(32))) return true;
  } catch {
    // No IPv6.
  }
  return false;
}

/** The default gateway (IPv4), for the test of the connection. */
function defaultGateway(): string | null {
  try {
    for (const line of readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
      const [iface, destination, gateway] = line.trim().split(/\s+/);
      if (iface && iface !== "lo" && destination === "00000000" && gateway && gateway !== "00000000") {
        const bytes = gateway.match(/../g)?.map((hex) => parseInt(hex, 16)).reverse() ?? [];
        if (bytes.length === 4) return bytes.join(".");
      }
    }
  } catch {
    // No route table.
  }
  return null;
}

let serviceCache: { value: { service: boolean; enabled: boolean | null }; at: number } | null = null;

/** Allkin under systemd, and whether the machine starts it at boot. Kept a minute. */
export async function allkinService(): Promise<{ service: boolean; enabled: boolean | null }> {
  if (serviceCache && Date.now() - serviceCache.at < 60_000) return serviceCache.value;
  const service = Boolean(process.env.INVOCATION_ID);
  const unit = service ? serviceUnit() : null;
  const enabled = unit ? (await run("systemctl", ["is-enabled", unit])).stdout.trim() === "enabled" : null;
  serviceCache = { value: { service, enabled }, at: Date.now() };
  return serviceCache.value;
}

/** The unit systemd started Allkin as ("allkin.service"), from its cgroup. */
function serviceUnit(): string | null {
  try {
    const match = /\/([\w@.-]+\.service)\s*$/m.exec(readFileSync("/proc/self/cgroup", "utf8"));
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export interface TailscaleSummary {
  installed: boolean;
  /** Meant to be connected: a sign-in it asks for is one to do. */
  wanted: boolean;
  /** Tailscale's own word (Running, NeedsLogin, Stopped…), "daemon-down" or "not-installed". */
  state: string;
  keyExpiry: string | null;
  /** Where to sign in, while a sign-in waits. */
  authUrl: string;
}

export function tailscaleSummary(ts: TailscaleState): TailscaleSummary {
  return {
    installed: ts.installed,
    wanted: ts.wantRunning,
    state: !ts.installed ? "not-installed" : !ts.daemon ? "daemon-down" : ts.backendState || "Stopped",
    keyExpiry: ts.keyExpiry,
    authUrl: ts.authUrl,
  };
}

async function readTailscale(): Promise<TailscaleState> {
  return tailscaleState(0, readDistributionConfig().network.loginServer);
}

export interface MachineState {
  hostname: string;
  os: string;
  bootedAt: string;
  rebootRequired: RebootRequired | null;
  network: { manager: NetworkUnit | null; online: boolean };
  tailscale: TailscaleSummary;
  allkin: { version: string; startedAt: string; service: boolean; enabled: boolean | null };
  access: "root" | "sudo" | "none";
  /** What can be done here, now. */
  actions: MachineAction[];
  /** An action under way (the page waits for it). */
  busy: MachineAction | null;
}

const STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString();

function version(): string {
  return process.env.npm_package_version ?? "0.1.0";
}

/** Everything the interface and the site show about the machine. Never throws. */
export async function machineState(ts?: TailscaleState): Promise<MachineState> {
  const [tailscale, manager, service] = await Promise.all([ts ? Promise.resolve(ts) : readTailscale(), networkService(), allkinService()]);
  const access = systemAccess();
  const root = access !== "none";
  const summary = tailscaleSummary(tailscale);
  const actions: MachineAction[] = [];
  if (root) actions.push("reboot");
  if (service.service) actions.push("restart-allkin");
  if (root && manager) actions.push("restart-network");
  if (root && tailscale.installed && existsSync("/run/systemd/system")) actions.push("restart-tailscale");
  if (tailscale.installed && (root || tailscale.access !== "none")) actions.push("reconnect-tailscale");
  return {
    hostname: hostname(),
    os: osName(),
    bootedAt: new Date(Date.now() - uptime() * 1000).toISOString(),
    rebootRequired: rebootRequired(),
    network: { manager, online: networkOnline() },
    tailscale: summary,
    allkin: { version: version(), startedAt: STARTED_AT, service: service.service, enabled: service.enabled },
    access,
    actions,
    busy,
  };
}

/** The containers and virtual machines a restart of the machine would stop,
 *  by kind (null when Allkin cannot ask). */
export async function machineGuests(): Promise<Record<string, number | null> | null> {
  if (systemAccess() === "none") return null;
  try {
    return await systemHelper<Record<string, number | null>>("machine-guests", undefined, 30_000);
  } catch {
    return null;
  }
}

// ---- Acting ----

let busy: MachineAction | null = null;
let stopAgents: () => void = () => {};

/** What the actions need from the server: stopping the agents cleanly. */
export function setMachineDeps(deps: { stopAll: () => void }): void {
  stopAgents = deps.stopAll;
}

function helperError(error: unknown): MachineError {
  if (error instanceof SystemHelperError) {
    if (error.code === "ENOSUDO") return new MachineError("needs-root", error.message);
    if (error.code === "ENOSYS" || error.code === "ENOENT") return new MachineError("no-network-service", error.message);
    return new MachineError("failed", error.message);
  }
  return new MachineError("failed", error instanceof Error ? error.message : String(error));
}

function failed(action: MachineAction, via: ActionVia, error: MachineError): void {
  logEvent("machine.action.failed", { data: { action, via, errorCode: error.code } });
}

/** Checks what an action needs before it answers: an action refused says so
 *  at once; one accepted acts after its answer is gone. */
export async function checkAction(action: MachineAction): Promise<void> {
  if (busy) throw new MachineError("busy");
  const state = await machineState();
  if (state.actions.includes(action)) return;
  switch (action) {
    case "restart-allkin":
      throw new MachineError("not-service");
    case "restart-network":
      throw new MachineError(state.access === "none" ? "needs-root" : "no-network-service");
    case "restart-tailscale":
    case "reconnect-tailscale":
      throw new MachineError(state.tailscale.installed ? "needs-root" : "no-tailscale");
    default:
      throw new MachineError("needs-root");
  }
}

/** The machine restarts, a moment after the answer: the agents stopped first. */
export function rebootMachine(via: ActionVia): void {
  busy = "reboot";
  logEvent("machine.reboot", { data: { via } });
  setTimeout(() => {
    stopAgents();
    systemHelper("machine-reboot", undefined, 60_000).catch((error: unknown) => {
      busy = null;
      const machineError = helperError(error);
      console.error(`[machine] reboot refused: ${machineError.detail || machineError.code}`);
      failed("reboot", via, machineError);
    });
  }, ACT_AFTER_MS).unref();
}

/** Allkin restarts, a moment after the answer: systemd starts it again. */
export function restartAllkin(via: ActionVia): void {
  if (!process.env.INVOCATION_ID) throw new MachineError("not-service");
  busy = "restart-allkin";
  setTimeout(() => {
    logEvent("system.restarting", { actor: { kind: "system" }, data: { reason: via === "account" ? "account" : "user" } });
    stopAgents();
    process.exit(1);
  }, ACT_AFTER_MS).unref();
}

let watchTimer: NodeJS.Timeout | null = null;

/** The network restarts, a moment after the answer; when it was up, the
 *  safety net watches it come back. */
export async function restartNetwork(via: ActionVia): Promise<void> {
  const unit = await networkService();
  if (!unit) throw new MachineError("no-network-service");
  const wasOnline = networkOnline();
  const ts = await readTailscale();
  const tailscaleWasUp = ts.daemon && ts.backendState === "Running";
  busy = "restart-network";
  logEvent("machine.network.restarted", { data: { via, service: unit } });
  setTimeout(() => {
    systemHelper("machine-network-restart", { unit }, 120_000)
      .then(() => {
        unitCache = null;
        if (wasOnline) watchNetwork(tailscaleWasUp);
      })
      .catch((error: unknown) => {
        const machineError = helperError(error);
        console.error(`[machine] network restart refused: ${machineError.detail || machineError.code}`);
        failed("restart-network", via, machineError);
      })
      .finally(() => {
        busy = null;
      });
  }, ACT_AFTER_MS).unref();
}

/** Every NETWORK_CHECK_MS for NETWORK_GRACE_MS: back, or the machine restarts. */
function watchNetwork(tailscaleWasUp: boolean): void {
  if (watchTimer) clearInterval(watchTimer);
  const until = Date.now() + NETWORK_GRACE_MS;
  watchTimer = setInterval(() => {
    void (async () => {
      const ts = tailscaleWasUp ? await readTailscale() : null;
      const back = networkOnline() && (!ts || (ts.daemon && ts.backendState === "Running"));
      if (back) {
        if (watchTimer) clearInterval(watchTimer);
        watchTimer = null;
        return;
      }
      if (Date.now() < until) return;
      if (watchTimer) clearInterval(watchTimer);
      watchTimer = null;
      console.warn("[machine] the network did not come back after its restart: the machine restarts");
      logEvent("machine.network.lost", { data: { minutes: Math.round(NETWORK_GRACE_MS / 60_000), tailscale: tailscaleWasUp } });
      rebootMachine("watchdog");
    })();
  }, NETWORK_CHECK_MS);
  watchTimer.unref();
}

/** Tailscale's service restarts, a moment after the answer. */
export function restartTailscale(via: ActionVia): void {
  if (!findTailscale()) throw new MachineError("no-tailscale");
  busy = "restart-tailscale";
  logEvent("machine.tailscale.restarted", { data: { via } });
  setTimeout(() => {
    systemHelper("machine-tailscaled-restart", undefined, 90_000)
      .catch((error: unknown) => {
        const machineError = helperError(error);
        console.error(`[machine] tailscaled restart refused: ${machineError.detail || machineError.code}`);
        failed("restart-tailscale", via, machineError);
      })
      .finally(() => {
        busy = null;
      });
  }, ACT_AFTER_MS).unref();
}

/** Signs in to Tailscale again, on the server it uses: the address where to
 *  sign in, or "running" when it was enough to bring it back. A machine still
 *  connected loses its Tailscale connection until the sign-in is done. */
export async function reconnectTailscale(via: ActionVia): Promise<{ status: "running" | "signin" | "waiting"; authUrl?: string }> {
  const ts = await readTailscale();
  if (!ts.installed) throw new MachineError("no-tailscale");
  const url = ts.server.kind === "tailscale" ? "" : ts.server.url || readDistributionConfig().network.loginServer;
  busy = "reconnect-tailscale";
  try {
    const result = await connectTailscale({ url, reauth: ts.backendState === "Running" });
    logEvent("machine.tailscale.reauth", { data: { via, status: result.status } });
    return result;
  } catch (error) {
    const machineError =
      error instanceof TailscaleError
        ? new MachineError(error.code === "needs-root" ? "needs-root" : error.code === "busy" ? "busy" : "failed", error.detail)
        : new MachineError("failed", error instanceof Error ? error.message : String(error));
    failed("reconnect-tailscale", via, machineError);
    throw machineError;
  } finally {
    busy = null;
  }
}

/** One action by its name, for the member area (machine-sync.ts). */
export async function runAction(action: MachineAction, via: ActionVia): Promise<{ authUrl?: string }> {
  await checkAction(action);
  switch (action) {
    case "reboot":
      rebootMachine(via);
      return {};
    case "restart-allkin":
      restartAllkin(via);
      return {};
    case "restart-network":
      await restartNetwork(via);
      return {};
    case "restart-tailscale":
      restartTailscale(via);
      return {};
    case "reconnect-tailscale": {
      const result = await reconnectTailscale(via);
      return result.authUrl ? { authUrl: result.authUrl } : {};
    }
  }
}

// ---- The test of the connection ----

export interface ConnectionCheck {
  ok: boolean | null;
  /** How long it took, in milliseconds. */
  ms?: number;
  /** What was tried: the gateway's address, the name resolved… */
  target?: string;
}

export interface ConnectionTest {
  gateway: ConnectionCheck;
  dns: ConnectionCheck;
  internet: ConnectionCheck;
  tailscale: { state: string };
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ok: boolean; ms: number }> {
  const start = Date.now();
  try {
    await fn();
    return { ok: true, ms: Date.now() - start };
  } catch {
    return { ok: false, ms: Date.now() - start };
  }
}

function tcp(host: string, port: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const done = (error?: Error) => {
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setTimeout(timeoutMs, () => done(new Error("timeout")));
    socket.once("connect", () => done());
    socket.once("error", (error) => done(error));
  });
}

/** The box, the names, the Internet and Tailscale, each said apart: what
 *  answers and what does not. Opens a connection to a public address (no data
 *  sent) and resolves a reserved name: nothing of the machine leaves. */
export async function testConnection(): Promise<ConnectionTest> {
  const gatewayAddress = defaultGateway();
  const [gateway, names, internet, ts] = await Promise.all([
    gatewayAddress
      ? timed(async () => {
          const answer = await run("ping", ["-c", "1", "-W", "2", gatewayAddress], 5000);
          if (answer.code !== 0) throw new Error("no answer");
        })
      : Promise.resolve(null),
    timed(() => Promise.race([dns.lookup("example.com"), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000))])),
    timed(async () => {
      try {
        await tcp("1.1.1.1", 443, 3000);
      } catch {
        await tcp("9.9.9.9", 443, 3000);
      }
    }),
    readTailscale(),
  ]);
  return {
    gateway: gateway ? { ...gateway, target: gatewayAddress ?? undefined } : { ok: null },
    dns: { ...names, target: "example.com" },
    internet: { ...internet, target: "1.1.1.1" },
    tailscale: { state: tailscaleSummary(ts).state },
  };
}
