/**
 * An answer of an OpenAI-format API, rewritten as the events of Anthropic's
 * Messages stream (2026-12-18).
 *
 * The two formats cut an answer differently. OpenAI sends pieces — a bit of
 * text, a bit of reasoning, a bit of the arguments of a tool call, in any
 * order —, Anthropic ordered blocks: each one opened, filled, then closed,
 * before the message itself is closed with its reason and its counts. The
 * translator is the automaton between the two: it keeps the one block that is
 * open, and closes it when a piece of another kind comes.
 *
 * It is fed chunk by chunk and has no clock, no socket and no memory of
 * another answer: the same chunks always give the same events.
 */
import { randomBytes } from "node:crypto";
import { streamError } from "./errors.js";
import { callsMark, engineToolId, isObject, reasoningMark, str, type ReasoningForm } from "./request.js";
import type { Upstream } from "./upstreams.js";

type Json = Record<string, unknown>;

export type AnthropicEvent = { type: string; [key: string]: unknown };

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

const NO_USAGE: AnthropicUsage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

/**
 * Anthropic counts apart what was read from its cache; OpenAI's prompt count
 * includes it. Nothing is estimated: a provider that sends no count leaves
 * zeros.
 */
function readUsage(usage: Json): AnthropicUsage {
  const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
  const details = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  const prompt = count(usage.prompt_tokens);
  const cached = Math.min(prompt, count(details.cached_tokens) || count(usage.prompt_cache_hit_tokens));
  return { input_tokens: prompt - cached, output_tokens: count(usage.completion_tokens), cache_read_input_tokens: cached, cache_creation_input_tokens: 0 };
}

/** A call to a tool, as its pieces come. */
interface Call {
  /** Where the provider counts it, and the id the provider gave it. */
  position: number;
  givenId: string;
  /** The id the engine knows it by, settled when the call opens: the
   *  provider's when it is new in the conversation, or one made around it. */
  id: string;
  name: string;
  /** Arguments received and not written yet, and all of them so far. */
  pending: string;
  all: string;
  /** Whether any argument was written. */
  wrote: boolean;
  /** What the provider attached to the call, to hand back with it. */
  extra?: Json;
  state: "waiting" | "open" | "closed";
}

/** Whether the arguments of a call are all there: one JSON value, whole. */
function wholeJson(text: string): boolean {
  if (!text.trim()) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/* Reasoning some models write inside their answer, between these marks, when
   their provider does not hand it apart. Read at the head of an answer only. */
const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";

export class ChatStreamTranslator {
  private nextIndex = 0;
  private open: "text" | "thinking" | Call | null = null;
  /** How the reasoning of the block of thinking open came. */
  private form: ReasoningForm = "reasoning_content";
  private readonly calls: Call[] = [];
  private finishReason = "";
  private usage: AnthropicUsage = NO_USAGE;
  private think: "undecided" | "inside" | "outside" = "undecided";
  private held = "";
  /** Text was written — not reasoning alone. */
  private spoke = false;
  /** Text and reasoning that came while a call was still receiving its
   *  arguments. A block cannot open inside another: they wait for the end of
   *  that call, in the order they came. */
  private late: { piece: string; form?: ReasoningForm }[] = [];
  /** The provider closed its answer: a finish reason, or its end mark. */
  ended = false;
  /** An error came inside the stream: nothing follows it. */
  failed = false;

  /**
   * `taken`: the ids of the tool calls the conversation already holds — a
   * call of this answer never takes one of them, nor another's of this answer.
   */
  constructor(
    private readonly model: string,
    private readonly upstream: Upstream,
    private readonly id = `msg_${randomBytes(12).toString("hex")}`,
    private readonly taken = new Set<string>(),
  ) {}

  /** The opening of the message. Its counts come at the end: this format has
   *  none before. */
  start(): AnthropicEvent[] {
    return [
      {
        type: "message_start",
        message: { id: this.id, type: "message", role: "assistant", model: this.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...NO_USAGE } },
      },
      { type: "ping" },
    ];
  }

  /** One chunk of the provider's stream — or its whole answer, from an API
   *  that did not stream: `message` then stands where `delta` does. */
  push(chunk: unknown): AnthropicEvent[] {
    if (this.failed || !isObject(chunk)) return [];
    if (chunk.error !== undefined && chunk.error !== null) {
      this.failed = true;
      return [{ type: "error", error: streamError(chunk.error, this.upstream) }];
    }
    if (isObject(chunk.usage)) this.usage = readUsage(chunk.usage);
    // Groq gives the counts of a stream under a key of its own, in its last chunk.
    else if (isObject(chunk.x_groq) && isObject(chunk.x_groq.usage)) this.usage = readUsage(chunk.x_groq.usage);
    const choice = Array.isArray(chunk.choices) ? chunk.choices.find(isObject) : undefined;
    if (!choice) return [];
    const out: AnthropicEvent[] = [];
    const delta = isObject(choice.delta) ? choice.delta : isObject(choice.message) ? choice.message : undefined;
    if (delta) {
      if (str(delta.reasoning_content)) out.push(...this.thinking(str(delta.reasoning_content), "reasoning_content"));
      else if (str(delta.reasoning)) out.push(...this.thinking(str(delta.reasoning), "reasoning"));
      if (Array.isArray(delta.content)) {
        // Parts, in their order: Mistral writes its reasoning as one of them.
        for (const part of delta.content.filter(isObject)) {
          if (part.type === "thinking") {
            const thought = Array.isArray(part.thinking) ? part.thinking.filter(isObject).map((piece) => str(piece.text)).join("") : str(part.thinking);
            if (thought) out.push(...this.thinking(thought, "chunks"));
          } else if (str(part.text)) {
            out.push(...this.content(str(part.text)));
          }
        }
      } else if (str(delta.content)) {
        out.push(...this.content(str(delta.content)));
      }
      // OpenAI's model declining to answer says why in a field of its own:
      // what it says is its answer.
      if (str(delta.refusal)) out.push(...this.text(str(delta.refusal)));
      if (Array.isArray(delta.tool_calls)) {
        delta.tool_calls.forEach((piece, place) => {
          if (isObject(piece)) out.push(...this.toolCall(piece, place));
        });
      }
    }
    if (typeof choice.finish_reason === "string" && choice.finish_reason) {
      this.finishReason = choice.finish_reason;
      this.ended = true;
    }
    return out;
  }

  /** The provider's end mark (`[DONE]`). */
  done(): void {
    this.ended = true;
  }

  /**
   * Whether what came holds together as an answer, for a stream the provider
   * closed without saying its answer was over — some servers never say it:
   * something was said or called, and no call stops inside its arguments.
   * Reasoning alone is no answer, nor is nothing.
   */
  whole(): boolean {
    const calls = this.calls.filter((call) => call.name);
    const said = this.spoke || (this.think !== "inside" && this.held.trim() !== "");
    if (!said && calls.length === 0) return false;
    return calls.every((call) => !call.all.trim() || wholeJson(call.all));
  }

  /** The closing of the message: what is open is closed, the calls that
   *  waited are written, then the reason and the counts. */
  finish(): AnthropicEvent[] {
    const out: AnthropicEvent[] = [];
    if (this.held) {
      // An answer that ended inside its reasoning, or too short to tell.
      const rest = this.held;
      this.held = "";
      out.push(...(this.think === "inside" ? this.thinking(rest, "think") : this.text(rest)));
    }
    out.push(...this.settle(), ...this.close());
    for (const call of this.calls) {
      if (call.state === "waiting" && call.name) out.push(...this.openCall(call), ...this.close());
    }
    out.push(...this.extras());
    out.push({ type: "message_delta", delta: { stop_reason: this.stopReason(), stop_sequence: null }, usage: { ...this.usage } });
    out.push({ type: "message_stop" });
    return out;
  }

  /** What the provider attached to the calls, in one block the engine keeps
   *  and sends back with them (callsMark). */
  private extras(): AnthropicEvent[] {
    const extras: Record<string, Json> = {};
    for (const call of this.calls) if (call.state === "closed" && call.extra) extras[call.id] = call.extra;
    if (Object.keys(extras).length === 0) return [];
    const index = this.nextIndex++;
    return [
      { type: "content_block_start", index, content_block: { type: "redacted_thinking", data: callsMark(this.model, extras) } },
      { type: "content_block_stop", index },
    ];
  }

  private stopReason(): string {
    if (this.finishReason === "length") return "max_tokens";
    // Some providers say "stop" after a tool call: the calls decide.
    if (this.calls.some((call) => call.state === "closed")) return "tool_use";
    return "end_turn";
  }

  /* ---- Blocks ---- */

  private close(): AnthropicEvent[] {
    const open = this.open;
    if (open === null) return [];
    this.open = null;
    const index = this.nextIndex - 1;
    const out: AnthropicEvent[] = [];
    if (typeof open === "object") {
      // A call without arguments is a call with none: said, not left blank.
      if (!open.wrote) out.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: "{}" } });
      open.state = "closed";
    } else if (open === "thinking") {
      // Signed with where it came from: what brings it back to its model (request.ts).
      out.push({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: reasoningMark(this.form, this.model) } });
    }
    out.push({ type: "content_block_stop", index });
    return out;
  }

  /**
   * Whether a piece of text or of reasoning must wait: a call is being
   * written and its arguments are not all there — closing it now would cut
   * them, and what it still receives would be lost. Once something waits,
   * what follows waits behind it.
   */
  private waits(piece: string): boolean {
    const open = this.open;
    if (typeof open !== "object" || open === null) return false;
    if (this.late.length > 0) return true;
    return piece.trim() !== "" && !wholeJson(open.all);
  }

  /** Closes the block that is open, then writes what waited for its end. */
  private settle(): AnthropicEvent[] {
    const out = this.close();
    const late = this.late;
    this.late = [];
    for (const { piece, form } of late) out.push(...(form ? this.thinking(piece, form) : this.text(piece)));
    return out;
  }

  /** Text, in the block of text open — opened here when none is. A block
   *  never begins on blank: an answer made of line breaks is no answer. */
  private text(piece: string): AnthropicEvent[] {
    if (this.waits(piece)) {
      this.late.push({ piece });
      return [];
    }
    const out: AnthropicEvent[] = [];
    let text = piece;
    if (this.open !== "text") {
      text = text.trimStart();
      if (!text) return out;
      out.push(...this.close());
      this.open = "text";
      this.spoke = true;
      out.push({ type: "content_block_start", index: this.nextIndex++, content_block: { type: "text", text: "" } });
    }
    out.push({ type: "content_block_delta", index: this.nextIndex - 1, delta: { type: "text_delta", text } });
    return out;
  }

  private thinking(piece: string, form: ReasoningForm): AnthropicEvent[] {
    if (this.waits(piece)) {
      this.late.push({ piece, form });
      return [];
    }
    const out: AnthropicEvent[] = [];
    let text = piece;
    if (this.open !== "thinking" || this.form !== form) {
      text = text.trimStart();
      if (!text) return out;
      out.push(...this.close());
      this.open = "thinking";
      this.form = form;
      out.push({ type: "content_block_start", index: this.nextIndex++, content_block: { type: "thinking", thinking: "", signature: "" } });
    }
    out.push({ type: "content_block_delta", index: this.nextIndex - 1, delta: { type: "thinking_delta", thinking: text } });
    return out;
  }

  /**
   * The text of the answer. At its head, reasoning written between
   * `<think>` and `</think>` is told apart: it becomes a block of thinking,
   * the answer starts after it. The marks can be cut anywhere between two
   * chunks: what could still be the beginning of one is held back.
   */
  private content(piece: string): AnthropicEvent[] {
    if (this.think === "outside") return this.text(piece);
    this.held += piece;
    if (this.think === "undecided") {
      const head = this.held.trimStart();
      if (head.length < THINK_OPEN.length && THINK_OPEN.startsWith(head)) return [];
      if (!head.startsWith(THINK_OPEN)) {
        const all = this.held;
        this.held = "";
        this.think = "outside";
        return this.text(all);
      }
      this.think = "inside";
      this.held = head.slice(THINK_OPEN.length);
    }
    const end = this.held.indexOf(THINK_CLOSE);
    if (end >= 0) {
      const reasoning = this.held.slice(0, end);
      const answer = this.held.slice(end + THINK_CLOSE.length);
      this.held = "";
      this.think = "outside";
      return [...(reasoning ? this.thinking(reasoning, "think") : []), ...(answer ? this.text(answer) : [])];
    }
    let keep = Math.min(this.held.length, THINK_CLOSE.length - 1);
    while (keep > 0 && !THINK_CLOSE.startsWith(this.held.slice(this.held.length - keep))) keep--;
    const reasoning = this.held.slice(0, this.held.length - keep);
    this.held = this.held.slice(this.held.length - keep);
    return reasoning ? this.thinking(reasoning, "think") : [];
  }

  /* ---- Tool calls ---- */

  /**
   * A piece of a tool call. The first piece of a call names it; the others
   * bring its arguments, a few characters at a time. A piece belongs to the
   * last call at its position — unless it opens another (opensAnother): some
   * APIs send every call whole, all at the same position.
   *
   * One call at a time is written as it comes, in the order the calls were
   * announced; a piece for another call waits for the end, and so do text and
   * reasoning that come before the arguments of the call written are all
   * there. Whatever order a provider sends its pieces in, each block is
   * opened once and closed whole.
   */
  private toolCall(piece: Json, place: number): AnthropicEvent[] {
    const position = typeof piece.index === "number" ? piece.index : place;
    const fn = isObject(piece.function) ? piece.function : {};
    const id = str(piece.id);
    const name = str(fn.name);
    const args = typeof fn.arguments === "string" ? fn.arguments : fn.arguments !== undefined && fn.arguments !== null ? JSON.stringify(fn.arguments) : "";

    let call: Call | undefined;
    for (const known of this.calls) if (known.position === position) call = known;
    if (!call || this.opensAnother(call, id, name)) {
      call = { position, givenId: id, id: "", name: "", pending: "", all: "", wrote: false, state: "waiting" };
      this.calls.push(call);
    } else if (id && !call.givenId) {
      call.givenId = id;
    }
    if (!call.name && name) call.name = name;
    if (isObject(piece.extra_content)) call.extra = { ...call.extra, ...piece.extra_content };
    if (call.state === "closed") return [];
    call.pending += args;
    call.all += args;

    const out: AnthropicEvent[] = [];
    if (typeof this.open !== "object" || this.open === null) {
      // No call is being written: the first that waits goes, once it has its name.
      const first = this.calls.find((known) => known.state === "waiting");
      if (first?.name) out.push(...this.close(), ...this.openCall(first));
    } else if (this.open === call) {
      out.push(...this.writeArguments(call));
      // Its arguments are all there, and something waited for them.
      if (this.late.length > 0 && wholeJson(call.all)) out.push(...this.settle());
    }
    return out;
  }

  /**
   * Whether a piece that comes at the place of `call` opens another call.
   * Another id says so. So does a piece that names a function when the call
   * there has its name already, and that name is another or its arguments are
   * all there — what tells two calls apart for an API that gives them no id,
   * or the same one: a call may repeat its name with each of its pieces, but
   * has none left once its arguments are whole.
   */
  private opensAnother(call: Call, id: string, name: string): boolean {
    if (id && call.givenId && id !== call.givenId) return true;
    return name !== "" && call.name !== "" && (name !== call.name || wholeJson(call.all));
  }

  private openCall(call: Call): AnthropicEvent[] {
    this.open = call;
    call.state = "open";
    // Settled here, where the engine first hears of the call.
    call.id = engineToolId(call.givenId, this.taken);
    return [
      { type: "content_block_start", index: this.nextIndex++, content_block: { type: "tool_use", id: call.id, name: call.name, input: {} } },
      ...this.writeArguments(call),
    ];
  }

  private writeArguments(call: Call): AnthropicEvent[] {
    if (!call.pending) return [];
    const partial = call.pending;
    call.pending = "";
    call.wrote = true;
    return [{ type: "content_block_delta", index: this.nextIndex - 1, delta: { type: "input_json_delta", partial_json: partial } }];
  }
}

/* ---- The provider's stream, line by line -------------------------------------- */

/** The end mark of a stream. */
export const DONE = Symbol("done");

function readLine(line: string): unknown {
  // Only `data:` lines carry something: the rest is a comment, a keep-alive.
  if (!line.startsWith("data:")) return undefined;
  const data = line.slice(5).trim();
  if (!data) return undefined;
  if (data === "[DONE]") return DONE;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** The chunks of a server-sent stream: one JSON object per `data:` line, then
 *  DONE when the provider says so. */
export async function* readChunks(body: AsyncIterable<Uint8Array>): AsyncGenerator<unknown, void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const chunk = readLine(buffer.slice(0, end).replace(/\r$/, ""));
      buffer = buffer.slice(end + 1);
      if (chunk !== undefined) yield chunk;
    }
  }
  const last = readLine((buffer + decoder.decode()).trim());
  if (last !== undefined) yield last;
}

/* ---- One message, for a caller that asked for no stream ----------------------- */

/** The message the events of a stream add up to. */
export function messageOf(events: AnthropicEvent[]): Json {
  let message: Json = {};
  const blocks: Json[] = [];
  const partial: string[] = [];
  for (const event of events) {
    const index = typeof event.index === "number" ? event.index : 0;
    if (event.type === "message_start" && isObject(event.message)) {
      message = { ...event.message };
    } else if (event.type === "content_block_start" && isObject(event.content_block)) {
      blocks[index] = { ...event.content_block };
      partial[index] = "";
    } else if (event.type === "content_block_delta" && isObject(event.delta) && blocks[index]) {
      const block = blocks[index]!;
      const delta = event.delta;
      if (delta.type === "text_delta") block.text = str(block.text) + str(delta.text);
      else if (delta.type === "thinking_delta") block.thinking = str(block.thinking) + str(delta.thinking);
      else if (delta.type === "signature_delta") block.signature = str(delta.signature);
      else if (delta.type === "input_json_delta") partial[index] += str(delta.partial_json);
    } else if (event.type === "content_block_stop" && blocks[index]?.type === "tool_use") {
      try {
        const input: unknown = JSON.parse(partial[index] || "{}");
        blocks[index]!.input = isObject(input) ? input : {};
      } catch {
        blocks[index]!.input = {};
      }
    } else if (event.type === "message_delta") {
      if (isObject(event.delta)) message = { ...message, ...event.delta };
      if (isObject(event.usage)) message.usage = { ...(isObject(message.usage) ? message.usage : {}), ...event.usage };
    }
  }
  return { ...message, content: blocks.filter(Boolean) };
}
