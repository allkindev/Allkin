/**
 * Reads a PDF, in a thread of its own (reader.ts starts one per reading and
 * ends it at the deadline: a file made to hang, or an enormous one, never
 * holds the agent). PDFium does the work — Chrome's own reader, compiled to
 * WebAssembly: nothing to install on the machine, and the file is opened in
 * the WebAssembly's closed memory.
 *
 * The text is laid out from the place of each character, not from the order
 * the file holds them in: a table keeps its columns, its empty cells
 * included, which the bare text of a PDF loses. A page that has no text of
 * its own (a scan, a drawing, a font without its table of characters) comes
 * back as a picture.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import jpeg from "jpeg-js";
import { PDFiumModule } from "@hyzyla/pdfium";
import type { PdfAnswer, PdfField, PdfMatch, PdfPage, PdfPicture, PdfRequest } from "./reader.js";

/* ---- PDFium, as its C interface ---------------------------------------------- */

type Native = Record<string, (...args: (number | bigint)[]) => number> & {
  HEAPU8: Uint8Array;
  wasmExports: { malloc(size: number): number; free(pointer: number): void };
};

const ERROR_FORMAT = 3;
const ERROR_PASSWORD = 4;
const OBJECT_IMAGE = 3;
const ANNOT_TEXT = 1;
const ANNOT_FREETEXT = 3;
const ANNOT_WIDGET = 20;
const FIELD_PUSHBUTTON = 1;
const FIELD_CHECKBOX = 2;
const FIELD_RADIO = 3;
const FIELD_SIGNATURE = 7;

let pdfium: Native;
const view = () => new DataView(pdfium.HEAPU8.buffer);

function withMemory<T>(size: number, use: (pointer: number) => T): T {
  const pointer = pdfium.wasmExports.malloc(size);
  if (!pointer) throw new Error("out of memory");
  try {
    pdfium.HEAPU8.fill(0, pointer, pointer + size);
    return use(pointer);
  } finally {
    pdfium.wasmExports.free(pointer);
  }
}

function withText<T>(text: string, encoding: BufferEncoding, use: (pointer: number) => T): T {
  const bytes = Buffer.from(`${text}\0`, encoding);
  return withMemory(bytes.length, (pointer) => {
    pdfium.HEAPU8.set(bytes, pointer);
    return use(pointer);
  });
}

/** A UTF-16 text PDFium writes in a buffer: its size asked first. */
function wideText(read: (buffer: number, size: number) => number): string {
  const size = read(0, 0);
  if (size <= 2 || size > 4_000_000) return "";
  return withMemory(size, (buffer) => {
    read(buffer, size);
    return Buffer.from(pdfium.HEAPU8.slice(buffer, buffer + size - 2)).toString("utf16le");
  });
}

/* ---- The text of a page, laid out -------------------------------------------- */

interface Glyph {
  text: string;
  /** Along the line, and across it (downwards), in points. */
  from: number;
  to: number;
  line: number;
  size: number;
  /** A blank stands before it in the file. */
  spaced: boolean;
}

interface Segment {
  text: string;
  from: number;
  to: number;
  line: number;
  size: number;
}

const LIGATURES: Record<string, string> = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };
/** Calibri's ligatures, as Word writes them in its PDFs: each said to be a
 *  letter nobody uses beside small Latin ones ("informaƟon", "geƫng"). */
const WORD_LIGATURES: Record<string, string> = { "\u019F": "ti", "\u01A9": "tt", "\u01AB": "tti" };
const plainLigatures = (text: string) => text.replace(/(?<=[a-z\u00DF-\u00FF])[\u019F\u01A9\u01AB]|[\u019F\u01A9\u01AB](?=[a-z\u00DF-\u00FF])/g, (sign) => WORD_LIGATURES[sign]!);
/** A line wider than that (a large plan, a tiny print) is drawn tighter. */
const MAX_COLUMNS = 220;

const median = (values: number[]) => (values.length ? values.sort((a, b) => a - b)[values.length >> 1]! : 0);

/** The glyphs of one direction, as lines of text where the columns stay aligned. */
function layOut(glyphs: Glyph[]): string {
  if (!glyphs.length) return "";
  const segments: Segment[] = [];
  let last: Segment | null = null;
  let previous: Glyph | null = null;
  for (const glyph of glyphs) {
    const size = Math.max(glyph.size, 1);
    // Forwards, or backwards for a script written from right to left.
    // Two letters of one ligature share its box: no gap at all.
    const overlap: boolean = previous !== null && glyph.from < previous.to && glyph.to > previous.from;
    const gap: number = !previous ? Infinity : overlap ? 0 : Math.min(Math.abs(glyph.from - previous.to), Math.abs(previous.from - glyph.to));
    if (last && previous && Math.abs(glyph.line - previous.line) < size * 0.35 && gap < size * 0.9) {
      last.text += `${glyph.spaced || gap > size * 0.22 ? " " : ""}${glyph.text}`;
      last.from = Math.min(last.from, glyph.from);
      last.to = Math.max(last.to, glyph.to);
      last.size = Math.max(last.size, size);
    } else {
      last = { text: glyph.text, from: glyph.from, to: glyph.to, line: glyph.line, size };
      segments.push(last);
    }
    previous = glyph;
  }

  for (const segment of segments) segment.text = plainLigatures(segment.text);
  const left = segments.reduce((min, s) => Math.min(min, s.from), Infinity);
  const right = segments.reduce((max, s) => Math.max(max, s.to), left);
  const width = Math.max(median(glyphs.filter((g) => /[\p{L}\p{N}]/u.test(g.text)).map((g) => g.to - g.from)), (right - left) / MAX_COLUMNS, 0.5);

  segments.sort((a, b) => a.line - b.line || a.from - b.from);
  const rows: { line: number; size: number; segments: Segment[] }[] = [];
  for (const segment of segments) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(segment.line - row.line) < Math.min(row.size, segment.size) * 0.45) {
      row.segments.push(segment);
      row.size = Math.max(row.size, segment.size);
    } else rows.push({ line: segment.line, size: segment.size, segments: [segment] });
  }

  const lines: string[] = [];
  let above: { line: number; size: number } | null = null;
  for (const row of rows) {
    if (above && row.line - above.line > Math.max(row.size, above.size) * 2) lines.push("");
    above = row;
    let text = "";
    let end = -Infinity;
    for (const segment of row.segments.sort((a, b) => a.from - b.from)) {
      const near = segment.from - end < segment.size * 0.9;
      const column = Math.round((segment.from - left) / width);
      if (text && near) text += segment.from - end > segment.size * 0.15 ? " " : "";
      else text = text.padEnd(Math.max(column, text ? text.length + 2 : 0));
      text += segment.text;
      end = Math.max(end, segment.to);
    }
    lines.push(text.trimEnd());
  }
  // The margin every line shares says nothing.
  const margin = lines.reduce((min, line) => (line ? Math.min(min, line.length - line.trimStart().length) : min), Infinity);
  return lines.map((line) => line.slice(Number.isFinite(margin) ? margin : 0)).join("\n");
}

interface PageText {
  text: string;
  characters: number;
  /** Characters the file does not say the meaning of. */
  unknown: number;
}

/** What turns a place of the page into a place as it is displayed: rotated, cropped. */
function displayOf(page: number): (x: number, y: number) => [number, number] {
  const width = pdfium._FPDF_GetPageWidth!(page);
  const height = pdfium._FPDF_GetPageHeight!(page);
  const fine = 1000;
  const at = (x: number, y: number): [number, number] =>
    withMemory(8, (p) => {
      pdfium._FPDF_PageToDevice!(page, 0, 0, Math.round(width * fine), Math.round(height * fine), 0, x, y, p, p + 4);
      return [view().getInt32(p, true) / fine, view().getInt32(p + 4, true) / fine];
    });
  const [ox, oy] = at(0, 0);
  const [ax, ay] = at(100, 0);
  const [bx, by] = at(0, 100);
  return (x, y) => [ox + ((ax - ox) * x + (bx - ox) * y) / 100, oy + ((ay - oy) * x + (by - oy) * y) / 100];
}

function textOf(page: number): PageText {
  const textPage = pdfium._FPDFText_LoadPage!(page);
  if (!textPage) return { text: "", characters: 0, unknown: 0 };
  try {
    const display = displayOf(page);
    const count = pdfium._FPDFText_CountChars!(textPage);
    /* A direction a quarter turn from the others (a title up the side of a
       page) is laid out by itself; a slanted one (a watermark) keeps the
       order of the file. */
    const turned: Glyph[][] = [[], [], [], []];
    let slanted = "";
    let characters = 0;
    let unknown = 0;
    let spaced = false;
    withMemory(32, (p) => {
      for (let i = 0; i < count; i++) {
        const unicode = pdfium._FPDFText_GetUnicode!(textPage, i);
        if (unicode === 0x20 || unicode === 0xa0 || unicode === 0x0a || unicode === 0x0d || unicode === 0x09) {
          spaced = true;
          continue;
        }
        // PDFium's mark for the hyphen of a word cut at the end of a line.
        let text = unicode === 0x02 || unicode === 0xad ? "-" : unicode > 0 && unicode <= 0x10ffff ? String.fromCodePoint(unicode) : "�";
        // A character beyond the first plane comes as its two halves.
        if (unicode >= 0xd800 && unicode < 0xdc00 && i + 1 < count) {
          const low = pdfium._FPDFText_GetUnicode!(textPage, i + 1);
          if (low >= 0xdc00 && low < 0xe000) {
            text = String.fromCharCode(unicode, low);
            i += 1;
          }
        }
        text = LIGATURES[text] ?? text;
        characters += 1;
        if (text === "�" || (unicode < 0x20 && unicode !== 0x02) || (unicode >= 0xe000 && unicode <= 0xf8ff) || pdfium._FPDFText_HasUnicodeMapError!(textPage, i) === 1) unknown += 1;
        if (unicode < 0x20 && unicode !== 0x02) continue;

        if (!pdfium._FPDFText_GetLooseCharBox!(textPage, i, p)) continue;
        const memory = view();
        const [x0, y0] = display(memory.getFloat32(p, true), memory.getFloat32(p + 4, true));
        const [x1, y1] = display(memory.getFloat32(p + 8, true), memory.getFloat32(p + 12, true));
        pdfium._FPDFText_GetCharOrigin!(textPage, i, p, p + 8);
        const [ox, oy] = display(memory.getFloat64(p, true), memory.getFloat64(p + 8, true));
        // Where the writing goes, on the page as displayed.
        const angle = pdfium._FPDFText_GetCharAngle!(textPage, i);
        const [zx, zy] = display(0, 0);
        const [vx, vy] = display(Math.cos(angle), Math.sin(angle));
        const heading = Math.atan2(vy - zy, vx - zx) / (Math.PI / 2);
        const quarter = Math.round(heading);
        if (Math.abs(heading - quarter) > 0.12) {
          slanted += `${spaced && slanted ? " " : ""}${text}`;
          spaced = false;
          continue;
        }
        const direction = ((quarter % 4) + 4) % 4;
        const [minX, maxX, minY, maxY] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
        const across = direction % 2 === 0 ? maxY - minY : maxX - minX;
        const size = Math.min(pdfium._FPDFText_GetFontSize!(textPage, i) || across, across || 1) || across || 1;
        const glyph: Glyph =
          direction === 0
            ? { text, from: minX, to: maxX, line: oy, size, spaced }
            : direction === 1
              ? { text, from: minY, to: maxY, line: -ox, size, spaced }
              : direction === 2
                ? { text, from: -maxX, to: -minX, line: -oy, size, spaced }
                : { text, from: -maxY, to: -minY, line: ox, size, spaced };
        turned[direction]!.push(glyph);
        spaced = false;
      }
    });
    // The direction most of the page is written in comes first.
    const blocks = turned.sort((a, b) => b.length - a.length).map(layOut);
    return { text: [...blocks, slanted].filter(Boolean).join("\n\n"), characters, unknown };
  } finally {
    pdfium._FPDFText_ClosePage!(textPage);
  }
}

/* ---- What a page holds beside its text --------------------------------------- */

/** The share of the page its pictures cover, and whether it holds anything. */
function drawn(page: number): { pictures: number; empty: boolean } {
  const count = pdfium._FPDFPage_CountObjects!(page);
  const area = pdfium._FPDF_GetPageWidth!(page) * pdfium._FPDF_GetPageHeight!(page) || 1;
  let covered = 0;
  withMemory(16, (p) => {
    for (let i = 0; i < Math.min(count, 5000); i++) {
      const object = pdfium._FPDFPage_GetObject!(page, i);
      if (pdfium._FPDFPageObj_GetType!(object) !== OBJECT_IMAGE || !pdfium._FPDFPageObj_GetBounds!(object, p, p + 4, p + 8, p + 12)) continue;
      const memory = view();
      covered += Math.abs((memory.getFloat32(p + 8, true) - memory.getFloat32(p, true)) * (memory.getFloat32(p + 12, true) - memory.getFloat32(p + 4, true)));
    }
  });
  return { pictures: Math.min(covered / area, 1), empty: count === 0 };
}

/** The fields of a form and the notes put on the page: neither is in its text. */
function annotationsOf(page: number, form: number): { fields: PdfField[]; notes: string[] } {
  const fields: PdfField[] = [];
  const notes: string[] = [];
  const count = Math.min(pdfium._FPDFPage_GetAnnotCount!(page), 2000);
  for (let i = 0; i < count; i++) {
    const annotation = pdfium._FPDFPage_GetAnnot!(page, i);
    if (!annotation) continue;
    const kind = pdfium._FPDFAnnot_GetSubtype!(annotation);
    if (kind === ANNOT_WIDGET && form) {
      const type = pdfium._FPDFAnnot_GetFormFieldType!(form, annotation);
      const name = wideText((b, n) => pdfium._FPDFAnnot_GetFormFieldAlternateName!(form, annotation, b, n)) || wideText((b, n) => pdfium._FPDFAnnot_GetFormFieldName!(form, annotation, b, n));
      if (type === FIELD_CHECKBOX || type === FIELD_RADIO) {
        const checked = Boolean(pdfium._FPDFAnnot_IsChecked!(form, annotation));
        const option = type === FIELD_RADIO ? wideText((b, n) => pdfium._FPDFAnnot_GetFormFieldExportValue!(form, annotation, b, n)) : "";
        fields.push({ name: option ? `${name} = ${option}` : name, value: checked ? "[x]" : "[ ]" });
      } else if (type !== FIELD_PUSHBUTTON && type !== FIELD_SIGNATURE) {
        fields.push({ name, value: wideText((b, n) => pdfium._FPDFAnnot_GetFormFieldValue!(form, annotation, b, n)) });
      }
    } else if (kind === ANNOT_TEXT || kind === ANNOT_FREETEXT) {
      const note = withText("Contents", "latin1", (key) => wideText((b, n) => pdfium._FPDFAnnot_GetStringValue!(annotation, key, b, n))).trim();
      if (note) notes.push(note);
    }
    pdfium._FPDFPage_CloseAnnot!(annotation);
  }
  return { fields, notes };
}

/* ---- The picture of a page --------------------------------------------------- */

/** The longest side of a picture: what a model looks at without shrinking it. */
const PICTURE_SIDE = 1568;
/** A page longer than that many times its width (a till receipt, a web page printed whole) comes in several pictures. */
const LONG_PAGE = 2;
const MAX_PARTS = 5;

function picture(page: number, form: number, number: number): PdfPicture[] {
  const width = pdfium._FPDF_GetPageWidth!(page) || 1;
  const height = pdfium._FPDF_GetPageHeight!(page) || 1;
  const parts = height / width > LONG_PAGE ? Math.min(MAX_PARTS, Math.ceil(height / width / 1.4)) : 1;
  const scale = parts > 1 ? Math.min(1120 / width, (PICTURE_SIDE * parts) / height) : PICTURE_SIDE / Math.max(width, height);
  const wide = Math.max(1, Math.round(width * scale));
  const whole = Math.max(1, Math.round(height * scale));
  const high = Math.ceil(whole / parts);
  const out: PdfPicture[] = [];
  for (let part = 0; part < parts; part++) {
    const bitmap = pdfium._FPDFBitmap_Create!(wide, high, 0);
    if (!bitmap) throw new Error("out of memory");
    try {
      pdfium._FPDFBitmap_FillRect!(bitmap, 0, 0, wide, high, 0xffffffff);
      const flags = 0x01 | 0x10; // the annotations, and the bytes as RGB
      pdfium._FPDF_RenderPageBitmap!(bitmap, page, 0, -part * high, wide, whole, 0, flags);
      if (form) pdfium._FPDF_FFLDraw!(form, bitmap, page, 0, -part * high, wide, whole, 0, flags);
      const start = pdfium._FPDFBitmap_GetBuffer!(bitmap);
      const stride = pdfium._FPDFBitmap_GetStride!(bitmap);
      const data = Buffer.alloc(wide * high * 4);
      for (let y = 0; y < high; y++) data.set(pdfium.HEAPU8.subarray(start + y * stride, start + y * stride + wide * 4), y * wide * 4);
      let encoded = jpeg.encode({ data, width: wide, height: high }, 82).data;
      if (encoded.length > 3_500_000) encoded = jpeg.encode({ data, width: wide, height: high }, 55).data;
      out.push({ page: number, ...(parts > 1 ? { part: part + 1, parts } : {}), data: Buffer.from(encoded).toString("base64") });
    } finally {
      pdfium._FPDFBitmap_Destroy!(bitmap);
    }
  }
  return out;
}

/* ---- A reading --------------------------------------------------------------- */

/** What a text weighs for a model, roughly: a script without spaces costs about a token a sign. */
function weigh(text: string): number {
  let dense = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x2e7f) dense += 1;
  // A run of blanks is one token, however long.
  const blanks = text.length - text.replace(/ {2,}/g, " ").length;
  return (text.length - dense - blanks) / 2.6 + dense * 1.2;
}
const PICTURE_WEIGHT = 2200;

const flat = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");

async function read(request: PdfRequest): Promise<PdfAnswer> {
  const wasm = readFileSync(createRequire(import.meta.url).resolve("@hyzyla/pdfium/pdfium.wasm"));
  pdfium = (await PDFiumModule({ wasmBinary: wasm })) as unknown as Native;
  withMemory(24, (config) => {
    view().setInt32(config, 2, true);
    pdfium._FPDF_InitLibraryWithConfig!(config);
  });

  const bytes = readFileSync(request.path);
  // Kept for as long as the document is open: the thread ends with it.
  const file = pdfium.wasmExports.malloc(bytes.length || 1);
  if (!file) return { ok: false, reason: "failed", detail: "out of memory" };
  pdfium.HEAPU8.set(bytes, file);
  let document = 0;
  let error = 0;
  const passwords: [string, BufferEncoding][] = request.password ? [[request.password, "utf8"], [request.password, "latin1"]] : [["", "latin1"]];
  for (const [password, encoding] of passwords) {
    document = withText(password, encoding, (p) => pdfium._FPDF_LoadMemDocument!(file, bytes.length, p));
    if (document) break;
    error = pdfium._FPDF_GetLastError!();
  }
  if (!document) return { ok: false, reason: error === ERROR_PASSWORD ? "password" : error === ERROR_FORMAT ? "damaged" : "failed", detail: `PDFium error ${error}` };

  const total = pdfium._FPDF_GetPageCount!(document);
  if (total < 1) return { ok: false, reason: "damaged", detail: "no page" };
  // PDFium keeps hold of this structure (no callback in it) as long as the form lives.
  const info = pdfium.wasmExports.malloc(512);
  pdfium.HEAPU8.fill(0, info, info + 512);
  view().setInt32(info, 2, true);
  const form = pdfium._FPDFDOC_InitFormFillEnvironment!(document, info);
  const title = withText("Title", "latin1", (tag) => wideText((b, n) => pdfium._FPDF_GetMetaText!(document, tag, b, n))).trim();
  const attached: string[] = [];
  for (let i = 0; i < Math.min(pdfium._FPDFDoc_GetAttachmentCount!(document), 20); i++) {
    const attachment = pdfium._FPDFDoc_GetAttachment!(document, i);
    if (attachment) attached.push(wideText((b, n) => pdfium._FPDFAttachment_GetName!(attachment, b, n)));
  }
  const dynamicForm = pdfium._FPDF_GetFormType!(document) === 2;

  const wanted = (request.pages ?? Array.from({ length: total }, (_, i) => i + 1)).filter((n) => n >= 1 && n <= total);
  const pages: PdfPage[] = [];
  const pictures: PdfPicture[] = [];
  const matches: PdfMatch[] = [];
  const needle = request.find ? flat(request.find).trim() : "";
  let found = 0;
  let spent = 0;
  let next: { page: number; offset?: number } | null = null;

  for (const number of wanted) {
    const page = pdfium._FPDF_LoadPage!(document, number - 1);
    if (!page) {
      if (!needle) pages.push({ number, text: "", state: "damaged" });
      continue;
    }
    try {
      const { pictures: covered, empty } = drawn(page);
      // A box says whether it is ticked only once its page is open in the form.
      if (form) pdfium._FORM_OnAfterLoadPage!(page, form);
      const { fields, notes } = annotationsOf(page, form);
      const asked = request.as === "images";
      const { text, characters, unknown } = asked ? { text: "", characters: 0, unknown: 0 } : textOf(page);
      const unreadable = characters > 0 && unknown / characters > 0.3;
      const silent = !asked && (unreadable || characters < 15 || (covered > 0.6 && characters < 200));
      const state: PdfPage["state"] = empty && !fields.length && !notes.length ? "blank" : silent ? "picture" : "text";

      if (needle) {
        const lines = [...(unreadable ? [] : text.split("\n")), ...fields.map((f) => `${f.name}: ${f.value}`), ...notes];
        lines.forEach((line, i) => {
          if (!flat(line).includes(needle)) return;
          found += 1;
          if (matches.length < request.maxMatches) matches.push({ page: number, line: line.trim(), before: lines[i - 1]?.trim() ?? "", after: lines[i + 1]?.trim() ?? "" });
        });
        if (state === "picture") pages.push({ number, text: "", state });
        continue;
      }

      const start = pages.length === 0 && pictures.length === 0 ? (request.offset ?? 0) : 0;
      let shown = unreadable ? "" : text.slice(start);
      const needsPicture = state !== "blank" && (asked || (silent && request.pictures));
      const weight = weigh(shown) + (needsPicture ? PICTURE_WEIGHT : 0) + fields.length * 12;
      const first = pages.length === 0;
      if (!first && (spent + weight > request.budget || (needsPicture && pictures.length >= request.maxPictures))) {
        next = { page: number };
        break;
      }
      const entry: PdfPage = { number, text: shown, state, ...(fields.length ? { fields } : {}), ...(notes.length ? { notes } : {}), ...(unreadable ? { unreadable: true } : {}) };
      // One page longer than a whole answer: its beginning, then the rest by `offset`.
      if (first && weight > request.budget && shown) {
        shown = shown.slice(0, Math.max(2000, Math.floor((shown.length * request.budget) / weight)));
        entry.text = shown;
        next = { page: number, offset: start + shown.length };
      }
      pages.push(entry);
      if (needsPicture) pictures.push(...picture(page, form, number));
      spent += weight;
      if (next) break;
    } finally {
      if (form) pdfium._FORM_OnBeforeClosePage!(page, form);
      pdfium._FPDF_ClosePage!(page);
    }
  }
  return { ok: true, total, ...(title ? { title } : {}), pages, pictures, ...(needle ? { matches, found } : {}), ...(next ? { next } : {}), ...(attached.length ? { attached } : {}), ...(dynamicForm ? { dynamicForm: true } : {}) };
}

read(workerData as PdfRequest).then(
  (answer) => parentPort!.postMessage(answer),
  (error: unknown) => parentPort!.postMessage({ ok: false, reason: "failed", detail: error instanceof Error ? error.message : String(error) } satisfies PdfAnswer),
);
