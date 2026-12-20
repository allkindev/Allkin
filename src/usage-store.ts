/**
 * Usage accounting per agent: tokens, broken down by model. Two files per
 * agent under ~/.allkin/agents/<id>/:
 *
 *   usage.jsonl — append-only ledger, one line per turn. Source of truth,
 *                 replayable, and the only base of the detail per conversation.
 *   usage.json  — rolled-up aggregate (totals, per model, per day), rewritten
 *                 at every turn. It is the only file the home page reads, and
 *                 it refreshes every 4 s: without it the whole ledger of every
 *                 agent would be walked again at every poll.
 *
 * What is shown is tokens, as the provider reports them. The dollar amount the
 * SDK computes is still recorded (`costUSD`) but never displayed: it is an
 * estimate from the CLI's own price list, wrong for any model the CLI does not
 * know and fictitious with a subscription. Never bring a local price table
 * back — it would drift at the first price change.
 *
 * Version 2 (2026-10-01): version 1 recorded the SDK's counters as they came,
 * and they are cumulative over a query() — every turn counted all the previous
 * ones again. Those files are set aside (usage.v1.json, usage.v1.jsonl) and
 * counting starts afresh; see turnDelta() and archiveLegacyUsage().
 *
 * One writer per file: the supervisor starts one worker per agent, and the
 * parent server only reads.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { ContextFill } from "./context-usage.js";
import { join } from "node:path";
import { agentDir } from "./agents-store.js";
import { ALLKIN_DIR } from "./config.js";

/** Raw counters of one model. Tokens are integers; `costUSD` is the SDK's
 *  estimate, recorded but never shown. */
export interface TokenCounters {
  in: number;
  out: number;
  cacheRead: number;
  cacheCreate: number;
  web: number;
  costUSD: number;
}

/** Compteurs d'un ensemble de tours (tous modèles confondus). */
export interface UsageTotals extends TokenCounters {
  turns: number;
  durationMs: number;
}

/**
 * Un tour. `origin` distingue une conversation normale d'un tour reçu en
 * délégation : les sessions de délégation sont effacées après coup, alors que
 * la dépense, elle, reste réelle et doit rester attribuable.
 */
export interface TurnUsageRecord {
  ts: string;
  sessionId: string;
  origin: "direct" | "delegation";
  /** The AI account the turn ran on (since 2026-10-14; absent before): its
   *  id, its provider, and its label at the time — the figures must outlive
   *  the account. */
  accountId?: string;
  provider?: string;
  accountLabel?: string;
  durationMs: number;
  apiMs: number;
  /** Nombre d'aller-retours modèle dans ce tour (num_turns du SDK). */
  turns: number;
  /** The SDK's estimate for this turn (from total_cost_usd). Never shown. */
  costUSD: number;
  models: Record<string, TokenCounters>;
  /** The share of `models` spent by the sub-agents of this turn (the SDK's
   *  Agent tool), by model. Absent: none ran. */
  subagents?: Record<string, TokenCounters>;
  /** Screenshots of the user's computers sent to the model in this turn
   *  (computers-tool.ts), and an estimate of the input tokens they took the
   *  first time (width × height / 750, the provider's rule of thumb; the
   *  later turns read them from the cache). Absent: none. */
  screens?: ScreenUsage;
  /** How full the model's context was once the turn ended, as the engine
   *  said it (context-usage.ts; since 2026-12-18). Absent: not read. */
  context?: ContextFill;
}

export interface ScreenUsage {
  count: number;
  tokens: number;
}

export interface AgentUsage {
  version: typeof USAGE_VERSION;
  /** Premier tour compté — permet d'afficher « depuis le … » plutôt qu'un total
   *  qu'on croirait historique. Le comptage n'est pas rétroactif. */
  startedAt: string;
  updatedAt: string;
  totals: UsageTotals;
  byModel: Record<string, TokenCounters>;
  /** The share of byModel spent by sub-agents (since 2026-10-09). */
  subagents?: Record<string, TokenCounters>;
  /** The screenshots of the user's computers (since 2026-10-28). */
  screens?: ScreenUsage;
  /** Clé = date locale AAAA-MM-JJ. Plafonné à DAY_RETENTION jours. */
  byDay: Record<string, UsageTotals>;
  /** The same days, per AI account (since 2026-11-24; rebuilt once from the
   *  ledger for what came before). Key: the account's id, or
   *  UNTRACKED_ACCOUNT for the turns written before accounts were recorded. */
  byAccount?: Record<string, AccountUsage>;
}

/** What one AI account consumed through this agent, day by day. */
export interface AccountUsage {
  /** The provider and the label at the last turn: the figures must outlive
   *  the account. `null` for UNTRACKED_ACCOUNT. */
  provider: string | null;
  label: string | null;
  /** Key = local date YYYY-MM-DD, capped at DAY_RETENTION days. */
  byDay: Record<string, UsageTotals>;
}

/** The key of the turns recorded before 2026-10-14, which name no account. */
export const UNTRACKED_ACCOUNT = "-";

/**
 * The first day whose figures can be trusted (local date). Until 2026-11-18 a
 * turn that resumed a conversation — a worker waking, a restart, a right
 * changed — counted the whole conversation again (see recordUsage in
 * runtime/agent-session.ts): the days before hold those extra turns, and
 * nothing rewrites them. The Consumption page says so while it still shows
 * such days. An installation that began after that day has none.
 */
export const USAGE_RELIABLE_SINCE = "2026-11-18";

const USAGE_VERSION = 2;
const DAY_RETENTION = 180;

function usageDir(owner: string): string {
  return agentDir(owner);
}

function usagePath(agentId: string): string {
  return join(usageDir(agentId), "usage.json");
}

function ledgerPath(agentId: string): string {
  return join(usageDir(agentId), "usage.jsonl");
}

const TOKEN_KEYS = ["in", "out", "cacheRead", "cacheCreate", "web"] as const;

/** Everything sent to the model: fresh input plus what went through the cache. */
export function inputTokens(counters: TokenCounters): number {
  return counters.in + counters.cacheRead + counters.cacheCreate;
}

/** Input plus output: the one number used to rank agents and conversations. */
export function tokenVolume(counters: TokenCounters): number {
  return inputTokens(counters) + counters.out;
}

/**
 * What one turn consumed, from two successive snapshots of the SDK's counters.
 *
 * The `result` message carries counters accumulated since the query() opened,
 * not those of the turn: the turn is the difference with the previous
 * snapshot. A model whose counters did not move is left out — the small model
 * the CLI calls once at the start would otherwise show under every turn.
 *
 * A counter going backwards means the SDK started again from zero under us:
 * `current` is then the turn itself.
 */
export function turnDelta(
  current: Record<string, TokenCounters>,
  previous: Record<string, TokenCounters>
): Record<string, TokenCounters> {
  const restarted = Object.entries(previous).some(([model, before]) => {
    const now = current[model];
    return !now || TOKEN_KEYS.some((key) => now[key] < before[key]);
  });

  const delta: Record<string, TokenCounters> = {};
  for (const [model, now] of Object.entries(current)) {
    const before = (restarted ? undefined : previous[model]) ?? emptyCounters();
    const spent: TokenCounters = {
      in: now.in - before.in,
      out: now.out - before.out,
      cacheRead: now.cacheRead - before.cacheRead,
      cacheCreate: now.cacheCreate - before.cacheCreate,
      web: now.web - before.web,
      costUSD: Math.max(0, now.costUSD - before.costUSD),
    };
    if (TOKEN_KEYS.some((key) => spent[key] > 0)) delta[model] = spent;
  }
  return delta;
}

/**
 * Sets aside the files of an earlier version, whose figures were inflated (see
 * the header). They are kept next to the new ones and never read again.
 * Called for every agent when the server starts, before any worker writes, and
 * again by recordTurnUsage() for a session run outside the server.
 */
export function archiveLegacyUsage(agentId: string): void {
  let version: unknown;
  try {
    version = (JSON.parse(readFileSync(usagePath(agentId), "utf-8")) as { version?: unknown } | null)?.version;
  } catch {
    // No aggregate, or an unreadable one: nothing to set aside.
    return;
  }
  if (version === USAGE_VERSION) return;

  const dir = usageDir(agentId);
  try {
    renameSync(usagePath(agentId), join(dir, "usage.v1.json"));
    if (existsSync(ledgerPath(agentId))) renameSync(ledgerPath(agentId), join(dir, "usage.v1.jsonl"));
  } catch (error) {
    console.error(`[usage] ${agentId}: could not archive the previous files: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function emptyCounters(): TokenCounters {
  return { in: 0, out: 0, cacheRead: 0, cacheCreate: 0, web: 0, costUSD: 0 };
}

export function emptyTotals(): UsageTotals {
  return { ...emptyCounters(), turns: 0, durationMs: 0 };
}

export function addCounters(target: TokenCounters, add: TokenCounters): void {
  target.in += add.in;
  target.out += add.out;
  target.cacheRead += add.cacheRead;
  target.cacheCreate += add.cacheCreate;
  target.web += add.web;
  target.costUSD += add.costUSD;
}

/** Somme des compteurs de plusieurs modèles — utile pour agréger un byModel. */
export function sumCounters(entries: Iterable<TokenCounters>): TokenCounters {
  const total = emptyCounters();
  for (const entry of entries) addCounters(total, entry);
  return total;
}

/** Fusionne un byModel dans un autre, en place. */
export function mergeByModel(target: Record<string, TokenCounters>, add: Record<string, TokenCounters>): void {
  for (const [model, counters] of Object.entries(add)) {
    const current = (target[model] ??= emptyCounters());
    addCounters(current, counters);
  }
}

export function mergeTotals(target: UsageTotals, add: UsageTotals): void {
  addCounters(target, add);
  target.turns += add.turns;
  target.durationMs += add.durationMs;
}

/** Date locale AAAA-MM-JJ : les journées de l'utilisateur, pas celles d'UTC. */
export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayKey(): string {
  return localDay(new Date());
}

export function readAgentUsage(agentId: string): AgentUsage | undefined {
  try {
    const parsed = JSON.parse(readFileSync(usagePath(agentId), "utf-8")) as AgentUsage;
    if (!parsed || typeof parsed !== "object" || !parsed.totals) return undefined;
    // An aggregate of an earlier version holds inflated figures: not counted.
    if (parsed.version !== USAGE_VERSION) return undefined;
    return parsed;
  } catch {
    // No file = this agent never consumed anything. The caller must then show
    // a neutral state, not a zero that would read as an agent that ran for
    // nothing.
    return undefined;
  }
}

/** Derniers tours du journal, du plus récent au plus ancien. */
export function readUsageLedger(agentId: string, limit = 50): TurnUsageRecord[] {
  let raw: string;
  try {
    raw = readFileSync(ledgerPath(agentId), "utf-8");
  } catch {
    return [];
  }

  const records: TurnUsageRecord[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as TurnUsageRecord);
    } catch {
      // ligne corrompue, ignorée — comme dans readHistory
    }
  }
  records.reverse();
  return limit > 0 ? records.slice(0, limit) : records;
}

/** Turns of one conversation, in chronological order. Used to replay the
 *  usage under each answer when the conversation is opened again. */
export function readSessionUsage(agentId: string, sessionId: string): TurnUsageRecord[] {
  return readUsageLedger(agentId, 0)
    .filter((record) => record.sessionId === sessionId)
    .reverse();
}

/** Usage per conversation, from the largest volume of tokens to the smallest. */
export function usageBySession(agentId: string): Array<{ sessionId: string; origin: string; totals: UsageTotals }> {
  const bySession = new Map<string, { sessionId: string; origin: string; totals: UsageTotals }>();

  for (const record of readUsageLedger(agentId, 0)) {
    let entry = bySession.get(record.sessionId);
    if (!entry) {
      entry = { sessionId: record.sessionId, origin: record.origin, totals: emptyTotals() };
      bySession.set(record.sessionId, entry);
    }
    mergeTotals(entry.totals, recordToTotals(record));
  }

  return [...bySession.values()].sort((a, b) => tokenVolume(b.totals) - tokenVolume(a.totals));
}

/** What one engine — an account and a model — consumed, over the ledger. */
export interface EngineUsage extends TokenCounters {
  /** `null`: a turn from before the account was written (2026-10-14). */
  accountId: string | null;
  provider: string | null;
  accountLabel: string | null;
  model: string;
  turns: number;
  lastTs: string;
}

/**
 * Usage per engine — an account and a model —, from the largest volume to the
 * smallest, replayed from the ledger (the aggregate knows models, not
 * accounts). Read when an agent's profile opens, never in a poll. Sub-agents
 * are already in each turn's `models`.
 */
export function usageByEngine(agentId: string): EngineUsage[] {
  const engines = new Map<string, EngineUsage>();
  for (const record of readUsageLedger(agentId, 0)) {
    for (const [model, counters] of Object.entries(record.models)) {
      const key = `${record.accountId ?? ""}|${model}`;
      let entry = engines.get(key);
      if (!entry) {
        entry = { ...emptyCounters(), accountId: record.accountId ?? null, provider: record.provider ?? null, accountLabel: record.accountLabel ?? null, model, turns: 0, lastTs: record.ts };
        engines.set(key, entry);
      }
      addCounters(entry, counters);
      entry.turns += 1;
      if (record.ts > entry.lastTs) entry.lastTs = record.ts;
      // The ledger is read newest first: the label kept is the latest one.
    }
  }
  return [...engines.values()].sort((a, b) => tokenVolume(b) - tokenVolume(a));
}

/**
 * Totals of one turn. The estimate comes from `total_cost_usd` and not from the
 * sum of the models, which may round differently.
 */
function recordToTotals(record: TurnUsageRecord): UsageTotals {
  const totals = { ...sumCounters(Object.values(record.models)), turns: 1, durationMs: record.durationMs };
  totals.costUSD = record.costUSD;
  return totals;
}

function pruneDays(byDay: Record<string, UsageTotals>): void {
  const keys = Object.keys(byDay);
  if (keys.length <= DAY_RETENTION) return;
  for (const key of keys.sort().slice(0, keys.length - DAY_RETENTION)) delete byDay[key];
}

/** Adds one turn to the per-account days. */
function addToAccounts(byAccount: Record<string, AccountUsage>, record: TurnUsageRecord): void {
  const key = record.accountId ?? UNTRACKED_ACCOUNT;
  const account = (byAccount[key] ??= { provider: null, label: null, byDay: {} });
  // The latest turn names the account: a label changed since is the one kept.
  if (record.accountId) {
    account.provider = record.provider ?? account.provider;
    account.label = record.accountLabel ?? account.label;
  }
  mergeTotals((account.byDay[localDay(new Date(record.ts))] ??= emptyTotals()), recordToTotals(record));
  pruneDays(account.byDay);
}

/** The per-account days of an agent, replayed from its whole ledger. */
function accountsFromLedger(agentId: string): Record<string, AccountUsage> {
  const byAccount: Record<string, AccountUsage> = {};
  // Oldest first, so the label kept is the latest one.
  for (const record of readUsageLedger(agentId, 0).reverse()) addToAccounts(byAccount, record);
  return byAccount;
}

function writeAgentUsage(agentId: string, usage: AgentUsage): void {
  const tmp = usagePath(agentId) + ".tmp";
  writeFileSync(tmp, JSON.stringify(usage, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, usagePath(agentId));
}

/**
 * Gives an aggregate written before 2026-11-24 its per-account days, from the
 * ledger. Called for every agent when the server starts, before any worker
 * writes; recordTurnUsage() does the same for a session run outside the server.
 */
export function backfillAccountUsage(agentId: string): void {
  const usage = readAgentUsage(agentId);
  if (!usage || usage.byAccount) return;
  try {
    usage.byAccount = accountsFromLedger(agentId);
    writeAgentUsage(agentId, usage);
  } catch (error) {
    console.error(`[usage] ${agentId}: could not rebuild the usage per account: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Enregistre un tour : une ligne au journal, puis l'agrégat réécrit.
 * L'agrégat passe par un fichier temporaire suivi d'un rename — sans ça, un
 * sondage de la page d'accueil tombant pendant l'écriture lirait un JSON tronqué.
 */
export function recordTurnUsage(agentId: string, record: TurnUsageRecord): void {
  const dir = usageDir(agentId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  archiveLegacyUsage(agentId);
  appendFileSync(ledgerPath(agentId), JSON.stringify(record) + "\n", { mode: 0o600 });

  const usage: AgentUsage = readAgentUsage(agentId) ?? {
    version: USAGE_VERSION,
    startedAt: record.ts,
    updatedAt: record.ts,
    totals: emptyTotals(),
    byModel: {},
    byDay: {},
  };

  const turnTotals = recordToTotals(record);
  mergeTotals(usage.totals, turnTotals);
  mergeByModel(usage.byModel, record.models);
  if (record.subagents && Object.keys(record.subagents).length > 0) mergeByModel((usage.subagents ??= {}), record.subagents);
  if (record.screens?.count) {
    const screens = (usage.screens ??= { count: 0, tokens: 0 });
    screens.count += record.screens.count;
    screens.tokens += record.screens.tokens;
  }

  const day = localDay(new Date(record.ts));
  const dayTotals = (usage.byDay[day] ??= emptyTotals());
  mergeTotals(dayTotals, turnTotals);
  pruneDays(usage.byDay);

  // An aggregate from before the per-account days: the ledger, which already
  // holds this turn, gives them whole.
  if (usage.byAccount) addToAccounts(usage.byAccount, record);
  else usage.byAccount = accountsFromLedger(agentId);

  usage.updatedAt = record.ts;
  writeAgentUsage(agentId, usage);
}
