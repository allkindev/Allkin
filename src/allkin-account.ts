/**
 * Linked Allkin account — pairs this installation to an account of the Allkin
 * site by a device-authorization flow (RFC 8628). The password and the second
 * factor never pass through Allkin: the user approves from their browser,
 * already signed in to the site. Allkin keeps only an opaque token, its own,
 * in ~/.allkin/config.json (0600, hidden from the agents, stripped from
 * backups because it is named *token) — revocable from either side.
 *
 * What the account opens (2026-10-22): an ACTIVE subscription gives this
 * installation subscriber access — the same as an installation distributed to
 * subscribers (distribution.ts, isSubscriber): the Allkin network, the
 * customer area — and its features (addresses, backup, fleet, priority
 * support) for the services that read them. The site is the judge: only
 * `status: active` opens anything, and a subscription the site has not
 * confirmed for GRACE_MS closes again — a machine cut off from the site must
 * not keep a cancelled offer forever. The account is read again shortly after
 * start, every REFRESH_MS, and each time the settings are opened.
 *
 * The site's address comes from the distribution config (support.consoleUrl);
 * nothing here is a secret. The site's contract is in allkin-site/includes/api.php:
 *
 *   POST {site}/api/link-start.php   {name, version, client: "server"}  → {device_code, user_code,
 *                          verification_uri, verification_uri_complete, interval, expires_in}
 *   POST {site}/api/link-poll.php    {device_code}     → {status}, +{token, account} when approved
 *   POST {site}/api/link-revoke.php  (Bearer)          → {ok}
 *   GET  {site}/api/me.php           (Bearer)          → {ok, account}
 *
 * Only this module keeps the pending device_code (in memory): it is a secret
 * of the moment, never written to disk.
 */
import { hostname } from "node:os";

import { readConfig, writeConfig, type AllkinConfig } from "./config.js";
import { isSubscriber, readDistributionConfig } from "./distribution.js";
import { logEvent } from "./journal.js";
import { fetchSameHost } from "./services-store.js";

const TIMEOUT_MS = 10_000;
/** How long a subscription seen active is trusted without the site confirming it again. */
const GRACE_MS = 7 * 24 * 3600_000;
/** How often the account is read again from the site. */
const REFRESH_MS = 6 * 3600_000;

/** What `code` an error carries, for the route to translate. */
export class AllkinAccountError extends Error {
  constructor(public code: "unconfigured" | "unreachable" | "unavailable" | "refused") {
    super(code);
    this.name = "AllkinAccountError";
  }
}

/** What an offer includes, as the site's plans describe it. */
export interface AllkinAccountFeatures {
  machines: number;
  fleet: boolean;
  priority: boolean;
}

/** The account's public facts, as the site hands them back. Never a secret. */
export interface AllkinAccountInfo {
  email?: string;
  name?: string;
  plan?: string | null;
  planName?: string | null;
  status?: string;
  active?: boolean;
  cycle?: string;
  features?: AllkinAccountFeatures | null;
}

/** The state the interface reads: no token, ever. */
export interface AllkinAccountState extends AllkinAccountInfo {
  connected: boolean;
  /** The subscription opens the paid services: active, and confirmed recently. */
  subscribed: boolean;
  /** Active on the site, but not confirmed for too long: closed until the next check. */
  stale: boolean;
  /** The site's address, for the interface's links. */
  site: string;
  linkedAt?: string;
  checkedAt?: string;
}

/** What `link/start` tells the interface so the user can approve. */
export interface LinkStart {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  interval: number;
  expiresIn: number;
}

type StoredAccount = NonNullable<AllkinConfig["allkinAccount"]>;

/** The pending pairing, kept in memory only (the device_code is a secret). */
interface Pending {
  deviceCode: string;
  userCode: string;
  expiresAt: number;
  interval: number;
}
let pending: Pending | undefined;

/** The site's root, no trailing slash. Empty = the feature is not available. */
function siteUrl(): string {
  return readDistributionConfig().support.consoleUrl.replace(/\/+$/, "");
}

function version(): string {
  return process.env.npm_package_version ?? "0.1.0";
}

/** The label the approval page shows, so the user recognises the machine. */
function installLabel(): string {
  return hostname() || "Allkin";
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

async function call(method: "GET" | "POST", url: string, body?: unknown, bearer?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  try {
    return await fetchSameHost(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new AllkinAccountError("unreachable");
  }
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const data = await res.json().catch(() => ({}));
  return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
}

function featuresFrom(value: unknown): AllkinAccountFeatures | null {
  if (!value || typeof value !== "object") return null;
  const f = value as Record<string, unknown>;
  return {
    machines: Number(f.machines) > 0 ? Number(f.machines) : 0,
    fleet: f.fleet === true,
    priority: f.priority === true,
  };
}

function infoFrom(account: unknown): AllkinAccountInfo {
  const a = (account && typeof account === "object" ? account : {}) as Record<string, unknown>;
  return {
    email: str(a.email),
    name: str(a.name),
    plan: a.plan === null || typeof a.plan === "string" ? (a.plan as string | null) : null,
    planName: a.planName === null || typeof a.planName === "string" ? (a.planName as string | null) : null,
    status: str(a.status),
    active: a.active === true,
    cycle: str(a.cycle),
    features: featuresFrom(a.features),
  };
}

/** Whether the stored account opens the paid services right now. */
function isSubscribed(account: StoredAccount | null | undefined): boolean {
  if (!account?.token || !account.active || account.status !== "active") return false;
  const checked = Date.parse(account.checkedAt ?? account.linkedAt);
  return Number.isFinite(checked) && Date.now() - checked <= GRACE_MS;
}

function stateOf(account: StoredAccount | null | undefined = readConfig().allkinAccount): AllkinAccountState {
  const subscribed = isSubscribed(account);
  return {
    connected: Boolean(account?.token),
    subscribed,
    stale: Boolean(account?.token && account.active && account.status === "active" && !subscribed),
    site: siteUrl(),
    email: account?.email,
    name: account?.name,
    plan: account?.plan ?? null,
    planName: account?.planName ?? null,
    status: account?.status,
    active: account?.active,
    cycle: account?.cycle,
    features: account?.features ?? null,
    linkedAt: account?.linkedAt,
    checkedAt: account?.checkedAt,
  };
}

/** The account's state for the interface — read from the config, no network. */
export function accountState(): AllkinAccountState {
  return stateOf();
}

/**
 * A request to the site on behalf of the linked account (its Bearer token),
 * for the services that ask the site something (machine-sync.ts). Throws
 * AllkinAccountError("unconfigured") when no account is linked.
 */
export async function callSite(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
  const token = readConfig().allkinAccount?.token;
  const base = siteUrl();
  if (!token || !base) throw new AllkinAccountError("unconfigured");
  return call(method, `${base}${path}`, body, token);
}

/**
 * Subscriber access: an installation distributed to subscribers, or one whose
 * linked account has an active subscription, confirmed by the site recently.
 * What reserves something to subscribers asks here, never isSubscriber alone.
 */
export function hasSubscriberAccess(): boolean {
  return isSubscriber() || isSubscribed(readConfig().allkinAccount);
}

/** Starts a pairing: asks the site for a code and where to approve it. */
export async function startLink(): Promise<LinkStart> {
  const base = siteUrl();
  if (!base) throw new AllkinAccountError("unconfigured");
  // `client`: the approval page says it is an Allkin server, not the desktop app.
  const res = await call("POST", `${base}/api/link-start.php`, { name: installLabel(), version: version(), client: "server" });
  // The site answers but cannot serve (maintenance, a failure): not a refusal.
  if (res.status >= 500) throw new AllkinAccountError("unavailable");
  const data = await readJson(res);
  const deviceCode = str(data.device_code);
  const userCode = str(data.user_code);
  if (!res.ok || !deviceCode || !userCode) throw new AllkinAccountError("refused");
  const interval = Number(data.interval) > 0 ? Number(data.interval) : 5;
  const expiresIn = Number(data.expires_in) > 0 ? Number(data.expires_in) : 600;
  pending = { deviceCode, userCode, expiresAt: Date.now() + expiresIn * 1000, interval };
  return {
    userCode,
    verificationUri: str(data.verification_uri) ?? "",
    verificationUriComplete: str(data.verification_uri_complete) ?? str(data.verification_uri) ?? "",
    interval,
    expiresIn,
  };
}

/**
 * One poll of the pending pairing. Returns the raw status
 * (authorization_pending | slow_down | approved | access_denied | expired),
 * plus unreachable on a network blip (the interface keeps waiting). On
 * approval the token is stored and the account's state returned.
 */
export async function pollLink(): Promise<{ status: string; account?: AllkinAccountState }> {
  if (!pending) return { status: "expired" };
  if (Date.now() > pending.expiresAt) {
    pending = undefined;
    return { status: "expired" };
  }
  let res: Response;
  try {
    res = await call("POST", `${siteUrl()}/api/link-poll.php`, { device_code: pending.deviceCode });
  } catch {
    // A transient blip must not lose the pairing: the interface polls again.
    return { status: "unreachable" };
  }
  // Same for a site that answers 5xx (maintenance): the pairing is kept.
  if (res.status >= 500) return { status: "unreachable" };
  const data = await readJson(res);
  const status = str(data.status) ?? "expired";

  if (status === "approved" && str(data.token)) {
    const now = new Date().toISOString();
    const config = readConfig();
    config.allkinAccount = { token: str(data.token)!, ...infoFrom(data.account), linkedAt: now, checkedAt: now };
    writeConfig(config);
    pending = undefined;
    return { status: "approved", account: stateOf(config.allkinAccount) };
  }
  if (status === "access_denied" || status === "expired") pending = undefined;
  return { status };
}

/** Forgets the account here, then asks the site to revoke the token (best effort). */
export async function disconnect(): Promise<AllkinAccountState> {
  const config = readConfig();
  const token = config.allkinAccount?.token;
  pending = undefined;
  if (token) {
    try {
      await call("POST", `${siteUrl()}/api/link-revoke.php`, undefined, token);
    } catch {
      // Already forgotten here; the user can also revoke it from the site.
    }
  }
  const latest = readConfig();
  if (latest.allkinAccount) {
    delete latest.allkinAccount;
    writeConfig(latest);
  }
  return stateOf(null);
}

/**
 * Re-reads the account from the site: refreshes the offer, the status and the
 * features, and notices a token revoked on the other side (401 → forgotten
 * here). A network blip keeps what is already known — until GRACE_MS. The
 * config is read again after the call: a disconnection made meanwhile is never
 * undone by a late answer.
 */
export async function refreshAccount(): Promise<AllkinAccountState> {
  const before = readConfig().allkinAccount;
  if (!before?.token) return stateOf(null);
  let res: Response;
  try {
    res = await call("GET", `${siteUrl()}/api/me.php`, undefined, before.token);
  } catch {
    return stateOf(before);
  }
  const config = readConfig();
  const current = config.allkinAccount;
  if (current?.token !== before.token) return stateOf(current ?? null);

  if (res.status === 401) {
    delete config.allkinAccount;
    writeConfig(config);
    logEvent("allkinAccount.unlinked", { data: { reason: "revoked" } });
    return stateOf(null);
  }
  const data = await readJson(res);
  if (!res.ok || !data.account) return stateOf(current);
  const after: StoredAccount = { ...current, ...infoFrom(data.account), checkedAt: new Date().toISOString() };
  config.allkinAccount = after;
  writeConfig(config);
  if (after.status !== current.status || after.plan !== current.plan || Boolean(after.active) !== Boolean(current.active)) {
    logEvent("allkinAccount.changed", { data: { plan: after.plan ?? null, status: after.status ?? null, from: current.status ?? null } });
  }
  return stateOf(after);
}

/**
 * Reads the account again shortly after start, then every REFRESH_MS: a
 * subscription cancelled or a token revoked on the site closes the services
 * here without waiting for someone to open the settings.
 */
export function startAccountWatch(): void {
  const tick = (): void => {
    try {
      if (!readConfig().allkinAccount) return;
    } catch {
      return;
    }
    refreshAccount().catch((error) => {
      console.warn(`[allkin] account refresh failed: ${error instanceof Error ? error.message : error}`);
    });
  };
  setTimeout(tick, 30_000).unref();
  setInterval(tick, REFRESH_MS).unref();
}
