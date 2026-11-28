/**
 * Excel (.xlsx) for the agent's office tools (2026-10-30): the sheets read as
 * cells (value, formula, format), and changes made in place in the parts
 * they touch — a sheet, the workbook, a table's header, the styles when a
 * date needs one.
 *
 * What is kept: a cell's style, every cell not written, charts, pivot
 * tables, conditional formats, names. What changes with a value: the
 * formulas' cached results are stale until a spreadsheet computes them
 * again — the workbook asks Excel to compute everything at opening
 * (fullCalcOnLoad) and its calculation chain is dropped, as every library
 * that writes cells does. Not done here, on purpose: inserting or deleting
 * rows and columns, deleting a sheet — they move references across
 * formulas, charts, names and ranges that a partial rewrite would break.
 */
import { NS, OfficeError, OfficePackage, kid, kids, make, relsPathOf, type XDoc, type XEl } from "./package.js";
import { columnWidths, describeSheetLayout, describeStyle, formatCells, freezePanes, mergeCells, rowHeights, type CellLook } from "./xlsx-format.js";

const S = NS.s;

/* ---- References ------------------------------------------------------------- */

export function colToNumber(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
export function numberToCol(n: number): string {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
export function parseRef(ref: string): { col: number; row: number } {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim());
  if (!m) throw new OfficeError(`Not a cell reference: ${ref} (A1, C12…).`);
  const col = colToNumber(m[1]);
  const row = Number(m[2]);
  if (col < 1 || col > 16384 || row < 1 || row > 1048576) throw new OfficeError(`Outside a sheet: ${ref}.`);
  return { col, row };
}
export const refOf = (col: number, row: number) => `${numberToCol(col)}${row}`;
export function parseRange(range: string): { c1: number; r1: number; c2: number; r2: number } {
  const [a, b] = range.split(":");
  const p = parseRef(a);
  const q = b ? parseRef(b) : p;
  return { c1: Math.min(p.col, q.col), r1: Math.min(p.row, q.row), c2: Math.max(p.col, q.col), r2: Math.max(p.row, q.row) };
}

/* ---- The workbook ----------------------------------------------------------------- */

export interface SheetInfo {
  name: string;
  part: string;
  el: XEl;
  hidden: boolean;
}

export interface Book {
  pkg: OfficePackage;
  part: string;
  doc: XDoc;
  sheets: SheetInfo[];
}

export function openBook(pkg: OfficePackage): Book {
  const part = pkg.mainPart();
  const doc = pkg.xml(part);
  if (doc.documentElement.localName !== "workbook") throw new OfficeError("Not an Excel workbook.");
  const rels = pkg.rels(part);
  const sheetsEl = kid(doc.documentElement, S, "sheets");
  const sheets: SheetInfo[] = kids(sheetsEl, S, "sheet").map((el) => {
    const rid = el.getAttributeNS(NS.r, "id");
    const target = rels.get(rid);
    return { name: el.getAttribute("name"), part: target?.target ?? "", el, hidden: (el.getAttribute("state") || "visible") !== "visible" };
  });
  return { pkg, part, doc, sheets };
}

export function sheetByName(book: Book, name: string | undefined): SheetInfo {
  if (!name) {
    const first = book.sheets.find((s) => !s.hidden) ?? book.sheets[0];
    if (!first) throw new OfficeError("The workbook has no sheet.");
    return first;
  }
  const sheet = book.sheets.find((s) => s.name === name) ?? book.sheets.find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (!sheet) throw new OfficeError(`No sheet "${name}". Sheets: ${book.sheets.map((s) => `"${s.name}"`).join(", ")}.`);
  if (!sheet.part || !book.pkg.has(sheet.part)) throw new OfficeError(`"${sheet.name}" is not a worksheet (a chart sheet?).`);
  return sheet;
}

/** A part of the workbook of a given relationship type (sharedStrings, styles), or null. */
export function bookPart(book: Book, typeEnd: string): string | null {
  for (const rel of book.pkg.rels(book.part).values()) if (rel.type.endsWith(typeEnd) && !rel.external) return rel.target;
  return null;
}

function sharedStrings(book: Book): string[] {
  const part = bookPart(book, "/sharedStrings");
  if (!part || !book.pkg.has(part)) return [];
  return kids(book.pkg.xml(part).documentElement, S, "si").map(stringItemText);
}

/** A rich or plain string item: its runs' text, phonetic guides left out. */
function stringItemText(si: XEl): string {
  const t = kid(si, S, "t");
  if (t) return t.textContent ?? "";
  return kids(si, S, "r").map((r) => kid(r, S, "t")?.textContent ?? "").join("");
}

const BUILTIN_FORMATS: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "mm-dd-yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm",
  37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@",
};

interface Styles {
  part: string | null;
  formats: string[];
}

/** The number format of each cell style (cellXfs), by its index. */
function readStyles(book: Book): Styles {
  const part = bookPart(book, "/styles");
  if (!part || !book.pkg.has(part)) return { part: null, formats: [] };
  const root = book.pkg.xml(part).documentElement;
  const custom = new Map<number, string>();
  for (const f of kids(kid(root, S, "numFmts"), S, "numFmt")) custom.set(Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode"));
  const formats = kids(kid(root, S, "cellXfs"), S, "xf").map((xf) => {
    const id = Number(xf.getAttribute("numFmtId") || 0);
    return custom.get(id) ?? BUILTIN_FORMATS[id] ?? "General";
  });
  return { part, formats };
}

/** A format that shows a date or a time (its letters outside quotes and brackets). */
function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[dmyhs]/i.test(bare) && !/^[#0.,%E+\- ]*$/.test(bare);
}

/** An Excel serial date (1900 system) as ISO. */
function serialToIso(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  const iso = d.toISOString();
  return serial % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}
function isoToSerial(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(iso.trim());
  if (!m) throw new OfficeError(`Not a date: ${iso} (YYYY-MM-DD, or YYYY-MM-DD HH:MM).`);
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return ms / 86400000 + 25569;
}

/* ---- Reading -------------------------------------------------------------------- */

interface CellView {
  ref: string;
  value: string | number | boolean | null;
  formula: string | null;
  format: string | null;
  error: string | null;
}

function cellView(c: XEl, strings: string[], styles: Styles): CellView {
  const ref = c.getAttribute("r");
  const type = c.getAttribute("t") || "n";
  const v = kid(c, S, "v")?.textContent ?? null;
  const f = kid(c, S, "f");
  const formula = f ? (f.textContent || (f.getAttribute("t") === "shared" ? `(shared formula ${f.getAttribute("si")})` : "")) : null;
  const format = styles.formats[Number(c.getAttribute("s") || 0)] ?? null;
  let value: CellView["value"] = null;
  let error: string | null = null;
  if (type === "s") value = v !== null ? strings[Number(v)] ?? "" : null;
  else if (type === "inlineStr") value = stringItemText(kid(c, S, "is"));
  else if (type === "b") value = v === "1";
  else if (type === "e") error = v;
  else if (type === "str") value = v;
  else if (v !== null) {
    const n = Number(v);
    value = format && isDateFormat(format) ? serialToIso(n) : n;
  }
  return { ref, value, formula: formula || null, format: format && format !== "General" ? format : null, error };
}

export function sheetData(doc: XDoc): XEl {
  const data = kid(doc.documentElement, S, "sheetData");
  if (!data) throw new OfficeError("A sheet without data part.");
  return data;
}

/** The workbook's sheets, then the cells of a range of one of them. */
export function readXlsx(pkg: OfficePackage, { sheet, range, maxCells = 2000, details = false }: { sheet?: string; range?: string; maxCells?: number; details?: boolean } = {}): string {
  const book = openBook(pkg);
  const strings = sharedStrings(book);
  const styles = readStyles(book);
  const lines: string[] = ["Excel workbook. Sheets:"];
  for (const s of book.sheets) {
    const dim = s.part && pkg.has(s.part) ? kid(pkg.xml(s.part).documentElement, S, "dimension")?.getAttribute("ref") : null;
    lines.push(`- "${s.name}"${dim ? ` (${dim})` : ""}${s.hidden ? " hidden" : ""}`);
  }
  const target = sheetByName(book, sheet);
  const doc = pkg.xml(target.part);
  const window = range ? parseRange(range) : null;
  lines.push("", `Sheet "${target.name}"${range ? `, ${range}` : ""} — cell: value [=formula] {format}:`);
  let count = 0;
  let cut = false;
  for (const row of kids(sheetData(doc), S, "row")) {
    const r = Number(row.getAttribute("r"));
    if (window && (r < window.r1 || r > window.r2)) continue;
    const cells: string[] = [];
    for (const c of kids(row, S, "c")) {
      const { col } = parseRef(c.getAttribute("r"));
      if (window && (col < window.c1 || col > window.c2)) continue;
      const view = cellView(c, strings, styles);
      const look = details ? describeStyle(book, Number(c.getAttribute("s") || 0)) : "";
      if (view.value === null && !view.formula && !view.error && !look) continue;
      if (count >= maxCells) {
        cut = true;
        break;
      }
      count += 1;
      const shown = view.error ?? (typeof view.value === "string" ? JSON.stringify(view.value) : String(view.value));
      cells.push(`${view.ref}: ${shown}${view.formula ? ` [=${view.formula}]` : ""}${view.format ? ` {${view.format}}` : ""}${look ? ` <${look}>` : ""}`);
    }
    if (cells.length) lines.push(cells.join(" | "));
    if (cut) break;
  }
  if (cut) lines.push(`… cut at ${maxCells} cells: read a smaller range.`);
  const merges = kids(kid(doc.documentElement, S, "mergeCells"), S, "mergeCell").map((m) => m.getAttribute("ref"));
  if (merges.length) lines.push(`Merged: ${merges.slice(0, 60).join(", ")}`);
  const tables = tablesOf(pkg, target);
  if (tables.length) lines.push(`Tables: ${tables.map((t) => `${t.name} (${t.ref})`).join(", ")}`);
  if (details) lines.push(...describeSheetLayout(book, target.name));
  if (count === 0) lines.push("(no value in this range)");
  lines.push("", "Formulas show the result the file keeps; after a change they are computed again when the file is opened in a spreadsheet.");
  return lines.join("\n");
}

/* ---- Tables (ListObjects): their header cells carry the columns' names ---- */

function tablesOf(pkg: OfficePackage, sheet: SheetInfo): { name: string; ref: string; part: string; doc: XDoc }[] {
  const out: { name: string; ref: string; part: string; doc: XDoc }[] = [];
  for (const rel of pkg.rels(sheet.part).values()) {
    if (!rel.type.endsWith("/table") || rel.external || !pkg.has(rel.target)) continue;
    const doc = pkg.xml(rel.target);
    out.push({ name: doc.documentElement.getAttribute("displayName") || doc.documentElement.getAttribute("name"), ref: doc.documentElement.getAttribute("ref"), part: rel.target, doc });
  }
  return out;
}

/* ---- Writing ----------------------------------------------------------------------- */

export type CellInput = string | number | boolean | null | { formula: string } | { text: string } | { date: string };

interface WriteContext {
  book: Book;
  styles: Styles;
  /** The cell style index that shows a date, made once when needed. */
  dateStyle: Map<number, number>;
}

export function rowElement(doc: XDoc, data: XEl, r: number): XEl {
  const rows = kids(data, S, "row");
  for (const row of rows) {
    const n = Number(row.getAttribute("r"));
    if (n === r) return row;
    if (n > r) {
      const made = make(doc, S, "row");
      made.setAttribute("r", String(r));
      data.insertBefore(made, row);
      return made;
    }
  }
  const made = make(doc, S, "row");
  made.setAttribute("r", String(r));
  data.appendChild(made);
  return made;
}

export function cellElement(doc: XDoc, row: XEl, col: number, r: number): XEl {
  // A row written to: its span hint may no longer hold.
  row.removeAttribute("spans");
  for (const c of kids(row, S, "c")) {
    const n = parseRef(c.getAttribute("r")).col;
    if (n === col) return c;
    if (n > col) {
      const made = make(doc, S, "c");
      made.setAttribute("r", refOf(col, r));
      row.insertBefore(made, c);
      return made;
    }
  }
  const made = make(doc, S, "c");
  made.setAttribute("r", refOf(col, r));
  row.appendChild(made);
  return made;
}

/** A style showing a date, from the cell's own (its font, its borders kept). */
function ensureDateStyle(ctx: WriteContext, base: number): number {
  const known = ctx.dateStyle.get(base);
  if (known !== undefined) return known;
  if (ctx.styles.formats[base] && isDateFormat(ctx.styles.formats[base])) return base;
  if (!ctx.styles.part) throw new OfficeError("The workbook has no styles: a date cannot be shown as a date here; write it as text.");
  const doc = ctx.book.pkg.xml(ctx.styles.part, true);
  const xfs = kid(doc.documentElement, S, "cellXfs");
  const list = kids(xfs, S, "xf");
  const copy = (list[base] ?? list[0]).cloneNode(true);
  copy.setAttribute("numFmtId", "14");
  copy.setAttribute("applyNumberFormat", "1");
  xfs.appendChild(copy);
  xfs.setAttribute("count", String(list.length + 1));
  const index = list.length;
  ctx.styles.formats[index] = BUILTIN_FORMATS[14];
  ctx.dateStyle.set(base, index);
  return index;
}

function writeCell(ctx: WriteContext, sheet: SheetInfo, doc: XDoc, ref: string, input: CellInput): void {
  const { col, row: r } = parseRef(ref);
  const c = cellElement(doc, rowElement(doc, sheetData(doc), r), col, r);
  const f = kid(c, S, "f");
  if (f && f.getAttribute("ref") && (f.getAttribute("t") === "shared" || f.getAttribute("t") === "array")) {
    const span = f.getAttribute("ref");
    if (span !== ref && span !== `${ref}:${ref}`) {
      throw new OfficeError(`${ref} holds the formula shared by ${span}: changing it would leave the other cells without theirs. Write each cell of ${span} instead.`);
    }
  }
  for (const n of kids(c)) c.removeChild(n);
  c.removeAttribute("t");
  // The metadata of a dynamic array or a rich value belonged to what was there.
  c.removeAttribute("cm");
  c.removeAttribute("vm");
  const v = (text: string) => {
    const node = make(doc, S, "v");
    node.appendChild(doc.createTextNode(text));
    c.appendChild(node);
  };
  const inline = (text: string) => {
    c.setAttribute("t", "inlineStr");
    const is = make(doc, S, "is");
    const t = make(doc, S, "t");
    t.setAttributeNS(NS.xml, "xml:space", "preserve");
    t.appendChild(doc.createTextNode(text));
    is.appendChild(t);
    c.appendChild(is);
  };
  if (input === null) return;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new OfficeError(`${ref}: not a number.`);
    v(String(input));
  } else if (typeof input === "boolean") {
    c.setAttribute("t", "b");
    v(input ? "1" : "0");
  } else if (typeof input === "string") {
    if (input.startsWith("=") && input.length > 1) writeFormula(c, doc, input.slice(1));
    else inline(input);
  } else if ("formula" in input) {
    writeFormula(c, doc, input.formula.replace(/^=/, ""));
  } else if ("text" in input) {
    inline(input.text);
  } else if ("date" in input) {
    v(String(isoToSerial(input.date)));
    c.setAttribute("s", String(ensureDateStyle(ctx, Number(c.getAttribute("s") || 0))));
  }
  updateTableHeader(ctx, sheet, col, r, input);
}

function writeFormula(c: XEl, doc: XDoc, formula: string): void {
  if (!formula.trim()) throw new OfficeError("An empty formula.");
  const f = make(doc, S, "f");
  f.appendChild(doc.createTextNode(formula));
  c.appendChild(f);
}

/** A table's header written: its column takes the name, or Excel repairs the file. */
function updateTableHeader(ctx: WriteContext, sheet: SheetInfo, col: number, row: number, input: CellInput): void {
  for (const table of tablesOf(ctx.book.pkg, sheet)) {
    const root = table.doc.documentElement;
    if (root.getAttribute("headerRowCount") === "0") continue;
    const area = parseRange(table.ref);
    if (row !== area.r1 || col < area.c1 || col > area.c2) continue;
    const name = typeof input === "string" ? input : input && typeof input === "object" && "text" in input ? input.text : null;
    if (name === null || name === "" || name.startsWith("=")) throw new OfficeError(`${refOf(col, row)} is the header of table ${table.name}: write a column name (text, not empty).`);
    const column = kids(kid(root, S, "tableColumns"), S, "tableColumn")[col - area.c1];
    if (column) {
      column.setAttribute("name", name);
      ctx.book.pkg.touch(table.part);
    }
  }
}

/** The used area of the sheet, grown to the cells written. */
export function growDimension(doc: XDoc): void {
  let c1 = Infinity, r1 = Infinity, c2 = 0, r2 = 0;
  for (const row of kids(sheetData(doc), S, "row")) {
    for (const c of kids(row, S, "c")) {
      const { col, row: r } = parseRef(c.getAttribute("r"));
      c1 = Math.min(c1, col); c2 = Math.max(c2, col); r1 = Math.min(r1, r); r2 = Math.max(r2, r);
    }
  }
  const dim = kid(doc.documentElement, S, "dimension");
  if (!dim || c2 === 0) return;
  dim.setAttribute("ref", c1 === c2 && r1 === r2 ? refOf(c1, r1) : `${refOf(c1, r1)}:${refOf(c2, r2)}`);
}

/** Values changed: Excel computes everything at opening, the stale calculation chain goes. */
function markForRecalculation(book: Book): void {
  const root = book.doc.documentElement;
  book.pkg.touch(book.part);
  let calc = kid(root, S, "calcPr");
  if (!calc) {
    calc = make(book.doc, S, "calcPr");
    // Its place in the schema: after the names, before what follows them.
    const after = ["definedNames", "externalReferences", "functionGroups", "sheets"].map((n) => kid(root, S, n)).find(Boolean);
    root.insertBefore(calc, after ? after.nextSibling : null);
  }
  calc.setAttribute("fullCalcOnLoad", "1");
  const chain = bookPart(book, "/calcChain");
  if (chain) {
    for (const rel of book.pkg.rels(book.part).values()) {
      if (!rel.type.endsWith("/calcChain")) continue;
      rel.el.parentNode.removeChild(rel.el);
      book.pkg.touch(relsPathOf(book.part));
    }
    const types = book.pkg.xml("[Content_Types].xml", true).documentElement;
    for (const o of kids(types, NS.ct, "Override")) if (o.getAttribute("PartName") === `/${chain}`) types.removeChild(o);
    book.pkg.remove(chain);
  }
}

export type XlsxOp =
  | { op: "set"; sheet?: string; cells: Record<string, CellInput> }
  | { op: "append_rows"; sheet?: string; rows: CellInput[][]; copy_style?: boolean }
  | { op: "add_sheet"; name: string; rows?: CellInput[][] }
  | { op: "rename_sheet"; sheet: string; name: string }
  | ({ op: "format"; sheet?: string; range: string } & CellLook)
  | { op: "column_width"; sheet?: string; columns: Record<string, number> }
  | { op: "row_height"; sheet?: string; rows: Record<string, number> }
  | { op: "merge" | "unmerge"; sheet?: string; range: string }
  | { op: "freeze"; sheet?: string; cell: string | null };

const SHEET_NAME_BAD = /[[\]:*?/\\]/;

function checkSheetName(book: Book, name: string): void {
  if (!name || name.length > 31 || SHEET_NAME_BAD.test(name) || name.startsWith("'") || name.endsWith("'")) {
    throw new OfficeError(`Not a sheet name Excel takes: "${name}" (31 characters at most, none of [ ] : * ? / \\).`);
  }
  if (book.sheets.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new OfficeError(`A sheet "${name}" exists already.`);
}

/** A sheet name as formulas write it. */
const quoteSheet = (name: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

export function editXlsx(pkg: OfficePackage, ops: XlsxOp[]): string[] {
  const book = openBook(pkg);
  const ctx: WriteContext = { book, styles: readStyles(book), dateStyle: new Map() };
  const done: string[] = [];
  let valuesChanged = false;
  for (const op of ops) {
    if (op.op === "set") {
      const sheet = sheetByName(book, op.sheet);
      const doc = pkg.xml(sheet.part, true);
      const refs = Object.keys(op.cells ?? {});
      if (refs.length === 0) throw new OfficeError("set: no cell given.");
      for (const ref of refs) writeCell(ctx, sheet, doc, ref, op.cells[ref]);
      growDimension(doc);
      valuesChanged = true;
      done.push(`"${sheet.name}": ${refs.length} cell(s) written`);
    } else if (op.op === "append_rows") {
      const sheet = sheetByName(book, op.sheet);
      const doc = pkg.xml(sheet.part, true);
      const rows = kids(sheetData(doc), S, "row").filter((row) => kids(row, S, "c").some((c) => kid(c, S, "v") || kid(c, S, "f") || kid(c, S, "is")));
      const last = rows.at(-1);
      let r = last ? Number(last.getAttribute("r")) + 1 : 1;
      const first = r;
      // The look of the last row goes on (its styles, column by column).
      const lookOf = new Map<number, string>();
      if (last && op.copy_style !== false) for (const c of kids(last, S, "c")) if (c.getAttribute("s")) lookOf.set(parseRef(c.getAttribute("r")).col, c.getAttribute("s"));
      for (const values of op.rows ?? []) {
        values.forEach((value, i) => {
          const ref = refOf(i + 1, r);
          writeCell(ctx, sheet, doc, ref, value);
          const style = lookOf.get(i + 1);
          const c = cellElement(doc, rowElement(doc, sheetData(doc), r), i + 1, r);
          if (style && !c.getAttribute("s")) c.setAttribute("s", style);
        });
        r += 1;
      }
      growDimension(doc);
      valuesChanged = true;
      done.push(`"${sheet.name}": ${op.rows.length} row(s) added from row ${first}`);
    } else if (op.op === "add_sheet") {
      checkSheetName(book, op.name);
      const part = addSheet(book, op.name);
      if (op.rows?.length) {
        const sheet = book.sheets.at(-1)!;
        const doc = pkg.xml(part, true);
        op.rows.forEach((values, i) => values.forEach((value, j) => writeCell(ctx, sheet, doc, refOf(j + 1, i + 1), value)));
        growDimension(doc);
        valuesChanged = true;
      }
      done.push(`sheet "${op.name}" added`);
    } else if (op.op === "rename_sheet") {
      const sheet = sheetByName(book, op.sheet);
      checkSheetName(book, op.name);
      renameSheet(book, sheet, op.name);
      done.push(`sheet "${op.sheet}" renamed "${op.name}"`);
    } else if (op.op === "format") {
      const { op: _o, sheet, range, ...look } = op;
      done.push(formatCells(book, sheet, range, look));
    } else if (op.op === "column_width") {
      done.push(columnWidths(book, op.sheet, op.columns));
    } else if (op.op === "row_height") {
      done.push(rowHeights(book, op.sheet, op.rows));
    } else if (op.op === "merge" || op.op === "unmerge") {
      done.push(mergeCells(book, op.sheet, op.range, op.op === "merge"));
    } else if (op.op === "freeze") {
      done.push(freezePanes(book, op.sheet, op.cell));
    } else {
      throw new OfficeError(`Unknown operation: ${(op as { op: string }).op}. Inserting or deleting rows, columns or sheets is not done by these tools.`);
    }
  }
  if (valuesChanged) markForRecalculation(book);
  return done;
}

/** A new empty worksheet: its part, its relationship, its content type, its place in the workbook. */
function addSheet(book: Book, name: string): string {
  const pkg = book.pkg;
  let n = 1;
  while (pkg.has(`xl/worksheets/sheet${n}.xml`)) n += 1;
  const part = `xl/worksheets/sheet${n}.xml`;
  pkg.add(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${S}" xmlns:r="${NS.r}"><dimension ref="A1"/><sheetData/></worksheet>`);
  // Relationship.
  const relsPart = relsPathOf(book.part);
  const rels = pkg.xml(relsPart, true).documentElement;
  const ids = new Set(kids(rels, NS.rels, "Relationship").map((r) => r.getAttribute("Id")));
  let k = ids.size + 1;
  while (ids.has(`rId${k}`)) k += 1;
  const rel = rels.ownerDocument.createElementNS(NS.rels, "Relationship");
  rel.setAttribute("Id", `rId${k}`);
  rel.setAttribute("Type", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet");
  rel.setAttribute("Target", `worksheets/sheet${n}.xml`);
  rels.appendChild(rel);
  // Content type.
  const types = pkg.xml("[Content_Types].xml", true).documentElement;
  const over = types.ownerDocument.createElementNS(NS.ct, "Override");
  over.setAttribute("PartName", `/${part}`);
  over.setAttribute("ContentType", "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml");
  types.appendChild(over);
  // The workbook's list.
  pkg.touch(book.part);
  const sheetsEl = kid(book.doc.documentElement, S, "sheets");
  const maxId = Math.max(0, ...kids(sheetsEl, S, "sheet").map((s) => Number(s.getAttribute("sheetId")) || 0));
  const el = make(book.doc, S, "sheet");
  el.setAttribute("name", name);
  el.setAttribute("sheetId", String(maxId + 1));
  const rPrefix = book.doc.documentElement.lookupPrefix(NS.r) || "r";
  el.setAttributeNS(NS.r, `${rPrefix}:id`, `rId${k}`);
  sheetsEl.appendChild(el);
  book.sheets.push({ name, part, el, hidden: false });
  return part;
}

/** Renamed, with every formula, name and chart that names it. */
function renameSheet(book: Book, sheet: SheetInfo, name: string): void {
  const pkg = book.pkg;
  const old = sheet.name;
  const escaped = old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[^A-Za-z0-9_.'!])(?:'${old.replace(/'/g, "''").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'|${escaped})!`, "g");
  const rewrite = (text: string) => text.replace(pattern, (_m, lead) => `${lead}${quoteSheet(name)}!`);
  pkg.touch(book.part);
  sheet.el.setAttribute("name", name);
  sheet.name = name;
  for (const dn of kids(kid(book.doc.documentElement, S, "definedNames"), S, "definedName")) {
    const next = rewrite(dn.textContent ?? "");
    if (next !== dn.textContent) dn.textContent = next;
  }
  for (const s of book.sheets) {
    if (!s.part || !pkg.has(s.part)) continue;
    const doc = pkg.xml(s.part);
    let touched = false;
    for (const f of Array.from(doc.getElementsByTagNameNS(S, "f") as ArrayLike<XEl>)) {
      const next = rewrite(f.textContent ?? "");
      if (next !== f.textContent) {
        f.textContent = next;
        touched = true;
      }
    }
    if (touched) pkg.touch(s.part);
  }
  // Charts and pivot caches name their sources by sheet.
  for (const part of pkg.partNames()) {
    if (/^xl\/charts\/chart\d+\.xml$/.test(part)) {
      const doc = pkg.xml(part);
      let touched = false;
      for (const f of Array.from(doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/chart", "f") as ArrayLike<XEl>)) {
        const next = rewrite(f.textContent ?? "");
        if (next !== f.textContent) {
          f.textContent = next;
          touched = true;
        }
      }
      if (touched) pkg.touch(part);
    } else if (/^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(part)) {
      const doc = pkg.xml(part);
      for (const src of Array.from(doc.getElementsByTagNameNS(S, "worksheetSource") as ArrayLike<XEl>)) {
        if (src.getAttribute("sheet") === old) {
          src.setAttribute("sheet", name);
          pkg.touch(part);
        }
      }
    }
  }
}
