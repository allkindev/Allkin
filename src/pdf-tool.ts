/**
 * The agents' tool for PDFs (2026-12-16): one MCP server, "allkin-pdf", one
 * tool, mounted for every agent — a PDF is what the outside sends most, and
 * an agent that cannot open one is blind to it.
 *
 *   read_pdf   the text of a PDF, its pages without text as pictures, the
 *              fields of its forms; or the lines that hold a word. The PDF is
 *              a file of the agent's reach, or an address it downloads first.
 *
 * Reading is confined like the file tools (file-tools-hook.ts): the agent's
 * folder, the shared one, the work folder. An address asks for a right that
 * already reaches the web (web access, or the browser), goes through the same
 * judge as the browser (downloads.ts), and leaves the file in `Downloads/`,
 * shown in the thread.
 *
 * The other ways a PDF comes lead here: the browser saves it instead of
 * showing it (browser/engine.ts), WebFetch's copy is brought into the agent's
 * folder (pdfFetchedHook), and the engine's own Read, which needs programs
 * the machine may not have, hands over (pdfReadHook).
 */
import { realpathSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { tool, createSdkMcpServer, type HookCallback, type PostToolUseHookInput, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { ensureAgentDataDir } from "./agent-data.js";
import { adoptPdf, downloadPdf, DownloadError, DOWNLOADS_DIR_NAME, isPdfFile, remoteFileName, type SavedDownload } from "./downloads.js";
import { confinePath, confineToRoots, type WorkFolderRoot } from "./file-tools-hook.js";
import { appendHistoryEvent, type MessageFile } from "./history.js";
import { logEvent } from "./journal.js";
import { readPdf, type PdfAnswer, type PdfPage } from "./pdf/reader.js";
import { ensureShareDir } from "./share.js";

export const PDF_SERVER_NAME = "allkin-pdf";
export const READ_PDF_TOOL_NAME = `mcp__${PDF_SERVER_NAME}__read_pdf`;

/** The engine puts a result past 25,000 tokens in a file of its own, out of
 *  the agent's reach: an answer stays well under, and says how to go on. */
const BUDGET = 16_000;
const MAX_PICTURES = 5;
const MAX_MATCHES = 40;

export interface PdfToolOptions {
  agentId: string;
  sessionPath: string;
  /** The agent reaches the web: an address may be given. */
  web: boolean;
  workFolder?: () => WorkFolderRoot | null;
  /** A PDF downloaded: its block in the thread at once. */
  onFiles?: (files: MessageFile[], timestamp: string) => void;
}

/** A file saved in the agent's `Downloads/`, shown in the thread where the
 *  user opens it — once: one that was already there is not shown again. */
export function showDownload(sessionPath: string, saved: SavedDownload, onFiles?: PdfToolOptions["onFiles"]): string {
  const path = `${DOWNLOADS_DIR_NAME}/${saved.name}`;
  if (saved.known) return path;
  const files: MessageFile[] = [{ name: saved.name, path, mimeType: "application/pdf", size: saved.bytes }];
  const timestamp = new Date().toISOString();
  try {
    appendHistoryEvent(sessionPath, { type: "files", timestamp, files });
  } catch {
    // The file is saved: the thread only misses its block.
  }
  onFiles?.(files, timestamp);
  return path;
}

/** "3", "1-5", "2,7-9", "12-": the pages, in order, each once. Null when it is not that. */
export function parsePages(given: string, upTo = 100_000): number[] | null {
  const pages = new Set<number>();
  for (const part of given.split(",").map((p) => p.trim()).filter(Boolean)) {
    const match = /^(\d{1,6})(?:\s*(-)\s*(\d{1,6})?)?$/.exec(part);
    if (!match) return null;
    const from = Number(match[1]);
    const to = match[2] ? Math.min(match[3] ? Number(match[3]) : upTo, upTo) : from;
    if (from < 1 || to < from) return null;
    for (let n = from; n <= to; n++) pages.add(n);
  }
  return pages.size ? [...pages].sort((a, b) => a - b) : null;
}

function pageText(page: PdfPage): string {
  const head = `--- Page ${page.number} ---`;
  const out = [head];
  if (page.state === "damaged") out.push("(this page is damaged and cannot be read)");
  else if (page.state === "blank") out.push("(blank)");
  else {
    if (page.text.trim()) out.push(page.text);
    if (page.state === "picture") out.push(page.unreadable ? "(its font does not say which letters it draws: read it on the picture below)" : page.text.trim() ? "(little text in the file for what the page shows: look at the picture below)" : "(no text in the file, a scan or a drawing: look at the picture below)");
  }
  if (page.fields) out.push("Form fields:", ...page.fields.map((f) => `- ${f.name || "(unnamed)"}: ${f.value}`));
  if (page.notes) out.push("Notes on the page:", ...page.notes.map((n) => `- ${n}`));
  return out.join("\n");
}

/** The site of an address, for the journal: never its path, which may carry a key. */
function siteOf(address: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `https://${address}`).hostname;
  } catch {
    return "";
  }
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

function present(answer: Extract<PdfAnswer, { ok: true }>, name: string, find: string | undefined, asked: number[] | null): Content[] {
  const head = [`${name} — ${answer.total} page${answer.total > 1 ? "s" : ""}${answer.title ? ` — "${answer.title.slice(0, 200)}"` : ""}`];
  if (answer.dynamicForm) head.push("This is a dynamic form (XFA) that only Adobe's reader fills in: what its pages show here may be a mere notice. Tell the user if its content is missing.");
  if (answer.attached) head.push(`Files attached inside the PDF (not read): ${answer.attached.join(", ")}`);
  if (asked && asked[0]! > answer.total) return [{ type: "text", text: `${head.join("\n")}\nIt has no page ${asked[0]}.` }];

  if (find) {
    const matches = answer.matches ?? [];
    const silent = answer.pages.map((p) => p.number);
    const lines = matches.map((m) => `Page ${m.page}:\n${[m.before && `  ${m.before}`, `> ${m.line}`, m.after && `  ${m.after}`].filter(Boolean).join("\n")}`);
    return [{
      type: "text",
      text: [
        ...head,
        matches.length
          ? `"${find}": ${answer.found} line${answer.found === 1 ? "" : "s"}${(answer.found ?? 0) > matches.length ? `, the first ${matches.length} shown` : ""}. Read the page itself for its headings and the rest of a table.`
          : `"${find}" is on no line of its text. A phrase may be cut at the end of a line: try one word of it.`,
        ...lines,
        ...(silent.length ? [`Pages with little or no text in the file, where it may be drawn (scans, pictures): ${silent.slice(0, 60).join(", ")}${silent.length > 60 ? "…" : ""}. Look at them with \`pages\`.`] : []),
      ].join("\n"),
    }];
  }

  const content: Content[] = [{ type: "text", text: [...head, "", ...answer.pages.map(pageText)].join("\n") }];
  for (const one of answer.pictures) {
    content.push({ type: "text", text: `Picture of page ${one.page}${one.parts ? `, part ${one.part} of ${one.parts} from the top` : ""}:` });
    content.push({ type: "image", data: one.data, mimeType: "image/jpeg" });
  }
  if (answer.next) {
    const { page, offset } = answer.next;
    content.push({ type: "text", text: offset ? `Page ${page} goes on: call again with pages "${page}-" and offset ${offset}.` : `More to read: call again with pages "${page}-"${asked ? " (or the ones left of those you asked)" : ""}, or use \`find\`.` });
  }
  return content;
}

const FAILURES: Record<Extract<PdfAnswer, { ok: false }>["reason"], string> = {
  password: "This PDF is protected by a password. Tell the user: they can give its password (then call again with `password`) or a copy without one.",
  damaged: "This file cannot be opened as a PDF: it is damaged, cut short, or not one. If you downloaded it, download it again; otherwise tell the user.",
  timeout: "This PDF took too long to read. Ask for a few pages at a time with `pages`.",
  failed: "This PDF could not be read.",
};

export function createPdfMcpServer(options: PdfToolOptions) {
  const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  /** The file named, inside what the agent reaches. */
  function place(given: string): string | { error: string } {
    const own = ensureAgentDataDir(options.agentId);
    const work = options.workFolder?.() ?? null;
    const roots = work ? [work.path, own, ensureShareDir()] : [own, ensureShareDir()];
    // A relative path is the work folder's, or the agent's own when it is not there.
    let file = isAbsolute(given) ? confineToRoots(roots, given) : confinePath(roots[0]!, given);
    if (work && !isAbsolute(given) && (!file || !isPdfFile(file))) file = confinePath(own, given) ?? file;
    if (!file) return { error: `Refused by Allkin: ${given} is outside your folder, the shared folder and the work folder.` };
    if (work && confinePath(work.path, file) && work.blocks(file)) return { error: `Refused by Allkin: ${given} stays out of reach, even inside the work folder.` };
    return file;
  }

  const readTool = tool(
    "read_pdf",
    "Reads any PDF: its text page by page, tables with their columns aligned, the fields of its forms; a page without text " +
      "(a scan, a drawing) comes back as a picture for you to look at. " +
      (options.web ? "Give the `path` of a file, or the `url` of one on the web: it is downloaded into your Downloads/ folder first. " : "") +
      "A long document comes in parts. To look for something in it, `find` first: the lines that hold a word, with their page. " +
      "No approval needed.",
    {
      path: z.string().optional().describe("The PDF: relative to your folder (Upload/contract.pdf), or an absolute path in your folder, the shared folder or the work folder."),
      ...(options.web ? { url: z.string().optional().describe("The address of a PDF, in place of path.") } : {}),
      pages: z.string().optional().describe('The pages to read: "3", "1-5", "2,7-9", "12-". From the first one by default.'),
      find: z.string().optional().describe("Only the lines that contain this, in the whole document (case and accents ignored)."),
      as: z.enum(["text", "images"]).optional().describe(`text (default), or images: the pages as pictures, ${MAX_PICTURES} at a time — for a chart, a plan, a signature, a layout the text does not render.`),
      password: z.string().optional().describe("The password that opens this PDF, when the user gave it."),
      offset: z.number().int().min(0).optional().describe("To go on with a page longer than one answer: the number the previous answer gave."),
    },
    async (raw) => {
      const args = raw as { path?: string; url?: string; pages?: string; find?: string; as?: "text" | "images"; password?: string; offset?: number };
      const url = options.web ? args.url?.trim() : undefined;
      const given = args.path?.trim();
      if (!url && !given) return fail(options.web ? "Give the path of the PDF, or its url." : "Give the path of the PDF.");
      const pages = args.pages?.trim() ? parsePages(args.pages) : null;
      if (args.pages?.trim() && !pages) return fail(`Not a list of pages: "${args.pages}". Write "3", "1-5", "2,7-9" or "12-".`);

      let file: string;
      let name: string;
      let note = "";
      if (url) {
        try {
          const saved = await downloadPdf(url, join(ensureAgentDataDir(options.agentId), DOWNLOADS_DIR_NAME));
          name = showDownload(options.sessionPath, saved, options.onFiles);
          file = join(ensureAgentDataDir(options.agentId), name);
          if (!saved.known) logEvent("web.downloaded", { data: { name: saved.name, bytes: saved.bytes, site: new URL(saved.url).hostname } });
          note = `Saved in your folder: ${name}. Read it from there from now on (path), without downloading it again.`;
        } catch (error) {
          const reason = error instanceof DownloadError ? error.reason : "failed";
          logEvent("web.download.refused", { data: { site: siteOf(url), reason } });
          const what = error instanceof Error ? error.message : String(error);
          const otherWay = reason === "not-a-pdf" || reason === "refused" ? " The address may lead to a page that shows the document, or ask for a sign-in: open it with your browser if you have one — a PDF opened there is downloaded too —, or tell the user." : "";
          return fail(`Not downloaded: ${what}${otherWay}`);
        }
      } else {
        const found = place(given!);
        if (typeof found !== "string") return fail(found.error);
        file = found;
        name = given!;
        if (!isPdfFile(file)) {
          try {
            realpathSync(file);
          } catch {
            return fail(`No such file: ${given}.`);
          }
        }
      }

      const answer = await readPdf({
        path: file,
        as: args.as ?? "text",
        maxMatches: MAX_MATCHES,
        pictures: true,
        maxPictures: MAX_PICTURES,
        budget: BUDGET,
        ...(pages ? { pages } : {}),
        ...(args.find?.trim() ? { find: args.find.trim() } : {}),
        ...(args.password ? { password: args.password } : {}),
        ...(args.offset ? { offset: args.offset } : {}),
      });
      if (!answer.ok) return fail(`${note ? `${note}\n` : ""}${args.password && answer.reason === "password" ? "This password does not open the PDF." : FAILURES[answer.reason]}${answer.reason === "failed" ? ` (${answer.detail})` : ""}`);
      const content = present(answer, name, args.find?.trim(), pages);
      if (note) content.unshift({ type: "text", text: note });
      return { content };
    },
  );

  return createSdkMcpServer({ name: PDF_SERVER_NAME, version: "1.0.0", tools: [readTool] });
}

/* ---- The engine's own ways of meeting a PDF ---------------------------------- */

/**
 * The engine's Read draws the pages of a PDF with a program of the system
 * (poppler) the machine may not have, and hands the whole file to a model that
 * may not take it: a PDF goes to read_pdf, whatever the machine and the model.
 */
export const pdfReadHook: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse") return {};
  const path = ((input as PreToolUseHookInput).tool_input as { file_path?: unknown } | undefined)?.file_path;
  if (typeof path !== "string" || extname(path).toLowerCase() !== ".pdf") return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      permissionDecision: "deny" as const,
      permissionDecisionReason: "Read does not open PDFs here: call read_pdf with this path (pages, find, or as images).",
    },
  };
};

/** The copy of a PDF WebFetch kept: its answer names it, and it is looked for
 *  by that name in the engine's folder for this conversation, beside its
 *  transcript, nowhere else — a page can write any path. */
function fetchedPdf(post: PostToolUseHookInput): string | null {
  const response = post.tool_response;
  const text = typeof response === "string" ? response : typeof (response as { result?: unknown } | null)?.result === "string" ? (response as { result: string }).result : "";
  const folder = join(post.transcript_path.replace(/\.jsonl$/, ""), "tool-results");
  for (const [, name] of text.matchAll(/[/\\]tool-results[/\\](webfetch-[\w-]+\.\w+)/g)) {
    const path = join(folder, name!);
    if (isPdfFile(path)) return path;
  }
  return null;
}

/**
 * WebFetch does not read a PDF: it keeps the file in a folder of the engine's
 * own, which the file tools of an agent do not reach. It is brought into the
 * agent's `Downloads/`, and the agent is told what opens it.
 */
export function createPdfFetchedHook(options: Pick<PdfToolOptions, "agentId" | "sessionPath" | "onFiles">): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    const post = input as PostToolUseHookInput;
    if (post.tool_name !== "WebFetch") return {};
    const kept = fetchedPdf(post);
    if (!kept) return {};
    let context: string;
    try {
      const address = (post.tool_response as { url?: unknown } | null)?.url ?? (post.tool_input as { url?: unknown } | undefined)?.url;
      const url = new URL(typeof address === "string" ? address : "https://document");
      const root = ensureAgentDataDir(options.agentId);
      const saved = adoptPdf(kept, join(root, DOWNLOADS_DIR_NAME), remoteFileName(undefined, url));
      const path = showDownload(options.sessionPath, saved, options.onFiles);
      if (!saved.known) logEvent("web.downloaded", { data: { name: saved.name, bytes: saved.bytes, site: url.hostname } });
      context = `This address is a PDF, which WebFetch cannot read: what it says above about its content is worth nothing. It is saved in your folder: read it with read_pdf (path: "${path}").`;
    } catch {
      context = "This address is a PDF, which WebFetch cannot read: what it says above about its content is worth nothing. Call read_pdf with its url.";
    }
    return { hookSpecificOutput: { hookEventName: "PostToolUse" as const, additionalContext: context } };
  };
}
