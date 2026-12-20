/**
 * The connection attempt of an AI account: the only test Allkin makes of a
 * key or a token. Nothing about their shape is judged beforehand.
 *
 *   · Claude account: through the CLI, the only one able to present an
 *     account token (anthropic-account.ts);
 *   · Anthropic API and compatible engines: one tiny request to
 *     /v1/messages, whose error body says what is wrong;
 *   · a provider of another format: the same tiny request, through the
 *     translation that will carry the agents' — and with one tool on offer,
 *     since a model that refuses tools is of no use to an agent.
 */
import { TRANSLATED_PROVIDERS, translatedUpstream, type AllkinConfig, type ProviderId } from "./config.js";
import { testAccountConnection } from "./anthropic-account.js";
import { t } from "./i18n.js";
import { callUpstream } from "./translation-gateway/call.js";
import type { GatewayError } from "./translation-gateway/errors.js";
import type { Upstream } from "./translation-gateway/upstreams.js";

export interface EngineTestInput {
  provider: ProviderId;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  token?: string;
  oauthToken?: string;
  /** Claude account: try the account signed in on this machine, not the token. */
  forgetOauthToken?: boolean;
}

/** The short names Allkin offers for Anthropic's models: the Messages API
 *  only knows full ids. The same table as ANTHROPIC_MODELS of web/app.js. */
const ANTHROPIC_ALIASES: Record<string, string> = { sonnet: "claude-sonnet-5", opus: "claude-opus-5-5", haiku: "claude-haiku-4-5" };

/** A model that thinks before it answers can take a while to say its first word. */
const TRANSLATED_TIMEOUT_MS = 40_000;
/** How long the provider may take to start answering the test: less than
 *  the whole time allowed, so that its silence is told apart from the rest. */
const TRANSLATED_ANSWER_WAIT_MS = 30_000;

/**
 * One request to a provider of another format, as an agent's would go: asked
 * for a stream, read to its end. What comes back is the provider's refusal,
 * or nothing when it answered.
 */
async function probe(upstream: Upstream, key: string, model: string, withTool: boolean, signal: AbortSignal): Promise<GatewayError | undefined> {
  const answer = await callUpstream(
    upstream,
    key,
    {
      model,
      max_tokens: 16,
      stream: true,
      messages: [{ role: "user", content: "ping" }],
      ...(withTool ? { tools: [{ name: "ping", description: "Answers a ping.", input_schema: { type: "object", properties: {} } }] } : {}),
    },
    signal,
    { answerWaitMs: TRANSLATED_ANSWER_WAIT_MS },
  );
  if (!answer.ok) return answer.error;
  for await (const event of answer.events) {
    if (event.type !== "error") continue;
    const error = (event.error ?? {}) as { type?: string; message?: string };
    return { status: 502, type: error.type ?? "api_error", message: error.message ?? "" };
  }
  // An answer cut by the time allowed ends without an error of its own: it
  // is no answer.
  signal.throwIfAborted();
  return undefined;
}

async function testTranslated(upstream: Upstream, key: string, model: string | undefined): Promise<{ ok: boolean; message: string }> {
  if (!model) return { ok: false, message: t("http.settings.engine.modelRequired") };
  const signal = AbortSignal.timeout(TRANSLATED_TIMEOUT_MS);
  try {
    const refusal = await probe(upstream, key, model, true, signal);
    if (!refusal) return { ok: true, message: t("http.settings.engine.connected", { model }) };
    const { status, message: detail } = refusal;
    if (refusal.unreachable) return { ok: false, message: t("http.settings.engine.unreachable", { cause: refusal.unreachable }) };
    if (refusal.unsendable) return { ok: false, message: t("http.settings.engine.unsendableKey") };
    // Reached, and silent: neither the key nor the address is at fault.
    if (refusal.silent) return { ok: false, message: t("http.settings.engine.noAnswer", { provider: upstream.label, model, seconds: Math.round(refusal.silent / 1000) }) };
    // A translated provider takes a key, and its field says so.
    if (status === 401 || status === 403) return { ok: false, message: t("http.settings.engine.refusedKey", { status, detail }) };
    if (status === 404) return { ok: false, message: t("http.settings.engine.modelRefused", { model, detail }) };
    // Refused as a request: with the tool only, or whatever is asked?
    if (status === 400 && !(await probe(upstream, key, model, false, signal))) return { ok: false, message: t("http.settings.engine.noTools", { model, detail }) };
    return { ok: false, message: t("http.settings.engine.error", { status, detail }) };
  } catch (error) {
    // Out of time once the provider had taken the request: it began an
    // answer, or refused a first try, and then said nothing more.
    if (signal.aborted) return { ok: false, message: t("http.settings.engine.noAnswer", { provider: upstream.label, model, seconds: Math.round(TRANSLATED_TIMEOUT_MS / 1000) }) };
    return { ok: false, message: t("http.settings.engine.unreachable", { cause: (error as Error).message }) };
  }
}

export async function testEngine(input: EngineTestInput, current: AllkinConfig | undefined): Promise<{ ok: boolean; message: string }> {
  const model = input.model?.trim() || undefined;

  if (input.provider === "anthropic-account") {
    const base = { ...(current ?? ({} as AllkinConfig)), oauthToken: undefined };
    return testAccountConnection(base, input.forgetOauthToken ? undefined : input.oauthToken, model);
  }

  if (TRANSLATED_PROVIDERS[input.provider]) {
    const translated = translatedUpstream(input.provider, input.baseUrl);
    if (!translated) return { ok: false, message: t("http.settings.provider.invalidBaseUrl") };
    return testTranslated(translated, input.token ?? "", model);
  }

  const headers: Record<string, string> = { "content-type": "application/json", "anthropic-version": "2023-06-01" };
  const compatible = input.provider !== "anthropic";
  let baseUrl: string;
  if (compatible) {
    const given = (input.baseUrl ?? "").trim().replace(/\/+$/, "");
    let parsed: URL | undefined;
    try {
      parsed = new URL(given);
    } catch {
      parsed = undefined;
    }
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return { ok: false, message: t("http.settings.provider.invalidBaseUrl") };
    baseUrl = given;
    if (input.token) headers.authorization = `Bearer ${input.token}`;
  } else {
    baseUrl = "https://api.anthropic.com";
    const apiKey = input.apiKey || process.env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) return { ok: false, message: t("http.settings.engine.noKey") };
    headers["x-api-key"] = apiKey;
  }

  const essai = compatible ? model : (ANTHROPIC_ALIASES[model ?? "sonnet"] ?? model);
  if (!essai) return { ok: false, message: t("http.settings.engine.modelRequired") };

  try {
    const reponse = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: essai, max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
      signal: AbortSignal.timeout(20_000),
      redirect: "follow",
    });
    if (reponse.ok) return { ok: true, message: t("http.settings.engine.connected", { model: essai }) };
    // The error body almost always says what is wrong: given as it is.
    const brut = (await reponse.text()).slice(0, 600);
    let detail = brut;
    try {
      const json = JSON.parse(brut);
      detail = json?.error?.message ?? json?.message ?? brut;
    } catch {
      // Not JSON: often a proxy's HTML page. The status is enough then.
      detail = reponse.status === 404 ? t("http.settings.engine.notMessagesEndpoint") : brut.replace(/<[^>]*>/g, " ").trim().slice(0, 200);
    }
    const parModele = /model/i.test(detail);
    const message =
      reponse.status === 401 || reponse.status === 403
        ? t(compatible ? "http.settings.engine.refusedToken" : "http.settings.engine.refusedKey", { status: reponse.status, detail })
        : parModele
          ? t("http.settings.engine.modelRefused", { model: essai, detail })
          : t("http.settings.engine.error", { status: reponse.status, detail });
    return { ok: false, message };
  } catch (error) {
    const cause = error instanceof Error && error.name === "TimeoutError" ? t("http.settings.engine.timeout") : (error as Error).message;
    return { ok: false, message: t("http.settings.engine.unreachable", { cause }) };
  }
}
