/**
 * Word formatting for the agent's office tools (2026-10-30, lot D): the look
 * of text and paragraphs, styles, the page, lists, page breaks, tables.
 *
 * Same rule as the text changes: only what is asked moves. Properties are
 * written where Word expects them — the children of rPr, pPr, sectPr, tcPr
 * keep the order of the schema, or Word calls the file damaged — and a font
 * or a colour set by hand drops the theme's that would override it.
 */
import { NS, OfficeError, attrNs, descendants, kid, kids, make, setAttrNs, type XDoc, type XEl } from "./package.js";
import { blockById, blocks, cellById, cellsOf, isP, isTbl, rowsOf, type DocxContext } from "./docx.js";

const W = NS.w;

/* ---- The schema's order ------------------------------------------------------ */

const RPR_ORDER = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"];
const PPR_ORDER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc", "textDirection", "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange"];
const SECT_ORDER = ["headerReference", "footerReference", "footnotePr", "endnotePr", "type", "pgSz", "pgMar", "paperSrc", "pgBorders", "lnNumType", "pgNumType", "cols", "formProt", "vAlign", "noEndnote", "titlePg", "textDirection", "bidi", "rtlGutter", "docGrid", "printerSettings", "sectPrChange"];
const TCPR_ORDER = ["cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap", "tcMar", "textDirection", "tcFitText", "vAlign", "hideMark"];
const TRPR_ORDER = ["cnfStyle", "divId", "gridBefore", "gridAfter", "wBefore", "wAfter", "cantSplit", "trHeight", "tblHeader", "tblCellSpacing", "jc", "hidden"];
const TBLPR_ORDER = ["tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize", "tblStyleColBandSize", "tblW", "jc", "tblCellSpacing", "tblInd", "tblBorders", "shd", "tblLayout", "tblCellMar", "tblLook"];

/** The child `local` of `parent`, made if missing, at its place in `order`. */
function child(doc: XDoc, parent: XEl, local: string, order: string[]): XEl {
  const existing = kid(parent, W, local);
  if (existing) return existing;
  const made = make(doc, W, local);
  const rank = order.indexOf(local);
  const after = kids(parent).find((n) => n.namespaceURI === W && order.indexOf(n.localName) > rank);
  parent.insertBefore(made, after ?? null);
  return made;
}
function drop(parent: XEl, local: string): void {
  for (const n of kids(parent, W, local)) parent.removeChild(n);
}
/** The properties element of `el` (pPr of a p, rPr of a r…), first child, made if missing. */
function props(doc: XDoc, el: XEl, local: string): XEl {
  const existing = kid(el, W, local);
  if (existing) return existing;
  const made = make(doc, W, local);
  // A row's exceptions to its table come before its properties.
  const before = local === "trPr" ? kid(el, W, "tblPrEx")?.nextSibling ?? el.firstChild : el.firstChild;
  el.insertBefore(made, before);
  return made;
}

/* ---- Units -------------------------------------------------------------------- */

const twipsOfCm = (cm: number) => String(Math.round(cm * 566.929));
const twipsOfPt = (pt: number) => String(Math.round(pt * 20));
const cmOfTwips = (tw: string | null) => (tw ? Math.round((Number(tw) / 566.929) * 100) / 100 : null);
function hex(color: string): string {
  const c = color.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(c)) throw new OfficeError(`Not a colour: ${color} (RRGGBB, e.g. 1F4E79).`);
  return c.toUpperCase();
}
const HIGHLIGHTS = ["yellow", "green", "cyan", "magenta", "blue", "red", "darkBlue", "darkCyan", "darkGreen", "darkMagenta", "darkRed", "darkYellow", "darkGray", "lightGray", "black", "white", "none"];

/* ---- Text: the runs ------------------------------------------------------------- */

export interface TextLook {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  font?: string;
  size?: number;
  color?: string;
  highlight?: string;
}

/** The look written into a run's properties (rPr), each property at its place. */
function applyLook(doc: XDoc, rPr: XEl, look: TextLook): void {
  const flag = (local: string, cs: string | null, on: boolean | undefined) => {
    if (on === undefined) return;
    for (const name of [local, cs].filter(Boolean) as string[]) {
      const el = child(doc, rPr, name, RPR_ORDER);
      if (on) el.removeAttributeNS(W, "val");
      else setAttrNs(el, W, "val", "0");
    }
  };
  flag("b", "bCs", look.bold);
  flag("i", "iCs", look.italic);
  flag("strike", null, look.strike);
  if (look.underline !== undefined) setAttrNs(child(doc, rPr, "u", RPR_ORDER), W, "val", look.underline ? "single" : "none");
  if (look.font) {
    const fonts = child(doc, rPr, "rFonts", RPR_ORDER);
    // A theme font wins over a named one: it goes.
    for (const a of ["asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"]) fonts.removeAttributeNS(W, a);
    for (const a of ["ascii", "hAnsi", "cs", "eastAsia"]) setAttrNs(fonts, W, a, look.font);
  }
  if (look.size !== undefined) {
    if (!(look.size >= 1 && look.size <= 1638)) throw new OfficeError(`Not a font size: ${look.size} (points).`);
    const half = String(Math.round(look.size * 2));
    setAttrNs(child(doc, rPr, "sz", RPR_ORDER), W, "val", half);
    setAttrNs(child(doc, rPr, "szCs", RPR_ORDER), W, "val", half);
  }
  if (look.color) {
    const color = child(doc, rPr, "color", RPR_ORDER);
    for (const a of ["themeColor", "themeTint", "themeShade"]) color.removeAttributeNS(W, a);
    setAttrNs(color, W, "val", hex(look.color));
  }
  if (look.highlight) {
    if (!HIGHLIGHTS.includes(look.highlight)) throw new OfficeError(`Not a highlight: ${look.highlight}. One of ${HIGHLIGHTS.join(", ")}.`);
    if (look.highlight === "none") drop(rPr, "highlight");
    else setAttrNs(child(doc, rPr, "highlight", RPR_ORDER), W, "val", look.highlight);
  }
}

const inDeletion = (r: XEl, root: XEl) => {
  for (let a = r.parentNode; a && a !== root; a = a.parentNode) if (a.localName === "del" || a.localName === "moveFrom") return true;
  return false;
};
const visibleRuns = (p: XEl): XEl[] => descendants(p, W, "r").filter((r) => !inDeletion(r, p));

/** One run per piece of content (text, tab, break), each with the run's properties. */
function splitRunPieces(doc: XDoc, r: XEl): XEl[] {
  const content = kids(r).filter((n) => !(n.namespaceURI === W && n.localName === "rPr"));
  if (content.length <= 1) return [r];
  const rPr = kid(r, W, "rPr");
  const pieces = content.map((n) => {
    const piece = make(doc, W, "r");
    if (rPr) piece.appendChild(rPr.cloneNode(true));
    piece.appendChild(n.cloneNode(true));
    return piece;
  });
  for (const piece of pieces) r.parentNode.insertBefore(piece, r);
  r.parentNode.removeChild(r);
  return pieces;
}

/** A run of one w:t cut at `at` characters: the run itself keeps the head, the tail follows it. */
function cutRun(doc: XDoc, r: XEl, at: number): XEl {
  const t = kid(r, W, "t");
  const text = t.textContent ?? "";
  const tail = r.cloneNode(true);
  t.textContent = text.slice(0, at);
  t.setAttributeNS(NS.xml, "xml:space", "preserve");
  const tt = kid(tail, W, "t");
  tt.textContent = text.slice(at);
  tt.setAttributeNS(NS.xml, "xml:space", "preserve");
  r.parentNode.insertBefore(tail, r.nextSibling);
  return tail;
}

/** The runs holding exactly `find` in a paragraph (cut at its edges), each match once. */
function runsOfMatches(doc: XDoc, p: XEl, find: string, matchCase: boolean): XEl[] {
  for (const r of visibleRuns(p)) splitRunPieces(doc, r);
  const out: XEl[] = [];
  const needle = matchCase ? find : find.toLowerCase();
  for (;;) {
    const runs = visibleRuns(p).map((r) => ({ r, text: kid(r, W, "t") ? kid(r, W, "t").textContent ?? "" : "\u0000" }));
    const joined = runs.map((x) => x.text).join("");
    const hay = matchCase ? joined : joined.toLowerCase();
    // The next match after what was formatted already.
    let start = -1;
    let offset = 0;
    const done = new Set(out);
    let searchFrom = 0;
    for (const x of runs) {
      if (done.has(x.r)) searchFrom = offset + x.text.length;
      offset += x.text.length;
    }
    start = hay.indexOf(needle, searchFrom);
    if (start < 0 || joined.slice(start, start + find.length).includes("\u0000")) return out;
    const end = start + find.length;
    offset = 0;
    for (const x of runs) {
      const from = offset;
      const to = offset + x.text.length;
      offset = to;
      if (to <= start || from >= end) continue;
      let r = x.r;
      if (from < start) r = cutRun(doc, r, start - from);
      const len = Math.min(end, to) - Math.max(start, from);
      const text = kid(r, W, "t").textContent ?? "";
      if (len < text.length) cutRun(doc, r, len);
      out.push(r);
    }
  }
}

/** The paragraphs an id names: a paragraph, a cell's, a table's, every one ("all"). */
function paragraphsOf(ctx: DocxContext, id: string): XEl[] {
  if (id === "all") return descendants(ctx.body, W, "p");
  if (/\.r\d+\.c\d+$/.test(id)) return kids(cellById(ctx, id), W, "p");
  const range = /^b(\d+):b(\d+)$/.exec(id);
  if (range) {
    const all = blocks(ctx).slice(Number(range[1]) - 1, Number(range[2]));
    if (all.length === 0) throw new OfficeError(`No block in ${id}.`);
    return all.flatMap((el) => (isP(el) ? [el] : descendants(el, W, "p")));
  }
  const el = blockById(ctx, id);
  return isP(el) ? [el] : descendants(el, W, "p");
}

export function formatText(ctx: DocxContext, id: string, look: TextLook, find?: string, matchCase = false): string {
  let runs = 0;
  for (const p of paragraphsOf(ctx, id)) {
    const targets = find ? runsOfMatches(ctx.doc, p, find, matchCase) : visibleRuns(p);
    for (const r of targets) applyLook(ctx.doc, props(ctx.doc, r, "rPr"), look);
    runs += targets.length;
    // A whole paragraph: its mark too, so a line typed at its end looks the same.
    if (!find) applyLook(ctx.doc, child(ctx.doc, props(ctx.doc, p, "pPr"), "rPr", PPR_ORDER), look);
  }
  if (find && runs === 0) throw new OfficeError(`"${find}" is not in ${id}.`);
  return `${id}: text formatted${find ? ` ("${find}")` : ""}`;
}

/* ---- Paragraphs ------------------------------------------------------------------ */

export interface ParagraphLook {
  align?: "left" | "center" | "right" | "justify";
  space_before?: number;
  space_after?: number;
  line_spacing?: number;
  indent_left?: number;
  indent_right?: number;
  indent_first_line?: number;
  keep_with_next?: boolean;
  page_break_before?: boolean;
}

function applyParagraphLook(doc: XDoc, pPr: XEl, look: ParagraphLook): void {
  if (look.align) setAttrNs(child(doc, pPr, "jc", PPR_ORDER), W, "val", look.align === "justify" ? "both" : look.align);
  if (look.space_before !== undefined || look.space_after !== undefined || look.line_spacing !== undefined) {
    const spacing = child(doc, pPr, "spacing", PPR_ORDER);
    if (look.space_before !== undefined) {
      spacing.removeAttributeNS(W, "beforeAutospacing");
      setAttrNs(spacing, W, "before", twipsOfPt(look.space_before));
    }
    if (look.space_after !== undefined) {
      spacing.removeAttributeNS(W, "afterAutospacing");
      setAttrNs(spacing, W, "after", twipsOfPt(look.space_after));
    }
    if (look.line_spacing !== undefined) {
      if (!(look.line_spacing > 0 && look.line_spacing <= 10)) throw new OfficeError(`Not a line spacing: ${look.line_spacing} (a multiple: 1, 1.15, 1.5, 2).`);
      setAttrNs(spacing, W, "line", String(Math.round(look.line_spacing * 240)));
      setAttrNs(spacing, W, "lineRule", "auto");
    }
  }
  if (look.indent_left !== undefined || look.indent_right !== undefined || look.indent_first_line !== undefined) {
    const ind = child(doc, pPr, "ind", PPR_ORDER);
    if (look.indent_left !== undefined) {
      ind.removeAttributeNS(W, "start");
      setAttrNs(ind, W, "left", twipsOfCm(look.indent_left));
    }
    if (look.indent_right !== undefined) {
      ind.removeAttributeNS(W, "end");
      setAttrNs(ind, W, "right", twipsOfCm(look.indent_right));
    }
    if (look.indent_first_line !== undefined) {
      ind.removeAttributeNS(W, "hanging");
      ind.removeAttributeNS(W, "firstLine");
      if (look.indent_first_line < 0) setAttrNs(ind, W, "hanging", twipsOfCm(-look.indent_first_line));
      else setAttrNs(ind, W, "firstLine", twipsOfCm(look.indent_first_line));
    }
  }
  const toggle = (local: string, on: boolean | undefined) => {
    if (on === undefined) return;
    if (on) child(doc, pPr, local, PPR_ORDER).removeAttributeNS(W, "val");
    else setAttrNs(child(doc, pPr, local, PPR_ORDER), W, "val", "0");
  };
  toggle("keepNext", look.keep_with_next);
  toggle("pageBreakBefore", look.page_break_before);
}

export function formatParagraph(ctx: DocxContext, id: string, look: ParagraphLook): string {
  const paragraphs = paragraphsOf(ctx, id);
  for (const p of paragraphs) applyParagraphLook(ctx.doc, props(ctx.doc, p, "pPr"), look);
  return `${id}: ${paragraphs.length} paragraph(s) formatted`;
}

export function setStyle(ctx: DocxContext, id: string, style: string): string {
  if (!ctx.styles.has(style)) {
    const known = [...ctx.styles.keys()].slice(0, 50).join(", ");
    throw new OfficeError(`No style "${style}" in this document. Its styles: ${known}.`);
  }
  const paragraphs = paragraphsOf(ctx, id);
  for (const p of paragraphs) setAttrNs(child(ctx.doc, props(ctx.doc, p, "pPr"), "pStyle", PPR_ORDER), W, "val", style);
  return `${id}: style ${style}`;
}

/* ---- Styles ------------------------------------------------------------------------ */

function stylesPart(ctx: DocxContext): string {
  for (const rel of ctx.pkg.rels(ctx.part).values()) if (rel.type.endsWith("/styles") && ctx.pkg.has(rel.target)) return rel.target;
  throw new OfficeError("The document has no styles part: format its paragraphs directly.");
}

/** A style changed itself — every paragraph that wears it follows; "default" is the document's own defaults. */
export function editStyle(ctx: DocxContext, style: string, look: TextLook & ParagraphLook): string {
  const part = stylesPart(ctx);
  const doc = ctx.pkg.xml(part, true);
  const root = doc.documentElement;
  let rPr: XEl;
  let pPr: XEl;
  if (style === "default") {
    const defaults = kid(root, W, "docDefaults") ?? root.insertBefore(make(doc, W, "docDefaults"), root.firstChild);
    const rDef = kid(defaults, W, "rPrDefault") ?? defaults.insertBefore(make(doc, W, "rPrDefault"), defaults.firstChild);
    const pDef = kid(defaults, W, "pPrDefault") ?? defaults.appendChild(make(doc, W, "pPrDefault"));
    rPr = kid(rDef, W, "rPr") ?? rDef.appendChild(make(doc, W, "rPr"));
    pPr = kid(pDef, W, "pPr") ?? pDef.appendChild(make(doc, W, "pPr"));
  } else {
    const el = kids(root, W, "style").find((s) => attrNs(s, W, "styleId") === style);
    if (!el) throw new OfficeError(`No style "${style}" in this document. Its styles: ${[...ctx.styles.keys()].slice(0, 50).join(", ")}.`);
    const STYLE_ORDER = ["name", "aliases", "basedOn", "next", "link", "autoRedefine", "hidden", "uiPriority", "semiHidden", "unhideWhenUsed", "qFormat", "locked", "personal", "personalCompose", "personalReply", "rsid", "pPr", "rPr", "tblPr", "trPr", "tcPr", "tblStylePr"];
    pPr = child(doc, el, "pPr", STYLE_ORDER);
    rPr = child(doc, el, "rPr", STYLE_ORDER);
  }
  applyLook(doc, rPr, look);
  applyParagraphLook(doc, pPr, look);
  return `style ${style} changed`;
}

/* ---- The page ------------------------------------------------------------------------ */

const PAPER: Record<string, [number, number]> = { A4: [11906, 16838], A3: [16838, 23811], A5: [8391, 11906], Letter: [12240, 15840], Legal: [12240, 20160] };

function sections(ctx: DocxContext): XEl[] {
  const inParagraphs = descendants(ctx.body, W, "pPr").flatMap((pPr) => kids(pPr, W, "sectPr"));
  const last = kid(ctx.body, W, "sectPr") ?? ctx.body.appendChild(make(ctx.doc, W, "sectPr"));
  return [...inParagraphs, last];
}

export interface PageSetup {
  section?: number;
  margin_top?: number;
  margin_bottom?: number;
  margin_left?: number;
  margin_right?: number;
  orientation?: "portrait" | "landscape";
  size?: string;
}

export function pageSetup(ctx: DocxContext, setup: PageSetup): string {
  const all = sections(ctx);
  const chosen = setup.section ? [all[setup.section - 1]] : all;
  if (!chosen[0]) throw new OfficeError(`No section ${setup.section}: the document has ${all.length}.`);
  for (const sect of chosen) {
    const pgSz = child(ctx.doc, sect, "pgSz", SECT_ORDER);
    if (setup.size) {
      const size = PAPER[setup.size];
      if (!size) throw new OfficeError(`Not a paper size: ${setup.size}. One of ${Object.keys(PAPER).join(", ")}.`);
      setAttrNs(pgSz, W, "w", String(size[0]));
      setAttrNs(pgSz, W, "h", String(size[1]));
      pgSz.removeAttributeNS(W, "code");
    }
    if (setup.orientation || setup.size) {
      const w = Number(attrNs(pgSz, W, "w") || 11906);
      const h = Number(attrNs(pgSz, W, "h") || 16838);
      const landscape = setup.orientation ? setup.orientation === "landscape" : attrNs(pgSz, W, "orient") === "landscape";
      setAttrNs(pgSz, W, "w", String(landscape ? Math.max(w, h) : Math.min(w, h)));
      setAttrNs(pgSz, W, "h", String(landscape ? Math.min(w, h) : Math.max(w, h)));
      if (landscape) setAttrNs(pgSz, W, "orient", "landscape");
      else pgSz.removeAttributeNS(W, "orient");
    }
    const margins: [keyof PageSetup, string][] = [["margin_top", "top"], ["margin_bottom", "bottom"], ["margin_left", "left"], ["margin_right", "right"]];
    if (margins.some(([k]) => setup[k] !== undefined)) {
      const pgMar = child(ctx.doc, sect, "pgMar", SECT_ORDER);
      for (const [key, attr] of margins) {
        const cm = setup[key] as number | undefined;
        if (cm === undefined) continue;
        if (!(cm >= 0 && cm <= 20)) throw new OfficeError(`Not a margin: ${cm} cm.`);
        setAttrNs(pgMar, W, attr, twipsOfCm(cm));
      }
      // Word wants the whole set.
      for (const a of ["top", "right", "bottom", "left", "header", "footer", "gutter"]) if (!pgMar.hasAttributeNS(W, a)) setAttrNs(pgMar, W, a, a === "gutter" ? "0" : a === "header" || a === "footer" ? "708" : "1417");
    }
  }
  return `page set up (${chosen.length} section(s))`;
}

/** The sections' pages, for office_read. */
export function describeSections(ctx: DocxContext): string[] {
  return sections(ctx).map((sect, i) => {
    const pgSz = kid(sect, W, "pgSz");
    const pgMar = kid(sect, W, "pgMar");
    const w = cmOfTwips(pgSz ? attrNs(pgSz, W, "w") : null);
    const h = cmOfTwips(pgSz ? attrNs(pgSz, W, "h") : null);
    const m = (a: string) => cmOfTwips(pgMar ? attrNs(pgMar, W, a) : null);
    return `section ${i + 1}: page ${w ?? "?"}×${h ?? "?"} cm${pgSz && attrNs(pgSz, W, "orient") === "landscape" ? " landscape" : ""}, margins top ${m("top")} right ${m("right")} bottom ${m("bottom")} left ${m("left")} cm`;
  });
}

/* ---- Lists ------------------------------------------------------------------------------ */

const NUMBERING_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";

/** The numbering part, made with its relationship and content type when the document has none. */
function numberingDoc(ctx: DocxContext): XDoc {
  for (const rel of ctx.pkg.rels(ctx.part).values()) if (rel.type === NUMBERING_TYPE && ctx.pkg.has(rel.target)) return ctx.pkg.xml(rel.target, true);
  const part = ctx.part.replace(/[^/]+$/, "numbering.xml");
  ctx.pkg.add(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="${W}"/>`);
  const relsPath = ctx.part.replace(/([^/]+)$/, "_rels/$1.rels");
  const rels = ctx.pkg.xml(relsPath, true).documentElement;
  const ids = new Set(kids(rels, NS.rels, "Relationship").map((r) => r.getAttribute("Id")));
  let k = ids.size + 1;
  while (ids.has(`rId${k}`)) k += 1;
  const rel = rels.ownerDocument.createElementNS(NS.rels, "Relationship");
  rel.setAttribute("Id", `rId${k}`);
  rel.setAttribute("Type", NUMBERING_TYPE);
  rel.setAttribute("Target", "numbering.xml");
  rels.appendChild(rel);
  const types = ctx.pkg.xml("[Content_Types].xml", true).documentElement;
  const over = types.ownerDocument.createElementNS(NS.ct, "Override");
  over.setAttribute("PartName", `/${part}`);
  over.setAttribute("ContentType", "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml");
  types.appendChild(over);
  return ctx.pkg.xml(part, true);
}

/** A new list definition (bullets or numbers, nine levels) and its number. */
function newList(ctx: DocxContext, kind: "bullet" | "number"): string {
  const doc = numberingDoc(ctx);
  const root = doc.documentElement;
  const abstractId = 1 + Math.max(-1, ...kids(root, W, "abstractNum").map((a) => Number(attrNs(a, W, "abstractNumId")) || 0));
  const numId = 1 + Math.max(0, ...kids(root, W, "num").map((n) => Number(attrNs(n, W, "numId")) || 0));
  const abstract = make(doc, W, "abstractNum");
  setAttrNs(abstract, W, "abstractNumId", String(abstractId));
  const multi = make(doc, W, "multiLevelType");
  setAttrNs(multi, W, "val", "hybridMultilevel");
  abstract.appendChild(multi);
  const bullets = ["•", "◦", "▪"];
  for (let lvl = 0; lvl < 9; lvl++) {
    const l = make(doc, W, "lvl");
    setAttrNs(l, W, "ilvl", String(lvl));
    const add = (local: string, val: string) => {
      const e = make(doc, W, local);
      setAttrNs(e, W, "val", val);
      l.appendChild(e);
    };
    add("start", "1");
    add("numFmt", kind === "bullet" ? "bullet" : ["decimal", "lowerLetter", "lowerRoman"][lvl % 3]);
    add("lvlText", kind === "bullet" ? bullets[lvl % 3] : `%${lvl + 1}.`);
    add("lvlJc", "left");
    const pPr = make(doc, W, "pPr");
    const ind = make(doc, W, "ind");
    setAttrNs(ind, W, "left", String(720 * (lvl + 1)));
    setAttrNs(ind, W, "hanging", "360");
    pPr.appendChild(ind);
    l.appendChild(pPr);
    abstract.appendChild(l);
  }
  // Abstract definitions come before the numbers.
  root.insertBefore(abstract, kid(root, W, "num"));
  const num = make(doc, W, "num");
  setAttrNs(num, W, "numId", String(numId));
  const ref = make(doc, W, "abstractNumId");
  setAttrNs(ref, W, "val", String(abstractId));
  num.appendChild(ref);
  root.appendChild(num);
  return String(numId);
}

export function makeList(ctx: DocxContext, id: string, kind: "bullet" | "number" | "none", level = 0): string {
  const paragraphs = paragraphsOf(ctx, id);
  if (kind === "none") {
    for (const p of paragraphs) {
      const pPr = kid(p, W, "pPr");
      if (pPr) drop(pPr, "numPr");
    }
    return `${id}: list removed`;
  }
  const numId = newList(ctx, kind);
  for (const p of paragraphs) {
    const numPr = child(ctx.doc, props(ctx.doc, p, "pPr"), "numPr", PPR_ORDER);
    for (const n of kids(numPr)) numPr.removeChild(n);
    const ilvl = make(ctx.doc, W, "ilvl");
    setAttrNs(ilvl, W, "val", String(Math.max(0, Math.min(8, level))));
    const nid = make(ctx.doc, W, "numId");
    setAttrNs(nid, W, "val", numId);
    numPr.appendChild(ilvl);
    numPr.appendChild(nid);
  }
  return `${id}: ${paragraphs.length} paragraph(s) as a ${kind === "bullet" ? "bulleted" : "numbered"} list`;
}

/* ---- Page breaks ---------------------------------------------------------------------- */

export function insertPageBreak(ctx: DocxContext, id: string): string {
  const after = blockById(ctx, id);
  const p = make(ctx.doc, W, "p");
  const r = make(ctx.doc, W, "r");
  const br = make(ctx.doc, W, "br");
  setAttrNs(br, W, "type", "page");
  r.appendChild(br);
  p.appendChild(r);
  ctx.body.insertBefore(p, after.nextSibling);
  return `page break after ${id}`;
}

/* ---- Tables ----------------------------------------------------------------------------- */

export interface TableLook {
  cells?: string;
  shading?: string;
  borders?: "single" | "none";
  border_color?: string;
  column_widths?: number[];
  header_repeat?: boolean;
}

/** The cells a selector names in a table: "all", "r1" a row, "c2" a column, "r2c3" one cell. */
function selectCells(tbl: XEl, selector = "all"): XEl[] {
  const rows = rowsOf(tbl);
  const m = /^(?:r(\d+))?(?:c(\d+))?$/.exec(selector);
  if (selector !== "all" && (!m || (!m[1] && !m[2]))) throw new OfficeError(`Not a selection of cells: ${selector} ("all", "r1", "c2", "r2c3").`);
  const out: XEl[] = [];
  rows.forEach((tr, i) => {
    if (m?.[1] && Number(m[1]) !== i + 1) return;
    cellsOf(tr).forEach((tc, j) => {
      if (m?.[2] && Number(m[2]) !== j + 1) return;
      out.push(tc);
    });
  });
  if (out.length === 0) throw new OfficeError(`No cell for ${selector}.`);
  return out;
}

export function formatTable(ctx: DocxContext, id: string, look: TableLook): string {
  const tbl = blockById(ctx, id);
  if (!isTbl(tbl)) throw new OfficeError(`${id} is not a table.`);
  const doc = ctx.doc;
  const cells = selectCells(tbl, look.cells);
  for (const tc of cells) {
    const tcPr = props(doc, tc, "tcPr");
    if (look.shading) {
      const shd = child(doc, tcPr, "shd", TCPR_ORDER);
      for (const a of ["themeFill", "themeFillTint", "themeFillShade"]) shd.removeAttributeNS(W, a);
      setAttrNs(shd, W, "val", "clear");
      setAttrNs(shd, W, "color", "auto");
      setAttrNs(shd, W, "fill", look.shading === "none" ? "auto" : hex(look.shading));
    }
    if (look.borders) {
      const borders = child(doc, tcPr, "tcBorders", TCPR_ORDER);
      for (const n of kids(borders)) borders.removeChild(n);
      for (const side of ["top", "left", "bottom", "right"]) {
        const b = make(doc, W, side);
        setAttrNs(b, W, "val", look.borders === "none" ? "nil" : "single");
        if (look.borders !== "none") {
          setAttrNs(b, W, "sz", "4");
          setAttrNs(b, W, "space", "0");
          setAttrNs(b, W, "color", look.border_color ? hex(look.border_color) : "auto");
        }
        borders.appendChild(b);
      }
    }
  }
  if (look.column_widths?.length) {
    const grid = kid(tbl, W, "tblGrid");
    const widths = look.column_widths.map(twipsOfCm);
    kids(grid, W, "gridCol").forEach((col: XEl, i: number) => widths[i] && setAttrNs(col, W, "w", widths[i]));
    for (const tr of rowsOf(tbl)) {
      cellsOf(tr).forEach((tc: XEl, i: number) => {
        if (!widths[i]) return;
        const tcW = child(doc, props(doc, tc, "tcPr"), "tcW", TCPR_ORDER);
        setAttrNs(tcW, W, "w", widths[i]);
        setAttrNs(tcW, W, "type", "dxa");
      });
    }
    const tblPr = props(doc, tbl, "tblPr");
    const layout = child(doc, tblPr, "tblLayout", TBLPR_ORDER);
    setAttrNs(layout, W, "type", "fixed");
  }
  if (look.header_repeat !== undefined) {
    const first = rowsOf(tbl)[0];
    const trPr = props(doc, first, "trPr");
    if (look.header_repeat) child(doc, trPr, "tblHeader", TRPR_ORDER);
    else drop(trPr, "tblHeader");
  }
  return `${id}: table formatted (${cells.length} cell(s))`;
}

/* ---- Reading the look -------------------------------------------------------------------- */

/** A paragraph's direct look, in words: what is set on it, not what its style gives. */
export function describeParagraph(p: XEl): string {
  const parts: string[] = [];
  const pPr = kid(p, W, "pPr");
  const jc = pPr ? kid(pPr, W, "jc") : null;
  if (jc) parts.push(`align ${attrNs(jc, W, "val") === "both" ? "justify" : attrNs(jc, W, "val")}`);
  const spacing = pPr ? kid(pPr, W, "spacing") : null;
  if (spacing) {
    const b = attrNs(spacing, W, "before");
    const a = attrNs(spacing, W, "after");
    const l = attrNs(spacing, W, "line");
    if (b) parts.push(`before ${Number(b) / 20}pt`);
    if (a) parts.push(`after ${Number(a) / 20}pt`);
    if (l && (attrNs(spacing, W, "lineRule") ?? "auto") === "auto") parts.push(`line ${Math.round((Number(l) / 240) * 100) / 100}`);
  }
  const r = visibleRuns(p)[0];
  const rPr = r ? kid(r, W, "rPr") : null;
  if (rPr) {
    const fonts = kid(rPr, W, "rFonts");
    const sz = kid(rPr, W, "sz");
    const color = kid(rPr, W, "color");
    if (fonts && attrNs(fonts, W, "ascii")) parts.push(`font ${attrNs(fonts, W, "ascii")}`);
    if (sz) parts.push(`${Number(attrNs(sz, W, "val")) / 2}pt`);
    if (color && attrNs(color, W, "val") && attrNs(color, W, "val") !== "auto") parts.push(`color ${attrNs(color, W, "val")}`);
    const on = (local: string) => {
      const e = kid(rPr, W, local);
      return e && attrNs(e, W, "val") !== "0" && attrNs(e, W, "val") !== "false";
    };
    if (on("b")) parts.push("bold");
    if (on("i")) parts.push("italic");
    const u = kid(rPr, W, "u");
    if (u && attrNs(u, W, "val") && attrNs(u, W, "val") !== "none") parts.push("underline");
    const hl = kid(rPr, W, "highlight");
    if (hl) parts.push(`highlight ${attrNs(hl, W, "val")}`);
  }
  return parts.length ? ` {${parts.join(", ")}}` : "";
}

/** The main styles' look (font, size, colour, bold), for office_read. */
export function describeStyles(ctx: DocxContext): string[] {
  let part: string;
  try {
    part = stylesPart(ctx);
  } catch {
    return [];
  }
  const root = ctx.pkg.xml(part).documentElement;
  const lines: string[] = [];
  const look = (rPr: XEl | null, pPr: XEl | null) => {
    const fake = make(ctx.doc, W, "p");
    if (pPr) fake.appendChild(pPr.cloneNode(true));
    if (rPr) {
      const r = make(ctx.doc, W, "r");
      r.appendChild(rPr.cloneNode(true));
      fake.appendChild(r);
    }
    return describeParagraph(fake);
  };
  const defaults = kid(root, W, "docDefaults");
  if (defaults) lines.push(`default${look(kid(kid(defaults, W, "rPrDefault"), W, "rPr"), kid(kid(defaults, W, "pPrDefault"), W, "pPr")) || " (none)"}`);
  const used = new Set(descendants(ctx.body, W, "pStyle").map((s) => attrNs(s, W, "val")));
  for (const style of kids(root, W, "style")) {
    const id = attrNs(style, W, "styleId");
    if (style.getAttributeNS(W, "type") !== "paragraph" && attrNs(style, W, "type") !== "paragraph") continue;
    if (!used.has(id) && !/^(Normal|Title|Heading\d)$/.test(id ?? "")) continue;
    lines.push(`${id}${look(kid(style, W, "rPr"), kid(style, W, "pPr"))}`);
  }
  return lines;
}
