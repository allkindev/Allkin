/**
 * One request of the engine, carried to an OpenAI-format provider and back
 * (2026-12-18): translated (request.ts), sent, and its answer handed back as
 * the events of Anthropic's stream (stream.ts) — whether the caller asked for
 * a stream or not, the provider is always asked for one: a single path, and
 * no answer held until its last word.
 *
 * Nothing is kept of a request or of an answer, and nothing of them is
 * logged: only a status and the name of a model, when a provider refuses.
 */
import { causeOf, overflowError, streamRefusal, upstreamError, withoutKey, type GatewayError } from "./errors.js";
import { carriesImages, isObject, str, toChatRequest, toolIdsOf, withoutImages, type ChatRequest } from "./request.js";
import { ChatStreamTranslator, DONE, readChunks, type AnthropicEvent } from "./stream.js";
import type { Upstream } from "./upstreams.js";

export type UpstreamAnswer = { ok: true; events: AsyncGenerator<AnthropicEvent, void> } | { ok: false; error: GatewayError };

/**
 * What a request carries beyond what an answer needs. The models of one
 * provider do not all take the same fields, and nothing lists which do: a
 * request refused (400 or 422) by a sentence that names one of these is sent
 * again without it.
 */
const EXTRAS = {
  /** The token counts at the end of a stream. */
  stream_options: ["stream_options"],
  /** The model's own reasoning, handed back between two tool calls. */
  reasoning: ["reasoning_content", "reasoning"],
  parallel_tool_calls: ["parallel_tool_calls"],
  /* What reasoning models refuse to be set (2026-12-20): OpenAI's and xAI's
     take their own temperature, xAI's no stop sequence. */
  temperature: ["temperature"],
  top_p: ["top_p"],
  stop: ["stop"],
  /** How much the model reasons (2026-12-21): refused by the models that do
   *  not reason, and by some that do (xAI names it in camel case). */
  reasoning_effort: ["reasoning_effort", "reasoningEffort"],
  /** Not given up but renamed: the length of the answer, for an API that
   *  says it wants it as `max_completion_tokens`. */
  max_tokens: ["max_completion_tokens"],
} as const;
type Extra = keyof typeof EXTRAS;

/**
 * The length of an answer the engine asks for is sized for Claude's models.
 * A model that allows less refuses the whole request — and so does one whose
 * window cannot hold the conversation plus that answer. A request refused for
 * a reason that names none of the extras is tried again asking for less, one
 * rung at a time.
 */
const SHORTER_ANSWERS = [16384, 8192, 4096];

/**
 * What a model accepted is remembered for a while, so that only one request
 * pays for the lesson — a while only: a provider changes its models' limits
 * without a word. The length of an answer is not remembered when the refusals
 * said the conversation was what took the room: that is a moment of one
 * conversation, not a limit of the model.
 */
const LESSON_MS = 10 * 60_000;
interface Lesson {
  maxTokens?: number;
  without: Extra[];
  /** The model reads text only: its requests go without their pictures. */
  textOnly?: boolean;
  until: number;
}
const lessons = new Map<string, Lesson>();

function lessonOf(slot: string): Lesson | undefined {
  const lesson = lessons.get(slot);
  if (lesson && lesson.until < Date.now()) {
    lessons.delete(slot);
    return undefined;
  }
  return lesson;
}

/**
 * What a provider answered, opened: its first chunk read — or the whole of an
 * answer in one piece —, the rest still to come. The first chunk is read
 * before anything is handed to the engine, since it may be a refusal
 * (streamRefusal).
 */
interface Opened {
  first: IteratorResult<unknown, void>;
  /** The chunks after the first; none for an answer in one piece. */
  rest: AsyncIterator<unknown, void> | undefined;
}

async function openAnswer(response: Response): Promise<Opened> {
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream") && response.body) {
    const rest = readChunks(response.body as unknown as AsyncIterable<Uint8Array>);
    return { first: await rest.next(), rest };
  }
  // An API that answered in one piece although a stream was asked.
  return { first: { done: false, value: await response.json() }, rest: undefined };
}

async function* answerOf(opened: Opened, model: string, upstream: Upstream, taken: Set<string>, signal?: AbortSignal): AsyncGenerator<AnthropicEvent, void> {
  const translator = new ChatStreamTranslator(model, upstream, undefined, taken);
  yield* translator.start();
  try {
    for (let next = opened.first; !next.done; next = opened.rest ? await opened.rest.next() : { done: true, value: undefined }) {
      if (next.value === DONE) {
        translator.done();
        break;
      }
      yield* translator.push(next.value);
      if (translator.failed) return;
    }
    if (!opened.rest && !translator.ended) translator.done();
  } catch (error) {
    // The caller left: nobody is there to read an error.
    if (signal?.aborted) return;
    yield { type: "error", error: { type: "api_error", message: `${upstream.label}: the answer was cut short (${causeOf(error)}).` } };
    return;
  }
  if (!translator.ended) {
    /* The stream closed, properly, without its end mark. Some servers never
       send one: an answer that holds together is taken as it is. One that
       says nothing, or stops inside the arguments of a call, was cut: an
       error, which the engine answers by asking again. */
    if (!translator.whole()) {
      yield { type: "error", error: { type: "api_error", message: `${upstream.label}: the answer stopped before its end.` } };
      return;
    }
    console.warn(`[translation-gateway] ${upstream.id}: ${model} closed its answer without an end mark`);
  }
  yield* translator.finish();
}

/**
 * How long a provider may take to start answering. Some take a request and
 * hold it without a byte — a model overloaded, a queue —, for as long as the
 * caller waits; the engine waits five minutes, asks again, and the
 * conversation says nothing all the while. Past this, the wait is given up
 * and the caller is told what happens — and told not to ask again: the same
 * wait would only start over. Four minutes: a slow answer is still an
 * answer, and the time must end before the engine's own five do.
 */
const ANSWER_WAIT_MS = 240_000;

export interface CallOptions {
  /** How long to wait for the provider's first word, in place of its usual time. */
  answerWaitMs?: number;
}

/** What a header can carry: a key with anything else in it cannot be sent. */
const SENDABLE = /^[\t\x20-\x7e\x80-\xff]*$/;

/** The events of an answer, an error among them never quoting the key. */
async function* keyless(events: AsyncGenerator<AnthropicEvent, void>, key: string): AsyncGenerator<AnthropicEvent, void> {
  for await (const event of events) {
    if (event.type === "error" && isObject(event.error)) yield { ...event, error: { ...event.error, message: withoutKey(str(event.error.message), key) } };
    else yield event;
  }
}

/**
 * Sends `body` — a request in Anthropic's Messages format — to `upstream`
 * with `key`. A refusal comes back as an error the engine can read; an
 * answer as events, the first of which is only produced once the provider
 * accepted the request. A provider that takes the request and then says
 * nothing is not waited for without end (ANSWER_WAIT_MS). No message that
 * comes back holds the key.
 */
export async function callUpstream(upstream: Upstream, key: string, body: unknown, signal?: AbortSignal, options: CallOptions = {}): Promise<UpstreamAnswer> {
  // Said as a key refused, before the system says it by quoting the key.
  if (!SENDABLE.test(key)) {
    return {
      ok: false,
      error: { status: 401, type: "authentication_error", message: `${upstream.label}: the key holds a character that cannot be sent (a line break, a control character, a sign outside Latin-1).`, final: true, unsendable: true },
    };
  }
  const answer = await send(upstream, key, body, signal, options.answerWaitMs ?? upstream.answerWaitMs ?? ANSWER_WAIT_MS);
  if (answer.ok) return { ok: true, events: keyless(answer.events, key) };
  const { error } = answer;
  return {
    ok: false,
    error: { ...error, message: withoutKey(error.message, key), ...(error.unreachable !== undefined ? { unreachable: withoutKey(error.unreachable, key) } : {}) },
  };
}

async function send(upstream: Upstream, key: string, body: unknown, signal: AbortSignal | undefined, answerWaitMs: number): Promise<UpstreamAnswer> {
  const slot = `${upstream.id}|${isObject(body) ? str(body.model).trim() : ""}`;
  const lesson = lessonOf(slot);
  const without = new Set<Extra>(lesson?.without);
  let ceiling = lesson?.maxTokens;
  /** What this call found out, to remember once the provider accepts. */
  let lowered = false;
  let gaveUp = false;
  /** A refusal said the conversation leaves no room: the length found is not the model's. */
  let crowded = false;
  let first: GatewayError | undefined;
  let last: GatewayError | undefined;
  /* Pictures (2026-12-18): a model that reads text only refuses the whole
     request that carries one, by a status and a sentence of its own. A
     refusal of a request with pictures is tried again once without them;
     refused again, they were not the reason, and they go back. */
  let textOnly = lesson?.textOnly === true;
  let imagesTried = textOnly;
  // One allowance for the whole call, however many times it asks again.
  const until = Date.now() + answerWaitMs;

  for (;;) {
    const translated = toChatRequest(body, upstream, { reasoning: !without.has("reasoning") });
    if (!translated.ok) return { ok: false, error: { status: 400, type: "invalid_request_error", message: translated.message } };
    const withImages = carriesImages(translated.request);
    const request: ChatRequest = textOnly && withImages ? withoutImages(translated.request) : translated.request;
    const asked = request.max_tokens;
    if (without.has("stream_options")) delete request.stream_options;
    if (without.has("parallel_tool_calls")) delete request.parallel_tool_calls;
    if (without.has("temperature")) delete request.temperature;
    if (without.has("top_p")) delete request.top_p;
    if (without.has("stop")) delete request.stop;
    if (without.has("reasoning_effort")) delete request.reasoning_effort;
    if (ceiling !== undefined && asked !== undefined && asked > ceiling) request.max_tokens = ceiling;
    const carries: Record<Extra, boolean> = {
      stream_options: request.stream_options !== undefined,
      reasoning: translated.reasoning,
      parallel_tool_calls: request.parallel_tool_calls !== undefined,
      temperature: request.temperature !== undefined,
      top_p: request.top_p !== undefined,
      stop: request.stop !== undefined,
      reasoning_effort: request.reasoning_effort !== undefined,
      max_tokens: request.max_tokens !== undefined && !upstream.completionTokens,
    };
    // What goes out: the length of the answer under the name the API takes.
    const sent: ChatRequest = { ...request };
    if (sent.max_tokens !== undefined && (upstream.completionTokens || without.has("max_tokens"))) {
      sent.max_completion_tokens = sent.max_tokens;
      delete sent.max_tokens;
    }

    let response: Response;
    let opened: Opened | undefined;
    // The time allowed is for the first word only — the first chunk of the
    // answer, which may still be a refusal: once it came, only the caller
    // leaving ends the reading of what follows.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), Math.max(0, until - Date.now()));
    try {
      response = await fetch(`${upstream.baseUrl}/chat/completions`, {
        method: "POST",
        // No key, no header: a server of the user's own may want none.
        headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify(sent),
        redirect: "follow",
        signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
      });
      if (response.ok && response.status !== 202) opened = await openAnswer(response);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (deadline.signal.aborted) {
        const seconds = Math.round(answerWaitMs / 1000);
        console.warn(`[translation-gateway] ${upstream.id}: no answer from ${request.model} after ${seconds} s`);
        return {
          ok: false,
          error: {
            status: 504,
            type: "api_error",
            message: `${upstream.label} took the request, but ${request.model} did not start answering within ${seconds} seconds: the model is probably overloaded or waiting in a queue there, and another model may answer at once.`,
            final: true,
            silent: answerWaitMs,
          },
        };
      }
      const cause = causeOf(error);
      console.warn(`[translation-gateway] ${upstream.id}: not reached for ${request.model} (${withoutKey(cause, key)})`);
      return { ok: false, error: { status: 502, type: "api_error", message: `${upstream.label} did not answer (${cause}).`, unreachable: cause } };
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 202) {
      // "Come back for the result": a queue this gateway does not wait in.
      await response.body?.cancel().catch(() => {});
      return { ok: false, error: { status: 502, type: "api_error", message: `${upstream.label} put the request in a queue instead of answering it.` } };
    }
    const refused = opened && !opened.first.done && isObject(opened.first.value) ? streamRefusal(opened.first.value.error, upstream) : undefined;
    if (refused) await opened?.rest?.return?.();
    if (opened && !refused) {
      const learnedTextOnly = textOnly && withImages && lesson?.textOnly !== true;
      if (lowered || gaveUp || learnedTextOnly) {
        const known = lessonOf(slot);
        const maxTokens = lowered && !crowded ? ceiling : known?.maxTokens;
        lessons.set(slot, {
          ...(maxTokens !== undefined ? { maxTokens } : {}),
          without: [...without],
          ...(textOnly ? { textOnly: true } : {}),
          until: Date.now() + LESSON_MS,
        });
        console.warn(`[translation-gateway] ${upstream.id}: ${request.model} accepted the request${lowered ? ` with an answer of ${request.max_tokens} tokens at most (${asked} asked)` : ""}${without.size > 0 ? ` without ${[...without].join(", ")}` : ""}${learnedTextOnly ? " without its images" : ""}`);
      }
      return { ok: true, events: answerOf(opened, request.model, upstream, toolIdsOf(isObject(body) ? body.messages : undefined), signal) };
    }

    const error = refused ?? (await upstreamError(response, upstream));
    const status = refused ? refused.status : response.status;
    console.warn(`[translation-gateway] ${upstream.id}: ${refused ? "refused in its stream" : "HTTP"} ${status} for ${request.model}`);
    // Anything but "your request is wrong" is not about what it carries — and
    // a provider that says "too large" (413) with a code of context overflow
    // is answered like one that says it with a 400: nothing to give up there.
    if (status !== 400 && status !== 422) return { ok: false, error: error.overflow ? overflowError(error.overflow) : error };
    first ??= error;
    last = error;
    if (error.overflow) crowded = true;

    const named = (Object.keys(EXTRAS) as Extra[]).find((extra) => carries[extra] && !without.has(extra) && EXTRAS[extra].some((field) => error.message.includes(field)));
    if (named) {
      without.add(named);
      gaveUp = true;
      continue;
    }
    if (withImages && !imagesTried) {
      imagesTried = true;
      textOnly = true;
      continue;
    }
    // Refused without its pictures too, and not known to read text only: they go back.
    if (textOnly && lesson?.textOnly !== true) textOnly = false;
    const current = request.max_tokens;
    const rung = SHORTER_ANSWERS.find((shorter) => current !== undefined && shorter < current);
    if (rung === undefined) break;
    ceiling = rung;
    lowered = true;
  }
  // Refused whatever was given up. When the provider says the conversation
  // itself is too long, the engine is told in the words it recovers from;
  // otherwise the first refusal is the one that says why.
  return { ok: false, error: last?.overflow ? overflowError(last.overflow) : first! };
}
