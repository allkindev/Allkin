/**
 * The connection attempt of an AI account: the only test Allkin makes of a
 * key or a token. Nothing about their shape is judged beforehand.
 *
 *   · Claude account: through the CLI, the only one able to present an
 *     account token (anthropic-account.ts);
 *   · Anthropic API and compatible engines: one tiny request to
 *     /v1/messages, whose error body says what is wrong.
 */
import type { AllkinConfig, ProviderId } from "./config.js";
import { testAccountConnection } from "./anthropic-account.js";
import { t } from "./i18n.js";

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

export async function testEngine(input: EngineTestInput, current: AllkinConfig | undefined): Promise<{ ok: boolean; message: string }> {
  const model = input.model?.trim() || undefined;

  if (input.provider === "anthropic-account") {
    const base = { ...(current ?? ({} as AllkinConfig)), oauthToken: undefined };
    return testAccountConnection(base, input.forgetOauthToken ? undefined : input.oauthToken, model);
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
