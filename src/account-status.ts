/**
 * What a provider itself says of an AI account: the money left on it, what
 * its key spent, a cap and what remains of it. Read from the provider's own
 * documented API with the account's inference key — the only secret Allkin
 * holds for it —, and shown on the Consumption page beside the tokens Allkin
 * counts (usage-store.ts).
 *
 * Only what a provider documents and answers to an ordinary key is read here
 * (2026-11-24):
 *
 *   - OpenRouter    GET /api/v1/key          what this key spent (day, week,
 *                                            month), its cap when it has one;
 *   - DeepSeek      GET /user/balance        the balance, per currency;
 *   - Moonshot      GET /v1/users/me/balance the balance;
 *   - Ollama Cloud  GET /api/balance         the included and purchased
 *                   GET /api/usage           credits, the last 24 h and 30 days.
 *
 * A Claude subscription is not asked anything: its 5-hour and weekly windows
 * are what the engine reports at each call of an agent (see "A Claude
 * subscription" below). Every other provider has no reader: an Anthropic key
 * has no balance endpoint, a local engine has no account, and the
 * undocumented endpoints (Z.ai, MiniMax, Kimi Code) are left out on purpose.
 *
 * Rules:
 *   - an amount shown comes from the provider, in the provider's currency.
 *     Nothing here is computed from a price list of Allkin's;
 *   - a reading never goes to a model and holds no secret; the calls leave
 *     from the server, to the provider's own host, and nothing is logged in
 *     the journal (a reading changes nothing);
 *   - the last reading is kept (~/.allkin/account-status.json) and served as
 *     it is: a provider is asked again at most every ten minutes, or every
 *     minute when the user asks. A reading that fails keeps the last good one
 *     beside the failure;
 *   - the server returns codes and numbers; the interface translates.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAiAccount, listAiAccounts, type AiAccount } from "./ai-accounts.js";
import { ALLKIN_DIR, ensureAllkinDir } from "./config.js";

const STATUS_PATH = join(ALLKIN_DIR, "account-status.json");
const STATUS_VERSION = 1;
/** A provider is not asked again before this, unless the user asks. */
const MIN_AGE_MS = 10 * 60_000;
/** …and not before this even then (Ollama allows ten readings a minute). */
const FORCED_MIN_AGE_MS = 60_000;
const READ_TIMEOUT_MS = 10_000;

/** Money left on the account. `granted` is what the provider gave (a voucher,
 *  the credits a plan includes), `toppedUp` what the user paid in. */
export interface AccountBalance {
  currency: string;
  amount: number;
  granted?: number;
  toppedUp?: number;
}

/** What the provider says was spent. `scope`: this key alone, or the account.
 *  `rolling`: the last 24 hours and 30 days, not the calendar day and month. */
export interface AccountSpend {
  currency: string;
  scope: "key" | "account";
  rolling?: boolean;
  day?: number;
  week?: number;
  month?: number;
  total?: number;
}

/** A cap on the key and what is left of it. */
export interface AccountBudget {
  currency: string;
  limit: number;
  remaining: number;
  /** "daily", "weekly", "monthly", or null: it never resets. */
  reset: string | null;
}

/** The credits a plan includes for the current period. */
export interface AccountAllowance {
  currency: string;
  total: number;
  remaining: number;
  from: string | null;
  until: string | null;
}

/** A window of a plan that is counted in percent: the 5 hours and the 7 days
 *  of a Claude subscription (and their per-model variants), the session and
 *  the week of an older Ollama plan. */
export type AccountWindowKind = "five_hour" | "seven_day" | "seven_day_opus" | "seven_day_sonnet" | "session" | "weekly";

export interface AccountWindow {
  kind: AccountWindowKind;
  usedPercent: number;
  resetsAt: string | null;
  /** The time of its reset has passed since the reading: it starts again
   *  from zero, and nothing newer has been read. */
  renewed?: boolean;
}

/** What the provider itself counted, when it says so (Ollama Cloud). */
export interface ProviderUsage {
  requests: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface AccountReading {
  /** When the provider answered. */
  at: string;
  /** "engine": not asked of the provider — what the engine read in the
   *  headers of an agent's last call on this account (a subscription). */
  source?: "engine";
  /** False: the provider says the account cannot be used (no balance left). */
  available?: boolean;
  freeTier?: boolean;
  balances?: AccountBalance[];
  spend?: AccountSpend;
  budget?: AccountBudget;
  allowance?: AccountAllowance;
  windows?: AccountWindow[];
  /** The provider's own count: the last 24 hours, the last 30 days. */
  usage?: { day?: ProviderUsage; month?: ProviderUsage };
}

export type ReadingFailureCode = "unauthorized" | "refused" | "unreachable" | "unexpected";

export interface ReadingFailure {
  at: string;
  code: ReadingFailureCode;
  /** The HTTP status, when the provider answered. */
  status?: number;
}

export interface AccountStatus {
  accountId: string;
  /** False: nothing can be read for this account, and nothing is tried. */
  supported: boolean;
  /** The last good reading. */
  reading?: AccountReading;
  /** The last attempt failed: `reading`, when there is one, is older. */
  failure?: ReadingFailure;
}

class ReadingError extends Error {
  constructor(
    readonly code: ReadingFailureCode,
    readonly status?: number,
  ) {
    super(code);
  }
}

/* ---- Parsing: a provider's answer is foreign data, read field by field ---- */

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** A number, or a decimal string (DeepSeek sends its amounts as strings). */
function num(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** OpenRouter, GET /api/v1/key: amounts in credits, one credit a US dollar. */
export function parseOpenRouterKey(json: unknown): Omit<AccountReading, "at"> {
  const data = record(record(json)?.data);
  const total = num(data?.usage);
  if (!data || total === undefined) throw new ReadingError("unexpected");
  const reading: Omit<AccountReading, "at"> = {
    spend: {
      currency: "USD",
      scope: "key",
      total,
      ...(num(data.usage_daily) !== undefined ? { day: num(data.usage_daily) } : {}),
      ...(num(data.usage_weekly) !== undefined ? { week: num(data.usage_weekly) } : {}),
      ...(num(data.usage_monthly) !== undefined ? { month: num(data.usage_monthly) } : {}),
    },
    ...(typeof data.is_free_tier === "boolean" ? { freeTier: data.is_free_tier } : {}),
  };
  // `limit` null: the key has no cap, and nothing is left to show.
  const limit = num(data.limit);
  const remaining = num(data.limit_remaining);
  if (limit !== undefined && remaining !== undefined) {
    reading.budget = { currency: "USD", limit, remaining, reset: text(data.limit_reset) };
    reading.available = remaining > 0;
  }
  return reading;
}

/** DeepSeek, GET /user/balance: one entry per currency, amounts as strings. */
export function parseDeepSeekBalance(json: unknown): Omit<AccountReading, "at"> {
  const root = record(json);
  if (!root || !Array.isArray(root.balance_infos)) throw new ReadingError("unexpected");
  const balances: AccountBalance[] = [];
  for (const entry of root.balance_infos) {
    const info = record(entry);
    const amount = num(info?.total_balance);
    const currency = text(info?.currency);
    if (!info || amount === undefined || !currency) continue;
    balances.push({
      currency,
      amount,
      ...(num(info.granted_balance) !== undefined ? { granted: num(info.granted_balance) } : {}),
      ...(num(info.topped_up_balance) !== undefined ? { toppedUp: num(info.topped_up_balance) } : {}),
    });
  }
  if (balances.length === 0) throw new ReadingError("unexpected");
  return { balances, ...(typeof root.is_available === "boolean" ? { available: root.is_available } : {}) };
}

/** Moonshot, GET /v1/users/me/balance: US dollars on api.moonshot.ai. At zero
 *  or below, the provider refuses inference. */
export function parseMoonshotBalance(json: unknown): Omit<AccountReading, "at"> {
  const data = record(record(json)?.data);
  const amount = num(data?.available_balance);
  if (!data || amount === undefined) throw new ReadingError("unexpected");
  return {
    balances: [
      {
        currency: "USD",
        amount,
        ...(num(data.voucher_balance) !== undefined ? { granted: num(data.voucher_balance) } : {}),
        ...(num(data.cash_balance) !== undefined ? { toppedUp: num(data.cash_balance) } : {}),
      },
    ],
    available: amount > 0,
  };
}

/** Ollama Cloud, GET /api/balance: the credits a plan includes for its period
 *  and the purchased ones; an older plan gives two windows in percent left. */
export function parseOllamaBalance(json: unknown): Omit<AccountReading, "at"> {
  const root = record(json);
  const included = record(root?.included);
  const purchased = num(record(root?.purchased)?.balance_usd);
  if (!root || (!included && purchased === undefined)) throw new ReadingError("unexpected");
  const reading: Omit<AccountReading, "at"> = {};
  const includedLeft = num(included?.balance_usd);
  if (includedLeft !== undefined || purchased !== undefined) {
    reading.balances = [
      {
        currency: "USD",
        amount: (includedLeft ?? 0) + (purchased ?? 0),
        ...(includedLeft !== undefined ? { granted: includedLeft } : {}),
        ...(purchased !== undefined ? { toppedUp: purchased } : {}),
      },
    ];
  }
  const allowance = num(included?.allowance_usd);
  if (includedLeft !== undefined && allowance !== undefined) {
    const period = record(included?.period);
    reading.allowance = { currency: "USD", total: allowance, remaining: includedLeft, from: text(period?.from), until: text(period?.until) };
  }
  const windows: AccountWindow[] = [];
  for (const kind of ["session", "weekly"] as const) {
    const window = record(included?.[kind]);
    const left = num(window?.remaining_percent);
    if (!window || left === undefined) continue;
    windows.push({ kind, usedPercent: Math.min(100, Math.max(0, 100 - left)), resetsAt: text(window.resets_at) });
  }
  if (windows.length > 0) reading.windows = windows;
  if (!reading.balances && !reading.windows) throw new ReadingError("unexpected");
  return reading;
}

/** Ollama Cloud, GET /api/usage: the totals of a range. `input_tokens` holds
 *  the cached ones. An older plan has request counts only. */
export function parseOllamaUsage(json: unknown): { usd?: number; usage: ProviderUsage } {
  const totals = record(record(json)?.totals);
  const requests = num(totals?.request_count);
  if (!totals || requests === undefined) throw new ReadingError("unexpected");
  return {
    ...(num(totals.usage_usd) !== undefined ? { usd: num(totals.usage_usd) } : {}),
    usage: {
      requests,
      inputTokens: num(totals.input_tokens) ?? 0,
      cachedInputTokens: num(totals.cached_input_tokens) ?? 0,
      outputTokens: num(totals.output_tokens) ?? 0,
    },
  };
}

/* ---- A Claude subscription: its windows, as the engine reports them ----

   A subscription has no amount: what counts is the share used of its 5-hour
   and 7-day windows. The usage endpoint behind Claude Code's /usage screen
   needs the `user:profile` scope, which a token of `claude setup-token` does
   not carry — but every answer of the model brings the two shares in its
   headers, and the engine hands them over in a `rate_limit_event` (measured
   on 2026-11-24 against a fake API: one event per conversation, then one each
   time a figure moves; nothing with an API key). So nothing is asked: a
   worker relays the event (agent-session.ts), the supervisor records it here,
   and the figures are those of the last call of an agent on the account.

   The two windows come in `unifiedWindows`, a field the engine sends but the
   SDK's public types do not declare: read defensively, and an engine that
   names one window only (`rateLimitType`, `utilization`) still gives that one. */

const ENGINE_WINDOWS: AccountWindowKind[] = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

export interface AccountLimits {
  at: string;
  windows: AccountWindow[];
  /** The engine says the account is refused for now: a window is full. */
  limited: boolean;
}

/** A share between 0 and 1, as the headers give it, in percent. */
const percentOf = (share: number): number => Math.min(100, Math.max(0, Math.round(share * 1000) / 10));
/** A time in seconds since 1970, as the headers give it. */
const epochToIso = (seconds: number | undefined): string | null => (seconds !== undefined && seconds > 0 ? new Date(seconds * 1000).toISOString() : null);

export function parseEngineLimits(info: unknown): Omit<AccountLimits, "at"> | undefined {
  const root = record(info);
  if (!root) return undefined;
  const windows: AccountWindow[] = [];
  const unified = record(root.unifiedWindows);
  for (const kind of ENGINE_WINDOWS) {
    const window = record(unified?.[kind]);
    const share = num(window?.utilization);
    if (!window || share === undefined) continue;
    windows.push({ kind, usedPercent: percentOf(share), resetsAt: epochToIso(num(window.resetsAt)) });
  }
  if (windows.length === 0) {
    const kind = ENGINE_WINDOWS.find((known) => known === root.rateLimitType);
    const share = num(root.utilization);
    if (kind && share !== undefined) windows.push({ kind, usedPercent: percentOf(share), resetsAt: epochToIso(num(root.resetsAt)) });
  }
  const limited = root.status === "rejected";
  // Nothing to keep: no window, and a state that says nothing is wrong.
  if (windows.length === 0 && !limited) return undefined;
  return { windows, limited };
}

/** The limits read while the server runs: the truth, kept on the disk a
 *  moment later (an agent at work brings an event at each call). */
const liveLimits = new Map<string, AccountLimits>();
let limitsFlush: NodeJS.Timeout | undefined;
const LIMITS_FLUSH_MS = 3_000;

/** What the engine just said of a subscription's windows — called by the
 *  supervisor, the one writer, with the account the worker ran on. */
export function recordAccountLimits(accountId: string, info: unknown): void {
  const parsed = parseEngineLimits(info);
  if (!parsed) return;
  // An event that names no window (an older engine, a bare refusal) keeps the
  // windows read before it.
  const windows = parsed.windows.length > 0 ? parsed.windows : (liveLimits.get(accountId)?.windows ?? readStore()[accountId]?.limits?.windows ?? []);
  // Once per account and per run of the server: that the engine does report.
  if (!liveLimits.has(accountId)) console.log(`[account-status] limits of ${accountId} reported by the engine: ${windows.map((w) => `${w.kind} ${w.usedPercent} %`).join(", ") || "no window"}`);
  liveLimits.set(accountId, { at: new Date().toISOString(), windows, limited: parsed.limited });
  limitsFlush ??= setTimeout(flushLimits, LIMITS_FLUSH_MS);
  limitsFlush.unref();
}

function flushLimits(): void {
  limitsFlush = undefined;
  try {
    const store = readStore();
    for (const [id, limits] of liveLimits) store[id] = { ...(store[id] ?? { identity: "" }), limits };
    writeStore(store);
  } catch (error) {
    console.error(`[account-status] could not keep the limits: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The limits of an account as a reading: a window whose reset has passed
 *  starts again from zero — nothing is asked to say so. */
function limitsReading(limits: AccountLimits): AccountReading {
  const now = Date.now();
  const windows = limits.windows.map((window): AccountWindow => (window.resetsAt && Date.parse(window.resetsAt) <= now ? { kind: window.kind, usedPercent: 0, resetsAt: null, renewed: true } : window));
  // Refused, and the window that was full has not started again yet.
  const stillLimited = limits.limited && !windows.some((window) => window.renewed);
  return { at: limits.at, source: "engine", windows, ...(stillLimited ? { available: false } : {}) };
}

/* ---- Reading ---- */

async function getJson(url: string, token: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      redirect: "follow",
    });
  } catch {
    throw new ReadingError("unreachable");
  }
  if (response.status === 401 || response.status === 403) throw new ReadingError("unauthorized", response.status);
  if (!response.ok) throw new ReadingError("refused", response.status);
  try {
    return await response.json();
  } catch {
    throw new ReadingError("unexpected", response.status);
  }
}

type Reader = (token: string) => Promise<Omit<AccountReading, "at">>;

const readOpenRouter: Reader = async (token) => parseOpenRouterKey(await getJson("https://openrouter.ai/api/v1/key", token));
const readDeepSeek: Reader = async (token) => parseDeepSeekBalance(await getJson("https://api.deepseek.com/user/balance", token));
const readMoonshot: Reader = async (token) => parseMoonshotBalance(await getJson("https://api.moonshot.ai/v1/users/me/balance", token));

const readOllamaCloud: Reader = async (token) => {
  const reading = parseOllamaBalance(await getJson("https://ollama.com/api/balance", token));
  // The usage is a bonus: a balance read alone is still a reading.
  const ranges = await Promise.allSettled([
    getJson("https://ollama.com/api/usage?range=24h", token).then(parseOllamaUsage),
    getJson("https://ollama.com/api/usage?range=30d", token).then(parseOllamaUsage),
  ]);
  const [day, month] = ranges.map((range) => (range.status === "fulfilled" ? range.value : undefined));
  if (day || month) {
    reading.usage = { ...(day ? { day: day.usage } : {}), ...(month ? { month: month.usage } : {}) };
    if (day?.usd !== undefined || month?.usd !== undefined) {
      reading.spend = {
        currency: "USD",
        scope: "account",
        rolling: true,
        ...(day?.usd !== undefined ? { day: day.usd } : {}),
        ...(month?.usd !== undefined ? { month: month.usd } : {}),
      };
    }
  }
  return reading;
};

/** Ollama's cloud, as opposed to an Ollama of the user's own. */
function isOllamaCloud(baseUrl: string | undefined): boolean {
  try {
    const host = new URL(baseUrl ?? "").hostname.toLowerCase();
    return host === "ollama.com" || host.endsWith(".ollama.com");
  } catch {
    return false;
  }
}

/** The reader of an account, or nothing: no documented way to read it, or no
 *  key to read it with. */
function readerFor(account: AiAccount): Reader | undefined {
  if (!account.token) return undefined;
  switch (account.provider) {
    case "openrouter":
      return readOpenRouter;
    case "deepseek":
      return readDeepSeek;
    case "moonshot":
      return readMoonshot;
    case "ollama":
      return isOllamaCloud(account.baseUrl) ? readOllamaCloud : undefined;
    default:
      return undefined;
  }
}

/* ---- The last readings, kept on the disk ---- */

interface StoredStatus {
  /** What the reading was made with: another key or address is another account. */
  identity: string;
  reading?: AccountReading;
  failure?: ReadingFailure;
  /** A subscription's windows, as the engine last reported them. */
  limits?: AccountLimits;
}

/** A fingerprint of what a reading depends on; never the secret itself. */
function identityOf(account: AiAccount): string {
  return createHash("sha256").update(JSON.stringify([account.provider, account.baseUrl ?? "", account.token ?? ""])).digest("hex").slice(0, 16);
}

function readStore(): Record<string, StoredStatus> {
  try {
    const parsed = record(JSON.parse(readFileSync(STATUS_PATH, "utf-8")));
    const accounts = parsed?.version === STATUS_VERSION ? record(parsed.accounts) : undefined;
    return (accounts as Record<string, StoredStatus> | undefined) ?? {};
  } catch {
    return {};
  }
}

function writeStore(accounts: Record<string, StoredStatus>): void {
  ensureAllkinDir();
  const tmp = STATUS_PATH + ".tmp";
  writeFileSync(tmp, JSON.stringify({ version: STATUS_VERSION, accounts }, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, STATUS_PATH);
}

/** One reading at a time per account, whoever asks. */
const inFlight = new Map<string, Promise<StoredStatus>>();

function readAccount(account: AiAccount, reader: Reader, previous: StoredStatus | undefined): Promise<StoredStatus> {
  const running = inFlight.get(account.id);
  if (running) return running;
  const identity = identityOf(account);
  const promise = (async (): Promise<StoredStatus> => {
    const at = new Date().toISOString();
    try {
      return { identity, reading: { at, ...(await reader(account.token ?? "")) } };
    } catch (error) {
      const failure: ReadingFailure =
        error instanceof ReadingError ? { at, code: error.code, ...(error.status ? { status: error.status } : {}) } : { at, code: "unexpected" };
      console.error(`[account-status] ${account.provider} (${account.id}): reading failed (${failure.code}${failure.status ? ` ${failure.status}` : ""})`);
      // The last good reading stays, beside the failure.
      return { identity, ...(previous?.reading ? { reading: previous.reading } : {}), failure };
    }
  })().finally(() => inFlight.delete(account.id));
  inFlight.set(account.id, promise);
  return promise;
}

/**
 * What the providers say of every AI account. Served from the last readings;
 * a provider is asked again when its reading is older than ten minutes, or
 * than one minute with `refresh` (the user's button).
 */
export async function accountStatuses({ refresh = false }: { refresh?: boolean } = {}): Promise<AccountStatus[]> {
  const store = readStore();
  const next: Record<string, StoredStatus> = {};
  const maxAge = refresh ? FORCED_MIN_AGE_MS : MIN_AGE_MS;
  let changed = false;

  const statuses = await Promise.all(
    listAiAccounts().map(async ({ id }): Promise<AccountStatus> => {
      const account = getAiAccount(id);
      // A subscription: nothing to ask, the engine's last word on its windows.
      if (account?.provider === "anthropic-account") {
        const limits = liveLimits.get(id) ?? store[id]?.limits;
        next[id] = { identity: "", ...(limits ? { limits } : {}) };
        return { accountId: id, supported: true, ...(limits ? { reading: limitsReading(limits) } : {}) };
      }
      const reader = account ? readerFor(account) : undefined;
      if (!account || !reader) return { accountId: id, supported: false };

      // A reading made with another key or address says nothing of this one.
      const kept = store[id]?.identity === identityOf(account) ? store[id] : undefined;
      const lastAt = kept?.failure?.at ?? kept?.reading?.at;
      const fresh = lastAt !== undefined && Date.now() - Date.parse(lastAt) < maxAge;
      const status = fresh && kept ? kept : await readAccount(account, reader, kept);
      if (status !== kept) changed = true;
      next[id] = status;
      return { accountId: id, supported: true, ...(status.reading ? { reading: status.reading } : {}), ...(status.failure ? { failure: status.failure } : {}) };
    }),
  );

  // The limits recorded while the providers were asked are the newer ones;
  // those of an account that is gone leave with it.
  for (const [id, limits] of liveLimits) {
    if (next[id]) next[id].limits = limits;
    else liveLimits.delete(id);
  }
  // Readings of accounts that are gone, or that lost their reader, leave too.
  if (changed || Object.keys(store).some((id) => !(id in next))) {
    try {
      writeStore(next);
    } catch (error) {
      console.error(`[account-status] could not keep the readings: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return statuses;
}
