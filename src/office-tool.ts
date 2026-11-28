/**
 * The agents' tools for Word and Excel documents (2026-10-30): one MCP
 * server, "allkin-office", confined like the file tools — the agent's own
 * folder, the shared folder and the work folder, nothing else; no approval.
 * Mounted for the agents a human gave the competence "Word and Excel
 * documents" (2026-11-14, OFFICE_SKILL_ID in agent-rights.ts): for every
 * agent until then, six thousand tokens of schemas in each conversation.
 *
 *   office_read        a .docx as numbered blocks, a .xlsx as sheets and cells
 *   office_edit_doc    a .docx changed in place (text, paragraphs, table rows)
 *   office_edit_sheet  a .xlsx changed in place (cells, rows at the end, sheets)
 *   office_create      a new .docx or .xlsx
 *
 * The page shows these files (the text editor's viewer) and the agent of the
 * page reaches them; the changes keep everything they do not touch (see
 * office/package.ts).
 */
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { mkdirSync } from "node:fs";
import { dirname, extname, isAbsolute } from "node:path";
import { ensureAgentDataDir } from "./agent-data.js";
import { confinePath, confineToRoots, type WorkFolderRoot } from "./file-tools-hook.js";
import { ensureShareDir } from "./share.js";
import { OfficeError, OfficePackage } from "./office/package.js";
import { editDocx, readDocx, type DocxOp } from "./office/docx.js";
import { editXlsx, readXlsx, type XlsxOp } from "./office/xlsx.js";
import { createDocx, createXlsx, DOCX_STYLES } from "./office/create.js";

export const OFFICE_SERVER_NAME = "allkin-office";
export const OFFICE_TOOL_NAMES = ["office_read", "office_edit_doc", "office_edit_sheet", "office_create"].map((n) => `mcp__${OFFICE_SERVER_NAME}__${n}`);

const PATH_HELP = "The document: relative to your folder, or an absolute path in your folder or in the shared folder.";

const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });
const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });

/* The look of text and paragraphs (Word), shared by format_text, format_paragraph and edit_style. */
const color = z.string().describe("A colour as RRGGBB, e.g. 1F4E79");
const textLook = {
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  font: z.string().optional().describe("A font name, e.g. Arial"),
  size: z.number().optional().describe("Points"),
  color: color.optional(),
  highlight: z.string().optional().describe("yellow, green, cyan, magenta, blue, red, lightGray… or none"),
};
const paragraphLook = {
  align: z.enum(["left", "center", "right", "justify"]).optional(),
  space_before: z.number().optional().describe("Points"),
  space_after: z.number().optional().describe("Points"),
  line_spacing: z.number().optional().describe("A multiple: 1, 1.15, 1.5, 2"),
  indent_left: z.number().optional().describe("Centimetres"),
  indent_right: z.number().optional().describe("Centimetres"),
  indent_first_line: z.number().optional().describe("Centimetres; negative for a hanging indent"),
  keep_with_next: z.boolean().optional(),
  page_break_before: z.boolean().optional(),
};

const cellInput = z.union([
  z.number(),
  z.boolean(),
  z.null(),
  z.string(),
  z.object({ formula: z.string() }),
  z.object({ text: z.string() }),
  z.object({ date: z.string() }),
]);

/** `workFolder`: the work folder of the conversation (work-folder.ts), read
 *  at every call — a relative path lands there, as with the file tools. */
export function createOfficeMcpServer(agentId: string, workFolder?: () => WorkFolderRoot | null) {
  /** The file, inside the agent's folder, the shared one or the work folder, of the kind asked. */
  function place(given: string, kinds: string[], writing = true): string {
    const own = ensureAgentDataDir(agentId);
    const work = workFolder?.() ?? null;
    const roots = work ? [work.path, own, ensureShareDir()] : [own, ensureShareDir()];
    const file = isAbsolute(given) ? confineToRoots(roots, given) : confinePath(roots[0]!, given);
    if (!file) throw new OfficeError(`Refused by Allkin: ${given} is outside your folder, the shared folder and the work folder.`);
    if (work && confinePath(work.path, file)) {
      if (work.blocks(file)) throw new OfficeError(`Refused by Allkin: ${given} stays out of reach, even inside the work folder.`);
      if (writing && work.readOnly) throw new OfficeError("Refused by Allkin: the work folder of this conversation is read only — the user chose it so.");
    }
    const ext = extname(file).toLowerCase();
    if (!kinds.includes(ext)) throw new OfficeError(`Not a ${kinds.join(" or ")} file: ${given}. (.doc, .xls, .pptx, .odt are not changed by these tools.)`);
    return file;
  }
  const guard = async (work: () => string) => {
    try {
      return ok(work());
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  };

  const read = tool(
    "office_read",
    "Reads a Word (.docx) or Excel (.xlsx) document. Word: the body as numbered blocks — b1, b2… a paragraph with its style, " +
      "or a table with its cells b7.r1.c1 (row, column, from 1) — the ids office_edit_doc takes. Excel: the sheets, then the " +
      "cells of one sheet (value, =formula, {number format}); give a range for a large sheet. Read before changing, and again " +
      "after an insertion or a deletion in Word (the numbers move).",
    {
      path: z.string().describe(PATH_HELP),
      sheet: z.string().optional().describe("Excel: the sheet to read (the first visible one otherwise)."),
      range: z.string().optional().describe("Excel: the cells to read, e.g. A1:H60."),
      from: z.number().int().min(1).optional().describe("Word: the first block to show (400 at a time)."),
      details: z.boolean().optional().describe("Also the formatting: Word — each block's direct look, the pages' margins, the styles' look; Excel — each cell's font, fill, border, alignment, the column widths, the frozen panes."),
    },
    async (args) =>
      guard(() => {
        const file = place(args.path, [".docx", ".xlsx"], false);
        const pkg = OfficePackage.open(file);
        return extname(file).toLowerCase() === ".docx"
          ? readDocx(pkg, { from: args.from, details: args.details })
          : readXlsx(pkg, { sheet: args.sheet, range: args.range, details: args.details });
      }),
  );

  const editDoc = tool(
    "office_edit_doc",
    "Changes a Word (.docx) document in place, keeping everything you do not touch (styles, pictures, headers, comments). " +
      "Operations, in order: set_text (a paragraph b3, or a table cell b7.r2.c1; its look kept; \\n is a line break, \\t a tab), " +
      "insert_after / insert_before (id: a block, or \"start\" / \"end\"; text, or paragraphs for several; they look like the " +
      "neighbour paragraph, or like the block `like`, or take a `style` id of the document as office_read shows them), " +
      "delete (a block), replace (find → replace in every paragraph; all: false for the first only), table_add_row " +
      "(cells as texts, after_row from 1, the last by default; the new row copies the look of the row before), table_delete_row. " +
      "Replacing a paragraph's text drops a link it held. " +
      "Formatting — an id may also be b3:b9 (a run of blocks), a table (all its paragraphs) or \"all\": format_text (bold, italic, " +
      "underline, strike, font, size in points, color RRGGBB, highlight; `find` limits it to a passage of the block), " +
      "format_paragraph (align, space_before/after in points, line_spacing as a multiple, indents in cm, keep_with_next, " +
      "page_break_before), set_style (a style id of the document), edit_style (a style itself — every paragraph wearing it " +
      "follows — or \"default\" for the document's defaults: font, size, color… and the paragraph's spacing), page_setup " +
      "(margins in cm, orientation, size; every section, or `section`), list (bullet, number or none, level 0–8), " +
      "insert_page_break (after a block), table_format (shading, borders, border_color, column_widths in cm, header_repeat; " +
      "`cells` picks them). Prefer edit_style to formatting every paragraph of a kind one by one. office_read with details " +
      "shows the current look. Never use Write on a .docx.",
    {
      path: z.string().describe(PATH_HELP),
      operations: z
        .array(
          z.union([
            z.object({ op: z.literal("set_text"), id: z.string(), text: z.string() }),
            z.object({
              op: z.enum(["insert_after", "insert_before"]),
              id: z.string(),
              text: z.string().optional(),
              paragraphs: z.array(z.string()).optional(),
              style: z.string().optional(),
              like: z.string().optional(),
            }),
            z.object({ op: z.literal("delete"), id: z.string() }),
            z.object({ op: z.literal("replace"), find: z.string(), replace: z.string(), all: z.boolean().optional(), match_case: z.boolean().optional() }),
            z.object({ op: z.literal("table_add_row"), id: z.string(), after_row: z.number().int().min(0).optional(), cells: z.array(z.string()) }),
            z.object({ op: z.literal("table_delete_row"), id: z.string(), row: z.number().int().min(1) }),
            z.object({ op: z.literal("format_text"), id: z.string(), find: z.string().optional(), match_case: z.boolean().optional(), ...textLook }),
            z.object({ op: z.literal("format_paragraph"), id: z.string(), ...paragraphLook }),
            z.object({ op: z.literal("set_style"), id: z.string(), style: z.string() }),
            z.object({ op: z.literal("edit_style"), style: z.string(), ...textLook, ...paragraphLook }),
            z.object({
              op: z.literal("page_setup"),
              section: z.number().int().min(1).optional(),
              margin_top: z.number().optional(),
              margin_bottom: z.number().optional(),
              margin_left: z.number().optional(),
              margin_right: z.number().optional(),
              orientation: z.enum(["portrait", "landscape"]).optional(),
              size: z.enum(["A4", "A3", "A5", "Letter", "Legal"]).optional(),
            }),
            z.object({ op: z.literal("list"), id: z.string(), kind: z.enum(["bullet", "number", "none"]), level: z.number().int().min(0).max(8).optional() }),
            z.object({ op: z.literal("insert_page_break"), id: z.string() }),
            z.object({
              op: z.literal("table_format"),
              id: z.string(),
              cells: z.string().optional().describe('"all" (default), "r1" a row, "c2" a column, "r2c3" a cell'),
              shading: z.string().optional().describe("RRGGBB, or none"),
              borders: z.enum(["single", "none"]).optional(),
              border_color: color.optional(),
              column_widths: z.array(z.number()).optional().describe("Centimetres, column by column"),
              header_repeat: z.boolean().optional(),
            }),
          ]),
        )
        .min(1)
        .max(200),
    },
    async (args) =>
      guard(() => {
        const pkg = OfficePackage.open(place(args.path, [".docx"]));
        const done = editDocx(pkg, args.operations as DocxOp[]);
        pkg.save();
        return `Saved. ${done.join("; ")}.`;
      }),
  );

  const editSheet = tool(
    "office_edit_sheet",
    "Changes an Excel (.xlsx) workbook in place, keeping everything you do not touch (styles, charts, pivot tables, " +
      "conditional formats). Operations, in order: set (cells: {\"B4\": 12, \"C4\": \"=B4*2\", \"D4\": {\"date\": \"2026-10-30\"}, " +
      "\"E4\": {\"text\": \"=not a formula\"}, \"F4\": null to empty it}; a cell keeps its style), append_rows (rows after the " +
      "last one used, from column A, with the look of the last row), add_sheet (name, rows), rename_sheet (formulas, names and " +
      "charts follow). A string starting with = is a formula, in English with commas (=SUM(A1:A3)). Formulas are computed " +
      "again when the file is opened in a spreadsheet: their stored results go stale until then. Inserting or deleting rows, " +
      "columns or sheets is not possible with this tool. Formatting: format (a range: bold, italic, underline, strike, font, " +
      "size, color, fill, border and border_color, align, valign, wrap, number_format — each cell keeps what is not changed " +
      "of its look), column_width, row_height, merge / unmerge, freeze. office_read with details shows the current look. " +
      "Never use Write on a .xlsx.",
    {
      path: z.string().describe(PATH_HELP),
      operations: z
        .array(
          z.union([
            z.object({ op: z.literal("set"), sheet: z.string().optional(), cells: z.record(z.string(), cellInput) }),
            z.object({ op: z.literal("append_rows"), sheet: z.string().optional(), rows: z.array(z.array(cellInput)).min(1), copy_style: z.boolean().optional() }),
            z.object({ op: z.literal("add_sheet"), name: z.string(), rows: z.array(z.array(cellInput)).optional() }),
            z.object({ op: z.literal("rename_sheet"), sheet: z.string(), name: z.string() }),
            z.object({
              op: z.literal("format"),
              sheet: z.string().optional(),
              range: z.string().describe("A1:D10, or one cell"),
              bold: z.boolean().optional(),
              italic: z.boolean().optional(),
              underline: z.boolean().optional(),
              strike: z.boolean().optional(),
              font: z.string().optional(),
              size: z.number().optional().describe("Points"),
              color: color.optional(),
              fill: z.string().optional().describe("RRGGBB, or none"),
              border: z.enum(["thin", "medium", "thick", "none"]).optional(),
              border_color: color.optional(),
              align: z.enum(["left", "center", "right"]).optional(),
              valign: z.enum(["top", "center", "bottom"]).optional(),
              wrap: z.boolean().optional(),
              number_format: z.string().optional().describe('Excel\'s code: "0.00", "#,##0 €", "0%", "dd/mm/yyyy"…'),
            }),
            z.object({ op: z.literal("column_width"), sheet: z.string().optional(), columns: z.record(z.string(), z.number()).describe('{"A": 30, "C:E": 12} in characters') }),
            z.object({ op: z.literal("row_height"), sheet: z.string().optional(), rows: z.record(z.string(), z.number()).describe('{"1": 28, "3:8": 18} in points') }),
            z.object({ op: z.enum(["merge", "unmerge"]), sheet: z.string().optional(), range: z.string() }),
            z.object({ op: z.literal("freeze"), sheet: z.string().optional(), cell: z.string().nullable().describe('The first cell that scrolls: "A2" freezes row 1, "B2" row 1 and column A; null unfreezes') }),
          ]),
        )
        .min(1)
        .max(200),
    },
    async (args) =>
      guard(() => {
        const pkg = OfficePackage.open(place(args.path, [".xlsx"]));
        const done = editXlsx(pkg, args.operations as XlsxOp[]);
        pkg.save();
        return `Saved. ${done.join("; ")}.`;
      }),
  );

  const create = tool(
    "office_create",
    "Creates a new Word (.docx) or Excel (.xlsx) document — never over a file that exists. Word: blocks, each " +
      `{text, style} (style one of ${DOCX_STYLES.join(", ")}) or {table: [[cells…], …]}. Excel: sheets, each {name, rows, ` +
      "header} (rows as in office_edit_sheet; header: the first row in bold). Change it afterwards with office_edit_doc or office_edit_sheet.",
    {
      path: z.string().describe(PATH_HELP),
      blocks: z
        .array(z.union([z.object({ text: z.string(), style: z.enum(DOCX_STYLES).optional() }), z.object({ table: z.array(z.array(z.string())) })]))
        .optional(),
      sheets: z.array(z.object({ name: z.string(), rows: z.array(z.array(cellInput)).optional(), header: z.boolean().optional() })).optional(),
    },
    async (args) =>
      guard(() => {
        const file = place(args.path, [".docx", ".xlsx"]);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        if (extname(file).toLowerCase() === ".docx") createDocx(file, args.blocks ?? []);
        else createXlsx(file, args.sheets ?? []);
        return `Created: ${args.path}.`;
      }),
  );

  return createSdkMcpServer({ name: OFFICE_SERVER_NAME, version: "1.0.0", tools: [read, editDoc, editSheet, create] });
}
