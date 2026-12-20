/**
 * AI accounts: the credentials Allkin may run its agents with, kept as a list
 * (Settings › Agents › AI provider). One of them is active; the others wait, ready to
 * be picked without typing anything again.
 *
 * An account is one provider (ProviderId) with its secret and its settings:
 * a key for the Anthropic API, a one-year token for a Claude account (or
 * nothing: the account `claude login` left on this machine), an address, a
 * token and a model for the compatible engines (OpenRouter, DeepSeek, Ollama,
 * LM Studio, custom…).
 *
 * The rest of Allkin keeps reading the engine the historical way — `authMode`,
 * `apiKey`, `oauthToken`, `engine`, `model` in config.json (resolveApiKeyEnv,
 * activeProvider…). Those fields are the PROJECTION of the active account:
 * activating an account writes them, and nothing else does. A configuration
 * written before the list existed is migrated once, from those same fields.
 */
import { randomBytes } from "node:crypto";
import { activeProvider, PROVIDER_BASE_URLS, PROVIDER_IDS, readConfig, searchesTheWeb, writeConfig, type AllkinConfig, type ProviderId } from "./config.js";
import { readMachineAccount } from "./anthropic-account.js";
import { t } from "./i18n.js";

export interface AiAccount {
  id: string;
  provider: ProviderId;
  label: string;
  createdAt: string;
  /** Compatible engines: the root of the API. */
  baseUrl?: string;
  model?: string;
  /** The secret, by provider: never sent to the browser. */
  apiKey?: string;
  oauthToken?: string;
  token?: string;
  lastTest?: { ok: boolean; at: string; message: string };
}

/** What the interface sees: whether there is a secret, never which. */
export type RedactedAiAccount = Omit<AiAccount, "apiKey" | "oauthToken" | "token"> & {
  hasSecret: boolean;
  active: boolean;
};

export class AiAccountError extends Error {
  constructor(
    message: string,
    public status = 400,
    public field?: string,
  ) {
    super(message);
  }
}

const LABEL_MAX = 60;
const PROVIDER_LABELS: Record<ProviderId, string> = {
  anthropic: "Anthropic",
  "anthropic-account": "Claude",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  zai: "Z.ai",
  moonshot: "Moonshot",
  minimax: "MiniMax",
  nvidia: "NVIDIA",
  groq: "Groq",
  openai: "OpenAI",
  gemini: "Gemini",
  mistral: "Mistral",
  xai: "xAI",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  litellm: "LiteLLM",
  custom: "API",
  "openai-format": "API",
};

const newId = () => `acc-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

/** The projection of an account: what `authMode`, `apiKey`… must hold for it. */
function project(config: AllkinConfig, account: AiAccount): void {
  delete config.engine;
  delete config.apiKey;
  delete config.oauthToken;
  if (account.provider === "anthropic") {
    if (account.apiKey) config.apiKey = account.apiKey;
    config.authMode = account.apiKey ? "apiKey" : "env";
  } else if (account.provider === "anthropic-account") {
    if (account.oauthToken) config.oauthToken = account.oauthToken;
    config.authMode = "oauth";
  } else {
    config.authMode = "env";
    config.engine = { provider: account.provider, mode: "compatible", baseUrl: account.baseUrl, ...(account.token ? { token: account.token } : {}) };
  }
  if (account.model) config.model = account.model;
  else delete config.model;
  // The per-provider memory the onboarding chooser still reads.
  config.providers = {
    ...config.providers,
    [account.provider]: { ...(account.baseUrl ? { baseUrl: account.baseUrl } : {}), ...(account.model ? { model: account.model } : {}), ...(account.token ? { token: account.token } : {}) },
  };
}

/**
 * The configuration the agents of `accountId` run with: the projection of
 * that account over a copy of `config`, the stored configuration left as it
 * is. Absent, unknown, or already the account in use, the account gives
 * `config` itself — the default. Nothing of it on a gateway: the distributor's
 * gateway is the only engine there.
 */
/** Whether the engine of an agent on this account can search the web (searchesTheWeb). */
export function accountSearchesTheWeb(accountId: string | undefined): boolean {
  return searchesTheWeb(configForAccount(readConfig(), accountId));
}

export function configForAccount(config: AllkinConfig, accountId: string | undefined): AllkinConfig {
  if (!accountId || config.authMode === "gateway" || accountId === config.activeAccountId) return config;
  const account = config.accounts?.find((a) => a.id === accountId);
  if (!account) return config;
  const copy: AllkinConfig = { ...config, providers: { ...config.providers } };
  project(copy, account);
  return copy;
}

/** The configuration an account being written would run with — the window of
 *  an account, before it is saved: its models are listed from it. */
export function configForDraft(config: AllkinConfig, draft: Omit<AiAccount, "id" | "label" | "createdAt">): AllkinConfig {
  const copy: AllkinConfig = { ...config, providers: { ...config.providers } };
  project(copy, { ...draft, id: "draft", label: "", createdAt: "" });
  return copy;
}

/** The account an agent runs on, named: its own, else the active one. What
 *  a turn's usage is written under (2026-10-14), so a change of account or of
 *  provider keeps the figures apart. */
export function accountInForce(config: AllkinConfig, accountId: string | undefined): { id: string; provider: string; label: string } | null {
  const accounts = config.accounts ?? [];
  const account = (accountId ? accounts.find((a) => a.id === accountId) : undefined) ?? accounts.find((a) => a.id === config.activeAccountId) ?? accounts[0];
  return account ? { id: account.id, provider: account.provider, label: account.label } : null;
}

/** What an account's agents run on: its provider, its address, its secrets, its model. */
function accountIdentity(account: AiAccount): string {
  return JSON.stringify([account.provider, account.baseUrl ?? "", account.apiKey ?? "", account.oauthToken ?? "", account.token ?? "", account.model ?? ""]);
}

/** What the running agents depend on: the engine, with its credentials. */
export function engineIdentity(config: AllkinConfig = readConfig()): string {
  return JSON.stringify([config.authMode, config.apiKey ?? "", config.oauthToken ?? "", config.engine ?? null]);
}

/**
 * A configuration from before the list: its providers become accounts, the
 * active one first. Written once; a later read finds the list.
 */
export function migrateAccounts(config: AllkinConfig): AllkinConfig {
  if (Array.isArray(config.accounts)) return config;
  const accounts: AiAccount[] = [];
  const active = activeProvider(config);
  for (const provider of PROVIDER_IDS) {
    const saved = config.providers?.[provider] ?? {};
    const isActive = provider === active;
    const secret =
      provider === "anthropic" ? config.apiKey : provider === "anthropic-account" ? config.oauthToken : (saved.token ?? (isActive ? config.engine?.token : undefined));
    const baseUrl = saved.baseUrl ?? (isActive ? config.engine?.baseUrl : undefined);
    const known = Boolean(secret) || Boolean(baseUrl) || Boolean(saved.model) || isActive;
    if (!known) continue;
    if (provider === "anthropic" && !secret && !isActive) continue;
    accounts.push({
      id: newId(),
      provider,
      label: PROVIDER_LABELS[provider],
      createdAt: config.createdAt,
      ...(baseUrl ? { baseUrl } : {}),
      ...((saved.model ?? (isActive ? config.model : undefined)) ? { model: saved.model ?? config.model } : {}),
      ...(provider === "anthropic" && secret ? { apiKey: secret } : {}),
      ...(provider === "anthropic-account" && secret ? { oauthToken: secret } : {}),
      ...(provider !== "anthropic" && provider !== "anthropic-account" && secret ? { token: secret } : {}),
    });
  }
  config.accounts = accounts;
  const first = accounts.find((a) => a.provider === active);
  if (first) config.activeAccountId = first.id;
  writeConfig(config);
  return config;
}

/**
 * The end of the first setup (2026-11-15): the accounts that hold no
 * credentials leave — on a blank machine, the one the migration above writes
 * for the default provider, which stayed in the list beside the provider
 * chosen. The account in use stays (`keepActive`: an Anthropic key of the
 * service's environment, a Claude account signed in on the machine are
 * credentials Allkin does not store) — except when Allkin starts without an
 * AI provider: the list is then empty, and the first account added becomes
 * the one in use (addAiAccount). Works on the configuration it is given: the
 * caller writes it.
 */
export function dropEmptyAccounts(config: AllkinConfig, { keepActive }: { keepActive: boolean }): void {
  config.accounts = (config.accounts ?? []).filter(
    (a) => a.apiKey || a.oauthToken || a.token || a.baseUrl || (keepActive && a.id === config.activeAccountId),
  );
  if (!config.accounts.some((a) => a.id === config.activeAccountId)) delete config.activeAccountId;
}

function redact(account: AiAccount, activeId: string | undefined): RedactedAiAccount {
  const { apiKey, oauthToken, token, ...rest } = account;
  return { ...rest, hasSecret: Boolean(apiKey || oauthToken || token), active: account.id === activeId };
}

export function listAiAccounts(): RedactedAiAccount[] {
  const config = migrateAccounts(readConfig());
  return (config.accounts ?? []).map((a) => redact(a, config.activeAccountId));
}

export function getAiAccount(id: string): AiAccount | undefined {
  return migrateAccounts(readConfig()).accounts?.find((a) => a.id === id);
}

export interface AiAccountInput {
  provider?: unknown;
  label?: unknown;
  baseUrl?: unknown;
  model?: unknown;
  apiKey?: unknown;
  oauthToken?: unknown;
  token?: unknown;
  /** Claude account: drop the stored token, the machine's account serves. */
  forgetOauthToken?: unknown;
  /** Compatible engines: "-" drops the stored token (a local Ollama). */
}

/** A pasted secret: the whitespace a terminal inserts when a long line wraps
 *  is removed; nothing else is judged, the connection attempt decides. */
const secretText = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, "") : "");
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function fail(field: string, key: Parameters<typeof t>[0] = "stores.accounts.invalid"): never {
  throw new AiAccountError(t(key, { field }), 400, field);
}

/** Checks the fields of an account; `previous` keeps what is not sent (secrets first). */
function parseAccount(input: AiAccountInput, previous?: AiAccount): Omit<AiAccount, "id" | "createdAt"> {
  const provider = (input.provider ?? previous?.provider) as ProviderId;
  if (!PROVIDER_IDS.includes(provider)) fail("provider");
  const label = (input.label === undefined ? previous?.label : text(input.label)) || PROVIDER_LABELS[provider];
  if (label.length > LABEL_MAX) fail("label");
  const model = input.model === undefined ? (previous?.model ?? "") : text(input.model);
  const account: Omit<AiAccount, "id" | "createdAt"> = { provider, label, ...(model ? { model } : {}), ...(previous?.lastTest ? { lastTest: previous.lastTest } : {}) };

  if (provider === "anthropic") {
    const apiKey = secretText(input.apiKey) || previous?.apiKey;
    if (!apiKey && !process.env.ANTHROPIC_API_KEY?.trim()) fail("apiKey", "stores.accounts.keyRequired");
    if (apiKey) account.apiKey = apiKey;
  } else if (provider === "anthropic-account") {
    const forget = input.forgetOauthToken === true;
    const oauthToken = secretText(input.oauthToken) || (forget ? undefined : previous?.oauthToken);
    if (!oauthToken && !readMachineAccount()) fail("oauthToken", "stores.accounts.tokenRequired");
    if (oauthToken) account.oauthToken = oauthToken;
  } else {
    const baseUrl = PROVIDER_BASE_URLS[provider] ?? text(input.baseUrl ?? previous?.baseUrl).replace(/\/+$/, "");
    let parsed: URL | undefined;
    try {
      parsed = new URL(baseUrl);
    } catch {
      parsed = undefined;
    }
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) fail("baseUrl", "stores.accounts.invalidBaseUrl");
    if (!model) fail("model", "stores.accounts.modelRequired");
    const given = text(input.token);
    const token = given === "-" ? undefined : secretText(given) || previous?.token;
    if (PROVIDER_BASE_URLS[provider] && !token) fail("token", "stores.accounts.keyRequired");
    account.baseUrl = baseUrl;
    if (token) account.token = token;
  }
  return account;
}

export function addAiAccount(input: AiAccountInput): RedactedAiAccount {
  const config = migrateAccounts(readConfig());
  const account: AiAccount = { id: newId(), createdAt: new Date().toISOString(), ...parseAccount(input) };
  config.accounts = [...(config.accounts ?? []), account];
  // The machine was started without an AI provider: it has one now.
  delete config.withoutProvider;
  // The first account there is: the one in use, there is no other.
  if (!config.activeAccountId) {
    config.activeAccountId = account.id;
    project(config, account);
  }
  writeConfig(config);
  return redact(account, config.activeAccountId);
}

/** Updates an account; when it is the active one, the projection follows.
 *  Returns whether the engine the agents run on changed — the default one
 *  (`engineChanged`), and this account's own (`accountChanged`, for the
 *  agents pinned to it). */
export function updateAiAccount(id: string, input: AiAccountInput): { account: RedactedAiAccount; engineChanged: boolean; accountChanged: boolean } {
  const config = migrateAccounts(readConfig());
  const index = (config.accounts ?? []).findIndex((a) => a.id === id);
  if (index < 0) throw new AiAccountError(t("stores.accounts.notFound"), 404);
  const previous = config.accounts![index];
  const account: AiAccount = { ...previous, ...parseAccount(input, previous) };
  // A secret dropped on purpose does not come back from `previous`.
  if (input.forgetOauthToken === true && !secretText(input.oauthToken)) delete account.oauthToken;
  if (text(input.token) === "-") delete account.token;
  config.accounts![index] = account;
  const before = engineIdentity(config);
  if (config.activeAccountId === id) project(config, account);
  writeConfig(config);
  return {
    account: redact(account, config.activeAccountId),
    engineChanged: engineIdentity(config) !== before,
    accountChanged: accountIdentity(account) !== accountIdentity(previous),
  };
}

export function removeAiAccount(id: string): void {
  const config = migrateAccounts(readConfig());
  if (!(config.accounts ?? []).some((a) => a.id === id)) throw new AiAccountError(t("stores.accounts.notFound"), 404);
  if (config.activeAccountId === id) throw new AiAccountError(t("stores.accounts.removeActive"), 409);
  config.accounts = config.accounts!.filter((a) => a.id !== id);
  writeConfig(config);
}

/** Makes an account the one in use. Returns whether the engine changed. */
export function activateAiAccount(id: string): { account: RedactedAiAccount; engineChanged: boolean } {
  const config = migrateAccounts(readConfig());
  const account = (config.accounts ?? []).find((a) => a.id === id);
  if (!account) throw new AiAccountError(t("stores.accounts.notFound"), 404);
  const before = engineIdentity(config);
  config.activeAccountId = id;
  project(config, account);
  writeConfig(config);
  return { account: redact(account, id), engineChanged: engineIdentity(config) !== before };
}

export function recordAccountTest(id: string, ok: boolean, message: string): void {
  const config = migrateAccounts(readConfig());
  const account = (config.accounts ?? []).find((a) => a.id === id);
  if (!account) return;
  account.lastTest = { ok, at: new Date().toISOString(), message: message.slice(0, 300) };
  writeConfig(config);
}

/**
 * The onboarding (one chooser, one provider) and the historical route: the
 * account of that provider is created or updated, then activated.
 */
export function upsertProviderAccount(input: AiAccountInput): { account: RedactedAiAccount; engineChanged: boolean } {
  const config = migrateAccounts(readConfig());
  const provider = input.provider as ProviderId;
  const existing = (config.accounts ?? []).find((a) => a.provider === provider);
  if (existing) {
    updateAiAccount(existing.id, input);
    return activateAiAccount(existing.id);
  }
  const added = addAiAccount(input);
  return activateAiAccount(added.id);
}
