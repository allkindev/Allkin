/**
 * The date and time of the machine (2026-10-20, the owner's request: a server
 * rented in the United States, its user in France). Settings › System shows
 * the machine's clock, the time zone it is read in and whether the network
 * keeps it right, and changes the zone and that synchronisation.
 *
 * A machine has one clock, in universal time, kept right by the network
 * (NTP); what differs from one country to the next is the time zone that
 * clock is read in. That is what Allkin changes. The clock itself is never set
 * by hand: a server whose clock is wrong refuses certificates, signs people
 * out and writes its journal out of order — turning the synchronisation back
 * on is the cure.
 *
 * Everything goes through `timedatectl`, systemd's command (the installation
 * makes Allkin a systemd service): reading is open to every account, changing
 * needs root, which Allkin's own user gets through `sudo -n` — the rule the
 * installation gives it. Without
 * systemd, or without that rule, the settings show the time and say why it
 * cannot be changed from Allkin.
 *
 * A process reads the zone once, at its start. Once the machine's changes —
 * from the settings, or by a command typed elsewhere (watchMachineTimeZone) —
 * Allkin's server and its agents' workers read it again
 * (followSystemTimeZone): the times they compute — the next runs of the
 * scheduled tasks, the day of the consumption, the names of the backups —
 * follow at once. cron follows the machine by itself.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { detectPrivileges } from "./env-detect.js";

/** Why the zone and the synchronisation cannot be changed from Allkin. */
export type MachineTimeLock =
  /** No `timedatectl`, or systemd does not run the machine (a container, WSL
   *  without systemd). */
  | "no-systemd"
  /** Allkin is not root, and sudo would ask it for a password. */
  | "needs-root";

export type MachineTimeErrorCode =
  | MachineTimeLock
  /** A zone the machine does not know. */
  | "unknown-zone"
  /** No synchronisation service on the machine (CanNTP=no). */
  | "no-sync"
  /** timedatectl refused: `detail` says why, in its words. */
  | "failed";

export class MachineTimeError extends Error {
  constructor(
    readonly code: MachineTimeErrorCode,
    readonly detail = "",
  ) {
    super(detail || code);
  }
}

export interface MachineTime {
  /** The zone the clock is read in, as the machine names it: "Europe/Paris". */
  zone: string;
  /** The zones one can choose — "Region/City", and "UTC" —, the zone in force
   *  among them; only that one when nothing can be changed. */
  zones: string[];
  /** The machine's clock when this was read, in ms since 1970 (UTC). */
  now: number;
  /** The synchronisation from the network: a service is there to do it, it
   *  is on, the clock is synchronised. null: not known (no systemd). */
  sync: { available: boolean; on: boolean; synced: boolean } | null;
  /** Set: nothing can be changed from Allkin, and why. */
  locked?: MachineTimeLock;
}

const LOCALTIME = "/etc/localtime";
const BIN_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin"];
/** The regions of tzdata. The rest of what `list-timezones` gives is left
 *  out of the choice: offsets with their sign upside down ("Etc/GMT+5"), and
 *  the aliases of old ("US/Pacific") a machine may still carry. */
const REGIONS = new Set(["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific"]);

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(command: string, args: string[], timeoutMs = 15_000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? Number((error as { code: number }).code) : null) : 0;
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

/** `timedatectl`: on the PATH, else where systemd puts it (a service started
 *  by systemd may have a short PATH). */
function findTimedatectl(): string | null {
  for (const dir of [...(process.env.PATH ?? "").split(":").filter(Boolean), ...BIN_DIRS]) {
    const path = join(dir, "timedatectl");
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** `timedatectl show`: Timezone, CanNTP, NTP, NTPSynchronized… null when
 *  systemd does not answer. */
async function properties(bin: string): Promise<Record<string, string> | null> {
  const result = await run(bin, ["show"], 5000);
  if (result.code !== 0) return null;
  const fields: Record<string, string> = {};
  for (const line of result.stdout.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 1).trim();
  }
  return fields;
}

let knownZonesCache: string[] | null = null;

/** Every zone the machine knows (`timedatectl list-timezones`), read once. */
async function knownZones(bin: string): Promise<string[]> {
  if (knownZonesCache) return knownZonesCache;
  const result = await run(bin, ["list-timezones"], 5000);
  const zones = result.code === 0 ? result.stdout.split("\n").map((zone) => zone.trim()).filter(Boolean) : [];
  if (zones.length) knownZonesCache = zones;
  return zones;
}

function choosableZones(zones: string[], current: string): string[] {
  const list = zones.filter((zone) => zone === "UTC" || (zone.includes("/") && REGIONS.has(zone.split("/")[0])));
  if (current && !list.includes(current)) list.push(current);
  return list;
}

/** The zone /etc/localtime leads to: "Europe/Paris" for
 *  ../usr/share/zoneinfo/Europe/Paris; else what /etc/timezone says; ""
 *  when neither names one. */
function linkedZone(): string {
  try {
    const match = readlinkSync(LOCALTIME).match(/(?:^|\/)zoneinfo\/(?:posix\/|right\/)?(.+)$/);
    if (match) return match[1];
  } catch {
    // Not a link: a copy of a zone's file, or nothing.
  }
  try {
    return readFileSync("/etc/timezone", "utf8").trim();
  } catch {
    return "";
  }
}

/** Neither root nor sudo without a password: Allkin cannot change the time. */
function rootLock(): MachineTimeLock | undefined {
  const { isRoot, sudoWithoutPassword } = detectPrivileges();
  return isRoot || sudoWithoutPassword ? undefined : "needs-root";
}

/** Runs `timedatectl …` as root: itself when Allkin is root, else through
 *  `sudo -n -k` — the rule alone answers, never a password typed a moment
 *  ago in a terminal (env-detect.ts). */
async function asRoot(bin: string, args: string[]): Promise<RunResult> {
  const lock = rootLock();
  if (lock) throw new MachineTimeError(lock);
  if (detectPrivileges().isRoot) return run(bin, args);
  return run("sudo", ["-n", "-k", bin, ...args]);
}

export async function machineTime(): Promise<MachineTime> {
  const bin = findTimedatectl();
  const fields = bin ? await properties(bin) : null;
  const zone = fields?.Timezone || linkedZone() || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = Date.now();
  if (!bin || !fields) return { zone, zones: [zone], now, sync: null, locked: "no-systemd" };
  const sync = { available: fields.CanNTP === "yes", on: fields.NTP === "yes", synced: fields.NTPSynchronized === "yes" };
  const lock = rootLock();
  if (lock) return { zone, zones: [zone], now, sync, locked: lock };
  return { zone, zones: choosableZones(await knownZones(bin), zone), now, sync };
}

/** Sets the machine's time zone; `from` is the one before. Allkin's server
 *  reads it again here; its workers are the caller's to tell. */
export async function setMachineTimeZone(zone: string): Promise<{ from: string; to: string }> {
  const bin = findTimedatectl();
  const fields = bin ? await properties(bin) : null;
  if (!bin || !fields) throw new MachineTimeError("no-systemd");
  // Only a zone the machine lists: nothing else ever reaches the command.
  if (!(await knownZones(bin)).includes(zone)) throw new MachineTimeError("unknown-zone");
  const from = fields.Timezone ?? "";
  if (zone === from) return { from, to: zone };
  const result = await asRoot(bin, ["--no-ask-password", "set-timezone", zone]);
  if (result.code !== 0) throw new MachineTimeError("failed", lastLine(result.stderr));
  followSystemTimeZone(zone);
  seenMark = localtimeMark();
  return { from, to: zone };
}

/** Turns the synchronisation from the network on or off; false when it
 *  already was as asked. */
export async function setMachineTimeSync(on: boolean): Promise<boolean> {
  const bin = findTimedatectl();
  const fields = bin ? await properties(bin) : null;
  if (!bin || !fields) throw new MachineTimeError("no-systemd");
  if (fields.CanNTP !== "yes") throw new MachineTimeError("no-sync");
  if ((fields.NTP === "yes") === on) return false;
  const result = await asRoot(bin, ["--no-ask-password", "set-ntp", on ? "true" : "false"]);
  if (result.code !== 0) throw new MachineTimeError("failed", lastLine(result.stderr));
  return true;
}

/**
 * Makes this process read the machine's time zone again. Node reads it once,
 * at its start, and again at every change of TZ in its environment (Node
 * tells V8): a TZ the environment set is given the new zone; otherwise TZ is
 * set and taken away at once, which leaves the machine's /etc/localtime to
 * answer — for this process and for the ones it starts.
 */
export function followSystemTimeZone(zone = linkedZone()): void {
  if (process.env.TZ !== undefined && zone) {
    process.env.TZ = zone;
    return;
  }
  process.env.TZ = zone || "UTC";
  delete process.env.TZ;
}

/** What says the machine's zone changed: where /etc/localtime leads, and the
 *  file itself (timedatectl puts a new link in place; a copy of a zone's file
 *  may stand there instead). */
function localtimeMark(): string {
  try {
    const stat = lstatSync(LOCALTIME);
    return `${stat.isSymbolicLink() ? readlinkSync(LOCALTIME) : ""}|${stat.ino}|${stat.mtimeMs}`;
  } catch {
    return "";
  }
}

let seenMark = "";

/** Follows a change of the machine's zone made outside the settings — a
 *  command typed in a terminal, or an agent's: looked at every minute, the
 *  server reads the zone again and `onChange` tells the workers. */
export function watchMachineTimeZone(onChange: () => void): void {
  seenMark = localtimeMark();
  const timer = setInterval(() => {
    const mark = localtimeMark();
    if (mark === seenMark) return;
    seenMark = mark;
    followSystemTimeZone();
    console.log(`[time] the machine's time zone is now ${linkedZone() || "unknown"}`);
    onChange();
  }, 60_000);
  timer.unref();
}
