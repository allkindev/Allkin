/**
 * The tools of the capabilities beyond images (src/capabilities/): one MCP
 * server, "allkin-media", and one tool per capability the agent is granted
 * AND that has a service in force — the one without the other mounts nothing
 * (see agent-worker.ts), as for generate_image (image-gen-tool.ts).
 *
 *   generate_video    a description → a file in data/videos/, shown in the thread
 *   speak             a text → a file in data/audio/, shown in the thread
 *   transcribe_audio  a file of data/ → its text, also saved next to it
 *   read_document     a PDF or an image of data/ → its text, also saved next to it
 *
 * What the agent receives is the PATH of a file, or the text: never the
 * bytes of a video or an audio — the user sees them in the thread.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { ensureAgentDataDir, resolveDataPath } from "./agent-data.js";
import { resolveCapability, type FileInput, type GrantableCapability } from "./capabilities/index.js";
import { appendHistoryEvent, type MediaRecord } from "./history.js";

export const MEDIA_SERVER_NAME = "allkin-media";
export const GENERATE_VIDEO_TOOL_NAME = `mcp__${MEDIA_SERVER_NAME}__generate_video`;
export const SPEAK_TOOL_NAME = `mcp__${MEDIA_SERVER_NAME}__speak`;
export const TRANSCRIBE_TOOL_NAME = `mcp__${MEDIA_SERVER_NAME}__transcribe_audio`;
export const READ_DOCUMENT_TOOL_NAME = `mcp__${MEDIA_SERVER_NAME}__read_document`;

export const MEDIA_TOOL_NAMES: Record<GrantableCapability, string> = {
  "video.generate": GENERATE_VIDEO_TOOL_NAME,
  "speech.tts": SPEAK_TOOL_NAME,
  "speech.transcribe": TRANSCRIBE_TOOL_NAME,
  "document.read": READ_DOCUMENT_TOOL_NAME,
};

/** Files given to a provider: beyond this, the upload fails or costs too much. */
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
/** Videos and speeches running at once for the whole process of the agent. */
const MAX_IN_FLIGHT = 2;
let inFlight = 0;

const MIME: Record<string, string> = {
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac", ".webm": "audio/webm", ".mp4": "video/mp4", ".mov": "video/quicktime",
  ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
};
const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".flac", ".webm", ".mp4", ".mov"]);
const DOCUMENT_EXTS = new Set([".pdf", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"]);

/** « Un chat roux sur un toit » → « un-chat-roux-sur-un-toit », at most 40. */
function slug(text: string): string {
  const whole = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (whole.length <= 40) return whole || "file";
  const cut = whole.slice(0, 41);
  const dash = cut.lastIndexOf("-");
  return cut.slice(0, dash > 10 ? dash : 40);
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], ...(isError ? { isError: true } : {}) });

/** A file of the agent's data/, read for a provider — or the reason it cannot be. */
function readInput(agentId: string, relativePath: string, allowed: Set<string>, what: string): FileInput | string {
  let absolute: string;
  try {
    absolute = resolveDataPath(agentId, relativePath);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const ext = extname(absolute).toLowerCase();
  if (!allowed.has(ext)) return `Not ${what}: ${relativePath} (${[...allowed].join(", ")}).`;
  let size: number;
  try {
    size = statSync(absolute).size;
  } catch {
    return `File not found: ${relativePath}.`;
  }
  if (size > MAX_INPUT_BYTES) return `File too large (${Math.round(size / 1024 / 1024)} MB, at most ${MAX_INPUT_BYTES / 1024 / 1024} MB).`;
  return { bytes: readFileSync(absolute), filename: basename(absolute), mime: MIME[ext] ?? "application/octet-stream" };
}

/** The text of a transcription or of a document, saved next to its source:
 *  "audio/call.mp3" → "audio/call.txt" (a free name when it exists). */
function saveTextBeside(agentId: string, relativePath: string, ext: string, content: string): string {
  const dir = dirname(relativePath);
  const base = basename(relativePath, extname(relativePath));
  let candidate = join(dir, `${base}${ext}`);
  for (let n = 2; ; n++) {
    try {
      statSync(resolveDataPath(agentId, candidate));
      candidate = join(dir, `${base}-${n}${ext}`);
    } catch {
      break;
    }
  }
  writeFileSync(resolveDataPath(agentId, candidate), content, { mode: 0o600 });
  return candidate;
}

export function createMediaMcpServer(
  agentId: string,
  sessionPath: string,
  granted: Set<GrantableCapability>,
  /** Tells the thread at once; the history keeps the trace for reloads. */
  onMedia: (record: MediaRecord, timestamp: string) => void
) {
  const notSet = (what: string) => text(`No ${what} service is set. Tell the user to switch it on, on the page of a service that has it (Services).`, true);
  const busy = () => text("Too many generations in progress: wait for the previous ones to finish.", true);

  /** Writes the bytes under data/<folder>/, records and announces the file. */
  const store = (folder: string, kind: MediaRecord["kind"], base: string, ext: string, bytes: Buffer, record: Omit<MediaRecord, "path" | "kind" | "bytes">) => {
    const dir = join(ensureAgentDataDir(agentId), folder);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = `${base}.${ext}`;
    writeFileSync(join(dir, name), bytes, { mode: 0o600 });
    const full: MediaRecord = { ...record, kind, path: `${folder}/${name}`, bytes: bytes.length };
    const timestamp = new Date().toISOString();
    try {
      appendHistoryEvent(sessionPath, { type: "media", timestamp, media: full });
    } catch {
      // The trace must never fail the generation.
    }
    onMedia(full, timestamp);
    return full.path;
  };

  const tools = [];

  if (granted.has("video.generate")) {
    tools.push(
      tool(
        "generate_video",
        "Generates a short video from a description, saves it in your files (videos/ folder) and shows it to the user in the conversation. " +
          "You receive the path of the file, not the video: you cannot watch it. Slow (minutes) and expensive: only on request, one at a time.",
        {
          prompt: z.string().min(3).max(2000).describe("Description of the video, in English: subject, motion, camera, style, light, mood. Precise and concrete — the model knows nothing of the conversation."),
          shape: z.enum(["square", "portrait", "landscape"]).optional().describe("Format: landscape (default), portrait or square."),
          seconds: z.number().int().min(2).max(15).optional().describe("Wanted length in seconds; the model rounds it to what it does (often 5 or 10)."),
          name: z.string().max(60).optional().describe("Short name for the file; taken from the description otherwise."),
        },
        async (args) => {
          const gen = resolveCapability("video.generate");
          if (!gen) return notSet("video");
          if (inFlight >= MAX_IN_FLIGHT) return busy();
          inFlight++;
          const started = Date.now();
          try {
            const video = await gen.provider.generate(gen.service, gen.model, { prompt: args.prompt, shape: args.shape ?? "landscape", seconds: args.seconds });
            const path = store("videos", "video", `${stamp()}-${slug(args.name || args.prompt)}`, video.ext, video.bytes, {
              prompt: args.prompt,
              model: gen.model,
              serviceLabel: gen.service.label,
              durationMs: Date.now() - started,
            });
            return text(`Video saved: ${path} (${Math.round(video.bytes.length / 1024)} KB, ${gen.model}). The user sees it in the conversation.`);
          } catch (error) {
            return text(`Video generation failed: ${error instanceof Error ? error.message : String(error)}`, true);
          } finally {
            inFlight--;
          }
        }
      )
    );
  }

  if (granted.has("speech.tts")) {
    tools.push(
      tool(
        "speak",
        "Turns a text into speech, saves the audio in your files (audio/ folder) and plays it to the user in the conversation. " +
          "You receive the path of the file. Only on request: every character spoken is billed to the service.",
        {
          text: z.string().min(1).max(5000).describe("The text to say, in the language it is written in. Punctuation guides the pauses."),
          voice: z.string().max(80).optional().describe("A voice of the service (its id), when the user asked for one; the default voice otherwise."),
          language: z.string().max(10).optional().describe("BCP-47 code of the language the text is written in (fr, en, es, de…). Always give it: some services say the text with the wrong accent without it."),
          name: z.string().max(60).optional().describe("Short name for the file; taken from the text otherwise."),
        },
        async (args) => {
          const gen = resolveCapability("speech.tts");
          if (!gen) return notSet("speech");
          if (inFlight >= MAX_IN_FLIGHT) return busy();
          inFlight++;
          const started = Date.now();
          try {
            const audio = await gen.provider.speak(gen.service, gen.model, { text: args.text, voice: args.voice, language: args.language });
            const path = store("audio", "audio", `${stamp()}-${slug(args.name || args.text)}`, audio.ext, audio.bytes, {
              prompt: args.text,
              model: gen.model,
              serviceLabel: gen.service.label,
              durationMs: Date.now() - started,
            });
            return text(`Audio saved: ${path} (${Math.round(audio.bytes.length / 1024)} KB, ${gen.model}). The user hears it in the conversation.`);
          } catch (error) {
            return text(`Speech failed: ${error instanceof Error ? error.message : String(error)}`, true);
          } finally {
            inFlight--;
          }
        }
      )
    );
  }

  if (granted.has("speech.transcribe")) {
    tools.push(
      tool(
        "transcribe_audio",
        "Transcribes an audio or video file of your data/ folder (mp3, wav, ogg, m4a, flac, webm, mp4, mov) into text. " +
          "The text comes back to you and is also saved as a .txt next to the file. Long files take time and are billed to the service.",
        {
          path: z.string().min(1).max(500).describe("Path of the file, relative to your data/ folder (for example Upload/meeting.mp3)."),
          language: z.string().max(10).optional().describe("ISO-639-1 code of the spoken language (fr, en…) when known; recognised otherwise."),
        },
        async (args) => {
          const gen = resolveCapability("speech.transcribe");
          if (!gen) return notSet("transcription");
          const input = readInput(agentId, args.path, AUDIO_EXTS, "an audio or video file");
          if (typeof input === "string") return text(input, true);
          try {
            const { text: transcript } = await gen.provider.transcribe(gen.service, gen.model, { file: input, language: args.language });
            if (!transcript.trim()) return text("The service returned no text: the file may be silent or unreadable.", true);
            const saved = saveTextBeside(agentId, args.path, ".txt", transcript);
            return text(`Transcription saved: ${saved}\n\n${transcript}`);
          } catch (error) {
            return text(`Transcription failed: ${error instanceof Error ? error.message : String(error)}`, true);
          }
        }
      )
    );
  }

  if (granted.has("document.read")) {
    tools.push(
      tool(
        "read_document",
        "Reads the text of a PDF or of an image (scan, photo of a page) of your data/ folder — OCR, with the layout kept as Markdown. " +
          "The text comes back to you and is also saved as a .md next to the file. Use it for scanned or long documents; a short image, you can look at yourself.",
        {
          path: z.string().min(1).max(500).describe("Path of the file, relative to your data/ folder (for example Upload/invoice.pdf)."),
        },
        async (args) => {
          const gen = resolveCapability("document.read");
          if (!gen) return notSet("document reading");
          const input = readInput(agentId, args.path, DOCUMENT_EXTS, "a PDF or an image");
          if (typeof input === "string") return text(input, true);
          try {
            const { text: content } = await gen.provider.read(gen.service, gen.model, { file: input });
            if (!content.trim()) return text("The service found no text in this document.", true);
            const saved = saveTextBeside(agentId, args.path, ".md", content);
            const shown = content.length > 60_000 ? `${content.slice(0, 60_000)}\n\n[… ${content.length - 60_000} more characters in ${saved}]` : content;
            return text(`Text saved: ${saved}\n\n${shown}`);
          } catch (error) {
            return text(`Reading failed: ${error instanceof Error ? error.message : String(error)}`, true);
          }
        }
      )
    );
  }

  return createSdkMcpServer({ name: MEDIA_SERVER_NAME, version: "1.0.0", tools });
}
