/**
 * The capabilities of the AI services: what an agent can ask a connected
 * service to do beyond its own engine — draw, film, speak, listen, read a
 * document. One closed list, one provider interface per kind of request.
 *
 * A capability is the unit everywhere (decided on 2026-10-14; folded into
 * the services on 2026-10-16, the user never meets a "Models" page):
 *   · a service declares the ones it offers through the providers registered
 *     for its `provider` id (see index.ts);
 *   · the page of a service switches on the capabilities it serves, with the
 *     model — one service per capability, for the whole instance;
 *   · an agent has a capability when it may use the service that serves it
 *     (enabledServiceIds), which mounts one tool (media-tools.ts;
 *     image-gen-tool.ts for images).
 * Image generation came first (src/image-gen/) and keeps its own request
 * types; the others live here.
 */
import type { ServiceConnection } from "../services-store.js";
import type { ImageProvider } from "../image-gen/types.js";

export const CAPABILITY_IDS = ["image.generate", "video.generate", "speech.tts", "speech.transcribe", "document.read"] as const;
export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export function isCapabilityId(value: unknown): value is CapabilityId {
  return typeof value === "string" && (CAPABILITY_IDS as readonly string[]).includes(value);
}

/** The capabilities an agent is granted one by one; images keep their own
 *  right (`canGenerateImages`), kept for the agents set before. */
export const GRANTABLE_CAPABILITIES = ["video.generate", "speech.tts", "speech.transcribe", "document.read"] as const;
export type GrantableCapability = (typeof GRANTABLE_CAPABILITIES)[number];

export function isGrantableCapability(value: unknown): value is GrantableCapability {
  return typeof value === "string" && (GRANTABLE_CAPABILITIES as readonly string[]).includes(value);
}

export interface ModelOption {
  id: string;
  label: string;
}

/** Bytes produced by a provider, with their real extension. */
export interface MediaBytes {
  bytes: Buffer;
  /** "mp3" | "wav" | "mp4" | "webm"… */
  ext: string;
}

export interface VideoRequest {
  prompt: string;
  shape: "square" | "portrait" | "landscape";
  /** Wanted length, in seconds; a provider rounds it to what it does. */
  seconds?: number;
}

export interface TtsRequest {
  text: string;
  /** A voice id of the provider, or none for its default one. */
  voice?: string;
  /** BCP-47 language of the text, when the provider wants it. */
  language?: string;
}

/** A file given to the provider: audio to transcribe, a document to read. */
export interface FileInput {
  bytes: Buffer;
  filename: string;
  mime: string;
}

export interface TranscribeRequest {
  file: FileInput;
  /** ISO-639-1 hint ("fr"), or none to let the provider recognise it. */
  language?: string;
  /** One person speaks (the microphone of the send box): the text alone,
   *  never cut by who says what. */
  oneSpeaker?: boolean;
}

export interface TextResult {
  text: string;
}

export interface DocumentRequest {
  file: FileInput;
}

interface ProviderBase {
  defaultModel: string;
  /** Models offered in Settings; another id stays accepted. */
  models: ModelOption[];
}

export interface VideoProvider extends ProviderBase {
  generate(service: ServiceConnection, model: string, request: VideoRequest): Promise<MediaBytes>;
}

export interface TtsProvider extends ProviderBase {
  /** Voices offered in Settings, when the provider names them. */
  voices?: ModelOption[];
  defaultVoice?: string;
  speak(service: ServiceConnection, model: string, request: TtsRequest): Promise<MediaBytes>;
}

export interface TranscribeProvider extends ProviderBase {
  transcribe(service: ServiceConnection, model: string, request: TranscribeRequest): Promise<TextResult>;
}

export interface DocumentProvider extends ProviderBase {
  read(service: ServiceConnection, model: string, request: DocumentRequest): Promise<TextResult>;
}

export interface ProvidersByCapability {
  "image.generate": ImageProvider;
  "video.generate": VideoProvider;
  "speech.tts": TtsProvider;
  "speech.transcribe": TranscribeProvider;
  "document.read": DocumentProvider;
}

/** The real format of audio or video bytes, read in their first bytes — or
 *  null. The HTTP header is not trusted: a provider may say "audio/mpeg" and
 *  send a JSON error. */
export function sniffMediaExt(bytes: Buffer): string | null {
  if (bytes.length < 12) return null;
  const head = bytes.toString("ascii", 0, 4);
  if (head === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE") return "wav";
  if (head === "OggS") return "ogg";
  if (head === "fLaC") return "flac";
  if (bytes.toString("ascii", 4, 8) === "ftyp") {
    const brand = bytes.toString("ascii", 8, 12);
    return brand.startsWith("M4A") ? "m4a" : brand === "qt  " ? "mov" : "mp4";
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "webm";
  if (bytes.toString("ascii", 0, 3) === "ID3") return "mp3";
  if (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2) return "mp3";
  return null;
}

/** A multipart body for the providers that want an upload (OpenAI). Node's
 *  own FormData: fetch sets the boundary and the content type itself. */
export function multipart(fields: Record<string, string>, file: FileInput, fieldName = "file"): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append(fieldName, new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.filename);
  return form;
}

/** The HTTP failure of a provider, short: status, then what the body says. */
export async function providerError(res: Response, label: string): Promise<Error> {
  const text = await res.text().catch(() => "");
  let detail = text.slice(0, 300);
  try {
    const json = JSON.parse(text) as { error?: { message?: string } | string; message?: string; error_message?: string; detail?: string };
    const message = typeof json.error === "string" ? json.error : (json.error?.message ?? json.message ?? json.error_message ?? json.detail);
    if (typeof message === "string" && message) detail = message;
  } catch {
    // Not JSON: the raw text, shortened.
  }
  return new Error(`${label}: HTTP ${res.status} ${detail}`.trim());
}
