/**
 * The text of the files a library takes (2026-12-20), by format: what Allkin
 * reads itself, with no model and no program of the machine. Each reader takes
 * a path and gives text — Markdown-like, headings as `#` — or throws a
 * ReadError that says why, in words for the model.
 *
 * The formats of before 2007 are legacy-office.ts; PDFs, sounds and pictures
 * are read by the library itself (extract.ts), which knows the services.
 */
import AdmZip from "adm-zip";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { simpleParser } from "mailparser";
import { attrNs, descendants, kid, kids, OfficePackage, parseXml, type XEl } from "../office/package.js";
import { blocks, cellsOf, open as openDocx, paragraphText, rowsOf } from "../office/docx.js";
import { openBook, readXlsx } from "../office/xlsx.js";

export class ReadError extends Error {}

/** Past this, a text is cut: a library is for remembering, not for holding a corpus in one file. */
export const MAX_TEXT_CHARS = 5_000_000;

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

/* ---- Plain text ------------------------------------------------------------------ */

/** True when the bytes look like text: no NUL in the first 8 KB, few control characters. */
export function looksLikeText(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 8192);
  if (head.length === 0) return true;
  if (head[0] === 0xff && head[1] === 0xfe) return true; // UTF-16 LE
  let control = 0;
  for (const b of head) {
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) control += 1;
  }
  return control / head.length < 0.02;
}

/** Bytes as text: UTF-8 when they are, UTF-16 by its mark, Windows-1252 otherwise. */
export function decodeText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le", 2);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/* ---- HTML ------------------------------------------------------------------------ */

/** The Latin-1 entities, &nbsp; to &yuml;, are the code points 160 to 255 in order. */
const LATIN1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(
    " ",
  );
const ENTITIES = new Map<string, string>([
  ...LATIN1.map((name, i) => [name, String.fromCharCode(160 + i)] as [string, string]),
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"], ["hellip", "…"], ["mdash", "—"], ["ndash", "–"],
  ["lsquo", "‘"], ["rsquo", "’"], ["sbquo", "‚"], ["ldquo", "“"], ["rdquo", "”"], ["bdquo", "„"], ["bull", "•"], ["euro", "€"],
  ["trade", "™"], ["oelig", "œ"], ["OElig", "Œ"], ["thinsp", " "], ["ensp", " "], ["emsp", " "], ["zwnj", ""], ["zwj", ""],
  ["laquo", "«"], ["raquo", "»"], ["rarr", "→"], ["larr", "←"], ["dagger", "†"], ["permil", "‰"], ["prime", "′"],
]);

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES.get(name) ?? whole;
  });
}

/** A page as text: headings with `#`, items with `-`, cells with `|`; scripts, styles and comments left out. */
export function htmlToText(html: string): { text: string; title?: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let s = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<h([1-6])\b[^>]*>/gi, (_w, n: string) => `\n\n${"#".repeat(Number(n))} `)
    .replace(/<\/h[1-6]\s*>/gi, "\n\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(td|th)\s*>/gi, " | ")
    .replace(/<\/?(p|div|section|article|header|footer|main|nav|aside|blockquote|pre|table|thead|tbody|tfoot|tr|ul|ol|dl|dt|dd|figure|figcaption|hr|address|form|fieldset)\b[^>]*>/gi, "\n")
    .replace(/<img\b[^>]*\balt\s*=\s*"([^"]+)"[^>]*>/gi, " [image: $1] ")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\| *\n/g, "\n")
    .replace(/^ +| +$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text: s, ...(title ? { title: decodeEntities(title).trim() } : {}) };
}

/* ---- RTF ------------------------------------------------------------------------- */

/** The destinations whose content is not text: fonts, colours, styles, pictures, the document's info. */
const RTF_SKIPPED = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl", "headerr", "footerl", "footerr", "listtable", "listoverridetable", "themedata", "colorschememapping", "datastore", "latentstyles", "rsidtbl", "xmlnstbl", "generator", "filetbl", "revtbl", "pgdsctbl", "fldinst"]);

export function rtfToText(rtf: string): string {
  let out = "";
  let i = 0;
  const stack: { skip: boolean; uc: number }[] = [];
  let skip = false;
  let uc = 1;
  let pendingSkip = 0;
  let codePage = 1252;
  const decoders = new Map<number, TextDecoder>();
  const decodeByte = (b: number) => {
    let decoder = decoders.get(codePage);
    if (!decoder) {
      try {
        decoder = new TextDecoder(`windows-${codePage}`);
      } catch {
        decoder = new TextDecoder("windows-1252");
      }
      decoders.set(codePage, decoder);
    }
    return decoder.decode(Uint8Array.of(b));
  };
  while (i < rtf.length) {
    const ch = rtf[i]!;
    if (ch === "{") {
      stack.push({ skip, uc });
      i += 1;
      continue;
    }
    if (ch === "}") {
      const top = stack.pop();
      if (top) ({ skip, uc } = top);
      i += 1;
      continue;
    }
    if (ch === "\\") {
      const next = rtf[i + 1] ?? "";
      if (next === "\\" || next === "{" || next === "}") {
        if (!skip && pendingSkip === 0) out += next;
        else if (pendingSkip > 0) pendingSkip -= 1;
        i += 2;
        continue;
      }
      if (next === "*") {
        // An optional destination: skipped unless known, and none here is.
        skip = true;
        i += 2;
        continue;
      }
      if (next === "'") {
        const hex = rtf.slice(i + 2, i + 4);
        if (pendingSkip > 0) pendingSkip -= 1;
        else if (!skip) out += decodeByte(parseInt(hex, 16));
        i += 4;
        continue;
      }
      const m = /^\\([a-z]{1,32})(-?\d{1,10})? ?/i.exec(rtf.slice(i, i + 48));
      if (!m) {
        // A control symbol: \~ a hard space, \- an optional hyphen, \_ a hard hyphen.
        if (!skip) out += next === "~" ? " " : next === "_" ? "-" : "";
        i += 2;
        continue;
      }
      const word = m[1]!;
      const arg = m[2] === undefined ? null : Number(m[2]);
      i += m[0].length;
      if (RTF_SKIPPED.has(word)) {
        skip = true;
        continue;
      }
      if (word === "ansicpg" && arg) codePage = arg;
      else if (word === "uc" && arg !== null) uc = arg;
      else if (word === "u" && arg !== null) {
        if (!skip) out += String.fromCharCode(arg < 0 ? arg + 65536 : arg);
        pendingSkip = uc;
      } else if (!skip) {
        if (word === "par" || word === "line" || word === "sect" || word === "page" || word === "row") out += "\n";
        else if (word === "tab" || word === "cell") out += "\t";
        else if (word === "emdash") out += "—";
        else if (word === "endash") out += "–";
        else if (word === "bullet") out += "•";
        else if (word === "lquote") out += "‘";
        else if (word === "rquote") out += "’";
        else if (word === "ldblquote") out += "“";
        else if (word === "rdblquote") out += "”";
      }
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (pendingSkip > 0) pendingSkip -= 1;
    else if (!skip) out += ch;
    i += 1;
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ---- Word and Excel (Office Open XML) -------------------------------------------- */

export function readDocxText(path: string): string {
  const ctx = openDocx(OfficePackage.open(path));
  const out: string[] = [];
  for (const block of blocks(ctx)) {
    if (block.localName === "tbl") {
      for (const row of rowsOf(block)) out.push(cellsOf(row).map((tc: XEl) => kids(tc, W, "p").map(paragraphText).join(" ").trim()).join(" | "));
      out.push("");
      continue;
    }
    if (block.localName !== "p") {
      const text = (block.textContent ?? "").trim();
      if (text) out.push(text);
      continue;
    }
    const text = paragraphText(block).trim();
    if (!text) continue;
    const pPr = kid(block, W, "pPr");
    const styleEl = pPr ? kid(pPr, W, "pStyle") : null;
    const style = styleEl ? (ctx.styles.get(attrNs(styleEl, W, "val") ?? "") ?? "") : "";
    const heading = /^(heading|titre|überschrift|título)\s*(\d)$/i.exec(style) ?? (/^title$/i.test(style) ? ["", "", "1"] : null);
    const listed = pPr && kid(pPr, W, "numPr");
    out.push(heading ? `${"#".repeat(Math.min(6, Number(heading[2])))} ${text}` : listed ? `- ${text}` : text);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function readXlsxText(path: string): string {
  const pkg = OfficePackage.open(path);
  const book = openBook(pkg);
  const out: string[] = [];
  for (const sheet of book.sheets) {
    const whole = readXlsx(pkg, { sheet: sheet.name, maxCells: 100_000 }).split("\n");
    const start = whole.findIndex((line) => line.startsWith(`Sheet "`));
    const end = whole.findIndex((line) => line.startsWith("Formulas show"));
    out.push(`## Sheet: ${sheet.name}${sheet.hidden ? " (hidden)" : ""}`, ...whole.slice(start + 1, end > start ? end : undefined).filter((line) => line && line !== "(no value in this range)"), "");
  }
  return out.join("\n").trim();
}

/* ---- PowerPoint (Office Open XML) ------------------------------------------------ */

function zipText(zip: AdmZip, name: string): string | null {
  const entry = zip.getEntry(name);
  if (!entry || entry.isDirectory) return null;
  if (entry.header.size > 32 * 1024 * 1024) throw new ReadError(`A part of the file is too large to read: ${name}.`);
  return entry.getData().toString("utf-8");
}

function relsOf(zip: AdmZip, part: string): Map<string, { type: string; target: string }> {
  const out = new Map<string, { type: string; target: string }>();
  const text = zipText(zip, posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`));
  if (!text) return out;
  for (const rel of kids(parseXml(text, part).documentElement, REL_NS, "Relationship")) {
    const target = rel.getAttribute("Target") ?? "";
    out.set(rel.getAttribute("Id"), { type: rel.getAttribute("Type") ?? "", target: target.startsWith("/") ? target.slice(1) : posix.normalize(posix.join(posix.dirname(part), target)) });
  }
  return out;
}

/** The paragraphs of a slide's or a note's shapes, one line each. */
function drawingParagraphs(xml: string, name: string): string[] {
  const doc = parseXml(xml, name);
  return descendants(doc.documentElement, A, "p")
    .map((p: XEl) => {
      let text = "";
      for (const n of descendants(p, A, "t")) text += n.textContent ?? "";
      return text.trim();
    })
    .filter(Boolean);
}

export function readPptxText(path: string): string {
  const zip = openZip(path);
  const presentation = "ppt/presentation.xml";
  const xml = zipText(zip, presentation);
  if (!xml) throw new ReadError("Not a PowerPoint presentation: it has no ppt/presentation.xml.");
  const rels = relsOf(zip, presentation);
  const order = descendants(parseXml(xml, presentation).documentElement, P, "sldId").map((s: XEl) => rels.get(attrNs(s, "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? "")?.target).filter(Boolean) as string[];
  const out: string[] = [];
  order.forEach((slide, i) => {
    const body = zipText(zip, slide);
    if (!body) return;
    out.push(`## Slide ${i + 1}`, ...drawingParagraphs(body, slide));
    const notes = [...relsOf(zip, slide).values()].find((r) => r.type.endsWith("/notesSlide"));
    const notesXml = notes ? zipText(zip, notes.target) : null;
    // A note's shapes hold the slide's number and picture too: the body placeholder alone is the note.
    const lines = notesXml ? drawingParagraphs(notesXml, notes!.target).filter((line) => !/^\d+$/.test(line)) : [];
    if (lines.length) out.push("Notes:", ...lines);
    out.push("");
  });
  return out.join("\n").trim();
}

/* ---- OpenDocument ---------------------------------------------------------------- */

const ODF = {
  office: "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
  text: "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
  table: "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
  draw: "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0",
  presentation: "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0",
};

/** The text inside a paragraph of OpenDocument: spaces, tabs and breaks as written. */
function odfInline(el: XEl): string {
  let out = "";
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) out += n.nodeValue ?? "";
    else if (n.nodeType === 1) {
      if (n.namespaceURI === ODF.text && n.localName === "s") out += " ".repeat(Math.min(64, Number(n.getAttributeNS(ODF.text, "c") || 1)));
      else if (n.namespaceURI === ODF.text && n.localName === "tab") out += "\t";
      else if (n.namespaceURI === ODF.text && n.localName === "line-break") out += "\n";
      else if (n.namespaceURI === ODF.office && n.localName === "annotation") continue;
      else if (n.namespaceURI === ODF.text && (n.localName === "note-citation" || n.localName === "tracked-changes")) continue;
      else out += odfInline(n);
    }
  }
  return out;
}

function odfBlocks(el: XEl, out: string[], depth = 0): void {
  if (depth > 64) return;
  for (const n of kids(el)) {
    const ns = n.namespaceURI;
    const local = n.localName;
    if (ns === ODF.text && local === "h") {
      const level = Math.min(6, Number(n.getAttributeNS(ODF.text, "outline-level") || 1));
      out.push(`${"#".repeat(level)} ${odfInline(n).trim()}`);
    } else if (ns === ODF.text && local === "p") {
      const text = odfInline(n).trim();
      if (text) out.push(text);
    } else if (ns === ODF.text && local === "list-item") {
      const inner: string[] = [];
      odfBlocks(n, inner, depth + 1);
      inner.forEach((line, i) => out.push(i === 0 ? `- ${line}` : `  ${line}`));
    } else if (ns === ODF.table && local === "table") {
      const name = n.getAttributeNS(ODF.table, "name");
      if (name) out.push(`## Sheet: ${name}`);
      let rowCount = 0;
      for (const row of descendants(n, ODF.table, "table-row")) {
        if (rowCount++ > 100_000) break;
        const cells: string[] = [];
        for (const cell of kids(row)) {
          if (cell.namespaceURI !== ODF.table || (cell.localName !== "table-cell" && cell.localName !== "covered-table-cell")) continue;
          const value = kids(cell, ODF.text, "p").map((p: XEl) => odfInline(p).trim()).join(" ");
          const repeat = Math.min(Number(cell.getAttributeNS(ODF.table, "number-columns-repeated") || 1), value ? 64 : 1);
          for (let r = 0; r < repeat; r++) cells.push(value);
        }
        while (cells.length && !cells[cells.length - 1]) cells.pop();
        if (cells.length) out.push(cells.join(" | "));
      }
      out.push("");
    } else if (ns === ODF.draw && local === "page") {
      out.push(`## Slide ${out.filter((l) => l.startsWith("## Slide ")).length + 1}${n.getAttributeNS(ODF.draw, "name") ? ` — ${n.getAttributeNS(ODF.draw, "name")}` : ""}`);
      odfBlocks(n, out, depth + 1);
      out.push("");
    } else if (ns === ODF.presentation && local === "notes") {
      const inner: string[] = [];
      odfBlocks(n, inner, depth + 1);
      if (inner.length) out.push("Notes:", ...inner);
    } else if (ns === ODF.office && local === "annotation") {
      continue;
    } else {
      odfBlocks(n, out, depth + 1);
    }
  }
}

export function readOdfText(path: string): string {
  const zip = openZip(path);
  const content = zipText(zip, "content.xml");
  if (!content) throw new ReadError("Not an OpenDocument file: it has no content.xml.");
  const doc = parseXml(content, "content.xml");
  const body = kid(doc.documentElement, ODF.office, "body");
  if (!body) throw new ReadError("Not an OpenDocument file: its content has no body.");
  const out: string[] = [];
  odfBlocks(body, out);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ---- EPUB ------------------------------------------------------------------------ */

export function readEpubText(path: string): { text: string; title?: string } {
  const zip = openZip(path);
  const container = zipText(zip, "META-INF/container.xml");
  const rootPath = container ? /full-path\s*=\s*"([^"]+)"/.exec(container)?.[1] : undefined;
  const opf = rootPath ? zipText(zip, rootPath) : null;
  if (!rootPath || !opf) throw new ReadError("Not an EPUB book: it names no content.");
  const base = posix.dirname(rootPath);
  const manifest = new Map<string, string>();
  for (const m of opf.matchAll(/<item\b[^>]*>/gi)) {
    const id = /\bid\s*=\s*"([^"]+)"/.exec(m[0])?.[1];
    const href = /\bhref\s*=\s*"([^"]+)"/.exec(m[0])?.[1];
    if (id && href) manifest.set(id, posix.normalize(posix.join(base, decodeURIComponent(href))));
  }
  const title = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opf)?.[1];
  const author = /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(opf)?.[1];
  const out: string[] = [];
  if (title) out.push(`# ${decodeEntities(title).trim()}`);
  if (author) out.push(`By ${decodeEntities(author).trim()}`, "");
  let total = 0;
  for (const m of opf.matchAll(/<itemref\b[^>]*\bidref\s*=\s*"([^"]+)"[^>]*>/gi)) {
    const part = manifest.get(m[1]!);
    const html = part ? zipText(zip, part) : null;
    if (!html) continue;
    const { text } = htmlToText(html);
    if (!text) continue;
    out.push(text, "");
    total += text.length;
    if (total > MAX_TEXT_CHARS) break;
  }
  return { text: out.join("\n").trim(), ...(title ? { title: decodeEntities(title).trim() } : {}) };
}

/* ---- Mail ------------------------------------------------------------------------ */

export interface MailContent {
  subject: string;
  text: string;
  attachments: { name: string; bytes: Buffer }[];
}

export async function readEml(path: string): Promise<MailContent> {
  const mail = await simpleParser(readFileSync(path), { skipImageLinks: true, skipTextToHtml: true });
  const field = (value: unknown) => {
    if (!value) return "";
    const list = Array.isArray(value) ? value : [value];
    return list.map((v: { text?: string }) => v.text ?? "").filter(Boolean).join(", ");
  };
  const lines = [
    `From: ${field(mail.from)}`,
    `To: ${field(mail.to)}`,
    ...(mail.cc ? [`Cc: ${field(mail.cc)}`] : []),
    ...(mail.date ? [`Date: ${mail.date.toISOString()}`] : []),
    `Subject: ${mail.subject ?? ""}`,
    "",
    (mail.text?.trim() || (typeof mail.html === "string" ? htmlToText(mail.html).text : "")).trim(),
  ];
  const attachments = (mail.attachments ?? [])
    .filter((a) => a.content && a.contentDisposition !== "inline")
    .map((a, i) => ({ name: a.filename || `attachment-${i + 1}`, bytes: a.content as Buffer }));
  return { subject: mail.subject ?? "", text: lines.join("\n").trim(), attachments };
}

/* ---- Zip helpers ----------------------------------------------------------------- */

export function openZip(path: string): AdmZip {
  try {
    return new AdmZip(path);
  } catch (error) {
    throw new ReadError(`The file's archive is damaged: ${error instanceof Error ? error.message : error}`);
  }
}

/** What an archive of Office or OpenDocument holds, by its parts: the format it really is. */
export function zipFormat(path: string): "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "epub" | "zip" {
  const zip = openZip(path);
  const mimetype = zipText(zip, "mimetype")?.trim();
  if (mimetype === "application/epub+zip") return "epub";
  if (mimetype === "application/vnd.oasis.opendocument.text") return "odt";
  if (mimetype === "application/vnd.oasis.opendocument.spreadsheet") return "ods";
  if (mimetype === "application/vnd.oasis.opendocument.presentation") return "odp";
  if (zip.getEntry("word/document.xml")) return "docx";
  if (zip.getEntry("xl/workbook.xml")) return "xlsx";
  if (zip.getEntry("ppt/presentation.xml")) return "pptx";
  return "zip";
}
