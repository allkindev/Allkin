/**
 * Errors, in the shape the engine reads them (2026-12-18).
 *
 * The engine decides what to do from the status and the type of an error —
 * try again, wait, stop and tell the user: a provider's refusal keeps its
 * status and gets the type Anthropic's API gives that status. Its message is
 * the provider's own, named: what the user reads in the conversation says who
 * refused and why.
 */
import { isObject, str } from "./request.js";
import type { Upstream } from "./upstreams.js";

type Json = Record<string, unknown>;

export interface GatewayError {
  status: number;
  type: string;
  message: string;
  /** The provider's `Retry-After`, handed on: the engine waits that long. */
  retryAfter?: string;
  /** Asking again cannot help — a key refused: the engine is told so, and
   *  stops at once instead of trying for minutes. */
  final?: true;
  /** The provider said, by a code, that the conversation does not fit the
   *  model's window — with the two counts when it gave them. */
  overflow?: { actual?: number; limit?: number };
  /** The provider could not be reached at all: why, as the system says it. */
  unreachable?: string;
  /** The key holds a character no header can carry: nothing was sent. */
  unsendable?: true;
  /** The provider took the request and said nothing for that long, in
   *  milliseconds: the wait was given up. */
  silent?: number;
  /** The provider said, by its codes, that this one request asks more tokens
   *  than the account may spend in a minute: asking again cannot help. */
  overQuota?: true;
}

/** The type Anthropic's API gives a status. */
export function errorType(status: number): string {
  if (status === 401) return "authentication_error";
  if (status === 402) return "billing_error";
  if (status === 403) return "permission_error";
  if (status === 404 || status === 410) return "not_found_error";
  if (status === 413) return "request_too_large";
  if (status === 429) return "rate_limit_error";
  if (status === 529) return "overloaded_error";
  if (status >= 500) return "api_error";
  return "invalid_request_error";
}

/** The status an error of that type is answered with, when it came without one
 *  (an error inside a stream, read by a caller that asked for no stream). */
export function statusOf(type: string): number {
  if (type === "authentication_error") return 401;
  if (type === "billing_error") return 402;
  if (type === "permission_error") return 403;
  if (type === "not_found_error") return 404;
  if (type === "request_too_large") return 413;
  if (type === "rate_limit_error") return 429;
  if (type === "overloaded_error") return 529;
  if (type === "invalid_request_error") return 400;
  return 502;
}

export const errorBody = (error: Pick<GatewayError, "type" | "message">) => ({ type: "error", error: { type: error.type, message: error.message } });

/**
 * A text with the provider's key taken out. A refusal can quote the header it
 * was sent — a proxy's page, a provider's own sentence —, and so can the
 * system's error about a header it could not write. Whatever leaves towards
 * the engine ends in a conversation, and a key has no place there.
 */
export function withoutKey(text: string, key: string): string {
  // Too short to be a secret, and to be told from a word of the sentence.
  if (key.length < 8 || !text.includes(key)) return text;
  return text.split(key).join("[key]");
}

/** Why a connection failed, as Node says it under "fetch failed". */
export function causeOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  if (cause instanceof Error) return (cause as NodeJS.ErrnoException).code ?? cause.message;
  return error.message;
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * What a provider said when it refused. The shapes differ — OpenAI's
 * `{ error: { message } }`, a problem document `{ title, detail }`, a list of
 * validation faults `{ detail: [{ loc, msg }] }`, a plain text —, and only the
 * sentence is kept: a validation fault also carries what was sent, which is
 * the conversation and stays out of a message.
 */
function detailOf(raw: string, json: unknown): string {
  // Not JSON: a plain sentence, or a proxy's page.
  if (json === undefined) return raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!isObject(json)) return typeof json === "string" ? json : "";
  const error = isObject(json.error) ? json.error : json;
  const sentence = str(error.message) || str(json.detail) || str(json.message) || str(json.error) || str(json.title);
  if (sentence) return sentence;
  if (Array.isArray(json.detail)) {
    return json.detail
      .filter(isObject)
      .map((fault) => [Array.isArray(fault.loc) ? fault.loc.join(".") : "", str(fault.msg)].filter(Boolean).join(": "))
      .filter(Boolean)
      .join("; ");
  }
  return "";
}

/**
 * Whether a refusal says the conversation is too long for the model — read
 * from the codes providers give, never from a sentence: OpenAI's
 * `code: "context_length_exceeded"`, `param: "input_tokens"`, or details of
 * type `context_length` with the count and the limit.
 */
function overflowOf(json: unknown): GatewayError["overflow"] {
  if (!isObject(json)) return undefined;
  const error: Json = isObject(json.error) ? json.error : json;
  const details = isObject(error.details) ? error.details : isObject(json.details) ? json.details : undefined;
  const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined);
  if (details?.type === "context_length") {
    const actual = count(details.actual);
    const limit = count(details.limit);
    return { ...(actual !== undefined ? { actual } : {}), ...(limit !== undefined ? { limit } : {}) };
  }
  if (error.code === "context_length_exceeded" || error.param === "input_tokens") return {};
  return undefined;
}

/**
 * Whether a "too large" (413) says that the request alone is above the
 * tokens the account may spend in a minute — Groq's answer on a plan whose
 * limit is lower than what one request carries: `code: "rate_limit_exceeded"`.
 * Read from the code, never from the sentence.
 */
function overQuotaOf(json: unknown): boolean {
  if (!isObject(json)) return false;
  const error: Json = isObject(json.error) ? json.error : json;
  return error.code === "rate_limit_exceeded";
}

export async function upstreamError(response: Response, upstream: Upstream): Promise<GatewayError> {
  const raw = (await response.text().catch(() => "")).slice(0, 4000);
  // Google's API says its error in a list of one.
  const read = parse(raw);
  const json = Array.isArray(read) && read.length === 1 ? read[0] : read;
  const detail = detailOf(raw, json).slice(0, 800) || `HTTP ${response.status}`;
  // 410 is a model the provider retired, 422 a request it could not read:
  // the engine knows them as "not found" and "invalid".
  const status = response.status === 410 ? 404 : response.status === 422 ? 400 : response.status;
  const retryAfter = response.headers.get("retry-after");
  const overflow = status === 400 || status === 413 ? overflowOf(json) : undefined;
  const overQuota = status === 413 && !overflow && overQuotaOf(json);
  return {
    status,
    type: errorType(response.status),
    message: `${upstream.label}: ${detail}`,
    ...(retryAfter ? { retryAfter } : {}),
    // A key the provider does not take: 401, and 403 from those that answer so.
    ...(status === 401 || status === 403 || overQuota ? { final: true as const } : {}),
    ...(overflow ? { overflow } : {}),
    ...(overQuota ? { overQuota: true as const } : {}),
  };
}

/**
 * "The conversation is too long", in the words the engine recovers from: it
 * then summarises the conversation and goes on. With the two counts it also
 * knows how much to give up; without them, the token its maker documents for
 * a gateway says the same.
 */
export function overflowError(overflow: NonNullable<GatewayError["overflow"]>): GatewayError {
  const { actual, limit } = overflow;
  const message = actual !== undefined && limit !== undefined && actual > limit ? `prompt is too long: ${actual} tokens > ${limit} maximum` : "capability_rejected: prompt_too_long";
  return { status: 400, type: "invalid_request_error", message };
}

/**
 * A refusal a provider sends as the first thing of its stream, with a status
 * of 200: some (NVIDIA's servers built on vLLM) check the request only once
 * the stream is open, and say "your request is wrong" there. Read from the
 * status the error carries (400, 422, 413), never from its sentence, and
 * answered as the same refusal by status would be.
 */
export function streamRefusal(error: unknown, upstream: Upstream): GatewayError | undefined {
  if (!isObject(error)) return undefined;
  const code = (value: unknown): number => (typeof value === "number" ? value : typeof value === "string" && /^\d{3}$/.test(value) ? Number(value) : 0);
  const raw = code(error.code) || code(error.status);
  if (raw !== 400 && raw !== 422 && raw !== 413) return undefined;
  const status = raw === 422 ? 400 : raw;
  const overflow = overflowOf({ error });
  const overQuota = status === 413 && !overflow && overQuotaOf({ error });
  const detail = (str(error.message) || str(error.detail) || `HTTP ${raw}`).slice(0, 800);
  return {
    status,
    type: errorType(raw),
    message: `${upstream.label}: ${detail}`,
    ...(overQuota ? { final: true as const, overQuota: true as const } : {}),
    ...(overflow ? { overflow } : {}),
  };
}

/** An error a provider sends inside its stream, after it started answering. */
export function streamError(error: unknown, upstream: Upstream): Pick<GatewayError, "type" | "message"> {
  if (!isObject(error)) return { type: "api_error", message: `${upstream.label}: ${String(error).slice(0, 800)}` };
  const status = typeof error.code === "number" ? error.code : typeof error.status === "number" ? error.status : 0;
  const detail = str(error.message) || str(error.detail) || JSON.stringify(error).slice(0, 800);
  return { type: status >= 400 ? errorType(status) : "api_error", message: `${upstream.label}: ${detail}` };
}
