/**
 * A request in Anthropic's Messages format, rewritten for an OpenAI-format
 * API (`POST /chat/completions`) — 2026-12-18.
 *
 * What is translated: the system prompt, the turns of the conversation (text,
 * pictures, tool calls and their results), the tools the application defines,
 * the choice of a tool, the limits of the answer.
 *
 * A model's reasoning goes back to it while it is still at work on the same
 * request of the user — between two tool calls, where several models need it
 * to go on —, in the form its provider handed it over (see `reasoningMark`).
 *
 * What has no equivalent is left out, and never invented:
 *   - the reasoning of earlier turns, and reasoning another model signed;
 *   - the tools Anthropic's API runs itself (web search…): a request made of
 *     those alone is refused, rather than answered from the model's memory as
 *     if a search had run;
 *   - the check of risky tool calls the engine asks the API to run
 *     (`safeguards`): refused by name, so that the engine runs it itself;
 *   - the cache markers, the context management, the metadata naming the
 *     device and the session: none of it leaves.
 *
 * Read loosely on purpose: the engine's format keeps growing, and a field or
 * a block this file does not know must not stop a request.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Upstream } from "./upstreams.js";

type Json = Record<string, unknown>;

export type ChatPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

/** A model's reasoning, as Mistral writes it among the parts of an answer. */
export type ThinkingPart = { type: "thinking"; thinking: { type: "text"; text: string }[] };

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /** What the provider attached to the call, handed back with it (Gemini's
   *  signature of the reasoning that made it). */
  extra_content?: Json;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | (ChatPart | ThinkingPart)[] | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  /** The reasoning of this assistant's message, under the name its provider uses. */
  reasoning_content?: string;
  reasoning?: string;
}

export interface ChatTool {
  type: "function";
  function: { name: string; description?: string; parameters: unknown };
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream: true;
  stream_options?: { include_usage: true };
  max_tokens?: number;
  /** Where `max_tokens` goes for an API that wants this name (call.ts). */
  max_completion_tokens?: number;
  reasoning_effort?: "low" | "medium" | "high";
  temperature?: number;
  top_p?: number;
  stop?: string[];
  tools?: ChatTool[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  parallel_tool_calls?: boolean;
  response_format?: { type: "json_schema"; json_schema: { name: string; schema: unknown; strict: boolean } };
}

/** `reasoning`: whether the request hands some reasoning back to the model. */
export type Translated = { ok: true; request: ChatRequest; reasoning: boolean } | { ok: false; message: string };

export const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
export const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The blocks of a content: a string is one block of text. */
function blocksOf(content: unknown): Json[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return Array.isArray(content) ? content.filter(isObject) : [];
}

/* ---- The system prompt ------------------------------------------------------- */

/** The line the engine puts at the head of its system prompt for Anthropic's
 *  own accounting. It changes from one request to the next: left in, it would
 *  also defeat a provider's cache of the beginning of a prompt. */
const BILLING_LINE = "x-anthropic-billing-header:";

function systemText(system: unknown): string {
  return blocksOf(system)
    .filter((block) => block.type === "text")
    .map((block) => str(block.text))
    .filter((text) => text.trim() !== "" && !text.startsWith(BILLING_LINE))
    .join("\n\n");
}

/** A system message in the middle of a conversation. Many models take one at
 *  the head only: it travels in the user's turn, marked as what it is. */
const systemNote = (text: string): string => `<system-reminder>\n${text}\n</system-reminder>`;

/** An answer asked as JSON of a schema, for a model given no `response_format`. */
const schemaInstruction = (schema: unknown): string =>
  `Answer with one JSON object that matches this JSON Schema, and nothing else — no sentence before or after it, no code fence:\n${JSON.stringify(schema)}`;

/* ---- Reasoning ---------------------------------------------------------------- */

/**
 * How a provider handed a model's reasoning over: in a field of its own
 * (`reasoning_content`, `reasoning`), written inside the answer between
 * `<think>` marks ("think"), or as a part of the answer of its own (Mistral's
 * "thinking" parts: "chunks").
 */
export type ReasoningForm = "reasoning_content" | "reasoning" | "think" | "chunks";

const MARK = "allkin";

/**
 * What a block of thinking is signed with on its way to the engine, which
 * keeps a signature untouched and sends it back with the block: the form the
 * reasoning came in and the model it came from. It is how the gateway, which
 * remembers nothing, knows on the way back which reasoning is this model's
 * and how to return it.
 */
export const reasoningMark = (form: ReasoningForm, model: string): string => `${MARK}:${form}:${model}`;

function formOf(signature: unknown, model: string): ReasoningForm | undefined {
  for (const form of ["reasoning_content", "reasoning", "think", "chunks"] as const) if (signature === reasoningMark(form, model)) return form;
  return undefined;
}

/**
 * What a provider attached to the calls of an answer (`extra_content`), kept
 * in a block the engine holds without showing nor reading it — a block of
 * redacted thinking — and handed back with each call (2026-12-20). Gemini's
 * newer models sign the reasoning that made a call there, and refuse the next
 * request when a call comes back without its signature. Keyed by the ids the
 * engine knows the calls by; marked with the model, whose signatures they
 * are.
 */
export const callsMark = (model: string, extras: Record<string, Json>): string =>
  `${MARK}:calls:${model}:${Buffer.from(JSON.stringify(extras), "utf-8").toString("base64url")}`;

function extrasOf(blocks: Json[], model: string): Record<string, Json> {
  const prefix = `${MARK}:calls:${model}:`;
  const extras: Record<string, Json> = {};
  for (const block of blocks) {
    const data = block.type === "redacted_thinking" ? str(block.data) : "";
    if (!data.startsWith(prefix)) continue;
    try {
      const read: unknown = JSON.parse(Buffer.from(data.slice(prefix.length), "base64url").toString("utf-8"));
      if (isObject(read)) for (const [id, extra] of Object.entries(read)) if (isObject(extra)) extras[id] = extra;
    } catch {
      // A mark this gateway did not write: nothing to hand back.
    }
  }
  return extras;
}

/**
 * The value Google documents for a call its model did not sign — one made by
 * another model, or whose signature was lost: the check of the signature is
 * then skipped instead of the request refused.
 */
const UNSIGNED_CALL = "skip_thought_signature_validator";

/** Whether a call carries Gemini's signature. */
const signed = (extra: Json | undefined): boolean => isObject(extra?.google) && typeof extra.google.thought_signature === "string";

/* ---- The user's side ---------------------------------------------------------- */

const DOCUMENT_LEFT_OUT = "[A document was attached here. This model's API takes no file: its content is not available.]";
const IMAGE_LEFT_OUT = "[An image was attached here, in a form this model's API does not take.]";
/** In place of an image, for a model that refused the request that carried it. */
const IMAGE_NOT_READ = "[An image was attached here. This model does not read images: it is not shown, and nothing of it is known.]";
const TOOL_NO_OUTPUT = "(no output)";
const TOOL_PICTURES = "(the result is the image that follows)";

function imageUrl(block: Json): string | undefined {
  const source = isObject(block.source) ? block.source : {};
  if (source.type === "base64" && typeof source.data === "string") return `data:${str(source.media_type) || "image/png"};base64,${source.data}`;
  if (source.type === "url" && typeof source.url === "string") return source.url;
  return undefined;
}

/** What a block of a user's turn becomes: text, a picture, or nothing. */
function userParts(block: Json): ChatPart[] {
  switch (block.type) {
    case "text":
      return str(block.text) ? [{ type: "text", text: str(block.text) }] : [];
    case "image": {
      const url = imageUrl(block);
      return [url ? { type: "image_url", image_url: { url } } : { type: "text", text: IMAGE_LEFT_OUT }];
    }
    case "document": {
      const source = isObject(block.source) ? block.source : {};
      if (source.type === "text" && typeof source.data === "string") return source.data ? [{ type: "text", text: source.data }] : [];
      if (source.type === "content") return blocksOf(source.content).flatMap(userParts);
      return [{ type: "text", text: DOCUMENT_LEFT_OUT }];
    }
    default:
      // A kind this format has no word for: its text, when it has one.
      return typeof block.text === "string" && block.text ? [{ type: "text", text: block.text }] : [];
  }
}

/** Text alone is a string — what every model's template takes; a picture
 *  makes it a list of parts. */
function collapse<Part extends ChatPart | ThinkingPart>(parts: Part[]): string | Part[] {
  if (parts.every((part) => part.type === "text")) return parts.map((part) => (part as { text: string }).text).join("\n\n");
  return parts;
}

/**
 * The result of a tool. This format gives it a message of its own, of text:
 * the pictures a tool returned (a screenshot, an image read) go to the
 * user's turn that follows, named after their call.
 */
function toolResult(block: Json, upstream: Upstream): { message: ChatMessage; pictures: ChatPart[] } {
  const parts = blocksOf(block.content).flatMap(userParts);
  const text = parts
    .filter((part) => part.type === "text")
    .map((part) => (part as { text: string }).text)
    .join("\n\n");
  const images = parts.filter((part) => part.type === "image_url");
  const id = sentToolId(str(block.tool_use_id), upstream);
  const pictures: ChatPart[] = images.length > 0 ? [{ type: "text", text: `Image returned by the tool call ${id}:` }, ...images] : [];
  return { message: { role: "tool", tool_call_id: id, content: text || (images.length > 0 ? TOOL_PICTURES : TOOL_NO_OUTPUT) }, pictures };
}

/** Whether a translated request carries a picture. */
export function carriesImages(request: ChatRequest): boolean {
  return request.messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part.type === "image_url"));
}

/**
 * The same request with every picture replaced by a line that says one was
 * there (2026-12-18): for a model that reads text only. Its provider refuses
 * the whole request when a picture is in it — and a picture stays in the
 * conversation, so every turn after it would be refused too.
 */
export function withoutImages(request: ChatRequest): ChatRequest {
  return {
    ...request,
    messages: request.messages.map((message) => {
      if (!Array.isArray(message.content) || !message.content.some((part) => part.type === "image_url")) return message;
      const parts: (ChatPart | ThinkingPart)[] = message.content.map((part) => (part.type === "image_url" ? { type: "text", text: IMAGE_NOT_READ } : part));
      return { ...message, content: collapse(parts) } as ChatMessage;
    }),
  };
}

/* ---- The ids of the tool calls ------------------------------------------------ */

/**
 * What the id of a tool call may be for the engine: the characters of the ids
 * its own API gives, and a length a file's name can hold — the engine names
 * after an id the file it keeps a long result in.
 */
const ENGINE_ID = /^[a-zA-Z0-9_-]+$/;
const ENGINE_ID_MAX = 128;
/** An id made here around the provider's: `allkin<n>_<its id, in base64url>`. */
const WRAPPED_ID = /^allkin\d+_([A-Za-z0-9_-]+)$/;

/**
 * The id the engine is given for a call the provider named `given`.
 *
 * The engine pairs a call with its result by that id, and drops the call and
 * the result it sees a second time: an id must be new in the conversation,
 * whatever the provider does — some name every call "0", some name none. An
 * id already taken, or one written in other characters, is wrapped: the
 * provider's own stays inside and goes back to it (providerToolId). One too
 * long to be kept inside another is replaced, like a missing one: the provider
 * is then given the new id back, with the call and with its result.
 * `taken` holds the ids of the conversation, and learns the one given here.
 */
export function engineToolId(given: string, taken: Set<string>): string {
  let id = "";
  if (given && given.length <= ENGINE_ID_MAX && ENGINE_ID.test(given) && !WRAPPED_ID.test(given) && !taken.has(given)) {
    id = given;
  } else if (given) {
    const inside = Buffer.from(given, "utf-8").toString("base64url");
    let n = 1;
    while (taken.has(`allkin${n}_${inside}`)) n++;
    const wrapped = `allkin${n}_${inside}`;
    if (wrapped.length <= ENGINE_ID_MAX) id = wrapped;
  }
  while (!id || taken.has(id)) id = `call_${randomBytes(12).toString("hex")}`;
  taken.add(id);
  return id;
}

/** The provider's own id of a call, from the one the engine was given. */
export function providerToolId(id: string): string {
  const wrapped = WRAPPED_ID.exec(id);
  return wrapped ? Buffer.from(wrapped[1]!, "base64url").toString("utf-8") : id;
}

const ID_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * The id a call goes to `upstream` with: the provider's own — or, for an API
 * that takes ids of one form only (`toolIdLength`), one of that form made
 * from it, the same for the call and its result, at every request.
 */
function sentToolId(id: string, upstream: Upstream): string {
  const own = providerToolId(id);
  const length = upstream.toolIdLength;
  if (!length || new RegExp(`^[A-Za-z0-9]{${length}}$`).test(own)) return own;
  const digest = createHash("sha256").update(own).digest();
  let made = "";
  for (let i = 0; i < length; i++) made += ID_LETTERS[digest[i % digest.length]! % ID_LETTERS.length];
  return made;
}

/** The ids of the tool calls a conversation already holds, results included. */
export function toolIdsOf(messages: unknown): Set<string> {
  const ids = new Set<string>();
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isObject(message)) continue;
    for (const block of blocksOf(message.content)) {
      const id = block.type === "tool_use" ? str(block.id) : block.type === "tool_result" ? str(block.tool_use_id) : "";
      if (id) ids.add(id);
    }
  }
  return ids;
}

/* ---- The assistant's side ----------------------------------------------------- */

/**
 * `model`: the model asked, when its own reasoning is to go back with this
 * message; absent, no reasoning goes. `asked`: the model asked, whose
 * signatures of calls go back whatever happens to its reasoning.
 */
function assistantMessage(content: unknown, upstream: Upstream, asked: string, model?: string): ChatMessage {
  const texts: string[] = [];
  const calls: ChatToolCall[] = [];
  const reasoning: Partial<Record<ReasoningForm, string>> = {};
  const blocks = blocksOf(content);
  const extras = extrasOf(blocks, asked);
  for (const block of blocks) {
    if (block.type === "text") {
      if (str(block.text)) texts.push(str(block.text));
    } else if (block.type === "tool_use") {
      const extra = extras[str(block.id)];
      calls.push({
        id: sentToolId(str(block.id), upstream),
        type: "function",
        function: { name: str(block.name), arguments: JSON.stringify(block.input ?? {}) },
        ...(extra ? { extra_content: extra } : {}),
      });
    } else if (block.type === "thinking" && model !== undefined && str(block.thinking)) {
      const form = formOf(block.signature, model);
      if (form) reasoning[form] = (reasoning[form] ?? "") + str(block.thinking);
    }
    // Anything else — reasoning another model signed, what Anthropic's API
    // ran itself — has no place in this format.
  }
  // The first call of a step carries the signature there, by Google's rule.
  const first = calls[0];
  if (upstream.signedCalls && first && !signed(first.extra_content)) {
    first.extra_content = { ...first.extra_content, google: { ...(isObject(first.extra_content?.google) ? first.extra_content.google : {}), thought_signature: UNSIGNED_CALL } };
  }
  // Reasoning that was written inside the answer goes back inside it.
  const text = [reasoning.think ? `<think>${reasoning.think}</think>` : "", ...texts].filter(Boolean).join("\n\n");
  // Mistral's goes back as the part it came as, before the text.
  const parts: (ChatPart | ThinkingPart)[] | undefined = reasoning.chunks
    ? [{ type: "thinking", thinking: [{ type: "text", text: reasoning.chunks }] }, ...(text ? [{ type: "text" as const, text }] : [])]
    : undefined;
  const said = parts ?? text;
  const message: ChatMessage = calls.length > 0 ? { role: "assistant", content: parts ?? (text || null), tool_calls: calls } : { role: "assistant", content: said };
  if (reasoning.reasoning_content) message.reasoning_content = reasoning.reasoning_content;
  if (reasoning.reasoning) message.reasoning = reasoning.reasoning;
  return message;
}

/* ---- The conversation --------------------------------------------------------- */

/** Whether a message is the user speaking — not the results of tools, which
 *  continue the work the assistant is at. */
function opensTurn(message: Json): boolean {
  return message.role === "user" && !blocksOf(message.content).some((block) => block.type === "tool_result");
}

/**
 * The turns, in this format's order: the results of the tools right after the
 * assistant's message that called them, then whatever else the user's side
 * holds — its words, its pictures, a system message of the middle of the
 * conversation — as one user message.
 *
 * Anthropic's format reads the messages of one side that follow each other as
 * one turn; this one wants each side to speak once, and a result right after
 * its call. So the assistant's messages that follow each other become one —
 * and one that holds nothing for this format (reasoning that does not go
 * back, no text, no call) becomes none: what the user said before and after
 * it is then one turn too.
 *
 * `reasoningOf`: the model whose reasoning goes back, for the assistant's
 * messages since the user last spoke; absent, none goes.
 */
function convertMessages(messages: unknown[], upstream: Upstream, asked: string, reasoningOf?: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  /** What the user's side said since the assistant last spoke. */
  let waiting: ChatPart[] = [];
  /** The blocks of the assistant's messages that follow each other. */
  let said: Json[] = [];
  let saidSinceUser = false;
  const flushUser = () => {
    const last = out[out.length - 1];
    if (waiting.length > 0 && upstream.noUserAfterResult && last?.role === "tool") {
      // An API that takes no user right after a result: it goes with the result.
      const before: ChatPart[] = typeof last.content === "string" ? [{ type: "text", text: last.content }] : ((last.content ?? []) as ChatPart[]);
      last.content = collapse([...before, ...waiting]);
    } else if (waiting.length > 0) {
      out.push({ role: "user", content: collapse(waiting) });
    }
    waiting = [];
  };
  const flushAssistant = () => {
    if (said.length === 0) return;
    const message = assistantMessage(said, upstream, asked, saidSinceUser ? reasoningOf : undefined);
    said = [];
    if (!message.content && !message.tool_calls) return;
    flushUser();
    out.push(message);
  };
  let turnStart = -1;
  messages.forEach((message, index) => {
    if (isObject(message) && opensTurn(message)) turnStart = index;
  });
  messages.forEach((message, index) => {
    if (!isObject(message)) return;
    if (message.role === "assistant") {
      // No message of the user's side stands inside a run: all of it is on
      // the same side of the user's last words.
      said.push(...blocksOf(message.content));
      saidSinceUser = index > turnStart;
    } else if (message.role === "system") {
      const text = systemText(message.content);
      if (!text) return;
      flushAssistant();
      waiting.push({ type: "text", text: systemNote(text) });
    } else {
      for (const block of blocksOf(message.content)) {
        if (block.type === "tool_result") {
          const { message: result, pictures } = toolResult(block, upstream);
          flushAssistant();
          out.push(result);
          waiting.push(...pictures);
        } else {
          const parts = userParts(block);
          if (parts.length === 0) continue;
          flushAssistant();
          waiting.push(...parts);
        }
      }
    }
  });
  flushAssistant();
  flushUser();
  return out;
}

/* ---- The tools ---------------------------------------------------------------- */

/** The tools the application defines become functions; a tool of Anthropic's
 *  API — one it describes by a type, with no schema — is named in `foreign`. */
function convertTools(tools: unknown): { tools: ChatTool[]; foreign: string[] } {
  const converted: ChatTool[] = [];
  const foreign: string[] = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!isObject(tool)) continue;
    const name = str(tool.name);
    if (name && isObject(tool.input_schema)) {
      const description = str(tool.description);
      // What names the dialect of a schema says nothing to a function: some
      // APIs refuse a key they do not know there.
      const { $schema: _dialect, ...parameters } = tool.input_schema;
      converted.push({ type: "function", function: { name, ...(description ? { description } : {}), parameters } });
    } else {
      foreign.push(str(tool.type) || name || "unknown");
    }
  }
  return { tools: converted, foreign };
}

function toolChoice(choice: unknown): Pick<ChatRequest, "tool_choice" | "parallel_tool_calls"> {
  if (!isObject(choice)) return {};
  const out: Pick<ChatRequest, "tool_choice" | "parallel_tool_calls"> = {};
  if (choice.type === "auto") out.tool_choice = "auto";
  else if (choice.type === "any") out.tool_choice = "required";
  else if (choice.type === "none") out.tool_choice = "none";
  else if (choice.type === "tool" && typeof choice.name === "string") out.tool_choice = { type: "function", function: { name: choice.name } };
  if (choice.disable_parallel_tool_use === true) out.parallel_tool_calls = false;
  return out;
}

/** The schema an answer must follow, wherever the request carries it. */
function answerSchema(body: Json): unknown {
  const config = isObject(body.output_config) ? body.output_config : {};
  const format = isObject(config.format) ? config.format : isObject(body.output_format) ? body.output_format : undefined;
  return format?.type === "json_schema" && isObject(format.schema) ? format.schema : undefined;
}

/**
 * The conversation's Effort, in OpenAI's words (2026-12-21). The engine
 * always says one, `high` when nothing was chosen — the default of
 * Anthropic's API —, so `high` leaves the provider's own default: nothing is
 * sent. Less goes as less; `xhigh` and `max` as the most OpenAI's format
 * names everywhere, `high`.
 */
function reasoningEffort(body: Json): ChatRequest["reasoning_effort"] {
  const effort = isObject(body.output_config) ? body.output_config.effort : undefined;
  if (effort === "low" || effort === "medium") return effort;
  if (effort === "xhigh" || effort === "max") return "high";
  return undefined;
}

/* ---- The request -------------------------------------------------------------- */

/** `reasoning: false` leaves the model's reasoning out — for a provider that
 *  refused a request carrying it (call.ts). */
export function toChatRequest(body: unknown, upstream: Upstream, { reasoning = true }: { reasoning?: boolean } = {}): Translated {
  if (!isObject(body)) return { ok: false, message: "The request must be a JSON object." };
  const model = str(body.model).trim();
  if (!model) return { ok: false, message: "model field is required" };
  if (!Array.isArray(body.messages)) return { ok: false, message: "messages field is required" };
  // The check of risky tool calls the engine asks Anthropic's API to run with
  // the answer. Nobody runs it here: said so, in the way the engine expects —
  // a refusal that names the field —, and it runs the check itself.
  if (body.safeguards !== undefined) return { ok: false, message: `${upstream.label} runs no \`safeguards\` check: send the request without that field.` };

  const { tools, foreign } = convertTools(body.tools);
  if (tools.length === 0 && foreign.length > 0) {
    return {
      ok: false,
      message: `${upstream.label} cannot run ${foreign.join(", ")}: this tool belongs to Anthropic's API and is not available with this provider.`,
    };
  }

  const schema = answerSchema(body);
  const system = [systemText(body.system), schema !== undefined && upstream.jsonSchema === "instruction" ? schemaInstruction(schema) : ""].filter(Boolean).join("\n\n");
  const request: ChatRequest = {
    model,
    messages: [...(system ? [{ role: "system" as const, content: system }] : []), ...convertMessages(body.messages, upstream, model, reasoning ? model : undefined)],
    stream: true,
    ...(upstream.streamUsage ? { stream_options: { include_usage: true as const } } : {}),
  };
  if (typeof body.max_tokens === "number" && body.max_tokens > 0) request.max_tokens = Math.floor(body.max_tokens);
  if (typeof body.temperature === "number") request.temperature = body.temperature;
  if (typeof body.top_p === "number") request.top_p = body.top_p;
  const stops = Array.isArray(body.stop_sequences) ? body.stop_sequences.filter((stop): stop is string => typeof stop === "string" && stop !== "") : [];
  if (stops.length > 0) request.stop = stops.slice(0, 4);
  const effort = reasoningEffort(body);
  if (effort) request.reasoning_effort = effort;
  if (tools.length > 0) {
    request.tools = tools;
    Object.assign(request, toolChoice(body.tool_choice));
  }
  if (schema !== undefined && upstream.jsonSchema === "native") {
    request.response_format = { type: "json_schema", json_schema: { name: "answer", schema, strict: true } };
  }
  const handsReasoning = request.messages.some(
    (message) =>
      message.reasoning_content !== undefined ||
      message.reasoning !== undefined ||
      (message.role === "assistant" && typeof message.content === "string" && message.content.startsWith("<think>")) ||
      (Array.isArray(message.content) && message.content.some((part) => part.type === "thinking")),
  );
  return { ok: true, request, reasoning: handsReasoning };
}
