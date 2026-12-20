/**
 * What a file holds, read once for a library (2026-12-20): the format is
 * recognised by the bytes first, the name second; the text comes from
 * Allkin's own readers when it can (readers.ts, legacy-office.ts, the PDF
 * reader), from a service only for what needs one — a transcription, the text
 * of a scan —, and a picture is handed to the model to look at.
 *
 * Nothing here decides what to remember: that is the agent's, from what this
 * gives back. Nothing here writes outside the temporary folder it makes.
 */
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import jpeg from "jpeg-js";
import { readPdf } from "../pdf/reader.js";
import { ffmpegPath, probeTileGrid, runFfmpeg } from "./ffmpeg.js";
import { CfbError, CfbFile, LegacyError, legacyKind, readDoc, readMsg, readPpt, readXls } from "./legacy-office.js";
import {
  decodeText,
  htmlToText,
  looksLikeText,
  MAX_TEXT_CHARS,
  readDocxText,
  readEml,
  readEpubText,
  readOdfText,
  readPptxText,
  readXlsxText,
  ReadError,
  rtfToText,
  zipFormat,
} from "./readers.js";
import { isCfb } from "./cfb.js";

export type SourceKind = "document" | "spreadsheet" | "presentation" | "book" | "mail" | "image" | "audio" | "video" | "text" | "archive" | "other";

export interface ChildFile {
  name: string;
  bytes: Buffer;
}

export interface Extracted {
  kind: SourceKind;
  /** The format, as a short name: pdf, docx, doc, xls, mp3, heic… */
  format: string;
  text: string;
  title?: string;
  /** "full": all of it was read; "partial": some of it (pages without text, a cut); "none": kept, not read. */
  read: "full" | "partial" | "none";
  /** Why it was not read, or what was not: for the model. */
  note?: string;
  /** A picture to look at, base64 JPEG, PNG, GIF or WebP. */
  image?: { data: string; mime: string };
  /** What the file holds that is a file of its own: a mail's attachments, an archive's entries. */
  children?: ChildFile[];
  pages?: number;
}

export interface ExtractServices {
  /** The text of a recording, by the transcription service; null when the agent has none. */
  transcribe: ((file: { bytes: Buffer; filename: string; mime: string }, language?: string) => Promise<string>) | null;
  /** The text of a scan or a picture of a page, by the document-reading service; null when the agent has none. */
  ocr: ((file: { bytes: Buffer; filename: string; mime: string }) => Promise<string>) | null;
}

export interface ExtractOptions {
  language?: string;
  /** Read the text of a picture too (a page, a receipt, a screenshot), with the document-reading service. */
  ocr?: boolean;
}

/** Past this, a file is not taken: a service refuses it, and a library is not a store of videos. */
export const MAX_SOURCE_BYTES = 512 * 1024 * 1024;
/** What a transcription or reading service takes in one file. */
const SERVICE_MAX_BYTES = 64 * 1024 * 1024;
/** What the model takes as a picture, before the base64 that adds a third. */
const IMAGE_MAX_BYTES = 3_700_000;
const IMAGE_MAX_SIDE = 1568;
const ARCHIVE_MAX_FILES = 40;
const ARCHIVE_MAX_BYTES = 300 * 1024 * 1024;

const AUDIO = new Map<string, string>([
  ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["ogg", "audio/ogg"], ["oga", "audio/ogg"], ["opus", "audio/ogg"], ["m4a", "audio/mp4"],
  ["aac", "audio/aac"], ["flac", "audio/flac"], ["wma", "audio/x-ms-wma"], ["amr", "audio/amr"], ["aif", "audio/aiff"], ["aiff", "audio/aiff"],
]);
const VIDEO = new Map<string, string>([
  ["mp4", "video/mp4"], ["m4v", "video/mp4"], ["mov", "video/quicktime"], ["webm", "video/webm"], ["mkv", "video/x-matroska"],
  ["avi", "video/x-msvideo"], ["wmv", "video/x-ms-wmv"], ["3gp", "video/3gpp"], ["mpeg", "video/mpeg"], ["mpg", "video/mpeg"], ["ts", "video/mp2t"],
]);
/** What the transcription services take as it is (media-tools.ts). */
const SERVICE_SOUNDS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "webm", "mp4", "mov"]);
const MODEL_IMAGES = new Map<string, string>([["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"], ["gif", "image/gif"], ["webp", "image/webp"]]);
const OTHER_IMAGES = new Set(["heic", "heif", "avif", "tif", "tiff", "bmp", "ico", "jxl"]);
const TEXT_FORMATS = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml", "log", "ini", "toml", "conf", "srt", "vtt", "tex", "org", "rst", "adoc", "ics", "vcf"]);

/** The format by the file's first bytes; the extension when they say nothing. */
export function sniffFormat(path: string, bytes: Buffer): string {
  const ext = extname(path).slice(1).toLowerCase();
  const head = bytes.subarray(0, 16);
  const ascii = head.toString("latin1");
  if (ascii.startsWith("%PDF")) return "pdf";
  if (isCfb(bytes)) return "cfb";
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return "zip";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (ascii.startsWith("\x89PNG")) return "png";
  if (ascii.startsWith("GIF8")) return "gif";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return "webp";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE") return "wav";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 11) === "AVI") return "avi";
  if (ascii.startsWith("OggS")) return ext === "opus" ? "opus" : "ogg";
  if (ascii.startsWith("fLaC")) return "flac";
  if (ascii.startsWith("ID3")) return "mp3";
  if (ascii.slice(4, 8) === "ftyp") {
    const brand = ascii.slice(8, 12);
    if (/^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(brand)) return "heic";
    if (brand === "avif" || brand === "avis") return "avif";
    if (brand.startsWith("M4A") || brand === "M4B ") return "m4a";
    if (brand === "qt  ") return "mov";
    return VIDEO.has(ext) || AUDIO.has(ext) ? ext : "mp4";
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return ext === "mkv" ? "mkv" : "webm";
  if (ascii.startsWith("{\\rtf")) return "rtf";
  if (ascii.startsWith("II*\0") || ascii.startsWith("MM\0*")) return "tiff";
  if (ascii.startsWith("BM") && ext === "bmp") return "bmp";
  if (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0 && (ext === "mp3" || !ext)) return "mp3";
  return ext;
}

const kindOfDocument = (format: string): SourceKind =>
  format === "xlsx" || format === "xls" || format === "ods" || format === "csv" || format === "tsv"
    ? "spreadsheet"
    : format === "pptx" || format === "ppt" || format === "odp"
      ? "presentation"
      : "document";

function cut(text: string): { text: string; cut: boolean } {
  return text.length > MAX_TEXT_CHARS ? { text: text.slice(0, MAX_TEXT_CHARS), cut: true } : { text, cut: false };
}

const fail = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Reads one file. Never throws for a file it cannot read: it says so in `note`, with `read: "none"`. */
export async function extractFile(path: string, services: ExtractServices, options: ExtractOptions = {}): Promise<Extracted> {
  const size = statSync(path).size;
  if (size > MAX_SOURCE_BYTES) {
    return { kind: "other", format: extname(path).slice(1).toLowerCase() || "file", text: "", read: "none", note: `The file is too large for the library (${Math.round(size / 1024 / 1024)} MB, at most ${MAX_SOURCE_BYTES / 1024 / 1024} MB).` };
  }
  // A recording past 128 MB is never read whole here: ffmpeg reads it from the disk.
  const whole = size <= SERVICE_MAX_BYTES * 2 ? readFileSync(path) : null;
  let head = whole;
  if (!head) {
    head = Buffer.alloc(64 * 1024);
    const fd = openSync(path, "r");
    try {
      head = head.subarray(0, readSync(fd, head, 0, head.length, 0));
    } finally {
      closeSync(fd);
    }
  }
  let format = sniffFormat(path, head);
  if (!whole && ["pdf", "cfb", "rtf", "html", "htm", "xhtml", "mht", "svg", "eml"].includes(format)) {
    return { kind: kindOfDocument(format), format, text: "", read: "none", note: `The file is too large to be read here (${Math.round(size / 1024 / 1024)} MB).` };
  }
  try {
    if (format === "pdf") return await extractPdf(path, whole!, services);
    if (format === "cfb") return extractLegacy(whole!);
    if (format === "zip") format = zipFormat(path);
    switch (format) {
      case "docx":
        return asDocument("docx", readDocxText(path));
      case "xlsx":
        return asDocument("xlsx", readXlsxText(path));
      case "pptx":
        return asDocument("pptx", readPptxText(path));
      case "odt":
      case "ods":
      case "odp":
        return asDocument(format, readOdfText(path));
      case "epub": {
        const book = readEpubText(path);
        const { text, cut: wasCut } = cut(book.text);
        return { kind: "book", format, text, ...(book.title ? { title: book.title } : {}), read: wasCut ? "partial" : "full", ...(wasCut ? { note: "The book was cut at five million characters." } : {}) };
      }
      case "zip":
        return await extractArchive(path);
      case "eml": {
        const mail = await readEml(path);
        return { kind: "mail", format, text: mail.text, title: mail.subject, read: "full", children: mail.attachments };
      }
      case "rtf":
        return asDocument("rtf", rtfToText(decodeText(whole!)));
      case "html":
      case "htm":
      case "xhtml":
      case "mht": {
        const page = htmlToText(decodeText(whole!));
        return { kind: "document", format, text: cut(page.text).text, ...(page.title ? { title: page.title } : {}), read: "full" };
      }
      case "svg": {
        const texts = [...decodeText(whole!).matchAll(/<(?:text|title|desc)\b[^>]*>([\s\S]*?)<\/(?:text|title|desc)>/gi)].map((m) => htmlToText(m[1]!).text).filter(Boolean);
        return { kind: "image", format, text: texts.join("\n"), read: texts.length ? "partial" : "none", note: "A drawing (SVG): only the words written in it are read." };
      }
    }
    if (MODEL_IMAGES.has(format) || OTHER_IMAGES.has(format)) return await extractImage(path, format, size, services, options);
    if (AUDIO.has(format) || VIDEO.has(format)) return await extractRecording(path, format, size, head, services, options);
    if (whole && (TEXT_FORMATS.has(format) || looksLikeText(whole))) {
      const { text, cut: wasCut } = cut(decodeText(whole));
      return { kind: format === "csv" || format === "tsv" ? "spreadsheet" : "text", format: format || "txt", text, read: wasCut ? "partial" : "full" };
    }
    return { kind: "other", format: format || "file", text: "", read: "none", note: `A file of a kind the library does not read (${format || "no extension"}): it is kept, findable by its name and by what you write of it.` };
  } catch (error) {
    if (error instanceof LegacyError || error instanceof ReadError || error instanceof CfbError) {
      return { kind: kindOfDocument(format), format, text: "", read: "none", note: error.message };
    }
    return { kind: kindOfDocument(format), format, text: "", read: "none", note: `The file could not be read: ${fail(error)}` };
  }
}

function asDocument(format: string, raw: string): Extracted {
  const { text, cut: wasCut } = cut(raw);
  return { kind: kindOfDocument(format), format, text, read: text ? (wasCut ? "partial" : "full") : "none", ...(wasCut ? { note: "The text was cut at five million characters." } : text ? {} : { note: "The document holds no text." }) };
}

function extractLegacy(bytes: Buffer): Extracted {
  const cfb = new CfbFile(bytes);
  const kind = legacyKind(cfb);
  if (kind === "protected-ooxml") return { kind: "document", format: "office", text: "", read: "none", note: "The document is protected by a password: it cannot be read." };
  if (kind === "doc") return asDocument("doc", readDoc(cfb));
  if (kind === "xls") return asDocument("xls", readXls(cfb));
  if (kind === "ppt") return asDocument("ppt", readPpt(cfb));
  if (kind === "msg") {
    const mail = readMsg(cfb);
    const text = [`From: ${mail.from}`, `To: ${mail.to}`, `Subject: ${mail.subject}`, "", mail.body.trim()].join("\n").trim();
    return { kind: "mail", format: "msg", text, title: mail.subject, read: "full", children: mail.attachments };
  }
  return { kind: "other", format: "cfb", text: "", read: "none", note: "A compound file of a kind the library does not read (not Word, Excel, PowerPoint nor Outlook)." };
}

async function extractPdf(path: string, bytes: Buffer, services: ExtractServices): Promise<Extracted> {
  const parts: string[] = [];
  let pages = 0;
  let pictures = 0;
  let title: string | undefined;
  let next: { page: number; offset?: number } | undefined = { page: 1 };
  for (let round = 0; next && round < 400; round++) {
    const wanted: number[] = [];
    for (let p = next.page; p < next.page + 50; p++) wanted.push(p);
    const answer = await readPdf({ path, as: "text", pictures: false, maxPictures: 0, maxMatches: 0, budget: 400_000, pages: pages ? wanted.filter((p) => p <= pages) : wanted, ...(next.offset ? { offset: next.offset } : {}) });
    if (!answer.ok) {
      if (answer.reason === "password") return { kind: "document", format: "pdf", text: "", read: "none", note: "The PDF is protected by a password: it cannot be read." };
      if (!parts.length) return { kind: "document", format: "pdf", text: "", read: "none", note: `The PDF could not be read: ${answer.detail}` };
      break;
    }
    pages = answer.total;
    title ??= answer.title;
    for (const page of answer.pages) {
      if (page.state === "picture" || page.unreadable) pictures += 1;
      const extra = [...(page.fields ?? []).map((f) => `${f.name}: ${f.value}`), ...(page.notes ?? []).map((n) => `[note] ${n}`)];
      parts.push(`--- Page ${page.number} ---`, page.state === "text" || page.text ? page.text : `[page ${page.number}: no text — a scan or a drawing]`, ...extra);
    }
    const last: number = answer.pages[answer.pages.length - 1]?.number ?? next.page;
    next = answer.next ?? (last < pages ? { page: last + 1 } : undefined);
  }
  let text = parts.join("\n");
  let note: string | undefined;
  let read: Extracted["read"] = "full";
  if (pictures > 0) {
    if (services.ocr && bytes.length <= SERVICE_MAX_BYTES && pictures * 3 >= pages) {
      try {
        const scanned = await services.ocr({ bytes, filename: basename(path), mime: "application/pdf" });
        if (scanned.trim()) {
          text = scanned;
          note = "A scanned PDF: its text comes from the document-reading service.";
        }
      } catch (error) {
        note = `${pictures} page(s) are scans; the document-reading service failed: ${fail(error)}`;
        read = "partial";
      }
    } else {
      note = `${pictures} of ${pages} page(s) hold no text (a scan or a drawing)${services.ocr ? "" : " and no document-reading service is set for you"}: look at them with read_pdf.`;
      read = "partial";
    }
  }
  const { text: kept, cut: wasCut } = cut(text);
  return { kind: "document", format: "pdf", text: kept, ...(title ? { title } : {}), read: wasCut ? "partial" : read, pages, ...(note || wasCut ? { note: note ?? "The text was cut at five million characters." } : {}) };
}

/** A temporary folder for ffmpeg's output, removed whatever happens. */
async function withTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "allkin-library-"));
  try {
    return await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The filters that turn a picture by a HEIF `irot`: a quarter, a half, three quarters anticlockwise. */
const HEIF_TURNS = ["", "transpose=cclock,", "hflip,vflip,", "transpose=clock,"] as const;

/**
 * How a HEIF picture is to be turned: its `irot` box (ISO 23008-12), one byte
 * of quarters anticlockwise. ffmpeg leaves it to the player when it puts the
 * tiles together: read here, from the boxes at the file's head, and applied
 * only when every `irot` there says the same.
 */
function heifRotation(head: Buffer): 0 | 1 | 2 | 3 {
  const angles = new Set<number>();
  for (let at = head.indexOf("irot"); at >= 4; at = head.indexOf("irot", at + 4)) {
    if (head.readUInt32BE(at - 4) === 9) angles.add(head[at + 4]! & 0x03);
  }
  return angles.size === 1 ? ([...angles][0] as 0 | 1 | 2 | 3) : 0;
}

/** Downscales a JPEG with no program: the nearest pixel, a side of IMAGE_MAX_SIDE at most. */
function shrinkJpeg(bytes: Buffer): Buffer | null {
  try {
    const decoded = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 512 });
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      const sy = Math.min(decoded.height - 1, Math.floor(y / scale));
      for (let x = 0; x < width; x++) {
        const sx = Math.min(decoded.width - 1, Math.floor(x / scale));
        const from = (sy * decoded.width + sx) * 4;
        const to = (y * width + x) * 4;
        data[to] = decoded.data[from]!;
        data[to + 1] = decoded.data[from + 1]!;
        data[to + 2] = decoded.data[from + 2]!;
        data[to + 3] = 255;
      }
    }
    return jpeg.encode({ data, width, height }, 82).data;
  } catch {
    return null;
  }
}

async function extractImage(path: string, format: string, size: number, services: ExtractServices, options: ExtractOptions): Promise<Extracted> {
  let image: Extracted["image"];
  const mime = MODEL_IMAGES.get(format);
  if (mime && size <= IMAGE_MAX_BYTES) {
    image = { data: readFileSync(path).toString("base64"), mime };
  } else if (ffmpegPath()) {
    try {
      image = await withTemp(async (dir) => {
        const out = join(dir, "picture.jpg");
        const scale = `scale='min(${IMAGE_MAX_SIDE},iw)':'min(${IMAGE_MAX_SIDE},ih)':force_original_aspect_ratio=decrease`;
        // A photo of an iPhone is a grid of tiles: put back together, then cut to its size.
        const grid = format === "heic" || format === "avif" ? await probeTileGrid(path) : null;
        const turn = grid ? HEIF_TURNS[heifRotation(readFileSync(path).subarray(0, 256 * 1024))] : "";
        const options = grid
          ? ["-filter_complex", `${grid.tiles.map((t) => `[0:${t.stream}]`).join("")}xstack=inputs=${grid.tiles.length}:layout=${grid.tiles.map((t) => `${t.x}_${t.y}`).join("|")}:fill=black,crop=${grid.width}:${grid.height}:0:0,${turn}${scale}[out]`, "-map", "[out]"]
          : ["-vf", scale];
        await runFfmpeg(path, out, [...options, "-frames:v", "1", "-update", "1", "-q:v", "4"], 60_000);
        return { data: readFileSync(out).toString("base64"), mime: "image/jpeg" };
      });
    } catch {
      image = undefined;
    }
  } else if (mime === "image/jpeg") {
    const small = shrinkJpeg(readFileSync(path));
    if (small && small.length <= IMAGE_MAX_BYTES) image = { data: small.toString("base64"), mime: "image/jpeg" };
  }
  let text = "";
  let note: string | undefined;
  if (options.ocr) {
    if (!services.ocr) note = "No document-reading service is set for you: the text of the picture was not read by one.";
    else if (size > SERVICE_MAX_BYTES) note = "The picture is too large for the document-reading service.";
    else {
      try {
        const ocrMime = mime ?? (format === "avif" ? "image/avif" : null);
        if (!ocrMime) note = "The document-reading service does not take this kind of picture.";
        else text = (await services.ocr({ bytes: readFileSync(path), filename: basename(path), mime: ocrMime })).trim();
      } catch (error) {
        note = `The document-reading service failed: ${fail(error)}`;
      }
    }
  }
  if (!image) {
    const why = OTHER_IMAGES.has(format) && !ffmpegPath() ? `a ${format.toUpperCase()} picture needs ffmpeg on the machine to be shown to you, and it is not installed` : "the picture could not be prepared for you";
    note = [note, `You cannot see this picture: ${why}.`].filter(Boolean).join(" ");
  }
  return { kind: "image", format, text, read: image ? "full" : text ? "partial" : "none", ...(image ? { image } : {}), ...(note ? { note } : {}) };
}

/** A WebM or Matroska file with no video track is a sound (what Recorder writes): its codecs say so near its head. */
function hasVideoTrack(format: string, head: Buffer): boolean {
  if (format !== "webm" && format !== "mkv") return VIDEO.has(format);
  return /V_(VP8|VP9|AV1|MPEG4|MPEGH|MS\/VFW|THEORA)/.test(head.subarray(0, 64 * 1024).toString("latin1"));
}

async function extractRecording(path: string, format: string, size: number, head: Buffer, services: ExtractServices, options: ExtractOptions): Promise<Extracted> {
  const kind: SourceKind = hasVideoTrack(format, head) ? "video" : "audio";
  if (!services.transcribe) {
    return { kind, format, text: "", read: "none", note: "No transcription service is set for you: the recording is kept, not transcribed. The user can grant you one (the right to transcribe, with a service such as Soniox, OpenAI or Deepgram)." };
  }
  const direct = SERVICE_SOUNDS.has(format) && size <= SERVICE_MAX_BYTES;
  try {
    let transcript: string;
    if (direct) {
      transcript = await services.transcribe({ bytes: readFileSync(path), filename: basename(path), mime: AUDIO.get(format) ?? VIDEO.get(format) ?? "application/octet-stream" }, options.language);
    } else if (ffmpegPath()) {
      // The sound alone, mono, in Opus: an hour weighs about fifteen megabytes.
      transcript = await withTemp(async (dir) => {
        const out = join(dir, "sound.ogg");
        await runFfmpeg(path, out, ["-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "24k"], 20 * 60_000);
        const sound = readFileSync(out);
        if (sound.length > SERVICE_MAX_BYTES) throw new Error("the sound alone is still too large for the transcription service (more than about ten hours)");
        return services.transcribe!({ bytes: sound, filename: `${basename(path, extname(path))}.ogg`, mime: "audio/ogg" }, options.language);
      });
    } else {
      const why = size > SERVICE_MAX_BYTES ? `it weighs ${Math.round(size / 1024 / 1024)} MB, more than the 64 MB a service takes` : `the services do not take ${format} files`;
      return { kind, format, text: "", read: "none", note: `The recording is kept, not transcribed: ${why}, and ffmpeg, which would take its sound out, is not installed on the machine.` };
    }
    if (!transcript.trim()) return { kind, format, text: "", read: "none", note: "The transcription service returned no text: the recording may be silent." };
    return { kind, format, text: transcript.trim(), read: "full", ...(kind === "video" ? { note: "A video: its words are transcribed; what it shows is not seen." } : {}) };
  } catch (error) {
    return { kind, format, text: "", read: "none", note: `The transcription failed: ${fail(error)}` };
  }
}

async function extractArchive(path: string): Promise<Extracted> {
  const { readZipEntries, extractZipEntry } = await import("../zip-reader.js");
  const entries = readZipEntries(path).filter((e) => !e.isDirectory && !e.encrypted && !/(^|\/)(__MACOSX|\.DS_Store|\._)/.test(e.name));
  const listing = entries.slice(0, 500).map((e) => `- ${e.name} (${Math.max(1, Math.round(e.size / 1024))} KB)`);
  const children: ChildFile[] = [];
  let total = 0;
  let skipped = 0;
  await withTemp(async (dir) => {
    for (const entry of entries) {
      if (children.length >= ARCHIVE_MAX_FILES || total + entry.size > ARCHIVE_MAX_BYTES || entry.size > SERVICE_MAX_BYTES) {
        skipped += 1;
        continue;
      }
      const target = join(dir, `entry-${children.length}`);
      try {
        await extractZipEntry(path, entry, target);
        children.push({ name: entry.name.split("/").pop() || entry.name, bytes: readFileSync(target) });
        total += entry.size;
      } catch {
        skipped += 1;
      }
    }
  });
  const text = [`An archive of ${entries.length} file(s):`, ...listing, ...(entries.length > 500 ? [`… and ${entries.length - 500} more`] : [])].join("\n");
  return {
    kind: "archive",
    format: "zip",
    text,
    read: skipped ? "partial" : "full",
    children,
    ...(skipped ? { note: `${skipped} file(s) of the archive were not taken out (at most ${ARCHIVE_MAX_FILES} files and ${ARCHIVE_MAX_BYTES / 1024 / 1024} MB, none protected).` } : {}),
  };
}
