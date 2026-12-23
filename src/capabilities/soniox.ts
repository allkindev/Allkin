/**
 * Soniox: transcription of a file and text to speech (the service `soniox` of
 * the Allkin Hub; its real-time listening is src/speech/soniox.ts).
 *
 *   transcription  POST /v1/files (multipart), POST /v1/transcriptions, then
 *                  GET /v1/transcriptions/<id> until it is completed and
 *                  GET …/transcript. Nothing is left there: the transcription
 *                  and the file are deleted once read.
 *   speech         POST /tts on the speech host of the same region, the MP3
 *                  bytes back.
 */
import { currentLanguage, t } from "../i18n.js";
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { multipart, providerError, sniffMediaExt, type MediaBytes, type TextResult, type TranscribeProvider, type TranscribeRequest, type TtsProvider, type TtsRequest } from "./types.js";

const LABEL = "Soniox";
/** A transcription is asked about every two seconds, for twenty minutes at most. */
const POLL_MS = 2_000;
const MAX_WAIT_MS = 20 * 60_000;

/** "fr-FR" → "fr": Soniox names a language with two letters. */
const shortLanguage = (language: string) => language.slice(0, 2).toLowerCase();

async function call(service: ServiceConnection, method: string, path: string, body?: object | FormData): Promise<Response> {
  const form = body instanceof FormData;
  const payload = body && !form ? JSON.stringify(body) : "";
  const { url, headers } = await prepareRequest(service, path, {}, method, payload);
  const res = await fetch(url, {
    method,
    headers: payload ? { ...headers, "Content-Type": "application/json" } : headers,
    ...(body ? { body: form ? body : payload } : {}),
    signal: AbortSignal.timeout(form ? 300_000 : 60_000),
  });
  if (!res.ok) throw await providerError(res, LABEL);
  return res;
}

interface Transcription {
  id: string;
  status: "queued" | "processing" | "completed" | "error";
  error_type?: string;
  error_message?: string;
}

interface Transcript {
  text?: string;
  tokens?: { text: string; speaker?: string | number }[];
}

/** One voice: the text as it comes. Several: a paragraph each time another one
 *  speaks, with its number. */
function readable(transcript: Transcript): string {
  const turns: { speaker: string; text: string }[] = [];
  for (const token of transcript.tokens ?? []) {
    const last = turns[turns.length - 1];
    const speaker = token.speaker === undefined || token.speaker === null ? (last?.speaker ?? "") : String(token.speaker);
    if (last && last.speaker === speaker) last.text += token.text;
    else turns.push({ speaker, text: token.text });
  }
  if (new Set(turns.map((turn) => turn.speaker)).size < 2) return transcript.text ?? turns.map((turn) => turn.text).join("");
  return turns.map((turn) => (turn.speaker ? `${t("data.speech.speaker", { n: turn.speaker })}: ${turn.text.trim()}` : turn.text.trim())).join("\n\n");
}

async function transcribe(service: ServiceConnection, model: string, request: TranscribeRequest): Promise<TextResult> {
  const file = (await (await call(service, "POST", "/v1/files", multipart({}, request.file))).json()) as { id: string };
  let job: Transcription | undefined;
  try {
    job = (await (
      await call(service, "POST", "/v1/transcriptions", {
        model,
        file_id: file.id,
        enable_speaker_diarization: request.oneSpeaker !== true,
        ...(request.language ? { language_hints: [shortLanguage(request.language)] } : {}),
      })
    ).json()) as Transcription;
    const path = `/v1/transcriptions/${encodeURIComponent(job.id)}`;
    const deadline = Date.now() + MAX_WAIT_MS;
    while (job.status !== "completed") {
      if (job.status === "error") throw new Error(`${LABEL}: ${job.error_message || job.error_type || "the transcription failed"}`);
      if (Date.now() > deadline) throw new Error(`${LABEL}: the transcription is not finished after ${MAX_WAIT_MS / 60_000} minutes`);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      job = (await (await call(service, "GET", path)).json()) as Transcription;
    }
    return { text: readable((await (await call(service, "GET", `${path}/transcript`)).json()) as Transcript) };
  } finally {
    // What stays after a failure here is deleted by Soniox after thirty days.
    if (job) await call(service, "DELETE", `/v1/transcriptions/${encodeURIComponent(job.id)}`).catch(() => {});
    await call(service, "DELETE", `/v1/files/${encodeURIComponent(file.id)}`).catch(() => {});
  }
}

export const sonioxTranscribe: TranscribeProvider = {
  defaultModel: "stt-async-v6",
  models: [{ id: "stt-async-v6", label: "Speech-to-Text v6" }],
  transcribe,
};

/**
 * The speech host that goes with an API address: api.soniox.com →
 * tts-rt.soniox.com, api.eu.soniox.com → tts-rt.eu.soniox.com. Soniox's own
 * hosts only: the key follows nowhere else, and any other address — a relay —
 * serves both.
 */
export function speechUrl(prepared: URL): URL {
  const url = new URL(prepared);
  if (/^api\.([a-z]{2}\.)?soniox\.com$/.test(url.hostname)) url.hostname = `tts-rt.${url.hostname.slice(4)}`;
  return url;
}

const DEFAULT_VOICE = "Maya";

async function speak(service: ServiceConnection, model: string, request: TtsRequest): Promise<MediaBytes> {
  const payload = JSON.stringify({
    model,
    // Required by Soniox: the user's language when the agent names none.
    language: shortLanguage(request.language || currentLanguage()),
    voice: request.voice || DEFAULT_VOICE,
    audio_format: "mp3",
    text: request.text,
  });
  const { url, headers } = await prepareRequest(service, "/tts", {}, "POST", payload);
  const res = await fetch(speechUrl(url), { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw await providerError(res, LABEL);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) throw new Error(`${LABEL}: no audio in the answer`);
  return { bytes, ext: sniffMediaExt(bytes) ?? "mp3" };
}

export const sonioxTts: TtsProvider = {
  defaultModel: "tts-rt-v2",
  models: [{ id: "tts-rt-v2", label: "Text-to-Speech v2" }],
  defaultVoice: DEFAULT_VOICE,
  voices: [
    "Maya", "Daniel", "Noah", "Nina", "Emma", "Jack", "Adrian", "Claire", "Grace", "Owen", "Mina", "Kenji", "Rafael", "Mateo",
    "Lucia", "Sofia", "Oliver", "Arthur", "Isla", "Victoria", "Cooper", "Mason", "Ruby", "Elise", "Arjun", "Rohan", "Priya", "Meera",
  ].map((id) => ({ id, label: id })),
  speak,
};
