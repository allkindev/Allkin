/**
 * Deepgram: transcription (POST /listen, the audio as the body) and text to
 * speech (POST /speak). Base path /v1, the key with the Token scheme
 * (the service `deepgram` of allkin-services).
 */
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { providerError, sniffMediaExt, type MediaBytes, type TextResult, type TranscribeProvider, type TranscribeRequest, type TtsProvider, type TtsRequest } from "./types.js";

const LABEL = "Deepgram";

async function transcribe(service: ServiceConnection, model: string, request: TranscribeRequest): Promise<TextResult> {
  const query: Record<string, string> = { model, smart_format: "true" };
  if (request.language) query.language = request.language;
  else query.detect_language = "true";
  const { url, headers } = await prepareRequest(service, "/listen", query, "POST", "");
  const res = await fetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": request.file.mime || "application/octet-stream" },
    body: new Uint8Array(request.file.bytes),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw await providerError(res, LABEL);
  const json = (await res.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
  return { text: json.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "" };
}

export const deepgramTranscribe: TranscribeProvider = {
  defaultModel: "nova-3",
  models: [
    { id: "nova-3", label: "Nova-3" },
    { id: "nova-2", label: "Nova-2" },
  ],
  transcribe,
};

async function speak(service: ServiceConnection, model: string, request: TtsRequest): Promise<MediaBytes> {
  const payload = JSON.stringify({ text: request.text });
  const { url, headers } = await prepareRequest(service, "/speak", { model: request.voice || model }, "POST", payload);
  const res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw await providerError(res, LABEL);
  const bytes = Buffer.from(await res.arrayBuffer());
  return { bytes, ext: sniffMediaExt(bytes) ?? "mp3" };
}

/** Deepgram names a voice and a model in one id ("aura-2-thalia-en"). */
export const deepgramTts: TtsProvider = {
  defaultModel: "aura-2-thalia-en",
  models: [
    { id: "aura-2-thalia-en", label: "Aura-2 Thalia (en)" },
    { id: "aura-2-andromeda-en", label: "Aura-2 Andromeda (en)" },
    { id: "aura-2-orion-en", label: "Aura-2 Orion (en)" },
    { id: "aura-2-celeste-es", label: "Aura-2 Celeste (es)" },
  ],
  speak,
};
