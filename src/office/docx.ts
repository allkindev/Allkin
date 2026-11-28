/**
 * Word (.docx) for the agent's office tools (2026-10-30): the document's body
 * read as numbered blocks, and changes made in place in word/document.xml.
 *
 * A block is a child of the body: a paragraph (b3) or a table (b7), whose
 * cells are named by row and column (b7.r2.c3, from 1). A change keeps what
 * it does not touch: a paragraph's text replaced keeps its properties and
 * the formatting of its first run; a paragraph inserted takes the look of a
 * neighbour or a style of the document; bookmarks and comment marks stay.
 * Tracked deletions are not text; field codes neither. Headers, footers,
 * footnotes are left as they are.
 */
import { describeParagraph, describeSections, describeStyles, editStyle, formatParagraph, formatTable, formatText, insertPageBreak, makeList, pageSetup, setStyle, type PageSetup, type ParagraphLook, type TableLook, type TextLook } from "./docx-format.js";
import { NS, OfficeError, OfficePackage, attrNs, descendants, kid, kids, make, setAttrNs, type XDoc, type XEl } from "./package.js";

const W = NS.w;

/** What may hold a run's text in a paragraph, and is replaced with it. */
const RUN_CONTAINERS = new Set(["r", "hyperlink", "ins", "del", "smartTag", "fldSimple", "proofErr", "customXml", "sdt", "moveFrom", "moveTo"]);

export interface DocxContext {
  pkg: OfficePackage;
  part: string;
  doc: XDoc;
  body: XEl;
  styles: Map<string, string>;
}

export function open(pkg: OfficePackage, touch = false): DocxContext {
  const part = pkg.mainPart();
  if (!part.endsWith(".xml")) throw new OfficeError("Not a Word document.");
  const doc = pkg.xml(part, touch);
  const body = kid(doc.documentElement, W, "body");
  if (!body) throw new OfficeError("Not a Word document: no body.");
  return { pkg, part, doc, body, styles: styleNames(pkg, part) };
}

/** The styles of the document: id → name ("Heading1" → "heading 1"). */
export function styleNames(pkg: OfficePackage, part: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of pkg.rels(part).values()) {
    if (!rel.type.endsWith("/styles") || !pkg.has(rel.target)) continue;
    for (const style of kids(pkg.xml(rel.target).documentElement, W, "style")) {
      const id = attrNs(style, W, "styleId");
      const name = kid(style, W, "name");
      if (id) out.set(id, name ? attrNs(name, W, "val") ?? id : id);
    }
  }
  return out;
}

/** The text of a paragraph, as a reader sees it: tabs and breaks kept, deletions and field codes left out. */
export function paragraphText(p: XEl): string {
  let text = "";
  const walk = (el: XEl): void => {
    for (const n of kids(el)) {
      if (n.namespaceURI === W) {
        if (n.localName === "del" || n.localName === "moveFrom" || n.localName === "instrText" || n.localName === "delText" || n.localName === "pPr" || n.localName === "rPr") continue;
        if (n.localName === "t") {
          text += n.textContent ?? "";
          continue;
        }
        if (n.localName === "tab") {
          text += "\t";
          continue;
        }
        if (n.localName === "br" || n.localName === "cr") {
          text += "\n";
          continue;
        }
        if (n.localName === "noBreakHyphen") {
          text += "-";
          continue;
        }
      }
      walk(n);
    }
  };
  walk(p);
  return text;
}

export const isP = (el: XEl) => el.namespaceURI === W && el.localName === "p";
export const isTbl = (el: XEl) => el.namespaceURI === W && el.localName === "tbl";

/** What the body holds that a reader sees: bookmarks, comment marks and the section are not blocks. */
const CONTENT = new Set(["p", "tbl", "sdt", "customXml", "altChunk"]);

/** The blocks of the body, numbered from 1: paragraphs, tables, content controls. */
export function blocks(ctx: DocxContext): XEl[] {
  return kids(ctx.body).filter((el) => el.namespaceURI === W && CONTENT.has(el.localName));
}

function paragraphStyle(p: XEl): string | null {
  const pPr = kid(p, W, "pPr");
  const style = pPr ? kid(pPr, W, "pStyle") : null;
  return style ? attrNs(style, W, "val") : null;
}

function listLevel(p: XEl): number | null {
  const pPr = kid(p, W, "pPr");
  const numPr = pPr ? kid(pPr, W, "numPr") : null;
  if (!numPr) return null;
  const ilvl = kid(numPr, W, "ilvl");
  return Number(ilvl ? attrNs(ilvl, W, "val") : 0) || 0;
}

export const rowsOf = (tbl: XEl): XEl[] => kids(tbl, W, "tr");
export const cellsOf = (tr: XEl): XEl[] => kids(tr, W, "tc");
const cellText = (tc: XEl): string => kids(tc, W, "p").map(paragraphText).join("\n");

/** The document's body for the model: one line per block, a table's cells under it. */
export function readDocx(pkg: OfficePackage, { from = 1, max = 400, details = false }: { from?: number; max?: number; details?: boolean } = {}): string {
  const ctx = open(pkg);
  const all = blocks(ctx);
  const lines: string[] = [`Word document, ${all.length} blocks. Ids: b<n> a block, b<n>.r<row>.c<col> a table's cell.`];
  const styleLabel = (id: string | null) => (id ? `[${id}${ctx.styles.get(id) && ctx.styles.get(id) !== id ? ` "${ctx.styles.get(id)}"` : ""}] ` : "");
  for (let i = from - 1; i < all.length && i < from - 1 + max; i++) {
    const el = all[i];
    const id = `b${i + 1}`;
    if (isP(el)) {
      const level = listLevel(el);
      const text = paragraphText(el);
      lines.push(`${id} ${styleLabel(paragraphStyle(el))}${level !== null ? `(list, level ${level}) ` : ""}${text || "(empty)"}${details ? describeParagraph(el) : ""}`);
    } else if (isTbl(el)) {
      const rows = rowsOf(el);
      lines.push(`${id} [table ${rows.length} rows]`);
      rows.forEach((tr, r) => {
        lines.push(`  ${cellsOf(tr).map((tc, c) => `${id}.r${r + 1}.c${c + 1}: ${cellText(tc).replace(/\n/g, " / ") || "(empty)"}`).join(" | ")}`);
      });
    } else {
      lines.push(`${id} [${el.localName}, not editable] ${paragraphText(el).slice(0, 300)}`);
    }
  }
  if (from - 1 + max < all.length) lines.push(`… ${all.length - (from - 1 + max)} more blocks: read again with from=${from + max}.`);
  if (details) {
    lines.push("", "Pages:", ...describeSections(ctx), "", "Styles (their own look; a block's {…} is its direct formatting, over its style):", ...describeStyles(ctx));
  }
  return lines.join("\n");
}

/* ---- Changes ---------------------------------------------------------------- */

export function blockById(ctx: DocxContext, id: string): XEl {
  const m = /^b(\d+)$/.exec(id);
  const el = m ? blocks(ctx)[Number(m[1]) - 1] : undefined;
  if (!el) throw new OfficeError(`No block ${id}: read the document again (office_read), the numbers change after an insertion or a deletion.`);
  return el;
}

export function cellById(ctx: DocxContext, id: string): XEl {
  const m = /^b(\d+)\.r(\d+)\.c(\d+)$/.exec(id);
  if (!m) throw new OfficeError(`Not a cell id: ${id} (b<n>.r<row>.c<col>).`);
  const tbl = blockById(ctx, `b${m[1]}`);
  if (!isTbl(tbl)) throw new OfficeError(`b${m[1]} is not a table.`);
  const tc = cellsOf(rowsOf(tbl)[Number(m[2]) - 1] ?? null)[Number(m[3]) - 1];
  if (!tc) throw new OfficeError(`No cell ${id}.`);
  return tc;
}

/** The formatting of the first run that shows text, or null. */
function firstRunProps(p: XEl): XEl | null {
  for (const r of descendants(p, W, "r")) {
    let inDeletion = false;
    for (let a = r.parentNode; a && a !== p; a = a.parentNode) if (a.localName === "del" || a.localName === "moveFrom") inDeletion = true;
    if (inDeletion) continue;
    const rPr = kid(r, W, "rPr");
    return rPr ? rPr.cloneNode(true) : null;
  }
  return null;
}

/** A run of `text`: tabs and line breaks as Word writes them. */
function makeRun(doc: XDoc, text: string, rPr: XEl | null): XEl {
  const r = make(doc, W, "r");
  if (rPr) r.appendChild(rPr.cloneNode(true));
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (i > 0) r.appendChild(make(doc, W, "br"));
    line.split("\t").forEach((piece, j) => {
      if (j > 0) r.appendChild(make(doc, W, "tab"));
      if (!piece) return;
      const t = make(doc, W, "t");
      t.setAttributeNS(NS.xml, "xml:space", "preserve");
      t.appendChild(doc.createTextNode(piece));
      r.appendChild(t);
    });
  });
  return r;
}

/** The text of a paragraph replaced: its properties, bookmarks and comment marks kept, its first run's look given to the text. */
function setParagraphText(ctx: DocxContext, p: XEl, text: string): void {
  const rPr = firstRunProps(p);
  let anchor: XEl | null = null;
  for (const n of kids(p)) {
    if (n.namespaceURI === W && RUN_CONTAINERS.has(n.localName)) {
      if (!anchor) {
        anchor = n;
        continue;
      }
      p.removeChild(n);
    }
  }
  const run = makeRun(ctx.doc, text, rPr);
  if (anchor) p.replaceChild(run, anchor);
  else p.appendChild(run);
}

function setCellText(ctx: DocxContext, tc: XEl, text: string): void {
  const paragraphs = kids(tc, W, "p");
  let first = paragraphs[0];
  if (!first) {
    first = make(ctx.doc, W, "p");
    tc.appendChild(first);
  }
  for (const extra of paragraphs.slice(1)) tc.removeChild(extra);
  setParagraphText(ctx, first, text);
}

/** A new paragraph that looks like `like`: its properties (a section break left out) and its first run's look. */
function paragraphLike(ctx: DocxContext, like: XEl | null, style: string | null): XEl {
  const p = make(ctx.doc, W, "p");
  let rPr: XEl | null = null;
  if (style) {
    if (!ctx.styles.has(style)) {
      const known = [...ctx.styles.entries()].filter(([, name]) => name).map(([id]) => id).slice(0, 40).join(", ");
      throw new OfficeError(`No style "${style}" in this document. Its styles: ${known}.`);
    }
    const pPr = make(ctx.doc, W, "pPr");
    const pStyle = make(ctx.doc, W, "pStyle");
    setAttrNs(pStyle, W, "val", style);
    pPr.appendChild(pStyle);
    p.appendChild(pPr);
  } else if (like && isP(like)) {
    const pPr = kid(like, W, "pPr");
    if (pPr) {
      const copy = pPr.cloneNode(true);
      for (const sect of kids(copy, W, "sectPr")) copy.removeChild(sect);
      p.appendChild(copy);
    }
    rPr = firstRunProps(like);
  }
  return Object.assign(p, { __rPr: rPr });
}

function newParagraphs(ctx: DocxContext, texts: string[], like: XEl | null, style: string | null): XEl[] {
  return texts.map((text) => {
    const p = paragraphLike(ctx, like, style);
    const rPr = p.__rPr ?? null;
    delete p.__rPr;
    if (text) p.appendChild(makeRun(ctx.doc, text, rPr));
    return p;
  });
}

/** Replaces `find` in the paragraphs' text, across runs; never across a tab or a break. */
function replaceInParagraph(p: XEl, find: string, replacement: string, matchCase: boolean, all: boolean): number {
  // The visible texts in order; a tab or a break is a wall a match does not cross.
  const nodes: { t: XEl | null; text: string }[] = [];
  const walk = (el: XEl): void => {
    for (const n of kids(el)) {
      if (n.namespaceURI === W) {
        if (["del", "moveFrom", "instrText", "delText", "pPr", "rPr"].includes(n.localName)) continue;
        if (n.localName === "t") {
          nodes.push({ t: n, text: n.textContent ?? "" });
          continue;
        }
        if (["tab", "br", "cr"].includes(n.localName)) {
          nodes.push({ t: null, text: "\u0000" });
          continue;
        }
      }
      walk(n);
    }
  };
  walk(p);
  const joined = nodes.map((n) => n.text).join("");
  const hay = matchCase ? joined : joined.toLowerCase();
  const needle = matchCase ? find : find.toLowerCase();
  const matches: number[] = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
    if (!joined.slice(at, at + find.length).includes("\u0000")) matches.push(at);
    if (!all) break;
  }
  // From the end: the offsets before stay right.
  for (const start of matches.reverse()) {
    const end = start + find.length;
    let offset = 0;
    let placed = false;
    for (const node of nodes) {
      const from = offset;
      const to = offset + node.text.length;
      offset = to;
      if (!node.t || to <= start || from >= end) continue;
      const a = Math.max(start, from) - from;
      const b = Math.min(end, to) - from;
      const next = node.text.slice(0, a) + (placed ? "" : replacement) + node.text.slice(b);
      placed = true;
      node.text = next;
      node.t.textContent = next;
      node.t.setAttributeNS(NS.xml, "xml:space", "preserve");
    }
  }
  return matches.length;
}

export type DocxOp =
  | { op: "set_text"; id: string; text: string }
  | { op: "insert_after" | "insert_before"; id: string; text?: string; paragraphs?: string[]; style?: string; like?: string }
  | { op: "delete"; id: string }
  | { op: "replace"; find: string; replace: string; all?: boolean; match_case?: boolean }
  | { op: "table_add_row"; id: string; after_row?: number; cells: string[] }
  | { op: "table_delete_row"; id: string; row: number }
  | ({ op: "format_text"; id: string; find?: string; match_case?: boolean } & TextLook)
  | ({ op: "format_paragraph"; id: string } & ParagraphLook)
  | { op: "set_style"; id: string; style: string }
  | ({ op: "edit_style"; style: string } & TextLook & ParagraphLook)
  | ({ op: "page_setup" } & PageSetup)
  | { op: "list"; id: string; kind: "bullet" | "number" | "none"; level?: number }
  | { op: "insert_page_break"; id: string }
  | ({ op: "table_format"; id: string } & TableLook);

/** The changes, in order, on one document; what each did, in words. */
export function editDocx(pkg: OfficePackage, ops: DocxOp[]): string[] {
  const ctx = open(pkg, true);
  const done: string[] = [];
  for (const op of ops) {
    if (op.op === "set_text") {
      if (/\.r\d+\.c\d+$/.test(op.id)) setCellText(ctx, cellById(ctx, op.id), op.text);
      else {
        const el = blockById(ctx, op.id);
        if (!isP(el)) throw new OfficeError(`${op.id} is not a paragraph: set_text takes a paragraph or a table's cell.`);
        setParagraphText(ctx, el, op.text);
      }
      done.push(`${op.id}: text replaced`);
    } else if (op.op === "insert_after" || op.op === "insert_before") {
      const texts = op.paragraphs ?? (op.text !== undefined ? [op.text] : []);
      if (texts.length === 0) throw new OfficeError(`${op.op}: give text or paragraphs.`);
      const all = blocks(ctx);
      const sectPr = kid(ctx.body, W, "sectPr");
      let anchor: XEl | null;
      if (op.id === "start") anchor = all[0] ?? sectPr;
      else if (op.id === "end") anchor = null;
      else anchor = blockById(ctx, op.id);
      const like = op.like ? blockById(ctx, op.like) : op.style ? null : anchor && isP(anchor) ? anchor : null;
      const made = newParagraphs(ctx, texts, like, op.style ?? null);
      let before: XEl | null;
      if (op.id === "end") before = sectPr;
      else if (op.op === "insert_before" || op.id === "start") before = anchor;
      else before = anchor?.nextSibling ?? null;
      for (const p of made) ctx.body.insertBefore(p, before);
      done.push(`${made.length} paragraph(s) inserted ${op.op === "insert_before" ? "before" : "after"} ${op.id}`);
    } else if (op.op === "delete") {
      const el = blockById(ctx, op.id);
      ctx.body.removeChild(el);
      // A body keeps one paragraph at least: Word wants one before the section.
      if (!blocks(ctx).some(isP)) ctx.body.insertBefore(make(ctx.doc, W, "p"), kid(ctx.body, W, "sectPr"));
      done.push(`${op.id}: deleted`);
    } else if (op.op === "replace") {
      if (!op.find) throw new OfficeError("replace: find is empty.");
      let count = 0;
      for (const p of descendants(ctx.body, W, "p")) {
        count += replaceInParagraph(p, op.find, op.replace, op.match_case === true, op.all !== false);
        if (count > 0 && op.all === false) break;
      }
      done.push(`"${op.find}" replaced ${count} time(s)`);
    } else if (op.op === "table_add_row") {
      const tbl = blockById(ctx, op.id);
      if (!isTbl(tbl)) throw new OfficeError(`${op.id} is not a table.`);
      const rows = rowsOf(tbl);
      const after = op.after_row ?? rows.length;
      const model = rows[Math.max(0, Math.min(after, rows.length) - 1)];
      if (!model) throw new OfficeError(`${op.id} has no row to copy.`);
      const row = model.cloneNode(true);
      // A copy of the header row is not a header.
      const trPr = kid(row, W, "trPr");
      if (trPr) for (const h of kids(trPr, W, "tblHeader")) trPr.removeChild(h);
      cellsOf(row).forEach((tc: XEl, i: number) => setCellText(ctx, tc, op.cells[i] ?? ""));
      tbl.insertBefore(row, rows[after] ?? null);
      done.push(`${op.id}: row added after row ${after}`);
    } else if (op.op === "table_delete_row") {
      const tbl = blockById(ctx, op.id);
      if (!isTbl(tbl)) throw new OfficeError(`${op.id} is not a table.`);
      const rows = rowsOf(tbl);
      const row = rows[op.row - 1];
      if (!row) throw new OfficeError(`${op.id} has no row ${op.row}.`);
      if (rows.length === 1) throw new OfficeError(`${op.id} has one row left: delete the table instead.`);
      tbl.removeChild(row);
      done.push(`${op.id}: row ${op.row} deleted`);
    } else if (op.op === "format_text") {
      const { op: _o, id, find, match_case, ...look } = op;
      done.push(formatText(ctx, id, look, find, match_case === true));
    } else if (op.op === "format_paragraph") {
      const { op: _o, id, ...look } = op;
      done.push(formatParagraph(ctx, id, look));
    } else if (op.op === "set_style") {
      done.push(setStyle(ctx, op.id, op.style));
    } else if (op.op === "edit_style") {
      const { op: _o, style, ...look } = op;
      done.push(editStyle(ctx, style, look));
    } else if (op.op === "page_setup") {
      const { op: _o, ...setup } = op;
      done.push(pageSetup(ctx, setup));
    } else if (op.op === "list") {
      done.push(makeList(ctx, op.id, op.kind, op.level));
    } else if (op.op === "insert_page_break") {
      done.push(insertPageBreak(ctx, op.id));
    } else if (op.op === "table_format") {
      const { op: _o, id, ...look } = op;
      done.push(formatTable(ctx, id, look));
    } else {
      throw new OfficeError(`Unknown operation: ${(op as { op: string }).op}`);
    }
  }
  return done;
}
