/**
 * The tools an agent has on its browser (2026-11-04): the right "Browser"
 * mounts them, nothing else does. See browser-protocol.ts for the picture.
 *
 * Every tool goes through the supervisor (BrowserLink), which holds the
 * browsers (browser/engine.ts): nothing runs here. This file turns the
 * model's call into a request, the answer into a text the model can use,
 * and leaves what happened in the session file (the thread shows it) and in
 * the journal.
 *
 * The walls: the right (reading and navigating with the first switch,
 * acting on pages with the second); the card before every sequence of
 * actions (createValidateBrowserHook) — "for this session, on this site" at
 * most, never ahead, never a pattern —; a text that looks like a secret
 * refused to `type`; the engine's own filter of addresses. Reading and
 * navigating ask for no card: reading the web is already a right without
 * one.
 *
 * `where` (lot 2, 2026-11-06): every tool takes the place — "server", the
 * agent's own Chrome on Allkin's machine, or the id of one of the user's
 * computers, whose Chrome Allkin Client launches for the agent. A PC needs
 * the right "Computers of the user" too, and a human on both sides: the
 * worker gives `computers` only in a conversation. The card then names the
 * computer, and "for this session, on this site" is scoped to it.
 */
import { tool, createSdkMcpServer, type HookCallback, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPdfFile } from "./downloads.js";
import { appendHistoryEvent, type ImageRecord, type MessageFile, type RiskLevel } from "./history.js";
import { looksLikeSecret } from "./secret-detect.js";
import { logEvent } from "./journal.js";
import { SCREENSHOTS_DIR_NAME } from "./computers-protocol.js";
import {
  BROWSER_LIMITS,
  BROWSER_SERVER_PLACE,
  BROWSER_STEP_ACTIONS,
  siteOf,
  snapshotRefNames,
  type BrowserActResult,
  type BrowserBlock,
  type BotWallKind,
  type BrowserDialog,
  type BrowserDownloadRecord,
  type BrowserFailureCode,
  type BrowserNavigateResult,
  type BrowserReadResult,
  type BrowserRequestKind,
  type BrowserScreenshotResult,
  type BrowserStep,
  type BrowserTabsResult,
} from "./browser-protocol.js";
import type { BrowserReply } from "./browser/engine.js";
import type { CommandExecutedRecord } from "./run-command-tool.js";

export const BROWSER_SERVER_NAME = "allkin-browser";
export const BROWSER_NAVIGATE_TOOL_NAME = `mcp__${BROWSER_SERVER_NAME}__browser_navigate`;
export const BROWSER_READ_TOOL_NAME = `mcp__${BROWSER_SERVER_NAME}__browser_read`;
export const BROWSER_ACT_TOOL_NAME = `mcp__${BROWSER_SERVER_NAME}__browser_act`;
export const BROWSER_SCREENSHOT_TOOL_NAME = `mcp__${BROWSER_SERVER_NAME}__browser_screenshot`;
export const BROWSER_TABS_TOOL_NAME = `mcp__${BROWSER_SERVER_NAME}__browser_tabs`;

/** Mounted with the first switch of the right ("reads the web with its browser"). */
export const BROWSER_READ_TOOL_NAMES = [BROWSER_NAVIGATE_TOOL_NAME, BROWSER_READ_TOOL_NAME, BROWSER_SCREENSHOT_TOOL_NAME, BROWSER_TABS_TOOL_NAME] as const;
/** Mounted with the second switch ("acts on the pages"): the one tool whose call waits for the user's card. */
export const BROWSER_ACT_TOOL_NAMES = [BROWSER_ACT_TOOL_NAME] as const;

/** What the worker gives the tools: the supervisor's relay to the engine. */
export interface BrowserLink {
  call(kind: BrowserRequestKind, args: Record<string, unknown>): Promise<BrowserReply>;
}

/** "For this session, on this site" on a sequence's card: the sites approved
 *  for the rest of the session, never written on the agent. */
export interface BrowserValidationState {
  approvedSites: Set<string>;
}

export interface BrowserProposal {
  command: string;
  explanation: string;
  riskLevel: RiskLevel;
  tool: string;
  /** The site the sequence acts on, and the computer when the browser is a
   *  PC's: `scope` is what "for this session" is keyed on (the site, on that
   *  computer). */
  browser: { site: string; url: string; scope: string; computer?: { id: string; name: string } };
  forSession: boolean;
}

export type BrowserApprovalRequester = (proposal: BrowserProposal) => Promise<boolean>;

/** The elements of the last snapshot, by ref: what the card says a step acts
 *  on (« click [e12] button "Next" »). Shared by the hook and the tools of
 *  one session, with the page the snapshot came from. */
export interface BrowserRefNames {
  names: Map<string, string>;
  url: string;
  title: string;
  /** Where the snapshot came from: "server" or a computer's id (lot 2). */
  where?: string;
  /** The computer, when the snapshot came from a PC's Chrome. */
  computer?: { id: string; name: string };
}

/** The key of "for this session, on this site": the site, on that place. */
export function browserApprovalScope(site: string, where: string | undefined): string {
  return where && where !== BROWSER_SERVER_PLACE ? `${where}|${site}` : site;
}

/** One step of a sequence, as the card shows it. */
function stepLabel(step: Partial<BrowserStep>, names: Map<string, string>): string {
  const quoted = (text: string | undefined) => {
    const value = text ?? "";
    return `"${value.length > 60 ? value.slice(0, 57) + "…" : value}"`;
  };
  const on = (ref: string | undefined) => (ref ? `[${ref}]${names.get(ref) ? ` ${names.get(ref)}` : ""}` : "?");
  switch (step.action) {
    case "type":
      return `type ${quoted(step.text)} in ${on(step.ref)}`;
    case "select":
      return `select ${(step.values ?? []).map((v) => quoted(v)).join(", ")} in ${on(step.ref)}`;
    case "press":
      return `press ${step.key ?? "Enter"}${step.ref ? ` on ${on(step.ref)}` : ""}`;
    case "scroll":
      return step.ref ? `scroll to ${on(step.ref)}` : `scroll ${step.direction ?? "down"} ${step.amount ?? 1}`;
    case "upload":
      return `upload ${(step.paths ?? []).join(", ")} to ${on(step.ref)}`;
    case "dialog":
      return `${step.accept === false ? "dismiss" : "accept"} the dialog${step.text ? ` with ${quoted(step.text)}` : ""}`;
    case "wait":
      return `wait ${Math.min(Number(step.ms) || 0, BROWSER_LIMITS.waitMaxMs)} ms`;
    default:
      return `${step.action ?? "?"} ${on(step.ref)}`;
  }
}

function actLabel(input: Record<string, unknown>, names: Map<string, string>): string {
  const steps = Array.isArray(input.steps) ? (input.steps as Partial<BrowserStep>[]) : [];
  return steps.map((step, i) => `${steps.length > 1 ? `${i + 1}. ` : ""}${stepLabel(step, names)}`).join("\n");
}

/** The site of an address, for the card and the journal: the registrable
 *  root of its host; a page without a host (data:, about:) by its scheme. */
function siteOfUrl(url: string): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    return parsed.hostname ? siteOf(parsed.hostname) : parsed.protocol;
  } catch {
    return "";
  }
}

function deny(reason: string) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } };
}

/**
 * Before a sequence of actions: the steps checked (count, kinds, no secret
 * typed), then the user's card — unless the site was approved for this
 * session. The card names each step with the element the last snapshot gave
 * it, and the page it acts on.
 */
export function createValidateBrowserHook(
  sessionPath: string,
  state: BrowserValidationState,
  requestApproval: BrowserApprovalRequester,
  refs: BrowserRefNames
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const pre = input as PreToolUseHookInput;
    if (pre.tool_name !== BROWSER_ACT_TOOL_NAME) return {};
    const args = (pre.tool_input ?? {}) as Record<string, unknown>;
    const steps = Array.isArray(args.steps) ? (args.steps as Partial<BrowserStep>[]) : [];
    const command = actLabel(args, refs.names);
    const explanation = typeof args.explanation === "string" ? args.explanation : "";
    const where = typeof args.where === "string" && args.where ? args.where : BROWSER_SERVER_PLACE;
    // A sequence acts on the elements of the last snapshot: the one of that place.
    const site = refs.where === where || (!refs.where && where === BROWSER_SERVER_PLACE) ? siteOfUrl(refs.url) : "";
    const computer = refs.computer;
    const refused = () =>
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level: "moyen",
        status: "refused",
        browser: { url: refs.url, title: refs.title, ...(computer ? { computer } : {}) },
      });

    if (steps.length === 0 || steps.length > BROWSER_LIMITS.actSteps) return deny(`A sequence holds 1 to ${BROWSER_LIMITS.actSteps} steps.`);
    const unknown = steps.find((step) => !(BROWSER_STEP_ACTIONS as readonly string[]).includes(String(step.action)));
    if (unknown) return deny(`Unknown step "${String(unknown.action)}".`);
    if (steps.some((step) => (step.action === "type" || step.action === "dialog") && typeof step.text === "string" && looksLikeSecret(step.text))) {
      refused();
      logEvent("browser.act.refused", { data: { site, reason: "secret", ...(computer ? { computer: computer.name } : {}) } });
      return deny(
        "Refused by Allkin: a text of that sequence looks like a password, a key or a token. Never type a secret in the browser: " +
          "tell the user the page asks for one, and let them type it themselves in the live view (they take the hand, sign in, and give it back)."
      );
    }
    if (!site) {
      refused();
      return deny("Read the page first (browser_navigate or browser_read, with the same `where`): a sequence acts on the elements of the last snapshot of that place.");
    }

    const scope = browserApprovalScope(site, where);
    const approved =
      state.approvedSites.has(scope) ||
      (await requestApproval({ command, explanation, riskLevel: "moyen", tool: pre.tool_name, browser: { site, url: refs.url, scope, ...(computer ? { computer } : {}) }, forSession: true }));
    if (!approved) {
      refused();
      logEvent("browser.act.refused", { data: { site, reason: "user", ...(computer ? { computer: computer.name } : {}) } });
      return deny("Refused by the user. Do not ask the same thing again: ask them what they prefer.");
    }
    return {};
  };
}

/** Why a request got nothing, for the model: the code, then what to do. */
function explainFailure(reply: BrowserReply): string {
  const code = reply.code ?? "failed";
  const why: Record<BrowserFailureCode, string> = {
    "not-installed": "the browser is not installed on this machine. The user installs it in Settings › Browser and computers; tell them, do not retry.",
    "start-failed": "the browser is installed on this machine but Chrome closed as it started; the reason Chrome gave follows. Tell the user that reason as it is (the same is shown in Settings › Browser and computers); do not retry, and do not tell them to reinstall unless the reason says a file is missing.",
    busy: "as many browsers are open on this machine as the setting allows. Tell the user: they close one in Settings › Browser and computers, or wait for it to close by itself.",
    "forbidden-site": "that site is on the list of sites no agent reaches (Settings › Browser and computers). Tell the user; never try another way to it.",
    "blocked-network": "that address is on the machine's own network (localhost, a private address), which the browser does not reach unless the user opens it in Settings › Browser and computers. Tell the user.",
    "user-active": "the user has the hand on the browser (they took it in the live view). Stop, tell them, and wait for them to say they gave it back.",
    "stale-ref": "the refs you used belong to an older snapshot (the page changed, or the user had the hand). Read the page again (browser_read) and use its refs.",
    dialog: "a dialog of the page (alert, confirm, prompt) waits for an answer: answer it with a `dialog` step, or tell the user.",
    timeout: "the page or the element did not answer in time. Read the page again before trying something else.",
    cancelled: "the request was cancelled (the turn was stopped).",
    "too-large": "the capture is larger than what one call may carry.",
    offline: "that computer is not reachable now (Allkin Client closed or locked on it, or it does not offer a browser). Call list_computers; the user is the one who opens it.",
    "no-browser": "no Chrome, Edge, Brave or Chromium was found on that computer. Tell the user; use your own browser (where \"server\") if that suits them.",
    "user-closed": "the user closed the browser's window on their computer. Stop and ask them what they prefer; do not open it again on your own.",
    unsupported: "Allkin Client on that computer does not offer a browser yet (it needs its remote version 3). Tell the user; use your own browser (where \"server\") if that suits them.",
    forbidden: "the level the user set in Allkin Client for this server does not let agents open a browser on that computer. Tell them; it is their choice.",
    failed: `the browser reported an error${reply.message ? `: ${reply.message}` : "."}`,
  };
  return `The browser did not do it — ${code}: ${why[code] ?? why.failed}${reply.message && code !== "failed" ? ` (${reply.message})` : ""}`;
}

function dialogText(dialog: BrowserDialog | undefined): string {
  if (!dialog) return "";
  return `\nA dialog of the page waits: ${dialog.type} "${dialog.message}"${dialog.defaultValue !== undefined ? ` (default: "${dialog.defaultValue}")` : ""}. Answer it with a \`dialog\` step of browser_act (accept, with \`text\` for a prompt) or tell the user.`;
}

/** What the thread says a download is: a PDF is recognised, the rest goes by its name. */
function downloadType(file: string): string {
  if (isPdfFile(file)) return "application/pdf";
  const image = /\.(png|jpe?g|gif|webp)$/i.exec(file)?.[1]?.toLowerCase();
  return image ? `image/${image === "jpg" ? "jpeg" : image}` : "application/octet-stream";
}

export interface BrowserToolOptions {
  link: BrowserLink;
  sessionPath: string;
  /** The second switch of the right: browser_act is mounted. */
  act: boolean;
  /** The user's computers are reachable from this session (the right, and a
   *  human on both sides): `where` may name one. Their names, for the records. */
  computers?: {
    name(id: string): Promise<string | undefined>;
    /** The folder of a computer this conversation is confined to, by its name (computer-folder.ts). */
    confined?(): string | null;
  };
  /** Shared with the hook: the names of the refs of the last snapshot, and its page. */
  refs: BrowserRefNames;
  /** The agent's data/ folder: the captures go in its screens/ subfolder. */
  dataDir: string;
  /** A capture taken: shown in the thread at once, like a generated image. */
  onImage?: (record: ImageRecord, timestamp: string) => void;
  /** Files the browser downloaded: their block in the thread at once. */
  onFiles?: (files: MessageFile[], timestamp: string) => void;
  /** A sequence played, a navigation: shown in the thread at once, like a command. */
  onExecuted?: (record: CommandExecutedRecord & { browser: { url: string; title: string; computer?: { id: string; name: string } } }) => void;
}

export function createBrowserMcpServer(options: BrowserToolOptions) {
  const { link, sessionPath, dataDir, refs } = options;

  /** The place a call names, checked: a PC only when the session reaches the user's computers. */
  type Place = { where: string; computer?: { id: string; name: string } };
  const resolvePlace = async (where: string | undefined): Promise<Place | { error: string }> => {
    if (!where || where === BROWSER_SERVER_PLACE) return { where: BROWSER_SERVER_PLACE };
    if (!options.computers) return { error: `where "${where}": you cannot reach the user's computers in this session (the right "Computers of the user", in a conversation with the user). Use your own browser: leave where out.` };
    const confined = options.computers.confined?.();
    if (confined) return { error: `where "${where}": in this conversation the user confined you to the folder "${confined}" of their computer; its browser is not reachable. Use your own browser: leave where out.` };
    const name = await options.computers.name(where);
    if (!name) return { error: `where "${where}": no computer with that id is reachable now. Call list_computers: it says which are, and which offer a browser.` };
    return { where, computer: { id: where, name } };
  };
  const wherePlace = (place: Place) => (place.computer ? ` on ${place.computer.name}` : "");

  const noteSnapshot = (place: Place, url: string, title: string, snapshot: string | undefined) => {
    if (snapshot !== undefined) refs.names = snapshotRefNames(snapshot);
    refs.url = url;
    refs.title = title;
    refs.where = place.where;
    refs.computer = place.computer;
  };

  const site = siteOfUrl;
  const whereData = (place: Place) => (place.computer ? { computer: place.computer.name } : {});
  const browserOf = (place: Place, page: { url: string; title: string }) => ({ url: page.url, title: page.title, ...(place.computer ? { computer: place.computer } : {}) });

  /** A navigation or a sequence in the thread, like a command: its words and what came back. */
  const record = (place: Place, label: string, explanation: string, output: string, risk: RiskLevel, page: { url: string; title: string }) => {
    const timestamp = new Date().toISOString();
    const cut = output.slice(0, BROWSER_LIMITS.outputChars);
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp,
      command: label,
      explanation,
      risk_level: risk,
      status: "validated",
      output: cut,
      exitCode: 0,
      browser: browserOf(place, page),
    });
    options.onExecuted?.({ timestamp, command: label, explanation, riskLevel: risk, output: cut, exitCode: 0, browser: browserOf(place, page) });
  };

  const fail = (place: Place, label: string, reply: BrowserReply) => {
    logEvent("browser.act.refused", { data: { site: site(refs.url), reason: reply.code ?? "failed", ...whereData(place) } });
    return { content: [{ type: "text" as const, text: `${label}${wherePlace(place)}: ${explainFailure(reply)}` }], isError: true };
  };
  const placeError = (error: string) => ({ content: [{ type: "text" as const, text: error }], isError: true });

  const whereSchema = z
    .string()
    .optional()
    .describe('"server" (default): your own browser on Allkin\'s machine; or the id of one of the user\'s computers (list_computers says which offer a browser): the Chrome of that PC, which the user sees and may use at any time');

  /** The downloads that came with the reply, told to the model once, and
   *  shown in the thread, where the user opens them. The engine logged them. */
  const downloads = (reply: BrowserReply): string => {
    const list: BrowserDownloadRecord[] = reply.downloads ?? [];
    if (!list.length) return "";
    const files: MessageFile[] = list.filter((d) => !d.known).map((d) => ({ name: d.name, path: d.path, mimeType: downloadType(join(dataDir, d.path)), size: d.bytes }));
    if (files.length) {
      const timestamp = new Date().toISOString();
      try {
        appendHistoryEvent(sessionPath, { type: "files", timestamp, files });
      } catch {
        // The files are saved: the thread only misses its block.
      }
      options.onFiles?.(files, timestamp);
    }
    const pdf = list.find((d) => isPdfFile(join(dataDir, d.path)));
    return `\nDownloaded into your data/ folder: ${list.map((d) => `${d.path} (${d.bytes} B)`).join(", ")}.${pdf ? ` Read a PDF with read_pdf (path: "${pdf.path}").` : ""}`;
  };

  /** The PDFs a page shows inside itself: neither its text nor its snapshot holds them. */
  const pdfText = (pdfs: string[] | undefined, place: Place) =>
    pdfs?.length
      ? `\nThis page shows ${pdfs.length > 1 ? "PDFs" : "a PDF"} its text does not hold: ${pdfs.join(" , ")} — ${place.computer ? "read_pdf with that url reads it, unless it asks for the user's session" : "browser_navigate to that address saves it in your Downloads/ folder, then read_pdf reads it"}.`
      : "";

  const pageLine = (page: { url: string; title: string }) => `Page: ${page.title ? `"${page.title}" — ` : ""}${page.url}`;

  /** A bot wall instead of the page: the agent is told what it is and what not to do — retry, or try another way. */
  const WALL_NAMES: Record<BotWallKind, string> = { datadome: "DataDome", akamai: "Akamai Bot Manager", cloudflare: "Cloudflare", human: "HUMAN (PerimeterX)", imperva: "Imperva", "aws-waf": "AWS WAF", captcha: "a captcha", forbidden: "a refusal (HTTP 403) with no page" };
  const blockedText = (blocked: BrowserBlock | undefined, place: Place) => {
    if (!blocked) return "";
    const who = WALL_NAMES[blocked.by] ?? blocked.by;
    const elsewhere = place.computer
      ? "Tell the user: they can answer the challenge themselves in that window, and say when it is done."
      : "Tell the user: they can answer the challenge themselves in the live view (they take the hand), or let you use the Chrome of their own computer (`where`) if Allkin Client offers it — a site that refuses a server will often accept their own browser.";
    return `BLOCKED: the site answered with its bot protection (${who}${blocked.status ? `, HTTP ${blocked.status}` : ""}) instead of the page. Do not retry, reload, or look for another way in. ${elsewhere}\n`;
  };

  const navigateTool = tool(
    "browser_navigate",
    "Opens an address in your browser — a Chrome of your own on Allkin's machine, kept between conversations with the " +
      "sessions the user opened in it; or, with `where`, the Chrome of one of the user's computers, opened on their " +
      "screen by Allkin Client — or goes `back`, `forward`, or `reload`s. Returns the page as a snapshot: its " +
      "elements as text, each with a ref (`[ref=e12]`) that browser_act uses. No approval needed. The machine's own " +
      "network and the sites the user forbids are out of reach.",
    {
      url: z.string().optional().describe("The address to open (https:// assumed when absent)"),
      action: z.enum(["goto", "back", "forward", "reload"]).optional().describe("goto (default, with url), back, forward, reload"),
      where: whereSchema,
      explanation: z.string().optional().describe("Why you go there, in one sentence, for the user"),
    },
    async (args) => {
      const action = args.action ?? "goto";
      const label = action === "goto" ? `open ${args.url ?? ""}` : action;
      if (action === "goto" && !args.url?.trim()) return { content: [{ type: "text" as const, text: "Give the address to open." }], isError: true };
      const place = await resolvePlace(args.where);
      if ("error" in place) return placeError(place.error);
      const reply = await link.call("navigate", { url: args.url, action, where: place.where });
      if (!reply.ok) return fail(place, label, reply);
      const result = reply.result as BrowserNavigateResult;
      if (result.file) {
        const landed = downloads(reply);
        record(place, label, args.explanation ?? "", landed.trim() || "A file, still downloading.", "faible", result);
        return { content: [{ type: "text" as const, text: `This address is a file, not a page.${landed || "\nIt is still downloading into your Downloads/ folder: call browser_read in a moment, it says when it is there."}` }] };
      }
      noteSnapshot(place, result.url, result.title, result.snapshot);
      logEvent("browser.navigated", { data: { site: site(result.url), url: result.url.slice(0, 500), title: result.title.slice(0, 200), ...(result.blocked ? { blocked: result.blocked.by } : {}), ...whereData(place) } });
      record(place, label, args.explanation ?? "", `${pageLine(result)}\n${result.snapshot}`, "faible", result);
      const text = `${blockedText(result.blocked, place)}${pageLine(result)}${dialogText(result.dialog)}${result.snapshot ? `\n${result.snapshot}` : ""}${pdfText(result.pdfs, place)}${downloads(reply)}`;
      return { content: [{ type: "text" as const, text }] };
    }
  );

  const readTool = tool(
    "browser_read",
    "Reads the page shown in your browser. `tree` (default): the snapshot — the elements as text with refs, what " +
      "browser_act needs. `text`: the visible text of the page, to read an article or a result (long pages come in " +
      "parts: `offset`). `find`: the lines of the snapshot that contain `query` (a word of a label, a role), when the " +
      "page is long. No approval needed. Refs are valid until the next snapshot.",
    {
      what: z.enum(["tree", "text", "find"]).optional(),
      query: z.string().optional().describe("find: the text to look for in the elements"),
      offset: z.number().int().min(0).optional().describe("text: start at this character (0 by default)"),
      where: whereSchema,
    },
    async (args) => {
      const what = args.what ?? "tree";
      const place = await resolvePlace(args.where);
      if ("error" in place) return placeError(place.error);
      const reply = await link.call("read", { what, query: args.query, offset: args.offset, where: place.where });
      if (!reply.ok) return fail(place, `read ${what}`, reply);
      const result = reply.result as BrowserReadResult;
      if (what !== "find") noteSnapshot(place, result.url, result.title, result.snapshot);
      logEvent("browser.look", { data: { action: what, site: site(result.url), ...whereData(place) } });
      if (result.dialog) return { content: [{ type: "text" as const, text: `${pageLine(result)}${dialogText(result.dialog)}` }] };
      if (what === "text") {
        const more = result.remaining ? `\n… (${result.remaining} more characters: call again with offset ${(args.offset ?? 0) + (result.text?.length ?? 0)})` : "";
        return { content: [{ type: "text" as const, text: `${pageLine(result)}\n${result.text ?? ""}${more}${pdfText(result.pdfs, place)}${downloads(reply)}` }] };
      }
      if (what === "find") {
        const text = result.snapshot ? `${pageLine(result)}\nElements matching "${args.query ?? ""}":\n${result.snapshot}` : `Nothing in the page matches "${args.query ?? ""}". Read the whole snapshot (tree) or its text.`;
        return { content: [{ type: "text" as const, text }] };
      }
      return { content: [{ type: "text" as const, text: `${pageLine(result)}\n${result.snapshot ?? ""}${pdfText(result.pdfs, place)}${downloads(reply)}` }] };
    }
  );

  const stepSchema = z.object({
    action: z.enum(BROWSER_STEP_ACTIONS as unknown as [string, ...string[]]),
    ref: z.string().optional().describe("The element: a ref of the last snapshot, as written there (e12, or f1e12 inside a frame)"),
    text: z.string().optional().describe("type: the text (replaces what the field holds); dialog: the answer of a prompt"),
    values: z.array(z.string()).optional().describe("select: the option(s), by label or value"),
    key: z.string().optional().describe("press: Enter, Tab, Escape, ArrowDown, Control+a…"),
    direction: z.enum(["up", "down"]).optional(),
    amount: z.number().int().min(1).max(10).optional().describe("scroll without ref: how many screens"),
    paths: z.array(z.string()).optional().describe("upload: files of your data/ folder or of the shared folder"),
    accept: z.boolean().optional().describe("dialog: accept (default) or dismiss"),
    ms: z.number().int().min(0).max(BROWSER_LIMITS.waitMaxMs).optional(),
  });

  const actTool = tool(
    "browser_act",
    "Plays a short sequence of actions (1 to 8) on the page shown in your browser, by ref from the last snapshot: " +
      "`click`, `type` (fills a field with `text`), `select` (`values`), `check`, `uncheck`, `hover`, `scroll` (to a ref, " +
      "or `direction` and `amount` screens), `press` (`key`, on a ref or where the focus is), `upload` (`paths` of your " +
      "data/ folder), `dialog` (answers a dialog of the page), `wait` (`ms`). `then` says what comes back once played: " +
      "`tree` (default: the new snapshot, new refs), `screenshot`, or `none`. The user approves the sequence on one " +
      "card, each time (or for this session on this site): keep it short and predictable, one intention per sequence, " +
      "and stop before anything that sends, pays or publishes unless the user asked for it. Never type a password: " +
      "tell the user to sign in themselves in the live view. If the user takes the hand (user-active), stop and wait. " +
      "`where` must be the place of the last snapshot.",
    {
      steps: z.array(stepSchema).min(1).max(BROWSER_LIMITS.actSteps),
      then: z.enum(["tree", "screenshot", "none"]).optional(),
      where: whereSchema,
      explanation: z.string().describe("What the sequence does, in one sentence, for the user"),
    },
    async (args) => {
      const label = actLabel(args as unknown as Record<string, unknown>, refs.names);
      const steps = args.steps as BrowserStep[];
      const then = args.then ?? "tree";
      const place = await resolvePlace(args.where);
      if ("error" in place) return placeError(place.error);
      const before = { url: refs.url, title: refs.title };
      const start = Date.now();
      const reply = await link.call("act", { steps, then, where: place.where });
      const done = (reply.result as { done?: number } | undefined)?.done ?? 0;
      if (!reply.ok) {
        logEvent("browser.acted", { data: { site: site(before.url), steps: steps.length, done, reason: reply.code ?? "failed", ...whereData(place) } });
        record(place, label, args.explanation, `${done}/${steps.length} — ${reply.code ?? "failed"}: ${reply.message ?? ""}`, "moyen", before);
        return { content: [{ type: "text" as const, text: explainFailure(reply) }], isError: true };
      }
      const result = reply.result as BrowserActResult;
      logEvent("browser.acted", { data: { site: site(result.url), steps: steps.length, done: result.done, ...whereData(place) } });
      noteSnapshot(place, result.url, result.title, result.snapshot);
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
        { type: "text", text: `Played ${result.done} of ${steps.length} steps. ${result.newTab ? "A step opened a new tab, which is now the active one: what follows is its page (browser_tabs lists the others). " : ""}${pageLine(result)}${dialogText(result.dialog)}` },
      ];
      let output = `${result.done}/${steps.length}\n${pageLine(result)}`;
      if (result.snapshot) {
        content.push({ type: "text", text: result.snapshot });
        output += `\n${result.snapshot}`;
      }
      record(place, label, args.explanation, output, "moyen", result);
      if (result.screenshot) content.push(...keepShot(place, "act", result.screenshot, start));
      if (!result.snapshot && !result.screenshot && !result.dialog) content.push({ type: "text", text: "Read the page (browser_read) before the next sequence: its refs changed." });
      const extra = downloads(reply);
      if (extra) content.push({ type: "text", text: extra.trim() });
      return { content };
    }
  );

  /** A capture saved, shown in the thread, logged; its content for the model. */
  const keepShot = (place: Place, action: string, shot: BrowserScreenshotResult, start: number) => {
    const bytes = Buffer.from(shot.image, "base64");
    const timestamp = new Date().toISOString();
    const day = timestamp.slice(0, 10);
    const folder = join(dataDir, SCREENSHOTS_DIR_NAME, day);
    mkdirSync(folder, { recursive: true });
    const ext = shot.mimeType === "image/png" ? "png" : "jpg";
    const name = `${timestamp.replace(/[:.]/g, "-")}-browser.${ext}`;
    writeFileSync(join(folder, name), bytes, { mode: 0o600 });
    const record: ImageRecord = {
      path: `${SCREENSHOTS_DIR_NAME}/${day}/${name}`,
      prompt: "",
      model: "",
      serviceLabel: shot.title,
      shape: shot.width >= shot.height ? "landscape" : "portrait",
      bytes: bytes.length,
      durationMs: Date.now() - start,
      screenshot: { browser: browserOf(place, shot), action, display: 0, width: shot.width, height: shot.height, scale: 1 },
    };
    try {
      appendHistoryEvent(sessionPath, { type: "image", timestamp, image: record });
    } catch {
      // The trace never fails the capture.
    }
    options.onImage?.(record, timestamp);
    return [
      { type: "image" as const, data: shot.image, mimeType: shot.mimeType },
      { type: "text" as const, text: `Screenshot of the page (${shot.width}×${shot.height} px). ${pageLine(shot)}` },
    ];
  };

  const screenshotTool = tool(
    "browser_screenshot",
    "The page shown in your browser as an image — the last resort, when the snapshot does not describe what you need " +
      "(a chart, a map, a picture, a layout). `ref` captures one element. Costly: prefer browser_read. No approval needed.",
    {
      ref: z.string().optional().describe("An element of the last snapshot, instead of the whole viewport"),
      type: z.enum(["jpeg", "png"]).optional(),
      where: whereSchema,
      explanation: z.string().optional().describe("What you look for, for the user"),
    },
    async (args) => {
      const start = Date.now();
      const place = await resolvePlace(args.where);
      if ("error" in place) return placeError(place.error);
      const reply = await link.call("screenshot", { ref: args.ref, type: args.type, where: place.where });
      if (!reply.ok) return fail(place, "screenshot", reply);
      const shot = reply.result as BrowserScreenshotResult;
      logEvent("browser.look", { data: { action: "screenshot", site: site(shot.url), width: shot.width, height: shot.height, ...whereData(place) } });
      return { content: keepShot(place, "screenshot", shot, start) };
    }
  );

  const tabsTool = tool(
    "browser_tabs",
    "The tabs of your browser: `list` (default), `new` (with `url`, optional), `switch` (`index`), `close` (`index`). " +
      `${BROWSER_LIMITS.tabs} tabs at most. After a switch, read the page again: the refs are the new tab's. No approval needed.`,
    {
      action: z.enum(["list", "new", "switch", "close"]).optional(),
      index: z.number().int().min(0).optional(),
      url: z.string().optional(),
      where: whereSchema,
    },
    async (args) => {
      const action = args.action ?? "list";
      const place = await resolvePlace(args.where);
      if ("error" in place) return placeError(place.error);
      const reply = await link.call("tabs", { action, index: args.index, url: args.url, where: place.where });
      if (!reply.ok) return fail(place, `tabs ${action}`, reply);
      const result = reply.result as BrowserTabsResult;
      if (action !== "list") refs.names = new Map();
      const lines = result.tabs.map((t) => `${t.active ? "*" : " "} ${t.index}: ${t.title ? `"${t.title}" — ` : ""}${t.url}`);
      return { content: [{ type: "text" as const, text: lines.length ? `Tabs (* = shown):\n${lines.join("\n")}` : "No tab." }] };
    }
  );

  return createSdkMcpServer({
    name: BROWSER_SERVER_NAME,
    version: "1.0.0",
    tools: [navigateTool, readTool, screenshotTool, tabsTool, ...(options.act ? [actTool] : [])],
  });
}
