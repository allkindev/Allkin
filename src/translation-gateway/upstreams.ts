/**
 * The AI providers that speak the OpenAI format only (2026-12-18).
 *
 * The engine speaks one format, Anthropic's Messages. A provider of this
 * table is reached through the gateway (server.ts), which translates each
 * request on the way out and each answer on the way back.
 *
 * A provider is one entry here, keyed by its id in Allkin (`ProviderId`,
 * config.ts), with what it does differently from the common ground. Nothing
 * of this folder imports the rest of Allkin: the gateway knows a format, not
 * the application.
 */
export interface Upstream {
  /** The provider's id in Allkin. */
  id: string;
  /** Its name, as an error handed back to the engine says it. */
  label: string;
  /** The root of its OpenAI-format API: `/chat/completions` is added. */
  baseUrl: string;
  /** Asks for the token counts in the last chunk of a stream
   *  (`stream_options.include_usage`). Off for an API that refuses the field. */
  streamUsage: boolean;
  /**
   * An answer asked as JSON of a given schema (`output_config.format`):
   * "native" hands the schema to the API (`response_format`), "instruction"
   * writes it into the request as a sentence — what every model can follow,
   * and what no API refuses.
   */
  jsonSchema: "native" | "instruction";
  /** How long it may take to start answering, when not the usual time
   *  (call.ts), in milliseconds. */
  answerWaitMs?: number;
  /** The length of an answer is asked as `max_completion_tokens`, the field
   *  its newer models take in place of `max_tokens`. */
  completionTokens?: true;
  /**
   * The ids of tool calls this API takes: so many letters and digits, no
   * other. An id of another form in the conversation — one another provider
   * gave, one the gateway made — is sent as one of that form, the same every
   * time (request.ts).
   */
  toolIdLength?: number;
  /** A message of the user never comes right after a tool's result there:
   *  what the user's side adds then goes with the last result. */
  noUserAfterResult?: true;
  /** A call the model makes must go back with the signature of its
   *  reasoning; one that has none goes with the value its maker documents
   *  for a call it did not sign (request.ts). */
  signedCalls?: true;
}

export const UPSTREAMS: Readonly<Record<string, Upstream>> = {
  /* NVIDIA's hosted catalogue (build.nvidia.com). Many models, from many
     makers, behind one address: what a model accepts differs from one to the
     next, so nothing optional is asked of the API itself. */
  nvidia: {
    id: "nvidia",
    label: "NVIDIA",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    streamUsage: true,
    jsonSchema: "instruction",
  },
  /* Groq (console.groq.com, 2026-12-20): the models it serves on its own
     chips — OpenAI's open models, Llama, Qwen… —, every one able to call
     tools by its documentation. Structured outputs cannot go with tools or a
     stream there: the schema is an instruction. */
  groq: {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    streamUsage: true,
    jsonSchema: "instruction",
  },
  /* OpenAI's own API (platform.openai.com, 2026-12-20). Its reasoning models
     take no `max_tokens`. */
  openai: {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    streamUsage: true,
    jsonSchema: "instruction",
    completionTokens: true,
  },
  /* Google's Gemini API, in its OpenAI format (2026-12-20). Its newer models
     sign each step of their reasoning, and refuse a call handed back without
     its signature. */
  gemini: {
    id: "gemini",
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    streamUsage: true,
    jsonSchema: "instruction",
    signedCalls: true,
  },
  /* Mistral AI (2026-12-20), its own API, which is close to OpenAI's: ids of
     calls of nine letters and digits, no message of the user right after a
     result, the counts of a stream in its last chunk without being asked. */
  mistral: {
    id: "mistral",
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    streamUsage: false,
    jsonSchema: "instruction",
    toolIdLength: 9,
    noUserAfterResult: true,
  },
  /* xAI (2026-12-20): Grok. Its address in the Messages format is deprecated
     by xAI itself; this one is what it keeps. */
  xai: {
    id: "xai",
    label: "xAI",
    baseUrl: "https://api.grok.com/v1",
    streamUsage: true,
    jsonSchema: "instruction",
  },
};

/** The id of the provider whose address the user types (manualUpstream). */
export const MANUAL_UPSTREAM = "openai-format";

/**
 * A provider of the OpenAI format at the address the user typed (2026-12-20):
 * a server of their own (vLLM, llama.cpp, a gateway) or a provider not listed
 * here. Nothing is known of it: what it refuses is learnt as for any other
 * (call.ts). `baseUrl` is the root of its API — the address of its
 * `/chat/completions` is taken back to that root. Undefined for an address
 * that is not http(s).
 */
export function manualUpstream(baseUrl: string): Upstream | undefined {
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  url.search = "";
  url.hash = "";
  const root = url.toString().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  return { id: MANUAL_UPSTREAM, label: url.host, baseUrl: root, streamUsage: true, jsonSchema: "instruction" };
}

export function upstreamOf(id: string | undefined): Upstream | undefined {
  return id !== undefined && Object.hasOwn(UPSTREAMS, id) ? UPSTREAMS[id] : undefined;
}
