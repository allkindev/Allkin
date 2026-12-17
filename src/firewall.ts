/**
 * Allkin's firewall (2026-10-21, the owner's request: with Tailscale on,
 * Allkin stayed reachable from the Internet). Settings › Network and SSH and the
 * Network window, group Firewall: no rules, Allkin closed to the Internet, or
 * the whole machine closed to it — Tailscale, the machine itself, its own
 * containers and, unless the user closes it too, the local network stay
 * open. The rules themselves are in firewall-rules.ts; they are loaded as root
 * by allkin-system-helper.ts.
 *
 * A change that closes something is tried before it is kept. The rules come
 * into force, then the page must confirm, from a new connection, within
 * CONFIRM_MS: the server closes the page's idle connections as it answers, so
 * the confirmation crosses the new rules as any visitor would. Without it,
 * the rules in force before come back by themselves — a remote machine is
 * never locked by a choice made from the wrong side of its own rules. A
 * change that would cut the very page that asks is refused before it is
 * tried (cutsPath). Once confirmed, the rules are written for every start of
 * the machine (a unit of systemd loads them before the network comes up),
 * and the choice is kept in config.json.
 *
 * Allkin loads them again as it starts when the machine does not have them
 * as they should be — the unit missing, or the port of Allkin changed since
 * ("allkin" closes the port Allkin listens on). A trial is marked on disk
 * while it runs (TRIAL_PATH): a server stopped in the middle of one (a
 * restart, a crash) puts the confirmed rules back as it starts again — the
 * timer that would have done it died with it.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { ALLKIN_DIR, readConfig, writeConfig } from "./config.js";
import {
  addressZone,
  cutsPath,
  FIREWALL_FILE,
  FIREWALL_UNIT,
  readFirewallHeader,
  type FirewallMode,
  type FirewallPlan,
  type RequestPath,
} from "./firewall-rules.js";
import { logEvent } from "./journal.js";
import { interfaceKind } from "./network.js";
import { systemAccess, systemHelper, SystemHelperError } from "./system-helper.js";

/** How long the page has to confirm a change, from a new connection. */
export const CONFIRM_MS = 30_000;
/** How long what the machine said is kept: each reading is a run of sudo. */
const READ_TTL_MS = 30_000;
/** A trial in force: the choice tried. Gone once confirmed or taken back. */
const TRIAL_PATH = join(ALLKIN_DIR, "firewall-trial.json");

const SYSTEM = { kind: "system" } as const;

export type FirewallErrorCode =
  /** Neither root nor sudo without a password. */
  | "needs-root"
  /** nftables is not on the machine. */
  | "no-nft"
  /** These rules would cut off the page that asks for them. */
  | "would-cut"
  /** A change waits for its confirmation. */
  | "busy"
  /** A confirmation for no change waiting: too late, it was taken back. */
  | "unknown-token"
  /** No package manager known, to install nftables. */
  | "no-manager"
  /** Another program is installing software on the machine (its updates). */
  | "packages-busy"
  /** The machine refused: `detail` says why, in its words. */
  | "failed";

export class FirewallError extends Error {
  constructor(
    readonly code: FirewallErrorCode,
    readonly detail = "",
  ) {
    super(detail || code);
  }
}

export interface FirewallChoice {
  mode: FirewallMode;
  lan: boolean;
}

export interface FirewallState {
  /** What the user chose and confirmed. */
  choice: FirewallChoice;
  /** The port "allkin" closes: where Allkin listens. */
  port: number;
  access: "root" | "sudo" | "none";
  /** nftables is on the machine; null when it could not be asked (no root). */
  nft: boolean | null;
  /** The rules in force now, and how many packets they refused since they
   *  were loaded; null when they could not be read. */
  live: { table: boolean; dropped: number | null } | null;
  /** What the machine loads as it starts: the rules of its file, and by what —
   *  systemd before the network ("boot"), or Allkin as it starts ("allkin"). */
  boot: { plan: FirewallPlan | null; how: "boot" | "allkin" | "none" };
  /** A change in force, waiting for the page's confirmation. */
  pending: { choice: FirewallChoice; deadline: string } | null;
  /** The last change taken back for want of a confirmation. */
  rolledBack: { choice: FirewallChoice; at: string } | null;
  /** The other firewalls of the machine, on: "ufw", "firewalld". */
  others: string[];
  /** The way this page reaches Allkin, and what each choice would do to it. */
  path: RequestPath;
  cuts: Record<"allkin" | "machine", { lan: boolean; noLan: boolean }>;
}

interface MachineReading {
  nft: boolean;
  table: boolean;
  dropped: number | null;
  file: string | null;
  systemd: boolean;
  unit: { enabled: boolean; active: boolean } | null;
}

// ---- The choice kept ----

export function firewallChoice(): FirewallChoice {
  const stored = readConfig().firewall;
  const mode: FirewallMode = stored?.mode === "allkin" || stored?.mode === "machine" ? stored.mode : "off";
  return { mode, lan: stored?.lan !== false };
}

function saveChoice(choice: FirewallChoice): void {
  const config = readConfig();
  config.firewall = { mode: choice.mode, lan: choice.lan };
  writeConfig(config);
}

function planOf(choice: FirewallChoice, port: number): FirewallPlan | null {
  return choice.mode === "off" ? null : { mode: choice.mode, port, lan: choice.lan };
}

/** The input of the helper for a choice: its plan, or the rules taken away. */
function target(plan: FirewallPlan | null): { plan: FirewallPlan } | { off: true } {
  return plan ? { plan } : { off: true };
}

function markTrial(choice: FirewallChoice): void {
  writeFileSync(TRIAL_PATH, `${JSON.stringify({ choice, at: new Date().toISOString() })}\n`, { mode: 0o600 });
}

function clearTrial(): void {
  rmSync(TRIAL_PATH, { force: true });
}

/** The choice of a trial left unfinished by a server that stopped. */
function unfinishedTrial(): FirewallChoice | null {
  if (!existsSync(TRIAL_PATH)) return null;
  try {
    const { choice } = JSON.parse(readFileSync(TRIAL_PATH, "utf8")) as { choice?: FirewallChoice };
    return choice && typeof choice.mode === "string" ? { mode: choice.mode, lan: choice.lan !== false } : { mode: "off", lan: true };
  } catch {
    return { mode: "off", lan: true };
  }
}

// ---- Reading the machine ----

let reading: { value: MachineReading; at: number } | null = null;

async function readMachine(fresh = false): Promise<MachineReading | null> {
  if (systemAccess() === "none") return null;
  if (!fresh && reading && Date.now() - reading.at < READ_TTL_MS) return reading.value;
  try {
    const value = await systemHelper<MachineReading>("firewall-read", undefined, 20_000);
    reading = { value, at: Date.now() };
    return value;
  } catch (error) {
    console.warn(`[firewall] read: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

function forget(): void {
  reading = null;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** A unit's property, read without root. "" when systemd does not answer. */
function unitProperty(unit: string, property: string): Promise<string> {
  return new Promise((resolve) => {
    execFile("systemctl", ["show", "-p", property, "--value", unit], { timeout: 5000 }, (error, stdout) => resolve(error ? "" : String(stdout).trim()));
  });
}

/** ufw on (its own file says so, readable by all), firewalld running. */
async function otherFirewalls(): Promise<string[]> {
  const others: string[] = [];
  if (/^\s*ENABLED\s*=\s*yes\s*$/im.test(readText("/etc/ufw/ufw.conf") ?? "")) others.push("ufw");
  if ((await unitProperty("firewalld.service", "ActiveState")) === "active") others.push("firewalld");
  return others;
}

// ---- Where a request comes from ----

const strip = (address: string | undefined) => (address ?? "").replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");

/** The interface an address of this machine is on. */
function interfaceOf(address: string): string | null {
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if ((list ?? []).some((entry) => strip(entry.address) === address)) return name;
  }
  return null;
}

/** Tailscale's own ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
function tailscaleAddress(address: string): boolean {
  const v4 = /^100\.(\d+)\./.exec(address);
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127;
  return /^fd7a:115c:a1e0:/i.test(address);
}

export interface RequestLike {
  socket: { localAddress?: string; remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}

/** The way a request reached Allkin. Through `tailscale serve`, Tailscale
 *  calls Allkin on the loopback and names the person in
 *  Tailscale-User-Login; through a proxy of the machine, the address the
 *  proxy saw is the last of X-Forwarded-For (or X-Real-IP). */
export function requestPath(req: RequestLike): RequestPath {
  const remote = strip(req.socket.remoteAddress);
  const local = strip(req.socket.localAddress);
  if (addressZone(remote) === "loopback") {
    if (typeof req.headers["tailscale-user-login"] === "string") return { via: "tailscale", proxied: false };
    const forwarded = [req.headers["x-forwarded-for"], req.headers["x-real-ip"]]
      .flat()
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .join(",")
      .split(",")
      .map((part) => strip(part.trim()))
      .filter(Boolean);
    const peer = forwarded.at(-1);
    if (!peer) return { via: "local", proxied: false };
    if (tailscaleAddress(peer)) return { via: "tailscale", proxied: true };
    const zone = addressZone(peer);
    return { via: zone === "loopback" ? "local" : zone, proxied: true };
  }
  const iface = interfaceOf(local);
  const kind = iface ? interfaceKind(iface) : "lan";
  if (kind === "tailscale") return { via: "tailscale", proxied: false };
  if (kind === "virtual") return { via: "bridge", proxied: false };
  const zone = addressZone(remote);
  return { via: zone === "loopback" ? "local" : zone, proxied: false };
}

function cutsFor(path: RequestPath, port: number): FirewallState["cuts"] {
  const cut = (mode: "allkin" | "machine", lan: boolean) => cutsPath({ mode, port, lan }, path);
  return {
    allkin: { lan: cut("allkin", true), noLan: cut("allkin", false) },
    machine: { lan: cut("machine", true), noLan: cut("machine", false) },
  };
}

// ---- What the window shows ----

let pending: { token: string; choice: FirewallChoice; previous: FirewallChoice; port: number; deadline: number; timer: NodeJS.Timeout } | null = null;
let rolledBack: { choice: FirewallChoice; at: string } | null = null;

export async function firewallState(port: number, req: RequestLike, fresh = false): Promise<FirewallState> {
  const access = systemAccess();
  const [machine, others] = await Promise.all([readMachine(fresh), otherFirewalls()]);
  // Without root, the file of rules still says what the machine loads.
  const file = machine ? machine.file : readText(FIREWALL_FILE);
  const unitEnabled = machine?.unit ? machine.unit.enabled : (await unitProperty(FIREWALL_UNIT, "UnitFileState")) === "enabled";
  const plan = file ? readFirewallHeader(file) : null;
  const path = requestPath(req);
  return {
    choice: firewallChoice(),
    port,
    access,
    nft: machine ? machine.nft : null,
    live: machine ? { table: machine.table, dropped: machine.dropped } : null,
    boot: { plan, how: plan ? (unitEnabled ? "boot" : "allkin") : "none" },
    pending: pending ? { choice: pending.choice, deadline: new Date(pending.deadline).toISOString() } : null,
    // Said for a quarter of an hour: the news of a moment, not a state.
    rolledBack: rolledBack && Date.now() - Date.parse(rolledBack.at) < 15 * 60_000 ? rolledBack : null,
    others,
    path,
    cuts: cutsFor(path, port),
  };
}

// ---- Changing it ----

function helperError(error: unknown): FirewallError {
  if (error instanceof FirewallError) return error;
  if (error instanceof SystemHelperError) {
    if (error.code === "ENOSUDO") return new FirewallError("needs-root", error.message);
    if (error.code === "ENOENT") return new FirewallError("no-nft");
    if (error.code === "ENOMANAGER") return new FirewallError("no-manager");
    if (error.code === "EPKGBUSY") return new FirewallError("packages-busy", error.message);
    return new FirewallError("failed", error.message);
  }
  return new FirewallError("failed", error instanceof Error ? error.message : String(error));
}

/** Puts back the rules of the choice kept — the change was not confirmed. */
async function rollBack(): Promise<void> {
  const current = pending;
  if (!current) return;
  pending = null;
  forget();
  try {
    await systemHelper("firewall-apply", target(planOf(current.previous, current.port)));
    clearTrial();
    rolledBack = { choice: current.choice, at: new Date().toISOString() };
    console.warn(`[firewall] change to "${current.choice.mode}" not confirmed by the page: back to "${current.previous.mode}"`);
    logEvent("network.firewall.rolledBack", { actor: SYSTEM, level: "warning", data: { mode: current.choice.mode, lan: current.choice.lan, back: current.previous.mode } });
  } catch (error) {
    const failure = helperError(error);
    console.error(`[firewall] taking back the change failed: ${failure.detail || failure.code}`);
    logEvent("network.firewall.failed", { actor: SYSTEM, level: "error", data: { action: "rollback", errorCode: failure.code } });
  }
}

/** Keeps a choice for good: the rules of every start, and config.json. */
async function keep(choice: FirewallChoice, port: number): Promise<void> {
  saveChoice(choice);
  forget();
  await systemHelper("firewall-persist", target(planOf(choice, port)));
}

/**
 * Applies a choice. Taking the rules away needs no confirmation (it closes
 * nothing): it is kept at once. Closing something is tried: the rules come
 * into force and the answer carries the token the page must send back
 * within CONFIRM_MS.
 */
export async function changeFirewall(choice: FirewallChoice, port: number, req: RequestLike): Promise<{ token: string; deadline: string } | null> {
  if (systemAccess() === "none") throw new FirewallError("needs-root");
  if (pending) throw new FirewallError("busy");
  const plan = planOf(choice, port);
  try {
    if (!plan) {
      await systemHelper("firewall-apply", { off: true });
      await keep(choice, port);
      rolledBack = null;
      return null;
    }
    // The way the page comes says which: the Internet, or the local network closed.
    const path = requestPath(req);
    if (cutsPath(plan, path)) throw new FirewallError("would-cut", path.via);
    const machine = await readMachine(true);
    if (machine && !machine.nft) throw new FirewallError("no-nft");
    // Marked before it is tried: a server that stops from here on takes it
    // back as it starts again.
    markTrial(choice);
    try {
      await systemHelper("firewall-apply", { plan });
    } catch (error) {
      clearTrial();
      throw error;
    }
  } catch (error) {
    throw helperError(error);
  } finally {
    forget();
  }
  const token = randomBytes(16).toString("hex");
  const deadline = Date.now() + CONFIRM_MS;
  pending = { token, choice, previous: firewallChoice(), port, deadline, timer: setTimeout(() => void rollBack(), CONFIRM_MS) };
  pending.timer.unref();
  rolledBack = null;
  return { token, deadline: new Date(deadline).toISOString() };
}

/** The page reached Allkin through the new rules: they are kept. */
export async function confirmFirewall(token: string): Promise<FirewallChoice> {
  const current = pending;
  if (!current || current.token !== token) throw new FirewallError("unknown-token");
  clearTimeout(current.timer);
  try {
    // Saved first: from then on, the rules tried are the ones kept, whatever
    // happens to the server.
    saveChoice(current.choice);
  } catch (error) {
    // Not kept: taken back at once, as without a confirmation.
    await rollBack();
    throw helperError(error);
  }
  pending = null;
  clearTrial();
  forget();
  try {
    await systemHelper("firewall-persist", target(planOf(current.choice, current.port)));
  } catch (error) {
    throw helperError(error);
  }
  return current.choice;
}

/** Installs nftables from the distribution's packages. */
export async function installNftables(): Promise<string> {
  if (systemAccess() === "none") throw new FirewallError("needs-root");
  try {
    const { manager } = await systemHelper<{ installed: boolean; manager: string }>("firewall-install", undefined, 6 * 60_000);
    return manager;
  } catch (error) {
    throw helperError(error);
  } finally {
    forget();
  }
}

/**
 * At Allkin's start: the rules of the choice kept, in force and written for
 * the machine's next start — when the file of rules does not say the same
 * (Allkin's port changed since), or nothing loads it at the machine's start.
 * Nothing to do otherwise: the unit loaded them before the network came up.
 */
export async function restoreFirewall(port: number): Promise<void> {
  const choice = firewallChoice();
  const plan = planOf(choice, port);
  const trial = unfinishedTrial();
  if (trial && systemAccess() !== "none") {
    // A trial the server did not live to see through: the confirmed rules come back.
    try {
      await systemHelper("firewall-apply", target(plan));
      console.warn(`[firewall] change to "${trial.mode}" left unconfirmed by a stop: back to "${choice.mode}"`);
      logEvent("network.firewall.rolledBack", { actor: SYSTEM, level: "warning", data: { mode: trial.mode, lan: trial.lan, back: choice.mode, startup: true } });
    } catch (error) {
      const failure = helperError(error);
      console.error(`[firewall] taking back the change failed: ${failure.detail || failure.code}`);
      logEvent("network.firewall.failed", { actor: SYSTEM, level: "error", data: { action: "rollback", errorCode: failure.code } });
    }
  }
  clearTrial();
  if (!plan || systemAccess() === "none") return;
  const file = readText(FIREWALL_FILE);
  const written = file ? readFirewallHeader(file) : null;
  const same = written && written.mode === plan.mode && written.port === plan.port && written.lan === plan.lan;
  const loaded = (await unitProperty(FIREWALL_UNIT, "ActiveState")) === "active";
  if (same && loaded) return;
  try {
    await systemHelper("firewall-apply", { plan });
    await systemHelper("firewall-persist", { plan });
    console.log(`[firewall] rules "${plan.mode}" loaded again (port ${port})`);
    logEvent("network.firewall.applied", { actor: SYSTEM, data: { mode: plan.mode, lan: plan.lan, port, startup: true } });
  } catch (error) {
    const failure = helperError(error);
    console.error(`[firewall] rules not loaded again: ${failure.detail || failure.code}`);
    logEvent("network.firewall.failed", { actor: SYSTEM, level: "error", data: { action: "restore", errorCode: failure.code } });
  } finally {
    forget();
  }
}
