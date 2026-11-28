/** Types shared by the speech providers (see index.ts). */
import type { ServiceConnection } from "../services-store.js";

/**
 * What a browser needs to open ONE real-time transcription: the address of the
 * provider's socket and a key that only lives a few minutes. The service's own
 * key never leaves services-store.
 *
 * `protocol` names what is spoken on that socket: every provider has its own
 * messages, and the client either knows them or refuses.
 */
export interface RealtimeSession {
  protocol: string;
  wsUrl: string;
  apiKey: string;
  model: string;
  /** A language code, or "auto" to let the provider recognise it. */
  language: string;
}

/**
 * Why a session could not be opened. The caller tells the cases apart by the
 * code, never by the message, which changes with the language.
 *
 *   refused      the provider does not accept the service's key (wrong key,
 *                wrong region, no right to transcribe);
 *   unreachable  no answer at all;
 *   provider     any other answer than a session.
 */
export class SpeechError extends Error {
  constructor(
    readonly code: "refused" | "unreachable" | "provider",
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

export interface SpeechProvider {
  /** Model used when the caller names none. */
  defaultModel: string;
  openRealtime(service: ServiceConnection, model: string, language: string): Promise<RealtimeSession>;
}
