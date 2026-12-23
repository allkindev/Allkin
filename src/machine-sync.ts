/**
 * The member area of the Allkin site acts on this machine (2026-10-26): the
 * same actions as the interface (machine.ts), asked from the site — useful
 * precisely when the interface cannot be reached (Tailscale down, a sign-in to
 * do again). The site cannot reach Allkin, behind the user's router: Allkin
 * asks. Every SYNC_MS while an account is linked, it sends its state and the
 * results of the commands it ran, and receives the commands waiting for it
 * (allkin-site/api/machine-sync.php):
 *
 *   POST {site}/api/machine-sync.php (Bearer)
 *     {status: {version, hostname, os, bootedAt, startedAt, rebootRequired,
 *               network: {manager, online}, tailscale: {installed, state,
 *               keyExpiry, authUrl}, remoteActions, actions},
 *      results: [{id, ok, code?, authUrl?}]}
 *     → {ok, interval, commands: [{id, action, createdAt}]}
 *
 * The site queues only what an active subscriber asked, behind its own sign-in
 * and second factor, and lets a command expire after ten minutes: a machine
 * back an hour later never restarts for an old request. Here only the five
 * actions of MACHINE_ACTIONS are known; anything else is refused. Whatever the
 * site sends (2026-11-16, security review), each action runs at most
 * ACTION_MAX_PER_HOUR times per rolling hour — counted in a file, so that the
 * restart it causes does not reset the count —, a command more than
 * COMMAND_MAX_AGE_MS old by this machine's clock is refused, and signing in
 * to Tailscale again needs its own preference, remoteTailscale (off by
 * default): its sign-in address attaches the machine to whoever opens it. With the
 * preference remoteActions off (Settings › Account and security), no command runs and the
 * site is only told so — the version and `remoteActions: false`, every few
 * minutes —, nothing else of the machine.
 *
 * A restart of the machine or of Allkin reports its result before it acts:
 * nobody would report it after.
 */
import { AllkinAccountError, callSite, readSiteJson, refreshAccount } from "./allkin-account.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR, readConfig } from "./config.js";
import { logEvent } from "./journal.js";
import { checkAction, MACHINE_ACTIONS, MachineError, machineState, runAction, type MachineAction } from "./machine.js";
import { preferences } from "./preferences.js";
import { relayState, updateRelay } from "./relay-tunnel.js";

/** The pace while the commands are on; the site may ask for another. */
const SYNC_MS = 30_000;
/** The pace while they are off, or while the site does not know the channel. */
const QUIET_MS = 5 * 60_000;
const SOON_MS = 1000;
/** The site lets a command expire after ten minutes; the margin covers a clock
 *  a few minutes off. */
const COMMAND_MAX_AGE_MS = 15 * 60_000;
/** A site taken over cannot restart the machine in a loop. */
const ACTION_MAX_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;
/** When each action last ran from the member area: in a file, since a restart of
 *  the machine or of Allkin would forget a count kept in memory. */
const RUNS_PATH = join(ALLKIN_DIR, "remote-actions.json");

interface Result {
  id: number;
  ok: boolean;
  code?: string;
  authUrl?: string;
}

interface Command {
  id: number;
  action: MachineAction;
}

let results: Result[] = [];
const queue: Command[] = [];
let failures = 0;
let working = false;

function version(): string {
  return process.env.npm_package_version ?? "0.1.0";
}

function isAction(value: unknown): value is MachineAction {
  return MACHINE_ACTIONS.includes(value as MachineAction);
}

/** The runs of each action within the last hour. A time ahead of the clock (the
 *  clock set back) is dropped rather than kept until the clock catches up. */
function recentRuns(): Record<string, number[]> {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(RUNS_PATH, "utf8"));
  } catch {
    // No file yet (nothing ran from the site), or unreadable: nothing counted.
    return {};
  }
  const now = Date.now();
  const runs: Record<string, number[]> = {};
  for (const [action, times] of Object.entries(data && typeof data === "object" ? data : {})) {
    runs[action] = (Array.isArray(times) ? times : []).filter(
      (at): at is number => typeof at === "number" && at > now - HOUR_MS && at <= now,
    );
  }
  return runs;
}

/** Counts one run of this action, or refuses it when the last hour holds enough. */
function takeRun(action: MachineAction): boolean {
  const runs = recentRuns();
  const times = runs[action] ?? [];
  if (times.length >= ACTION_MAX_PER_HOUR) return false;
  runs[action] = [...times, Date.now()];
  try {
    writeFileSync(RUNS_PATH, JSON.stringify(runs) + "\n", { mode: 0o600 });
  } catch (error) {
    // The limit protects the machine; failing to write it must not block the action.
    console.warn(`[machine] count of the remote actions not saved: ${error instanceof Error ? error.message : error}`);
  }
  return true;
}

/** A command refused on this side, before it runs: told to the site and logged. */
function refuse(id: number, action: MachineAction, code: string): void {
  results.push({ id, ok: false, code });
  logEvent("machine.action.failed", { data: { action, via: "account", errorCode: code } });
}

function codeOf(error: unknown): string {
  if (error instanceof MachineError) return error.code;
  return "failed";
}

/** What the site is told of the machine: everything the member area shows,
 *  or — the commands off — only that they are. */
async function statusForSite(): Promise<Record<string, unknown>> {
  // The address on the site (relay-tunnel.ts) is told either way: the member area says why it does not answer.
  const relay = { remoteAddress: preferences().remoteAddress, relay: relayState() };
  if (!preferences().remoteActions) return { version: version(), remoteActions: false, ...relay };
  const state = await machineState();
  // Without remoteTailscale the site never sees a sign-in address, nor is offered the action.
  const tailscaleFromSite = preferences().remoteTailscale;
  return {
    version: state.allkin.version,
    hostname: state.hostname,
    os: state.os,
    bootedAt: state.bootedAt,
    startedAt: state.allkin.startedAt,
    rebootRequired: state.rebootRequired,
    network: state.network,
    tailscale: tailscaleFromSite ? state.tailscale : { ...state.tailscale, authUrl: "" },
    remoteActions: true,
    actions: tailscaleFromSite ? state.actions : state.actions.filter((action) => action !== "reconnect-tailscale"),
    ...relay,
  };
}

/** One exchange with the site: the state and the results go, the commands
 *  waiting come back into the queue. Returns the delay before the next one. */
async function exchange(): Promise<number> {
  if (!readConfig().allkinAccount?.token) {
    updateRelay(null);
    return SYNC_MS;
  }
  const sent = results;
  results = [];
  let res: Response;
  try {
    res = await callSite("POST", "/api/machine-sync.php", { status: await statusForSite(), results: sent });
  } catch (error) {
    results = [...sent, ...results];
    if (error instanceof AllkinAccountError && error.code === "unconfigured") return SYNC_MS;
    failures += 1;
    return Math.min(QUIET_MS, SYNC_MS * 2 ** Math.min(failures, 4));
  }
  // The token revoked on the site: refreshAccount forgets the account here.
  if (res.status === 401) {
    updateRelay(null);
    await refreshAccount().catch(() => {});
    return SYNC_MS;
  }
  // A site without this channel yet: asked again now and then.
  if (res.status === 404) return QUIET_MS;
  if (!res.ok) {
    results = [...sent, ...results];
    failures += 1;
    return Math.min(QUIET_MS, SYNC_MS * 2 ** Math.min(failures, 4));
  }
  failures = 0;
  const data = (await readSiteJson(res)) as { interval?: unknown; commands?: unknown; relay?: { url?: unknown } | null };
  // The relay the site names when the machine has an address; nothing, and the tunnel closes.
  updateRelay(data.relay && typeof data.relay === "object" ? data.relay.url : null);
  const remote = preferences().remoteActions;
  for (const command of Array.isArray(data.commands) ? data.commands.slice(0, 5) : []) {
    const id = Number((command as { id?: unknown })?.id);
    if (!Number.isSafeInteger(id) || id <= 0 || queue.some((queued) => queued.id === id)) continue;
    const action = (command as { action?: unknown }).action;
    const createdAt = Date.parse(String((command as { createdAt?: unknown }).createdAt ?? ""));
    if (!remote) results.push({ id, ok: false, code: "disabled" });
    else if (!isAction(action)) results.push({ id, ok: false, code: "unknown-action" });
    else if (action === "reconnect-tailscale" && !preferences().remoteTailscale) refuse(id, action, "disabled");
    else if (!Number.isFinite(createdAt) || Date.now() - createdAt > COMMAND_MAX_AGE_MS) refuse(id, action, "too-old");
    else if (!takeRun(action)) refuse(id, action, "too-many");
    else queue.push({ id, action });
  }
  const interval = Number(data.interval) * 1000;
  // The address switched on, the site's answer opens or closes the tunnel within an exchange.
  if (!remote) return preferences().remoteAddress ? SYNC_MS : QUIET_MS;
  return Number.isFinite(interval) && interval >= 15_000 ? Math.min(interval, QUIET_MS) : SYNC_MS;
}

/** Runs the commands received, one at a time. */
async function drain(): Promise<void> {
  while (queue.length) {
    const command = queue.shift() as Command;
    const { id, action } = command;
    console.log(`[machine] the member area asks: ${action}`);
    if (action === "reboot" || action === "restart-allkin") {
      try {
        await checkAction(action);
      } catch (error) {
        results.push({ id, ok: false, code: codeOf(error) });
        logEvent("machine.action.failed", { data: { action, via: "account", errorCode: codeOf(error) } });
        continue;
      }
      // Reported first: the restart ends this process.
      results.push({ id, ok: true });
      await exchange().catch(() => SYNC_MS);
      try {
        await runAction(action, "account");
      } catch (error) {
        logEvent("machine.action.failed", { data: { action, via: "account", errorCode: codeOf(error) } });
      }
      return;
    }
    try {
      const outcome = await runAction(action, "account");
      results.push({ id, ok: true, ...(outcome.authUrl ? { authUrl: outcome.authUrl } : {}) });
    } catch (error) {
      results.push({ id, ok: false, code: codeOf(error) });
      if (!(error instanceof MachineError) || error.code !== "failed") {
        // A failure of the machine is already written by machine.ts.
        logEvent("machine.action.failed", { data: { action, via: "account", errorCode: codeOf(error) } });
      }
    }
  }
}

/** Starts the exchanges with the site; they run while an account is linked. */
export function startMachineSync(): void {
  const tick = async (): Promise<void> => {
    let next = SYNC_MS;
    if (!working) {
      working = true;
      try {
        next = await exchange();
        if (queue.length) {
          await drain();
          next = SOON_MS;
        } else if (results.length) next = SOON_MS;
      } catch (error) {
        console.warn(`[machine] exchange with the site failed: ${error instanceof Error ? error.message : error}`);
      } finally {
        working = false;
      }
    }
    setTimeout(() => void tick(), next).unref();
  };
  setTimeout(() => void tick(), 20_000).unref();
}
