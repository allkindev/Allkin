/**
 * Excel formatting for the agent's office tools (2026-10-30, lot D): the look
 * of cells (font, fill, borders, alignment, number format), column widths and
 * row heights, merged cells, frozen panes.
 *
 * A cell's look is an index into styles.xml's cellXfs, shared by every cell
 * that looks the same: a cell changed gets a combination of its own — an
 * existing identical one, or a new one —, never a change to the one it shared
 * with others. Fonts, fills, borders and number formats are found again when
 * they exist, added otherwise. Children keep the schema's order.
 */
import { NS, OfficeError, kid, kids, make, serializeXml, type XDoc, type XEl } from "./package.js";
import { bookPart, cellElement, colToNumber, growDimension, numberToCol, parseRange, parseRef, refOf, rowElement, sheetByName, sheetData, type Book } from "./xlsx.js";

const S = NS.s;

const FONT_ORDER = ["b", "i", "strike", "condense", "extend", "outline", "shadow", "u", "vertAlign", "sz", "color", "name", "family", "charset", "scheme"];
const STYLESHEET_ORDER = ["numFmts", "fonts", "fills", "borders", "cellStyleXfs", "cellXfs", "cellStyles", "dxfs", "tableStyles", "colors", "extLst"];
const WORKSHEET_ORDER = ["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst"];

/** The child `local` of `parent` (spreadsheet namespace), made if missing at its place in `order`. */
function child(doc: XDoc, parent: XEl, local: string, order: string[]): XEl {
  const existing = kid(parent, S, local);
  if (existing) return existing;
  const made = make(doc, S, local);
  const rank = order.indexOf(local);
  const after = kids(parent).find((n) => n.namespaceURI === S && order.indexOf(n.localName) > rank);
  parent.insertBefore(made, after ?? null);
  return made;
}

function argb(color: string): string {
  const c = color.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(c)) throw new OfficeError(`Not a colour: ${color} (RRGGBB, e.g. 1F4E79).`);
  return `FF${c.toUpperCase()}`;
}

export interface CellLook {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  font?: string;
  size?: number;
  color?: string;
  fill?: string;
  border?: "thin" | "medium" | "thick" | "none";
  border_color?: string;
  align?: "left" | "center" | "right";
  valign?: "top" | "center" | "bottom";
  wrap?: boolean;
  number_format?: string;
}

interface StyleSheet {
  doc: XDoc;
  root: XEl;
  /** Lists found again or added to, by their XML: index of each. */
  found: Map<string, number>;
}

function styleSheet(book: Book): StyleSheet {
  const part = bookPart(book, "/styles");
  if (!part || !book.pkg.has(part)) throw new OfficeError("The workbook has no styles part: its cells cannot be formatted here.");
  const doc = book.pkg.xml(part, true);
  return { doc, root: doc.documentElement, found: new Map() };
}

/** `el` in the list `listName` (fonts, fills, borders, cellXfs): the index of an identical one, or of `el` added. */
function intern(sheet: StyleSheet, listName: string, el: XEl): number {
  const list = child(sheet.doc, sheet.root, listName, STYLESHEET_ORDER);
  const items = kids(list).filter((n) => n.namespaceURI === S);
  const key = `${listName}|${serializeXml(el)}`;
  const known = sheet.found.get(key);
  if (known !== undefined) return known;
  const index = items.findIndex((n) => serializeXml(n) === serializeXml(el));
  if (index >= 0) {
    sheet.found.set(key, index);
    return index;
  }
  list.appendChild(el);
  list.setAttribute("count", String(items.length + 1));
  sheet.found.set(key, items.length);
  return items.length;
}

const itemAt = (sheet: StyleSheet, listName: string, index: number): XEl | null => kids(kid(sheet.root, S, listName), S)[index] ?? null;

function fontWith(sheet: StyleSheet, base: XEl | null, look: CellLook): XEl {
  const font = base ? base.cloneNode(true) : make(sheet.doc, S, "font");
  const flag = (local: string, on: boolean | undefined) => {
    if (on === undefined) return;
    for (const n of kids(font, S, local)) font.removeChild(n);
    if (on) child(sheet.doc, font, local, FONT_ORDER);
  };
  flag("b", look.bold);
  flag("i", look.italic);
  flag("strike", look.strike);
  if (look.underline !== undefined) {
    for (const n of kids(font, S, "u")) font.removeChild(n);
    if (look.underline) child(sheet.doc, font, "u", FONT_ORDER);
  }
  if (look.size !== undefined) {
    if (!(look.size >= 1 && look.size <= 409)) throw new OfficeError(`Not a font size: ${look.size} (points).`);
    child(sheet.doc, font, "sz", FONT_ORDER).setAttribute("val", String(look.size));
  }
  if (look.color) {
    const color = child(sheet.doc, font, "color", FONT_ORDER);
    for (const a of ["theme", "tint", "indexed", "auto"]) color.removeAttribute(a);
    color.setAttribute("rgb", argb(look.color));
  }
  if (look.font) {
    child(sheet.doc, font, "name", FONT_ORDER).setAttribute("val", look.font);
    // A theme's font scheme would override the name.
    for (const n of kids(font, S, "scheme")) font.removeChild(n);
  }
  return font;
}

function fillWith(sheet: StyleSheet, color: string): XEl {
  const fill = make(sheet.doc, S, "fill");
  const pattern = make(sheet.doc, S, "patternFill");
  if (color === "none") {
    pattern.setAttribute("patternType", "none");
  } else {
    pattern.setAttribute("patternType", "solid");
    const fg = make(sheet.doc, S, "fgColor");
    fg.setAttribute("rgb", argb(color));
    const bg = make(sheet.doc, S, "bgColor");
    bg.setAttribute("indexed", "64");
    pattern.appendChild(fg);
    pattern.appendChild(bg);
  }
  fill.appendChild(pattern);
  return fill;
}

function borderWith(sheet: StyleSheet, style: string, color?: string): XEl {
  const border = make(sheet.doc, S, "border");
  for (const side of ["left", "right", "top", "bottom", "diagonal"]) {
    const el = make(sheet.doc, S, side);
    if (style !== "none" && side !== "diagonal") {
      el.setAttribute("style", style);
      const c = make(sheet.doc, S, "color");
      if (color) c.setAttribute("rgb", argb(color));
      else c.setAttribute("auto", "1");
      el.appendChild(c);
    }
    border.appendChild(el);
  }
  return border;
}

/** A number format code's id: a built-in one, an existing custom one, or a new custom one (from 164). */
function numberFormatId(sheet: StyleSheet, code: string): number {
  const builtin: Record<string, number> = { General: 0, "0": 1, "0.00": 2, "#,##0": 3, "#,##0.00": 4, "0%": 9, "0.00%": 10, "0.00E+00": 11, "mm-dd-yy": 14, "@": 49 };
  if (builtin[code] !== undefined) return builtin[code];
  const list = child(sheet.doc, sheet.root, "numFmts", STYLESHEET_ORDER);
  const items = kids(list, S, "numFmt");
  const existing = items.find((f) => f.getAttribute("formatCode") === code);
  if (existing) return Number(existing.getAttribute("numFmtId"));
  const id = Math.max(163, ...items.map((f) => Number(f.getAttribute("numFmtId")) || 0)) + 1;
  const fmt = make(sheet.doc, S, "numFmt");
  fmt.setAttribute("numFmtId", String(id));
  fmt.setAttribute("formatCode", code);
  list.appendChild(fmt);
  list.setAttribute("count", String(items.length + 1));
  return id;
}

/** The cell style `base` with `look`: the index of the combination it becomes. */
function styleWith(sheet: StyleSheet, base: number, look: CellLook, cache: Map<number, number>): number {
  const known = cache.get(base);
  if (known !== undefined) return known;
  const xf = (itemAt(sheet, "cellXfs", base) ?? itemAt(sheet, "cellXfs", 0) ?? make(sheet.doc, S, "xf")).cloneNode(true);
  for (const a of ["numFmtId", "fontId", "fillId", "borderId"]) if (!xf.hasAttribute(a)) xf.setAttribute(a, "0");
  const fontLook = ["bold", "italic", "underline", "strike", "font", "size", "color"].some((k) => look[k as keyof CellLook] !== undefined);
  if (fontLook) {
    xf.setAttribute("fontId", String(intern(sheet, "fonts", fontWith(sheet, itemAt(sheet, "fonts", Number(xf.getAttribute("fontId"))), look))));
    xf.setAttribute("applyFont", "1");
  }
  if (look.fill) {
    xf.setAttribute("fillId", String(intern(sheet, "fills", fillWith(sheet, look.fill))));
    xf.setAttribute("applyFill", "1");
  }
  if (look.border) {
    xf.setAttribute("borderId", String(intern(sheet, "borders", borderWith(sheet, look.border, look.border_color))));
    xf.setAttribute("applyBorder", "1");
  }
  if (look.number_format) {
    xf.setAttribute("numFmtId", String(numberFormatId(sheet, look.number_format)));
    xf.setAttribute("applyNumberFormat", "1");
  }
  if (look.align || look.valign || look.wrap !== undefined) {
    let alignment = kid(xf, S, "alignment");
    if (!alignment) {
      alignment = make(sheet.doc, S, "alignment");
      xf.insertBefore(alignment, xf.firstChild);
    }
    if (look.align) alignment.setAttribute("horizontal", look.align);
    if (look.valign) alignment.setAttribute("vertical", look.valign);
    if (look.wrap !== undefined) {
      if (look.wrap) alignment.setAttribute("wrapText", "1");
      else alignment.removeAttribute("wrapText");
    }
    xf.setAttribute("applyAlignment", "1");
  }
  const index = intern(sheet, "cellXfs", xf);
  cache.set(base, index);
  return index;
}

/** Past this, a range is too large to format cell by cell. */
const MAX_FORMAT_CELLS = 50_000;

export function formatCells(book: Book, sheetName: string | undefined, range: string, look: CellLook): string {
  const sheet = sheetByName(book, sheetName);
  const doc = book.pkg.xml(sheet.part, true);
  const area = parseRange(range);
  const count = (area.c2 - area.c1 + 1) * (area.r2 - area.r1 + 1);
  if (count > MAX_FORMAT_CELLS) throw new OfficeError(`${range} holds ${count} cells: ${MAX_FORMAT_CELLS} at most at once.`);
  const styles = styleSheet(book);
  const cache = new Map<number, number>();
  const data = sheetData(doc);
  for (let r = area.r1; r <= area.r2; r++) {
    const row = rowElement(doc, data, r);
    for (let c = area.c1; c <= area.c2; c++) {
      const cell = cellElement(doc, row, c, r);
      cell.setAttribute("s", String(styleWith(styles, Number(cell.getAttribute("s") || 0), look, cache)));
    }
  }
  growDimension(doc);
  return `"${sheet.name}" ${range}: formatted`;
}

/* ---- Columns and rows -------------------------------------------------------- */

/** Column letters or ranges ("A", "C:E") → numbers. */
function columnsOf(spec: string): number[] {
  const [a, b] = spec.split(":");
  const from = colToNumber(a.trim());
  const to = b ? colToNumber(b.trim()) : from;
  if (!(from >= 1 && to >= from && to <= 16384)) throw new OfficeError(`Not columns: ${spec} ("A", "C:E").`);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

export function columnWidths(book: Book, sheetName: string | undefined, widths: Record<string, number>): string {
  const sheet = sheetByName(book, sheetName);
  const doc = book.pkg.xml(sheet.part, true);
  const cols = child(doc, doc.documentElement, "cols", WORKSHEET_ORDER);
  // Every column described one by one, then written back as ranges of the same look.
  const attrs = new Map<number, Record<string, string>>();
  for (const col of kids(cols, S, "col")) {
    const min = Number(col.getAttribute("min"));
    const max = Number(col.getAttribute("max"));
    const own: Record<string, string> = {};
    for (const a of Array.from(col.attributes as ArrayLike<{ name: string; value: string }>)) if (a.name !== "min" && a.name !== "max") own[a.name] = a.value;
    for (let n = min; n <= Math.min(max, 16384); n++) attrs.set(n, own);
  }
  let changed = 0;
  for (const [spec, width] of Object.entries(widths)) {
    if (!(width > 0 && width <= 255)) throw new OfficeError(`Not a column width: ${width} (characters, up to 255).`);
    for (const n of columnsOf(spec)) {
      attrs.set(n, { ...(attrs.get(n) ?? {}), width: String(width), customWidth: "1" });
      changed += 1;
    }
  }
  for (const n of kids(cols)) cols.removeChild(n);
  const sorted = [...attrs.keys()].sort((a, b) => a - b);
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i];
    const look = JSON.stringify(attrs.get(start));
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1 && JSON.stringify(attrs.get(sorted[i + 1])) === look) {
      end = sorted[i + 1];
      i += 1;
    }
    const col = make(doc, S, "col");
    col.setAttribute("min", String(start));
    col.setAttribute("max", String(end));
    for (const [k, v] of Object.entries(attrs.get(start)!)) col.setAttribute(k, v);
    cols.appendChild(col);
    i += 1;
  }
  return `"${sheet.name}": ${changed} column width(s) set`;
}

export function rowHeights(book: Book, sheetName: string | undefined, heights: Record<string, number>): string {
  const sheet = sheetByName(book, sheetName);
  const doc = book.pkg.xml(sheet.part, true);
  for (const [spec, height] of Object.entries(heights)) {
    if (!(height > 0 && height <= 409)) throw new OfficeError(`Not a row height: ${height} (points, up to 409).`);
    const [a, b] = spec.split(":").map(Number);
    if (!(a >= 1 && (b ?? a) >= a)) throw new OfficeError(`Not rows: ${spec} ("3", "3:8").`);
    for (let r = a; r <= (b ?? a); r++) {
      const row = rowElement(doc, sheetData(doc), r);
      row.setAttribute("ht", String(height));
      row.setAttribute("customHeight", "1");
    }
  }
  return `"${sheet.name}": row height(s) set`;
}

/* ---- Merged cells ----------------------------------------------------------- */

const overlap = (a: ReturnType<typeof parseRange>, b: ReturnType<typeof parseRange>) => a.c1 <= b.c2 && b.c1 <= a.c2 && a.r1 <= b.r2 && b.r1 <= a.r2;

export function mergeCells(book: Book, sheetName: string | undefined, range: string, merge: boolean): string {
  const sheet = sheetByName(book, sheetName);
  const doc = book.pkg.xml(sheet.part, true);
  const area = parseRange(range);
  const normalized = `${refOf(area.c1, area.r1)}:${refOf(area.c2, area.r2)}`;
  let list = kid(doc.documentElement, S, "mergeCells");
  const items = kids(list, S, "mergeCell");
  if (merge) {
    if (area.c1 === area.c2 && area.r1 === area.r2) throw new OfficeError("One cell is not merged.");
    const clash = items.find((m) => overlap(parseRange(m.getAttribute("ref")), area));
    if (clash) throw new OfficeError(`${range} overlaps the merged cells ${clash.getAttribute("ref")}: unmerge them first.`);
    if (!list) list = child(doc, doc.documentElement, "mergeCells", WORKSHEET_ORDER);
    const m = make(doc, S, "mergeCell");
    m.setAttribute("ref", normalized);
    list.appendChild(m);
    list.setAttribute("count", String(items.length + 1));
    return `"${sheet.name}" ${normalized}: merged (the top left cell's value is the one shown)`;
  }
  const gone = items.filter((m) => overlap(parseRange(m.getAttribute("ref")), area));
  if (gone.length === 0) throw new OfficeError(`No merged cells in ${range}.`);
  for (const m of gone) list.removeChild(m);
  if (items.length === gone.length) doc.documentElement.removeChild(list);
  else list.setAttribute("count", String(items.length - gone.length));
  return `"${sheet.name}": ${gone.length} merge(s) undone`;
}

/* ---- Frozen panes ----------------------------------------------------------- */

export function freezePanes(book: Book, sheetName: string | undefined, at: string | null): string {
  const sheet = sheetByName(book, sheetName);
  const doc = book.pkg.xml(sheet.part, true);
  const views = child(doc, doc.documentElement, "sheetViews", WORKSHEET_ORDER);
  let view = kid(views, S, "sheetView");
  if (!view) {
    view = make(doc, S, "sheetView");
    view.setAttribute("workbookViewId", "0");
    views.appendChild(view);
  }
  for (const n of kids(view, S, "pane")) view.removeChild(n);
  for (const n of kids(view, S, "selection")) view.removeChild(n);
  if (!at || at === "A1") return `"${sheet.name}": panes unfrozen`;
  const { col, row } = parseRef(at);
  const pane = make(doc, S, "pane");
  if (col > 1) pane.setAttribute("xSplit", String(col - 1));
  if (row > 1) pane.setAttribute("ySplit", String(row - 1));
  pane.setAttribute("topLeftCell", refOf(col, row));
  const active = col > 1 && row > 1 ? "bottomRight" : row > 1 ? "bottomLeft" : "topRight";
  pane.setAttribute("activePane", active);
  pane.setAttribute("state", "frozen");
  view.insertBefore(pane, view.firstChild);
  const selection = make(doc, S, "selection");
  selection.setAttribute("pane", active);
  selection.setAttribute("activeCell", refOf(col, row));
  selection.setAttribute("sqref", refOf(col, row));
  view.insertBefore(selection, pane.nextSibling);
  return `"${sheet.name}": frozen above row ${row}${col > 1 ? ` and left of column ${numberToCol(col)}` : ""}`;
}

/* ---- Reading the look ------------------------------------------------------- */

/** A cell style's look, in words, for office_read. */
export function describeStyle(book: Book, index: number): string {
  let sheet: StyleSheet;
  try {
    const part = bookPart(book, "/styles");
    if (!part) return "";
    const doc = book.pkg.xml(part);
    sheet = { doc, root: doc.documentElement, found: new Map() };
  } catch {
    return "";
  }
  const xf = itemAt(sheet, "cellXfs", index);
  if (!xf) return "";
  const parts: string[] = [];
  const font = itemAt(sheet, "fonts", Number(xf.getAttribute("fontId") || 0));
  if (font) {
    if (kid(font, S, "b")) parts.push("bold");
    if (kid(font, S, "i")) parts.push("italic");
    if (kid(font, S, "u")) parts.push("underline");
    const name = kid(font, S, "name")?.getAttribute("val");
    const sz = kid(font, S, "sz")?.getAttribute("val");
    const rgb = kid(font, S, "color")?.getAttribute("rgb");
    if (name) parts.push(`font ${name}`);
    if (sz) parts.push(`${sz}pt`);
    if (rgb) parts.push(`color ${rgb.slice(-6)}`);
  }
  const fill = itemAt(sheet, "fills", Number(xf.getAttribute("fillId") || 0));
  const fg = fill ? kid(kid(fill, S, "patternFill"), S, "fgColor")?.getAttribute("rgb") : null;
  if (fg) parts.push(`fill ${fg.slice(-6)}`);
  const border = itemAt(sheet, "borders", Number(xf.getAttribute("borderId") || 0));
  const edge = border ? ["left", "right", "top", "bottom"].map((s) => kid(border, S, s)?.getAttribute("style")).find(Boolean) : null;
  if (edge) parts.push(`border ${edge}`);
  const alignment = kid(xf, S, "alignment");
  if (alignment?.getAttribute("horizontal")) parts.push(`align ${alignment.getAttribute("horizontal")}`);
  if (alignment?.getAttribute("wrapText") === "1") parts.push("wrap");
  return parts.join(", ");
}

/** The sheet's columns, rows, merges and panes, for office_read. */
export function describeSheetLayout(book: Book, sheetName: string | undefined): string[] {
  const sheet = sheetByName(book, sheetName);
  const doc = book.pkg.xml(sheet.part);
  const lines: string[] = [];
  const widths = kids(kid(doc.documentElement, S, "cols"), S, "col")
    .filter((c) => c.getAttribute("width"))
    .map((c) => `${numberToCol(Number(c.getAttribute("min")))}${c.getAttribute("max") !== c.getAttribute("min") ? `:${numberToCol(Number(c.getAttribute("max")))}` : ""} ${c.getAttribute("width")}`);
  if (widths.length) lines.push(`Column widths: ${widths.slice(0, 40).join(", ")}`);
  const pane = kid(kid(kid(doc.documentElement, S, "sheetViews"), S, "sheetView"), S, "pane");
  if (pane?.getAttribute("state") === "frozen") lines.push(`Frozen at ${pane.getAttribute("topLeftCell")}`);
  return lines;
}
