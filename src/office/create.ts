/**
 * A new Word or Excel document (2026-10-30, office_create): the smallest
 * package each opens without a repair — Word with the styles an agent names
 * (Title, Heading1 to Heading3, Normal, ListBullet, ListNumber), Excel with a
 * bold header style and a date style. Written in one rename; never over a
 * file that exists.
 */
import AdmZip from "adm-zip";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { OfficeError, OfficePackage, NS } from "./package.js";
import { editXlsx, type CellInput } from "./xlsx.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PKG_RELS = (main: string, type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument") =>
  `${XML}<Relationships xmlns="${NS.rels}"><Relationship Id="rId1" Type="${type}" Target="${main}"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
const CORE = () =>
  `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>Allkin</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`;

function writeAtomically(file: string, bytes: Buffer): void {
  if (existsSync(file)) throw new OfficeError(`${basename(file)} exists already: change it with office_edit, or choose another name.`);
  const temp = join(dirname(file), `.${basename(file)}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, bytes, { mode: 0o644 });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/* ---- Word ------------------------------------------------------------------------ */

export const DOCX_STYLES = ["Title", "Heading1", "Heading2", "Heading3", "Normal", "ListBullet", "ListNumber"] as const;
export type DocxBlock = { text: string; style?: (typeof DOCX_STYLES)[number] } | { table: string[][] };

const WORD_STYLES = `${XML}<w:styles xmlns:w="${NS.w}">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="fr-FR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr><w:spacing w:after="60"/></w:pPr></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr></w:style>
</w:styles>`;

const WORD_NUMBERING = `${XML}<w:numbering xmlns:w="${NS.w}">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

function wordRun(text: string): string {
  const parts = text.split("\n").map((line) => line.split("\t").map((piece) => (piece ? `<w:t xml:space="preserve">${esc(piece)}</w:t>` : "")).join("<w:tab/>"));
  return `<w:r>${parts.join("<w:br/>")}</w:r>`;
}
const wordParagraph = (text: string, style?: string) => `<w:p>${style && style !== "Normal" ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${text ? wordRun(text) : ""}</w:p>`;

export function createDocx(file: string, blocks: DocxBlock[]): void {
  const body = blocks
    .map((block) => {
      if ("table" in block) {
        const cols = Math.max(1, ...block.table.map((row) => row.length));
        const width = Math.floor(9000 / cols);
        return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(cols)}</w:tblGrid>${block.table
          .map((row) => `<w:tr>${Array.from({ length: cols }, (_, i) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${wordParagraph(row[i] ?? "")}</w:tc>`).join("")}</w:tr>`)
          .join("")}</w:tbl>`;
      }
      if (block.style && !DOCX_STYLES.includes(block.style)) throw new OfficeError(`Unknown style ${block.style}: ${DOCX_STYLES.join(", ")}.`);
      return wordParagraph(block.text ?? "", block.style);
    })
    .join("");
  const zip = new AdmZip();
  zip.addFile(
    "[Content_Types].xml",
    Buffer.from(
      `${XML}<Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    ),
  );
  zip.addFile("_rels/.rels", Buffer.from(PKG_RELS("word/document.xml")));
  zip.addFile("docProps/core.xml", Buffer.from(CORE()));
  zip.addFile(
    "word/_rels/document.xml.rels",
    Buffer.from(
      `${XML}<Relationships xmlns="${NS.rels}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`,
    ),
  );
  zip.addFile("word/styles.xml", Buffer.from(WORD_STYLES));
  zip.addFile("word/numbering.xml", Buffer.from(WORD_NUMBERING));
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      `${XML}<w:document xmlns:w="${NS.w}" xmlns:r="${NS.r}"><w:body>${body || "<w:p/>"}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    ),
  );
  writeAtomically(file, zip.toBuffer());
}

/* ---- Excel ---------------------------------------------------------------------- */

export interface XlsxSheetInput {
  name: string;
  rows?: CellInput[][];
  /** The first row in bold. */
  header?: boolean;
}

const EXCEL_STYLES = `${XML}<styleSheet xmlns="${NS.s}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

export function createXlsx(file: string, sheets: XlsxSheetInput[]): void {
  const list = sheets.length ? sheets : [{ name: "Sheet1" }];
  const names = new Set<string>();
  for (const s of list) {
    if (!s.name || s.name.length > 31 || /[[\]:*?/\\]/.test(s.name) || names.has(s.name.toLowerCase())) throw new OfficeError(`Not a sheet name Excel takes, or twice: "${s.name}".`);
    names.add(s.name.toLowerCase());
  }
  const zip = new AdmZip();
  zip.addFile(
    "[Content_Types].xml",
    Buffer.from(
      `${XML}<Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${list
        .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    ),
  );
  zip.addFile("_rels/.rels", Buffer.from(PKG_RELS("xl/workbook.xml")));
  zip.addFile("docProps/core.xml", Buffer.from(CORE()));
  zip.addFile(
    "xl/workbook.xml",
    Buffer.from(
      `${XML}<workbook xmlns="${NS.s}" xmlns:r="${NS.r}"><bookViews><workbookView/></bookViews><sheets>${list.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`,
    ),
  );
  zip.addFile(
    "xl/_rels/workbook.xml.rels",
    Buffer.from(
      `${XML}<Relationships xmlns="${NS.rels}">${list
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join("")}<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
  );
  zip.addFile("xl/styles.xml", Buffer.from(EXCEL_STYLES));
  list.forEach((_, i) => zip.addFile(`xl/worksheets/sheet${i + 1}.xml`, Buffer.from(`${XML}<worksheet xmlns="${NS.s}" xmlns:r="${NS.r}"><dimension ref="A1"/><sheetData/></worksheet>`)));
  writeAtomically(file, zip.toBuffer());
  // The values go in through the same writer as a change: one way to write a cell.
  const ops = list
    .filter((s) => s.rows?.length)
    .map((s) => ({ op: "set" as const, sheet: s.name, cells: Object.fromEntries(s.rows!.flatMap((row, r) => row.map((value, c) => [cellName(c + 1, r + 1), value] as const))) }));
  if (ops.length === 0) return;
  const pkg = OfficePackage.open(file);
  editXlsx(pkg, ops);
  // Bold headers: the style 1 of the sheet above.
  list.forEach((s, i) => {
    if (!s.header || !s.rows?.length) return;
    const doc = pkg.xml(`xl/worksheets/sheet${i + 1}.xml`, true);
    const row = Array.from(doc.getElementsByTagNameNS(NS.s, "row") as ArrayLike<any>).find((r) => r.getAttribute("r") === "1"); // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const c of Array.from((row?.getElementsByTagNameNS(NS.s, "c") ?? []) as ArrayLike<any>)) c.setAttribute("s", "1"); // eslint-disable-line @typescript-eslint/no-explicit-any
  });
  pkg.save();
}

function cellName(col: number, row: number): string {
  let s = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return `${s}${row}`;
}
