/**
 * The text of the Office documents of before 2007 (2026-12-20): Word 97-2003
 * and Word 6/95 (.doc), Excel 97-2003 and 5/95 (.xls), PowerPoint 97-2003
 * (.ppt), and Outlook's .msg. Their text only — what a memory of the files
 * needs —, read from the binary formats Microsoft documents ([MS-DOC],
 * [MS-XLS], [MS-PPT], [MS-OXMSG]); never written, never a program of the
 * machine (no LibreOffice).
 *
 * A protected document is said as such (`LegacyError`), never guessed at.
 */
import { CfbError, CfbFile, codePageDecoder } from "./cfb.js";

export class LegacyError extends Error {}

const MAX_CHARS = 5_000_000;

/* ---- Word ------------------------------------------------------------------------ */

/** The 8-bit text of a Word 97 piece: Windows-1252, as [MS-DOC] 2.4.1 says. */
const cp1252 = new TextDecoder("windows-1252");

/** What a Word text holds besides letters: fields, cells, breaks, objects. */
function cleanWordText(raw: string): string {
  let out = "";
  // Fields: 0x13 instructions 0x14 result 0x15 — the instructions are dropped.
  const fields: boolean[] = [];
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code === 0x13) {
      fields.push(true);
      continue;
    }
    if (code === 0x14) {
      if (fields.length) fields[fields.length - 1] = false;
      continue;
    }
    if (code === 0x15) {
      fields.pop();
      continue;
    }
    if (fields.length && fields[fields.length - 1]) continue;
    if (code === 0x0d || code === 0x0b || code === 0x0c || code === 0x0e) out += "\n";
    else if (code === 0x07) out += "\t";
    else if (code === 0x09) out += "\t";
    else if (code === 0x1e) out += "-";
    else if (code === 0xa0) out += " ";
    else if (code < 0x20 || code === 0x1f) continue;
    else out += ch;
  }
  return out
    // A cell ends with 0x07, its row with a second one.
    .replace(/\t\t/g, "\n")
    .replace(/\t+\n/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function readDoc(cfb: CfbFile): string {
  const word = cfb.stream("WordDocument");
  if (!word || word.length < 0x200) throw new LegacyError("Not a Word document: it has no WordDocument stream.");
  // wIdent differs between Word's editions (0xA5EC, 0xA5DC, 0xA699 for the Far East…): nFib says the format.
  const nFib = word.readUInt16LE(2);
  if (nFib < 0x0065 || nFib > 0x0400) throw new LegacyError("Not a Word document this reader knows.");
  const flags = word.readUInt16LE(0x0a);
  if (flags & 0x0100) throw new LegacyError("The document is protected by a password: it cannot be read.");

  if (nFib >= 0x00c1) {
    // Word 97 and after: the text is the pieces of the piece table (the Clx).
    const table = cfb.stream(flags & 0x0200 ? "1Table" : "0Table");
    if (!table) throw new LegacyError("The document's table stream is missing.");
    const fcClx = word.readUInt32LE(0x01a2);
    const lcbClx = word.readUInt32LE(0x01a6);
    if (fcClx + lcbClx > table.length || lcbClx === 0) throw new LegacyError("The document's piece table is damaged.");
    let at = fcClx;
    const end = fcClx + lcbClx;
    while (at < end && table[at] === 0x01) at += 3 + table.readInt16LE(at + 1);
    if (table[at] !== 0x02) throw new LegacyError("The document's piece table is damaged.");
    const lcb = table.readUInt32LE(at + 1);
    const plc = at + 5;
    const n = Math.floor((lcb - 4) / 12);
    if (n <= 0 || plc + lcb > table.length) throw new LegacyError("The document's piece table is damaged.");
    let raw = "";
    for (let i = 0; i < n && raw.length < MAX_CHARS; i++) {
      const cpStart = table.readUInt32LE(plc + i * 4);
      const cpEnd = table.readUInt32LE(plc + (i + 1) * 4);
      const length = Math.max(0, cpEnd - cpStart);
      const pcd = plc + (n + 1) * 4 + i * 8;
      const fcValue = table.readUInt32LE(pcd + 2);
      if (fcValue & 0x40000000) {
        const fc = (fcValue & 0x3fffffff) / 2;
        raw += cp1252.decode(word.subarray(fc, Math.min(word.length, fc + length)));
      } else {
        raw += word.toString("utf16le", fcValue, Math.min(word.length, fcValue + length * 2));
      }
    }
    return cleanWordText(raw);
  }

  // Word 6 and 95: the text runs from fcMin to fcMac, in the document's code page.
  const fcMin = word.readUInt32LE(0x18);
  const fcMac = word.readUInt32LE(0x1c);
  if (fcMin >= fcMac || fcMac > word.length) throw new LegacyError("The document's text is out of its stream.");
  return cleanWordText(codePageDecoder(cfb.codePage()).decode(word.subarray(fcMin, Math.min(fcMac, fcMin + MAX_CHARS))));
}

/* ---- Excel ----------------------------------------------------------------------- */

interface XlsRecord {
  type: number;
  data: Buffer;
  offset: number;
}

function* records(stream: Buffer): Generator<XlsRecord> {
  let at = 0;
  while (at + 4 <= stream.length) {
    const type = stream.readUInt16LE(at);
    const length = stream.readUInt16LE(at + 2);
    if (at + 4 + length > stream.length) return;
    yield { type, data: stream.subarray(at + 4, at + 4 + length), offset: at };
    at += 4 + length;
  }
}

/** A number of Excel's RK form. */
function rkValue(rk: number): number {
  let value: number;
  if (rk & 0x02) {
    value = rk >> 2;
  } else {
    const buf = Buffer.alloc(8);
    buf.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    value = buf.readDoubleLE(0);
  }
  return rk & 0x01 ? value / 100 : value;
}

/** An Excel date serial as ISO text, the 1900 or the 1904 system. */
function serialToDate(serial: number, date1904: boolean): string {
  const days = date1904 ? serial + 1462 : serial;
  // Excel counts 1900-02-29, which did not exist.
  const ms = Math.round((days - 25569) * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  return serial % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function looksLikeDateFormat(format: string): boolean {
  const bare = format.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[dmyhs]/i.test(bare) && !/^[#0.,%\s]*$/.test(bare);
}

/** Reads strings across CONTINUE records, which start again with a flags byte. */
class ContinuedReader {
  private part = 0;
  private at = 0;
  constructor(private readonly parts: Buffer[]) {}

  private ensure(): Buffer | null {
    while (this.part < this.parts.length && this.at >= this.parts[this.part]!.length) {
      this.part += 1;
      this.at = 0;
    }
    return this.parts[this.part] ?? null;
  }
  u8(): number {
    const p = this.ensure();
    if (!p) throw new LegacyError("The workbook's strings end early.");
    return p[this.at++]!;
  }
  u16(): number {
    return this.u8() | (this.u8() << 8);
  }
  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number): void {
    for (let left = n; left > 0; ) {
      const p = this.ensure();
      if (!p) return;
      const take = Math.min(left, p.length - this.at);
      this.at += take;
      left -= take;
    }
  }
  /** `count` characters, the width given by `high`, changed by each CONTINUE's flags byte. */
  chars(count: number, high: boolean): string {
    let out = "";
    let wide = high;
    let left = count;
    while (left > 0) {
      let p = this.parts[this.part];
      if (!p) break;
      if (this.at >= p.length) {
        // Characters carried on in a CONTINUE: its first byte says their width.
        this.part += 1;
        this.at = 0;
        p = this.parts[this.part];
        if (!p || p.length === 0) break;
        wide = (p[this.at++]! & 0x01) === 1;
        continue;
      }
      const room = p.length - this.at;
      const take = Math.min(left, wide ? Math.floor(room / 2) : room);
      if (take <= 0) {
        this.at = p.length;
        continue;
      }
      out += wide ? p.toString("utf16le", this.at, this.at + take * 2) : cp1252.decode(p.subarray(this.at, this.at + take));
      this.at += wide ? take * 2 : take;
      left -= take;
    }
    return out;
  }
}

function unicodeString(data: Buffer, at: number, lengthBytes: 1 | 2): { text: string; end: number } {
  const count = lengthBytes === 1 ? data[at]! : data.readUInt16LE(at);
  const flags = data[at + lengthBytes]!;
  let p = at + lengthBytes + 1;
  if (flags & 0x08) p += 2;
  if (flags & 0x04) p += 4;
  const wide = (flags & 0x01) === 1;
  const text = wide ? data.toString("utf16le", p, p + count * 2) : cp1252.decode(data.subarray(p, p + count));
  return { text, end: p + count * (wide ? 2 : 1) };
}

export function readXls(cfb: CfbFile): string {
  const book = cfb.stream("Workbook") ?? cfb.stream("Book");
  if (!book) throw new LegacyError("Not an Excel workbook: it has no Workbook stream.");
  const biff8 = cfb.has("Workbook");
  const legacy = codePageDecoder(cfb.codePage());

  const sheets: { name: string; offset: number; hidden: boolean }[] = [];
  const sst: string[] = [];
  const formats = new Map<number, string>();
  const xfFormats: number[] = [];
  let date1904 = false;
  let globalsDone = false;
  let sstParts: Buffer[] | null = null;

  const flushSst = () => {
    if (!sstParts) return;
    const reader = new ContinuedReader(sstParts);
    reader.skip(4);
    const unique = reader.u32();
    try {
      for (let i = 0; i < unique && i < 1_000_000; i++) {
        const count = reader.u16();
        const flags = reader.u8();
        const runs = flags & 0x08 ? reader.u16() : 0;
        const ext = flags & 0x04 ? reader.u32() : 0;
        sst.push(reader.chars(count, (flags & 0x01) === 1));
        reader.skip(runs * 4 + ext);
      }
    } catch {
      // Strings past a damage stay unknown; the cells that name them show nothing.
    }
    sstParts = null;
  };

  for (const rec of records(book)) {
    if (globalsDone) break;
    if (sstParts && rec.type === 0x003c) {
      sstParts.push(rec.data);
      continue;
    }
    flushSst();
    switch (rec.type) {
      case 0x002f:
        throw new LegacyError("The workbook is protected by a password: it cannot be read.");
      case 0x0022:
        date1904 = rec.data.readUInt16LE(0) === 1;
        break;
      case 0x0085: {
        const offset = rec.data.readUInt32LE(0);
        const hidden = (rec.data[4]! & 0x03) !== 0;
        const type = rec.data[5]!;
        if (type !== 0x00) break; // a chart or a macro sheet
        const name = biff8 ? unicodeString(rec.data, 6, 1).text : legacy.decode(rec.data.subarray(7, 7 + rec.data[6]!));
        sheets.push({ name, offset, hidden });
        break;
      }
      case 0x00fc:
        sstParts = [rec.data];
        break;
      case 0x041e: {
        const id = rec.data.readUInt16LE(0);
        formats.set(id, biff8 ? unicodeString(rec.data, 2, 2).text : legacy.decode(rec.data.subarray(3, 3 + rec.data[2]!)));
        break;
      }
      case 0x00e0:
        xfFormats.push(rec.data.readUInt16LE(2));
        break;
      case 0x000a:
        globalsDone = true;
        break;
    }
  }
  flushSst();

  const isDate = (xf: number) => {
    const id = xfFormats[xf];
    if (id === undefined) return false;
    if (BUILTIN_DATE_FORMATS.has(id)) return true;
    const format = formats.get(id);
    return format ? looksLikeDateFormat(format) : false;
  };
  const number = (value: number, xf: number) => (isDate(xf) ? serialToDate(value, date1904) : String(value));
  const col = (n: number) => {
    let s = "";
    for (let x = n + 1; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
    return s;
  };

  const out: string[] = [];
  let total = 0;
  for (const sheet of sheets) {
    const rows = new Map<number, Map<number, string>>();
    const put = (r: number, c: number, v: string) => {
      if (!v) return;
      let row = rows.get(r);
      if (!row) rows.set(r, (row = new Map()));
      row.set(c, v);
    };
    let pendingFormula: { r: number; c: number } | null = null;
    for (const rec of records(book.subarray(sheet.offset))) {
      const d = rec.data;
      if (rec.type === 0x000a) break;
      switch (rec.type) {
        case 0x00fd:
          put(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? "");
          break;
        case 0x0203:
          put(d.readUInt16LE(0), d.readUInt16LE(2), number(d.readDoubleLE(6), d.readUInt16LE(4)));
          break;
        case 0x027e:
          put(d.readUInt16LE(0), d.readUInt16LE(2), number(rkValue(d.readInt32LE(6)), d.readUInt16LE(4)));
          break;
        case 0x00bd: {
          const r = d.readUInt16LE(0);
          const first = d.readUInt16LE(2);
          const count = Math.floor((d.length - 6) / 6);
          for (let i = 0; i < count; i++) put(r, first + i, number(rkValue(d.readInt32LE(4 + i * 6 + 2)), d.readUInt16LE(4 + i * 6)));
          break;
        }
        case 0x0204:
        case 0x00d6:
          put(d.readUInt16LE(0), d.readUInt16LE(2), biff8 ? unicodeString(d, 6, 2).text : legacy.decode(d.subarray(8, 8 + d.readUInt16LE(6))));
          break;
        case 0x0205:
          put(d.readUInt16LE(0), d.readUInt16LE(2), d[7] ? "#ERROR" : d[6] ? "TRUE" : "FALSE");
          break;
        case 0x0006: {
          const r = d.readUInt16LE(0);
          const c = d.readUInt16LE(2);
          if (d.readUInt16LE(12) !== 0xffff) put(r, c, number(d.readDoubleLE(6), d.readUInt16LE(4)));
          else if (d[6] === 0x00) pendingFormula = { r, c };
          else if (d[6] === 0x01) put(r, c, d[8] ? "TRUE" : "FALSE");
          break;
        }
        case 0x0207:
          if (pendingFormula) put(pendingFormula.r, pendingFormula.c, biff8 ? unicodeString(d, 0, 2).text : legacy.decode(d.subarray(2, 2 + d.readUInt16LE(0))));
          pendingFormula = null;
          break;
      }
    }
    out.push(`## Sheet: ${sheet.name}${sheet.hidden ? " (hidden)" : ""}`);
    for (const r of [...rows.keys()].sort((a, b) => a - b)) {
      const cells = [...rows.get(r)!.entries()].sort((a, b) => a[0] - b[0]).map(([c, v]) => `${col(c)}${r + 1}: ${v.replace(/\s+/g, " ")}`);
      const line = cells.join(" | ");
      out.push(line);
      total += line.length;
      if (total > MAX_CHARS) break;
    }
    out.push("");
    if (total > MAX_CHARS) break;
  }
  return out.join("\n").trim();
}

/* ---- PowerPoint ------------------------------------------------------------------ */

const PPT = {
  document: 0x03e8,
  slide: 0x03ee,
  notes: 0x03f0,
  mainMaster: 0x03f8,
  slideListWithText: 0x0ff0,
  slidePersistAtom: 0x03f3,
  textChars: 0x0fa0,
  textBytes: 0x0fa8,
} as const;

interface PptRecord {
  type: number;
  instance: number;
  container: boolean;
  body: number;
  length: number;
}

function pptRecord(stream: Buffer, at: number): PptRecord | null {
  if (at < 0 || at + 8 > stream.length) return null;
  const verInstance = stream.readUInt16LE(at);
  const length = stream.readUInt32LE(at + 4);
  if (at + 8 + length > stream.length) return null;
  return { type: stream.readUInt16LE(at + 2), instance: verInstance >> 4, container: (verInstance & 0x0f) === 0x0f, body: at + 8, length };
}

function* pptChildren(stream: Buffer, rec: PptRecord): Generator<PptRecord> {
  let at = rec.body;
  const end = rec.body + rec.length;
  while (at + 8 <= end) {
    const child = pptRecord(stream, at);
    if (!child || child.body + child.length > end) return;
    yield child;
    at = child.body + child.length;
  }
}

/** The text atoms anywhere under a record, in order. */
function pptTexts(stream: Buffer, rec: PptRecord, depth = 0): string[] {
  const out: string[] = [];
  for (const child of pptChildren(stream, rec)) {
    if (child.container && depth < 32) out.push(...pptTexts(stream, child, depth + 1));
    else if (child.type === PPT.textChars) out.push(stream.toString("utf16le", child.body, child.body + child.length));
    else if (child.type === PPT.textBytes) out.push(cp1252.decode(stream.subarray(child.body, child.body + child.length)));
  }
  return out;
}

const cleanPptText = (text: string) => text.replace(/\r|\v/g, "\n").replace(/[\u0000-\u0008\u000e-\u001f]/g, "").trim();

/**
 * The current state of a presentation ([MS-PPT] 2.3): the Current User stream
 * names the last edit, each edit its persist directory and the one before it;
 * the newest offset of an object wins. Older versions of a slide stay in the
 * stream after an incremental save: only this way are they left out.
 */
function pptPersist(cfb: CfbFile, stream: Buffer): { offsets: Map<number, number>; documentRef: number } | null {
  const user = cfb.stream("Current User");
  if (!user || user.length < 20) return null;
  const offsets = new Map<number, number>();
  let documentRef = 0;
  let edit = user.readUInt32LE(16);
  const visited = new Set<number>();
  while (edit > 0 && !visited.has(edit)) {
    visited.add(edit);
    const rec = pptRecord(stream, edit);
    if (!rec || rec.type !== 0x0ff5 || rec.length < 20) break;
    if (!documentRef) documentRef = stream.readUInt32LE(rec.body + 16);
    const directory = pptRecord(stream, stream.readUInt32LE(rec.body + 12));
    if (directory && directory.type === 0x1772) {
      let at = directory.body;
      const end = directory.body + directory.length;
      while (at + 4 <= end) {
        const word = stream.readUInt32LE(at);
        const first = word & 0xfffff;
        const count = word >>> 20;
        at += 4;
        for (let i = 0; i < count && at + 4 <= end; i++, at += 4) if (!offsets.has(first + i)) offsets.set(first + i, stream.readUInt32LE(at));
      }
    }
    edit = stream.readUInt32LE(rec.body + 8);
  }
  return documentRef && offsets.has(documentRef) ? { offsets, documentRef } : null;
}

export function readPpt(cfb: CfbFile): string {
  const stream = cfb.stream("PowerPoint Document");
  if (!stream) throw new LegacyError("Not a PowerPoint presentation: it has no PowerPoint Document stream.");
  if (cfb.has("EncryptedSummary")) throw new LegacyError("The presentation is protected by a password: it cannot be read.");

  const persist = pptPersist(cfb, stream);
  const documentRec = persist ? pptRecord(stream, persist.offsets.get(persist.documentRef)!) : null;
  if (!persist || !documentRec || documentRec.type !== PPT.document) return readPptLoosely(stream);

  // The slides in their order (SlideListWithText, instance 0), the notes by their id (instance 2).
  const slides: { ref: number; outline: string[] }[] = [];
  const notesById = new Map<number, number>();
  for (const list of pptChildren(stream, documentRec)) {
    if (list.type !== PPT.slideListWithText) continue;
    for (const child of pptChildren(stream, list)) {
      if (child.type === PPT.slidePersistAtom && child.length >= 16) {
        const ref = stream.readUInt32LE(child.body);
        if (list.instance === 0) slides.push({ ref, outline: [] });
        else if (list.instance === 2) notesById.set(stream.readUInt32LE(child.body + 12), ref);
      } else if (list.instance === 0 && slides.length && (child.type === PPT.textChars || child.type === PPT.textBytes)) {
        slides[slides.length - 1]!.outline.push(child.type === PPT.textChars ? stream.toString("utf16le", child.body, child.body + child.length) : cp1252.decode(stream.subarray(child.body, child.body + child.length)));
      }
    }
  }

  const out: string[] = [];
  slides.forEach((slide, i) => {
    const texts: string[] = [];
    const add = (text: string) => {
      const clean = cleanPptText(text);
      if (clean && !texts.includes(clean)) texts.push(clean);
    };
    slide.outline.forEach(add);
    const offset = persist.offsets.get(slide.ref);
    const rec = offset === undefined ? null : pptRecord(stream, offset);
    let notes: string[] = [];
    if (rec && rec.type === PPT.slide) {
      pptTexts(stream, rec).forEach(add);
      const atom = [...pptChildren(stream, rec)].find((c) => c.type === 0x03ef && c.length >= 20);
      const notesRef = atom ? notesById.get(stream.readUInt32LE(atom.body + 16)) : undefined;
      const notesOffset = notesRef === undefined ? undefined : persist.offsets.get(notesRef);
      const notesRec = notesOffset === undefined ? null : pptRecord(stream, notesOffset);
      if (notesRec && notesRec.type === PPT.notes) notes = pptTexts(stream, notesRec).map(cleanPptText).filter((t) => t && t !== "*");
    }
    out.push(`## Slide ${i + 1}`, ...texts);
    if (notes.length) out.push("Notes:", ...notes);
    out.push("");
  });
  return out.join("\n").trim();
}

/** A presentation whose edits cannot be followed: every text of its slides and notes, once each. */
function readPptLoosely(stream: Buffer): string {
  const onSlides: string[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const walk = (rec: PptRecord, where: "slide" | "notes" | "other", depth: number) => {
    for (const child of pptChildren(stream, rec)) {
      if (child.container && depth < 32) {
        const inner = child.type === PPT.slide || (child.type === PPT.slideListWithText && child.instance === 0) ? "slide" : child.type === PPT.notes ? "notes" : child.type === PPT.mainMaster || child.type === PPT.slideListWithText ? "other" : where;
        walk(child, inner, depth + 1);
      } else if ((child.type === PPT.textChars || child.type === PPT.textBytes) && where !== "other") {
        const clean = cleanPptText(child.type === PPT.textChars ? stream.toString("utf16le", child.body, child.body + child.length) : cp1252.decode(stream.subarray(child.body, child.body + child.length)));
        if (!clean || clean === "*" || seen.has(clean)) continue;
        seen.add(clean);
        (where === "slide" ? onSlides : notes).push(clean);
      }
    }
  };
  walk({ type: 0, instance: 0, container: true, body: 0, length: stream.length }, "other", 0);
  const out: string[] = [];
  if (onSlides.length) out.push("## Slides", ...onSlides, "");
  if (notes.length) out.push("## Notes", ...notes, "");
  return out.join("\n").trim();
}

/* ---- Outlook --------------------------------------------------------------------- */

export interface MsgMail {
  subject: string;
  from: string;
  to: string;
  body: string;
  attachments: { name: string; bytes: Buffer }[];
}

export function readMsg(cfb: CfbFile): MsgMail {
  const text = (prefix: string, id: string): string => {
    const wide = cfb.stream(`${prefix}__substg1.0_${id}001F`);
    if (wide) return wide.toString("utf16le").replace(/\u0000+$/, "");
    const narrow = cfb.stream(`${prefix}__substg1.0_${id}001E`);
    return narrow ? codePageDecoder(cfb.codePage()).decode(narrow).replace(/\u0000+$/, "") : "";
  };
  const attachments: MsgMail["attachments"] = [];
  const storages = cfb.entries.filter((e) => e.kind === "storage" && /^__attach_version1\.0_#[0-9A-F]{8}$/i.test(e.path));
  for (const storage of storages) {
    const prefix = `${storage.path}/`;
    const bytes = cfb.stream(`${prefix}__substg1.0_37010102`);
    if (!bytes) continue;
    const name = text(prefix, "3707") || text(prefix, "3704") || `attachment-${attachments.length + 1}`;
    attachments.push({ name, bytes });
  }
  return {
    subject: text("", "0037"),
    from: [text("", "0C1A"), text("", "0C1F") || text("", "5D01")].filter(Boolean).join(" "),
    to: text("", "0E04"),
    body: text("", "1000"),
    attachments,
  };
}

/** Which of the four a compound file is, by the streams it holds. */
export function legacyKind(cfb: CfbFile): "doc" | "xls" | "ppt" | "msg" | "protected-ooxml" | null {
  if (cfb.has("EncryptedPackage")) return "protected-ooxml";
  if (cfb.has("WordDocument")) return "doc";
  if (cfb.has("Workbook") || cfb.has("Book")) return "xls";
  if (cfb.has("PowerPoint Document")) return "ppt";
  if (cfb.has("__substg1.0_0037001F") || cfb.has("__substg1.0_0037001E") || cfb.has("__properties_version1.0")) return "msg";
  return null;
}

export { CfbError, CfbFile };
