/**
 * ElevenLabs: text to speech, POST /v1/text-to-speech/<voice>, MP3 bytes
 * back. The key goes in xi-api-key (the service `elevenlabs` of allkin-services).
 */
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { providerError, sniffMediaExt, type MediaBytes, type TtsProvider, type TtsRequest } from "./types.js";

/** "Rachel", one of the voices every account has. */
const DEFAULT_VOICE = "21m00Tcm4TlvDq8ikWAM";

async function speak(service: ServiceConnection, model: string, request: TtsRequest): Promise<MediaBytes> {
  const voice = (request.voice || DEFAULT_VOICE).replace(/[^A-Za-z0-9_-]/g, "");
  const payload = JSON.stringify({ text: request.text, model_id: model });
  const { url, headers } = await prepareRequest(service, `/v1/text-to-speech/${voice}`, { output_format: "mp3_44100_128" }, "POST", payload);
  const res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json", Accept: "audio/mpeg" }, body: payload, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw await providerError(res, "ElevenLabs");
  const bytes = Buffer.from(await res.arrayBuffer());
  return { bytes, ext: sniffMediaExt(bytes) ?? "mp3" };
}

export const elevenlabsTts: TtsProvider = {
  defaultModel: "eleven_multilingual_v2",
  models: [
    { id: "eleven_multilingual_v2", label: "Multilingual v2" },
    { id: "eleven_flash_v2_5", label: "Flash v2.5" },
    { id: "eleven_turbo_v2_5", label: "Turbo v2.5" },
    { id: "eleven_v3", label: "Eleven v3" },
  ],
  defaultVoice: DEFAULT_VOICE,
  speak,
};
