/**
 * Soniox, real time: POST {base}/v1/auth/temporary-api-key gives a key that
 * opens one socket on the real-time host of the same region.
 *
 * The audio never goes through Allkin: the browser sends it to Soniox itself,
 * which is why the browser needs a key, and why that key is not the service's.
 */
import { t } from "../i18n.js";
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { SpeechError, type RealtimeSession, type SpeechProvider } from "./types.js";

/** How long the temporary key may still open a socket. It only has to be valid
 *  at that moment: a session already open outlives it. */
const KEY_LIFETIME_SECONDS = 120;

/**
 * The real-time address that goes with an API address: api.soniox.com →
 * stt-rt.soniox.com, api.eu.soniox.com → stt-rt.eu.soniox.com. Any other host —
 * a relay, a stand-in used by the tests — serves both on the same address.
 */
export function realtimeUrl(apiBaseUrl: string): string {
  const base = new URL(apiBaseUrl);
  const host = base.hostname.startsWith("api.") ? `stt-rt.${base.hostname.slice(4)}${base.port ? `:${base.port}` : ""}` : base.host;
  return `${base.protocol === "http:" ? "ws" : "wss"}://${host}/transcribe-websocket`;
}

async function openRealtime(service: ServiceConnection, model: string, language: string): Promise<RealtimeSession> {
  const payload = JSON.stringify({ usage_type: "transcribe_websocket", expires_in_seconds: KEY_LIFETIME_SECONDS });
  const { url, headers } = await prepareRequest(service, "/v1/auth/temporary-api-key", {}, "POST", payload);

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: payload,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new SpeechError("unreachable", t("data.speech.unreachable", { label: service.label, detail: error instanceof Error ? error.message : String(error) }));
  }
  if (!res.ok) {
    const detail = `HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`.trim();
    const refused = res.status === 401 || res.status === 403;
    throw new SpeechError(refused ? "refused" : "provider", t(refused ? "data.speech.refused" : "data.speech.provider", { label: service.label, detail }), res.status);
  }
  const granted = (await res.json().catch(() => ({}))) as { api_key?: string };
  if (!granted.api_key) throw new SpeechError("provider", t("data.speech.provider", { label: service.label, detail: "no key in the answer" }), res.status);

  return { protocol: "soniox", wsUrl: realtimeUrl(service.apiBaseUrl!), apiKey: granted.api_key, model, language };
}

export const soniox: SpeechProvider = {
  defaultModel: "stt-rt-v5",
  openRealtime,
};
