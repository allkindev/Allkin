/**
 * Cloudflare Workers AI, beyond images (src/image-gen/cloudflare.ts):
 * transcription with Whisper (the audio as the body) and text to speech with
 * MeloTTS (base64 MP3 in the JSON). Free within the daily allowance.
 */
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { providerError, sniffMediaExt, type MediaBytes, type TextResult, type TranscribeProvider, type TranscribeRequest, type TtsProvider, type TtsRequest } from "./types.js";

const LABEL = "Cloudflare";

async function transcribe(service: ServiceConnection, model: string, request: TranscribeRequest): Promise<TextResult> {
  const { url, headers } = await prepareRequest(service, `/run/${model}`, {}, "POST", "");
  const res = await fetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/octet-stream" },
    body: new Uint8Array(request.file.bytes),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw await providerError(res, LABEL);
  const json = (await res.json()) as { result?: { text?: string } };
  return { text: json.result?.text ?? "" };
}

export const cloudflareTranscribe: TranscribeProvider = {
  defaultModel: "@cf/openai/whisper",
  models: [
    { id: "@cf/openai/whisper", label: "Whisper" },
    { id: "@cf/openai/whisper-large-v3-turbo", label: "Whisper large v3 turbo" },
  ],
  transcribe,
};

async function speak(service: ServiceConnection, model: string, request: TtsRequest): Promise<MediaBytes> {
  const payload = JSON.stringify({ prompt: request.text, lang: request.language?.slice(0, 2) || "en" });
  const { url, headers } = await prepareRequest(service, `/run/${model}`, {}, "POST", payload);
  const res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw await providerError(res, LABEL);
  const type = res.headers.get("content-type") ?? "";
  let bytes: Buffer;
  if (type.startsWith("audio/")) bytes = Buffer.from(await res.arrayBuffer());
  else {
    const json = (await res.json()) as { result?: { audio?: string } };
    if (!json.result?.audio) throw new Error(`${LABEL}: no audio in the answer`);
    bytes = Buffer.from(json.result.audio, "base64");
  }
  return { bytes, ext: sniffMediaExt(bytes) ?? "mp3" };
}

export const cloudflareTts: TtsProvider = {
  defaultModel: "@cf/myshell-ai/melotts",
  models: [{ id: "@cf/myshell-ai/melotts", label: "MeloTTS" }],
  speak,
};
