/**
 * OpenAI: images (POST /images/generations), text to speech (POST
 * /audio/speech) and transcription (POST /audio/transcriptions, a multipart
 * upload). Base path /v1, a bearer key — the service `openai` of allkin-services.
 */
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { sniffImageExt, type GeneratedImage, type ImageProvider, type ImageRequest } from "../image-gen/types.js";
import { multipart, providerError, sniffMediaExt, type MediaBytes, type TextResult, type TranscribeProvider, type TranscribeRequest, type TtsProvider, type TtsRequest } from "./types.js";

const LABEL = "OpenAI";

const IMAGE_SIZES = { square: "1024x1024", portrait: "1024x1536", landscape: "1536x1024" } as const;

async function generateImage(service: ServiceConnection, model: string, request: ImageRequest): Promise<GeneratedImage> {
  const dalle = model.startsWith("dall-e");
  const payload = JSON.stringify({
    model,
    prompt: request.prompt,
    n: 1,
    size: dalle ? (request.shape === "square" ? "1024x1024" : request.shape === "portrait" ? "1024x1792" : "1792x1024") : IMAGE_SIZES[request.shape],
    ...(dalle ? { response_format: "b64_json" } : {}),
  });
  const { url, headers } = await prepareRequest(service, "/images/generations", {}, "POST", payload);
  const res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw await providerError(res, LABEL);
  const json = (await res.json()) as { data?: { b64_json?: string }[] };
  const b64 = json.data?.[0]?.b64_json;
  if (!b64) throw new Error(`${LABEL}: no image in the answer`);
  const bytes = Buffer.from(b64, "base64");
  const ext = sniffImageExt(bytes);
  if (!ext) throw new Error(`${LABEL}: the answer is not a readable image`);
  return { bytes, ext };
}

export const openaiImages: ImageProvider = {
  defaultModel: "gpt-image-1",
  models: [
    { id: "gpt-image-1", label: "GPT Image 1" },
    { id: "gpt-image-1-mini", label: "GPT Image 1 mini" },
    { id: "dall-e-3", label: "DALL·E 3" },
  ],
  generate: generateImage,
};

async function speak(service: ServiceConnection, model: string, request: TtsRequest): Promise<MediaBytes> {
  const payload = JSON.stringify({ model, input: request.text, voice: request.voice || "alloy", response_format: "mp3" });
  const { url, headers } = await prepareRequest(service, "/audio/speech", {}, "POST", payload);
  const res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw await providerError(res, LABEL);
  const bytes = Buffer.from(await res.arrayBuffer());
  return { bytes, ext: sniffMediaExt(bytes) ?? "mp3" };
}

export const openaiTts: TtsProvider = {
  defaultModel: "gpt-4o-mini-tts",
  models: [
    { id: "gpt-4o-mini-tts", label: "GPT-4o mini TTS" },
    { id: "tts-1", label: "TTS-1" },
    { id: "tts-1-hd", label: "TTS-1 HD" },
  ],
  defaultVoice: "alloy",
  voices: ["alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"].map((id) => ({ id, label: id })),
  speak,
};

async function transcribe(service: ServiceConnection, model: string, request: TranscribeRequest): Promise<TextResult> {
  const { url, headers } = await prepareRequest(service, "/audio/transcriptions", {}, "POST", "");
  const body = multipart({ model, response_format: "json", ...(request.language ? { language: request.language } : {}) }, request.file);
  const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw await providerError(res, LABEL);
  const json = (await res.json()) as { text?: string };
  return { text: json.text ?? "" };
}

export const openaiTranscribe: TranscribeProvider = {
  defaultModel: "gpt-4o-mini-transcribe",
  models: [
    { id: "gpt-4o-mini-transcribe", label: "GPT-4o mini transcribe" },
    { id: "gpt-4o-transcribe", label: "GPT-4o transcribe" },
    { id: "whisper-1", label: "Whisper" },
  ],
  transcribe,
};
