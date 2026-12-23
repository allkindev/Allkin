/**
 * The tools an agent has on the user's computers (2026-10-28): the right
 * "Computers of the user" mounts them, nothing else does. See
 * computers-protocol.ts for the picture.
 *
 * Every tool goes through the supervisor (ComputerLink: a request to one
 * computer, the list of those reachable), which relays to the page Allkin
 * Client shows. Nothing runs here: this file turns the model's call into a
 * request, the answer into a text the model can use, and leaves what happened
 * in the session file (the thread shows it) and in the journal.
 *
 * Two walls. Allkin's: the right, the card of approval (createValidateComputerHook,
 * before every run, read, listing or write; never ahead, "for this session"
 * at most for a command or a look at the screen, never for a file), the
 * folder of the conversation when the user chose one on a computer
 * (computer-folder.ts: the files of that folder and nothing else of that PC,
 * no command nor screen), the commands refused to every agent (Settings › Agents) and a
 * fixed list of what no agent runs on a PC (power off, format, download and
 * run…). The PC's: the level the user set in Allkin Client, which the client
 * applies by itself — `forbidden` comes back, and the agent is told to say so.
 */
import { tool, createSdkMcpServer, type HookCallback, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendHistoryEvent, type ImageRecord, type RiskLevel } from "./history.js";
import { looksLikeSecret } from "./secret-detect.js";
import { createCommandMatcher } from "./command-whitelist.js";
import { preferences } from "./preferences.js";
import { logEvent } from "./journal.js";
import {
  COMPUTER_LIMITS,
  COMPUTER_STEP_ACTIONS,
  SCREENSHOTS_DIR_NAME,
  type ComputerActResult,
  type ComputerFailureCode,
  type ComputerFindTextResult,
  type ComputerScreenshotResult,
  type ComputerStep,
  type ComputerUiTreeResult,
  type ComputerFileResult,
  type ComputerFolderResult,
  type ComputerRecord,
  type ComputerRequestKind,
  type ComputerRunResult,
  type ComputerWriteResult,
} from "./computers-protocol.js";
import { explainFolderRefusal, folderPathLabel, pathInComputerFolder, writeKey, type ComputerFolder, type ComputerFolderAccess } from "./computer-folder.js";
import type { ComputerReply } from "./server/computers.js";
import type { CommandExecutedRecord } from "./run-command-tool.js";

export const COMPUTERS_SERVER_NAME = "allkin-computers";
export const LIST_COMPUTERS_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__list_computers`;
export const COMPUTER_INFO_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__computer_info`;
export const RUN_ON_COMPUTER_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__run_on_computer`;
export const READ_COMPUTER_FILE_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__read_computer_file`;
export const LIST_COMPUTER_FOLDER_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__list_computer_folder`;
export const WRITE_COMPUTER_FILE_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__write_computer_file`;
/** The screen (lot 3): mounted with the second switch of the right only.
 *  `computer_look` reads (the window's tree, a text on screen, a capture),
 *  `computer_act` plays a short sequence of gestures. */
export const COMPUTER_LOOK_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__computer_look`;
export const COMPUTER_ACT_TOOL_NAME = `mcp__${COMPUTERS_SERVER_NAME}__computer_act`;
export const COMPUTER_SCREEN_TOOL_NAMES = [COMPUTER_LOOK_TOOL_NAME, COMPUTER_ACT_TOOL_NAME] as const;

export const COMPUTER_TOOL_NAMES = [
  LIST_COMPUTERS_TOOL_NAME,
  COMPUTER_INFO_TOOL_NAME,
  RUN_ON_COMPUTER_TOOL_NAME,
  READ_COMPUTER_FILE_TOOL_NAME,
  LIST_COMPUTER_FOLDER_TOOL_NAME,
  WRITE_COMPUTER_FILE_TOOL_NAME,
] as const;

/** The tools whose call waits for the user's card. */
export const COMPUTER_APPROVED_TOOL_NAMES = [
  RUN_ON_COMPUTER_TOOL_NAME,
  READ_COMPUTER_FILE_TOOL_NAME,
  LIST_COMPUTER_FOLDER_TOOL_NAME,
  WRITE_COMPUTER_FILE_TOOL_NAME,
  COMPUTER_LOOK_TOOL_NAME,
  COMPUTER_ACT_TOOL_NAME,
] as const;

/** Those that touch files: a card each time, never for the session — an
 *  agent does not walk the disk on one click —, or the folder of the
 *  conversation. */
export const COMPUTER_FILE_TOOL_NAMES: readonly string[] = [READ_COMPUTER_FILE_TOOL_NAME, LIST_COMPUTER_FOLDER_TOOL_NAME, WRITE_COMPUTER_FILE_TOOL_NAME];

/** Those whose card may be answered "for this session", each for itself. */
export const COMPUTER_SESSION_TOOL_NAMES: readonly string[] = [RUN_ON_COMPUTER_TOOL_NAME, COMPUTER_LOOK_TOOL_NAME];

/** The elements of the last tree (and texts found) of each computer, by ref:
 *  what the card says a step acts on (« click [e12] button "Next" »). Shared
 *  by the hook and the tools of one session. */
export type ComputerRefNames = Map<string, Map<string, string>>;

/** What the worker gives the tools: the supervisor's registry and relay. */
export interface ComputerLink {
  list(): Promise<ComputerRecord[]>;
  call(computerId: string, kind: ComputerRequestKind, args: Record<string, unknown>): Promise<ComputerReply>;
}

/** "Approve for this session" on a computer's card: this session's switches,
 *  apart from the machine's (validate-command-hook.ts), never written on the
 *  agent — a PC is not the machine of Allkin, one is invited there. One per
 *  tool (COMPUTER_SESSION_TOOL_NAMES): looking at the screen does not open
 *  the commands. */
export interface ComputerValidationState {
  approvedTools: Set<string>;
}

export interface ComputerProposal {
  command: string;
  explanation: string;
  riskLevel: RiskLevel;
  tool: string;
  computer: { id: string };
  /** A gesture on the screen, a file: approved one by one (never for the session). */
  forSession: boolean;
}

export type ComputerApprovalRequester = (proposal: ComputerProposal) => Promise<boolean>;

/* What no agent runs on a PC, whatever the user approves: the machine is
   switched off (a remote PC is not switched back on; a restart is a command
   like another), the disk wiped, a program fetched and run in one go, the
   protections of the system turned off. The global list of Settings ›
   Security applies on top. Patterns on the command as typed. */
const COMPUTER_FORBIDDEN: RegExp[] = [
  // Power off: Windows `shutdown /s /h /p`, Unix `shutdown -h|-P`, `poweroff`, `halt`, systemd, macOS.
  /\bshutdown(\.exe)?\b(?=.*\s[\/-](s|h|p|P)\b)/i,
  /\b(poweroff|halt)\b/i,
  /\bsystemctl\s+(poweroff|halt|hibernate|hybrid-sleep)\b/i,
  /\bStop-Computer\b/i,
  /shut\s+down/i,
  // Wiping a disk or a partition.
  /\bformat(\.com)?\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bmkfs(\.\w+)?\b/i,
  /\bdd\b.*\bof=\/dev\//i,
  /\bwipefs\b/i,
  /\bClear-Disk\b|\bFormat-Volume\b|\bRemove-Partition\b/i,
  /\bdiskutil\s+(erase|partition|zero|random)/i,
  // The root, home or system swept away.
  /\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*\s+)+(--no-preserve-root\s+)?(\/|~|\$HOME|\/home|\/Users|\/etc|\/usr|\/var|\/boot)(\s|$|\*)/,
  /\bRemove-Item\b.*\s(C:\\|\$env:SystemRoot|\$env:USERPROFILE)[\\\s"']*(\s|$|-Recurse)/i,
  /\brd\s+\/s\b.*\s[a-z]:\\?(\s|$)/i,
  /\breg(\.exe)?\s+delete\s+HKLM/i,
  /\bbcdedit\b/i,
  /\bcipher(\.exe)?\s+\/w/i,
  // Fetch and run in one go.
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/i,
  /\b(iwr|Invoke-WebRequest|irm|Invoke-RestMethod)\b[^|]*\|\s*(iex|Invoke-Expression)\b/i,
  /\biex\s*\(\s*(iwr|irm|New-Object\s+Net\.WebClient)/i,
  // Protections of the system.
  /\bSet-MpPreference\b.*-Disable/i,
  /\bnetsh\s+advfirewall\s+set\s+\w+\s+state\s+off/i,
  /\bufw\s+disable\b/i,
  /\bspctl\s+--master-disable\b/i,
  /\bcsrutil\s+disable\b/i,
  /\bsetenforce\s+0\b/i,
];

export function computerForbidden(command: string): boolean {
  return COMPUTER_FORBIDDEN.some((pattern) => pattern.test(command)) || createCommandMatcher(preferences().commandDenyPatterns)(command);
}

/** How the card and the thread name a look at the screen. */
function lookLabel(input: Record<string, unknown>): string {
  const action = typeof input.action === "string" ? input.action : "";
  switch (action) {
    case "tree":
      return typeof input.app === "string" && input.app ? `tree "${input.app}"` : "tree (active window)";
    case "find_text":
      return `find "${typeof input.text === "string" ? input.text.slice(0, 60) : ""}"`;
    case "zoom": {
      const r = Array.isArray(input.region) && input.region.length === 4 ? input.region.map((n) => Math.round(Number(n))) : null;
      return r ? `zoom ${r[0]},${r[1]} ${r[2]}x${r[3]}` : "zoom";
    }
    default:
      return typeof input.display === "number" ? `screenshot display ${input.display}` : "screenshot";
  }
}

/** One step of a sequence, as the card shows it: what it does, and on what —
 *  the element's role and name when the last tree knew it. */
function stepLabel(step: Partial<ComputerStep>, names: Map<string, string> | undefined): string {
  const quoted = (text: string | undefined) => {
    const value = text ?? "";
    return `"${value.length > 60 ? value.slice(0, 57) + "…" : value}"`;
  };
  const on = (ref: string | undefined) => (ref ? `[${ref}]${names?.get(ref) ? ` ${names.get(ref)}` : ""}` : "?");
  const at = (x: unknown, y: unknown) => `${Math.round(Number(x))},${Math.round(Number(y))}`;
  switch (step.action) {
    case "set_value":
      return `set ${on(step.ref)} = ${quoted(step.text)}`;
    case "type":
      return `type ${quoted(step.text)}`;
    case "key":
      return `key ${step.text ?? ""}`;
    case "menu":
      return `menu ${(step.path ?? []).join(" › ")}`;
    case "open_app":
      return `open app ${quoted(step.name)}`;
    case "wait":
      return `wait ${Math.min(Number(step.ms) || 0, COMPUTER_LIMITS.waitMaxMs)} ms`;
    case "scroll":
      return `scroll ${step.direction ?? "down"} ${step.amount ?? 3}${step.ref ? ` on ${on(step.ref)}` : step.x !== undefined ? ` at ${at(step.x, step.y)}` : ""}`;
    case "click_at":
    case "double_click_at":
    case "right_click_at":
      return `${step.action} ${at(step.x, step.y)} (pixels)`;
    case "drag":
      return `drag ${at(step.x0, step.y0)} -> ${at(step.x, step.y)} (pixels)`;
    default:
      return `${step.action ?? "?"} ${on(step.ref)}`;
  }
}

function actLabel(input: Record<string, unknown>, names: Map<string, string> | undefined): string {
  const steps = Array.isArray(input.steps) ? (input.steps as Partial<ComputerStep>[]) : [];
  return steps.map((step, i) => `${steps.length > 1 ? `${i + 1}. ` : ""}${stepLabel(step, names)}`).join("\n");
}

const PIXEL_STEPS = new Set(["click_at", "double_click_at", "right_click_at", "drag"]);

/** How the card and the thread name a file action (never a sentence: the page translates nothing of it). */
function fileCommand(tool: string, input: Record<string, unknown>): string {
  const path = typeof input.path === "string" ? input.path : "";
  if (tool === WRITE_COMPUTER_FILE_TOOL_NAME) {
    const bytes = typeof input.content === "string" ? Buffer.byteLength(input.content) : 0;
    return `write ${path} (${bytes} B)`;
  }
  if (tool === LIST_COMPUTER_FOLDER_TOOL_NAME) return `ls ${path}`;
  return `read ${path}`;
}

function deny(reason: string) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } };
}

/**
 * Before a run, a read, a listing or a write: the computer named (or the
 * only one reachable), what no agent runs, the global forbidden commands,
 * then the user's card — unless this session was approved ahead on its card.
 * A call that passes is rewritten with the computer's id (`updatedInput`),
 * so the tool never guesses it again.
 */
export function createValidateComputerHook(
  link: ComputerLink,
  sessionPath: string,
  state: ComputerValidationState,
  requestApproval: ComputerApprovalRequester,
  refNames: ComputerRefNames = new Map(),
  folderAccess?: ComputerFolderAccess
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const pre = input as PreToolUseHookInput;
    if (!(COMPUTER_APPROVED_TOOL_NAMES as readonly string[]).includes(pre.tool_name)) return {};
    const args = (pre.tool_input ?? {}) as Record<string, unknown>;

    const folder = folderAccess?.current() ?? null;
    if (folder && folderAccess) return validateInFolder(link, sessionPath, folder, folderAccess, requestApproval, pre.tool_name, args);

    const resolved = await resolveComputer(link, args.computer);
    if ("error" in resolved) return deny(resolved.error);
    const computer = resolved.computer;
    const isRun = pre.tool_name === RUN_ON_COMPUTER_TOOL_NAME;
    const isFile = COMPUTER_FILE_TOOL_NAMES.includes(pre.tool_name);
    const looks = pre.tool_name === COMPUTER_LOOK_TOOL_NAME;
    const acts = pre.tool_name === COMPUTER_ACT_TOOL_NAME;
    const command = isRun
      ? typeof args.command === "string"
        ? args.command
        : ""
      : looks
        ? lookLabel(args)
        : acts
          ? actLabel(args, refNames.get(computer.id))
          : fileCommand(pre.tool_name, args);
    const explanation = typeof args.explanation === "string" ? args.explanation : "";
    const riskLevel: RiskLevel = isRun
      ? args.risk_level === "élevé" || args.risk_level === "moyen" || args.risk_level === "faible"
        ? args.risk_level
        : "moyen"
      : pre.tool_name === WRITE_COMPUTER_FILE_TOOL_NAME || acts
        ? "moyen"
        : "faible";
    const refused = (status: "refused") =>
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level: riskLevel,
        status,
        computer: { id: computer.id, name: computer.name },
      });

    if (isFile && !computer.capabilities.files) {
      refused("refused");
      return deny(
        computer.capabilities.folders
          ? `Refused: on "${computer.name}" agents only reach a folder the user chose. Ask them to choose one: under the send box of this conversation, the button of the work folder, "A folder of this computer…", from Allkin Client on that computer.`
          : "Refused: the settings of Allkin Client on that computer do not let agents reach its files. Tell the user; never try another way."
      );
    }
    if (isRun && (!command.trim() || computerForbidden(command))) {
      refused("refused");
      return deny(
        "Refused by Allkin: this command is one no agent runs on a user's computer (switching it off, wiping a disk, " +
          "fetching and running a program in one go, turning a protection off), or it matches a pattern the user forbids " +
          "to every agent. Do not try another way to the same result: tell the user what you wanted to do and why."
      );
    }
    /* The screen: what the PC lets agents do with it (the client refuses too),
       and never a secret typed — a password is the user's to type. */
    if (looks && !computer.capabilities.screenView) {
      refused("refused");
      return deny("Refused: the settings of Allkin Client on that computer do not let agents see its screen. Tell the user; never try another way.");
    }
    if (acts) {
      if (!computer.capabilities.screenControl) {
        refused("refused");
        return deny("Refused: the settings of Allkin Client on that computer do not let agents handle its screen. Tell the user; never try another way.");
      }
      const steps = Array.isArray(args.steps) ? (args.steps as Partial<ComputerStep>[]) : [];
      if (steps.length === 0 || steps.length > COMPUTER_LIMITS.actSteps) return deny(`A sequence holds 1 to ${COMPUTER_LIMITS.actSteps} steps.`);
      const unknown = steps.find((step) => !(COMPUTER_STEP_ACTIONS as readonly string[]).includes(String(step.action)));
      if (unknown) return deny(`Unknown step "${String(unknown.action)}".`);
      if (steps.some((step) => (step.action === "type" || step.action === "set_value") && typeof step.text === "string" && looksLikeSecret(step.text))) {
        refused("refused");
        return deny("Refused by Allkin: a text of that sequence looks like a password, a key or a token. Never type a secret on the user's computer: stop and leave that to them.");
      }
      if (steps.some((step) => step.action === "key" && /\b(alt\+f4|ctrl\+alt\+(del|delete)|win\+l|cmd\+q|cmd\+option\+esc)\b/i.test(String(step.text ?? "")) && steps.length > 1)) {
        return deny("Put a key that closes or locks something (alt+F4, cmd+Q…) in a sequence of its own, so that the user sees it alone on the card.");
      }
    }

    // A sequence of gestures, a file: approved each time, "for this session" never covers them.
    const forSession = COMPUTER_SESSION_TOOL_NAMES.includes(pre.tool_name);
    const approved =
      (forSession && state.approvedTools.has(pre.tool_name)) ||
      (await requestApproval({ command, explanation, riskLevel, tool: pre.tool_name, computer: { id: computer.id }, forSession }));
    if (!approved) {
      refused("refused");
      return deny("Refused by the user. Do not ask the same thing again: ask them what they prefer.");
    }
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse" as const,
        permissionDecision: "allow" as const,
        updatedInput: { ...args, computer: computer.id },
      },
    };
  };
}

/** What a conversation that works in a folder of a computer never does there:
 *  a command started in a folder still reaches the whole disk. */
function outsideFolderWork(folder: ComputerFolder): string {
  return (
    `Refused by Allkin: in this conversation the user confined you to the folder "${folder.name}" of the computer "${folder.computer.name}". ` +
    "You list, read and write files in it — no command, no screen, no browser of that computer, and no other computer. Tell the user what you would need and why; only they can remove the folder."
  );
}

/** The computer that holds the folder, when it can serve it now. */
async function folderComputer(link: ComputerLink, folder: ComputerFolder, named: unknown): Promise<{ computer: ComputerRecord } | { error: string }> {
  const computer = (await link.list()).find((c) => c.id === folder.computer.id);
  const wanted = typeof named === "string" ? named.trim() : "";
  if (wanted && wanted !== folder.computer.id && wanted.toLowerCase() !== (computer?.name ?? folder.computer.name).toLowerCase()) return { error: outsideFolderWork(folder) };
  if (!computer) return { error: `The computer "${folder.computer.name}", which holds the work folder of this conversation, is not reachable now (Allkin Client closed or locked on it). Tell the user; do not retry on your own.` };
  if (!computer.capabilities.folders) return { error: `The settings of Allkin Client on "${computer.name}" no longer let agents work in a folder. Tell the user; never try another way.` };
  return { computer };
}

/** The card's side of a conversation confined to a folder of a computer:
 *  listing and reading in it ask nothing — the choice of the folder was the
 *  grant —, a write is a card each time, everything else is refused. */
async function validateInFolder(
  link: ComputerLink,
  sessionPath: string,
  folder: ComputerFolder,
  access: ComputerFolderAccess,
  requestApproval: ComputerApprovalRequester,
  tool: string,
  args: Record<string, unknown>
) {
  if (!COMPUTER_FILE_TOOL_NAMES.includes(tool)) return deny(outsideFolderWork(folder));
  const at = await folderComputer(link, folder, args.computer);
  if ("error" in at) return deny(at.error);
  const { computer } = at;
  const writes = tool === WRITE_COMPUTER_FILE_TOOL_NAME;
  const inside = pathInComputerFolder(args.path, folder, computer.os, writes);
  if ("refused" in inside) return deny(explainFolderRefusal(folder, inside.refused));
  const updatedInput = { ...args, computer: computer.id, path: inside.path };
  const allow = { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const, updatedInput } };
  if (!writes) return allow;
  if (folder.mode === "read") return deny(`Refused: the user gave the folder "${folder.name}" read only. Tell them what you would change; only they can open it to writing.`);
  const command = fileCommand(tool, { ...args, path: folderPathLabel(folder, inside.path) });
  const explanation = typeof args.explanation === "string" ? args.explanation : "";
  const key = writeKey(folder, inside.path, typeof args.content === "string" ? args.content : "");
  if (!(await requestApproval({ command, explanation, riskLevel: "moyen", tool, computer: { id: computer.id }, forSession: false }))) {
    appendHistoryEvent(sessionPath, { type: "command", timestamp: new Date().toISOString(), command, explanation, risk_level: "moyen", status: "refused", computer: { id: computer.id, name: computer.name } });
    return deny("Refused by the user. Do not ask the same thing again: ask them what they prefer.");
  }
  access.approvedWrites.add(key);
  return allow;
}

/** The computer a call names, or the only one reachable. */
async function resolveComputer(link: ComputerLink, named: unknown): Promise<{ computer: ComputerRecord } | { error: string }> {
  const computers = await link.list();
  if (computers.length === 0) {
    return {
      error:
        "No computer of the user is reachable now: Allkin Client is not open on this server, its session is locked, or its " +
        "settings do not let agents reach it. Tell the user; do not retry on your own.",
    };
  }
  const wanted = typeof named === "string" ? named.trim() : "";
  if (!wanted) {
    if (computers.length === 1) return { computer: computers[0] };
    return { error: `Several computers are reachable: name one with \`computer\` — ${computers.map((c) => `"${c.id}" (${c.name})`).join(", ")}.` };
  }
  const found = computers.find((c) => c.id === wanted) ?? computers.find((c) => c.name.toLowerCase() === wanted.toLowerCase());
  if (!found) return { error: `No reachable computer is named "${wanted}". Call list_computers to see which are.` };
  return { computer: found };
}

/** Why a request got nothing, for the model: the code, then what to do. */
function explainFailure(computer: ComputerRecord, reply: ComputerReply): string {
  const code = reply.code ?? "failed";
  const why: Record<ComputerFailureCode, string> = {
    offline: "the computer is not reachable now (Allkin Client closed, locked, or shown on another server). Tell the user; do not retry on your own.",
    disconnected: "the computer disconnected while the request ran, and its result is lost. Tell the user before doing anything again.",
    cancelled: "the request was cancelled (the turn was stopped).",
    timeout: "the request took longer than allowed and was cancelled on the computer. Partial output follows when there is some.",
    forbidden:
      "the settings of Allkin Client on that computer forbid this kind of action for the agents of this server. The user sets that level in Allkin Client (Manage servers): tell them, never try another way.",
    "confirm-refused": "the person in front of the computer refused it. Do not retry; ask what they prefer.",
    locked: "the session of the computer is locked: nothing runs until the user unlocks it.",
    "user-active": "the person at the computer moved the mouse or typed: the gestures are suspended. Stop, tell the user, and wait for them to say they are done.",
    "secure-desktop": "the computer shows a system prompt (UAC, a password) or a protected frame that no gesture reaches: only the person at the PC can act there. Wait for them.",
    "no-display": "no display can be captured now (no session shown, a sleeping screen).",
    "no-browser": "no Chrome, Edge, Brave or Chromium was found on that computer.",
    busy: "a browser of an agent is already open on that computer.",
    "stale-ref": "an element of that step belongs to an older tree, or left the window. Read the tree again and use its refs.",
    "not-found": "the path does not exist on the computer.",
    outside: "the path leaves the folder the user chose, by itself or through a link: nothing outside it is reachable. Never try another way; tell the user if you need something elsewhere.",
    protected: "a place of keys or passwords, or a file the system runs by itself: out of reach even inside the folder. Tell the user; never try another way.",
    "read-only": "the user gave that folder read only. Tell them what you would change; only they can open it to writing.",
    "scope-gone": "that folder is no longer given to this conversation on the computer (taken back, moved, or its disk is not there). Tell the user: they choose it again.",
    "too-large": "the file is larger than what one call may carry (read a part of it, or write it in pieces).",
    unsupported: "this version of Allkin Client does not serve this kind of request.",
    failed: `the client reported an error${reply.message ? `: ${reply.message}` : "."}`,
  };
  return `The computer "${computer.name}" did not do it — ${code}: ${why[code] ?? why.failed}`;
}

function cutForModel(text: string): string {
  if (text.length <= COMPUTER_LIMITS.outputForModelChars) return text;
  return text.slice(0, COMPUTER_LIMITS.outputForModelChars) + `\n… (${text.length - COMPUTER_LIMITS.outputForModelChars} more characters, kept in the conversation)`;
}

function describe(c: ComputerRecord): string {
  const can = [
    c.capabilities.commands ? "commands" : "",
    c.capabilities.files ? "files" : c.capabilities.folders ? "files of a folder the user chooses for the conversation" : "",
    c.capabilities.admin ? "administrator (the system's own prompt, answered by the person at the PC)" : "",
    c.capabilities.screenView ? "screen (view)" : "",
    c.capabilities.screenControl ? "screen (control)" : "",
    c.capabilities.browser ? "browser (its Chrome, through the browser_* tools with `where` set to this id)" : "",
  ].filter(Boolean);
  return `- id "${c.id}": ${c.name}${c.reconnecting ? " (reconnecting: a request waits up to 30 s for it)" : ""} — ${c.os}${c.osVersion ? ` ${c.osVersion}` : ""}${c.user ? `, session of ${c.user}` : ""}${c.display ? `, display ${c.display}` : ""}; allows: ${can.length ? can.join(", ") : "nothing (the level set in Allkin Client forbids every action)"}`;
}

export interface ComputersToolOptions {
  link: ComputerLink;
  sessionPath: string;
  /** Who asks: shown by the client in its notification and its confirmation window. */
  agent: { id: string; name: string };
  /** The screen tools (lot 3): the second switch of the right. */
  screen?: boolean;
  /** Shared with the hook: the names of the refs of each computer's last tree. */
  refNames?: ComputerRefNames;
  /** The folder of a computer this conversation is confined to, read at each call. */
  folder?: ComputerFolderAccess;
  /** The agent's data/ folder: the screenshots go in its screens/ subfolder. */
  dataDir: string;
  /** A screenshot taken: shown in the thread at once, like a generated image. */
  onImage?: (record: ImageRecord, timestamp: string) => void;
  /** Shown in the thread at once, like a command of the machine (agent-worker.ts). */
  onExecuted?: (record: CommandExecutedRecord & { computer: { id: string; name: string } }) => void;
}

export function createComputersMcpServer(options: ComputersToolOptions) {
  const { link, sessionPath, agent, dataDir } = options;

  const target = (c: ComputerRecord) => ({ kind: "computer" as const, id: c.id, name: c.name });
  /* What every request carries for the person at the PC: who asks, why, and
     the words of the card (`label`) — the page matches them with the card it
     approved in the same window (`approvedHere`), the client shows them. */
  const forClient = (label: string, explanation: string | undefined) => ({ agent, label, ...(explanation ? { explanation } : {}) });

  /* Where a file tool acts, checked again here — the hook spoke a moment ago,
     and the user may have changed the folder since: in the folder of the
     conversation (a relative path and the client's scope), or on the whole
     computer when there is none. */
  type FilePlace = { computer: ComputerRecord; args: Record<string, unknown>; label: string };
  const placeOf = async (args: { computer?: string; path: string; content?: string }): Promise<FilePlace | { error: string }> => {
    const folder = options.folder?.current() ?? null;
    if (!folder) {
      const resolved = await resolveComputer(link, args.computer);
      if ("error" in resolved) return resolved;
      if (!resolved.computer.capabilities.files) return { error: "Refused: no folder of that computer is given to this conversation any more. Tell the user." };
      return { computer: resolved.computer, args: { path: args.path }, label: args.path };
    }
    const at = await folderComputer(link, folder, args.computer);
    if ("error" in at) return at;
    const writes = args.content !== undefined;
    const inside = pathInComputerFolder(args.path, folder, at.computer.os, writes);
    if ("refused" in inside) return { error: explainFolderRefusal(folder, inside.refused) };
    if (writes && (folder.mode === "read" || !options.folder!.approvedWrites.delete(writeKey(folder, inside.path, args.content ?? "")))) {
      return { error: "Refused: the folder of this conversation changed since the user approved this write. Read where you work now, then ask again." };
    }
    return { computer: at.computer, args: { scope: folder.scope, path: inside.path }, label: folderPathLabel(folder, inside.path) };
  };
  const refusal = (error: string) => ({ content: [{ type: "text" as const, text: error }], isError: true });

  const listTool = tool(
    "list_computers",
    "Lists the user's computers reachable right now — each one a PC where Allkin Client is open on this server and lets " +
      "agents act, with its system and what its settings allow. Call it first: a computer that is not listed cannot be " +
      "reached, and the user is the one who opens it (Allkin Client, Manage servers). Nothing to approve.",
    {},
    async () => {
      const computers = await link.list();
      const text = computers.length
        ? `Computers reachable now:\n${computers.map(describe).join("\n")}`
        : "No computer of the user is reachable now: Allkin Client is not open on this server, its session is locked, or its settings do not let agents reach it. Tell the user; do not retry on your own.";
      return { content: [{ type: "text" as const, text }] };
    }
  );

  const infoTool = tool(
    "computer_info",
    "The facts of one of the user's computers, read natively (no command): system and version, architecture, memory, " +
      "disks, battery, network, display server, the package managers found (winget, choco, scoop; brew, mas; apt, dnf, pacman, " +
      "zypper, flatpak, snap), whether the session has administrator rights, the shell. Read it before acting: it tells " +
      "which commands fit. Nothing to approve.",
    { computer: z.string().optional().describe("The id of the computer (from list_computers). Optional when one is reachable.") },
    async (args) => {
      const resolved = await resolveComputer(link, args.computer);
      if ("error" in resolved) return { content: [{ type: "text" as const, text: resolved.error }], isError: true };
      const reply = await link.call(resolved.computer.id, "info", forClient("info", undefined));
      if (!reply.ok) return { content: [{ type: "text" as const, text: explainFailure(resolved.computer, reply) }], isError: true };
      return { content: [{ type: "text" as const, text: `${describe(resolved.computer)}\n${cutForModel(JSON.stringify(reply.result ?? {}, null, 2))}` }] };
    }
  );

  const runTool = tool(
    "run_on_computer",
    "Runs a shell command on one of the user's computers — PowerShell on Windows, zsh on macOS, the user's shell on Linux —, " +
      "from the home folder of the session, nothing interactive. Calling this tool is how you ask: the user sees an approval " +
      "card (the computer, the command, your explanation, the risk) and the command runs only if they accept; the person at " +
      "the computer may have to confirm there too, and an administrator command opens the system's own prompt, which only " +
      "they can answer. Do not ask for permission in prose before calling it. Prefer the package manager of the system to a " +
      "download, with its silent options; never a shutdown (the PC would not be switched back on), never a download run in one go. " +
      "Always give a clear explanation in plain language and an honest risk level.",
    {
      computer: z.string().optional().describe("The id of the computer (from list_computers). Optional when one is reachable."),
      command: z.string().describe("The exact command, for the shell of that system"),
      explanation: z.string().describe("Plain-language explanation of what the command does, for the user"),
      risk_level: z.enum(["faible", "moyen", "élevé"]).describe("faible (low), moyen (medium) or élevé (high)"),
      admin: z.boolean().optional().describe("Run as administrator / root, through the system's own prompt on the computer (UAC, the macOS dialog, polkit). Only when the command needs it."),
      timeout_seconds: z.number().int().min(1).max(1800).optional().describe("How long to wait, 300 by default, 1800 at most (an installation)"),
    },
    async (args) => {
      // A folder given while the card waited: the conversation is confined from now on.
      const confined = options.folder?.current();
      if (confined) return refusal(outsideFolderWork(confined));
      const resolved = await resolveComputer(link, args.computer);
      if ("error" in resolved) return { content: [{ type: "text" as const, text: resolved.error }], isError: true };
      const computer = resolved.computer;
      const timeoutMs = (args.timeout_seconds ?? COMPUTER_LIMITS.runTimeoutMs / 1000) * 1000;
      const reply = await link.call(computer.id, "run", {
        command: args.command,
        admin: args.admin === true,
        timeoutMs,
        risk: args.risk_level,
        ...forClient(args.command, args.explanation),
      });
      const timestamp = new Date().toISOString();
      const result = (reply.result ?? null) as ComputerRunResult | null;
      const output = result ? `${result.stdout ?? ""}${result.stderr ? (result.stdout ? "\n" : "") + result.stderr : ""}` : "";
      if (!reply.ok) {
        logEvent("computer.command.refused", {
          target: target(computer),
          data: { command: args.command, reason: reply.code ?? "failed", risk: args.risk_level, admin: args.admin === true },
        });
        // What ran before a timeout stays in the thread, like any command.
        if (result) {
          appendHistoryEvent(sessionPath, {
            type: "command",
            timestamp,
            command: args.command,
            explanation: args.explanation,
            risk_level: args.risk_level,
            status: "validated",
            output,
            exitCode: null,
            computer: { id: computer.id, name: computer.name },
          });
          options.onExecuted?.({ timestamp, command: args.command, explanation: args.explanation, riskLevel: args.risk_level, output, exitCode: null, computer: { id: computer.id, name: computer.name } });
        }
        const text = explainFailure(computer, reply) + (result && output ? `\n--- partial output ---\n${cutForModel(output)}` : "");
        return { content: [{ type: "text" as const, text }], isError: true };
      }
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp,
        command: args.command,
        explanation: args.explanation,
        risk_level: args.risk_level,
        status: "validated",
        output,
        exitCode: result?.exitCode ?? null,
        computer: { id: computer.id, name: computer.name },
      });
      logEvent("computer.command", {
        target: target(computer),
        data: { command: args.command, exitCode: result?.exitCode ?? null, risk: args.risk_level, admin: args.admin === true, ...(result?.truncated ? { truncated: true } : {}) },
      });
      options.onExecuted?.({ timestamp, command: args.command, explanation: args.explanation, riskLevel: args.risk_level, output, exitCode: result?.exitCode ?? null, computer: { id: computer.id, name: computer.name } });
      const text =
        `Computer: ${computer.name} (${computer.os})\nExit code: ${result?.exitCode ?? "none"}${result?.truncated ? " (output cut)" : ""}\n` +
        `--- stdout ---\n${cutForModel(result?.stdout ?? "")}\n--- stderr ---\n${cutForModel(result?.stderr ?? "")}`;
      return { content: [{ type: "text" as const, text }] };
    }
  );

  const fileRecord = (computer: ComputerRecord, command: string, explanation: string, output: string, risk: RiskLevel) => {
    const timestamp = new Date().toISOString();
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp,
      command,
      explanation,
      risk_level: risk,
      status: "validated",
      output,
      exitCode: 0,
      computer: { id: computer.id, name: computer.name },
    });
    options.onExecuted?.({ timestamp, command, explanation, riskLevel: risk, output, exitCode: 0, computer: { id: computer.id, name: computer.name } });
  };

  const readTool = tool(
    "read_computer_file",
    "Reads a text file on one of the user's computers (absolute path — or relative to the folder of that computer the user " +
      "gave this conversation —, 1 MB at most per call; `offset` and `limit` in " +
      "characters for a part of it). The user approves it on a card, but in that folder. Never the folders Allkin Client keeps out of reach " +
      "(browser profiles, password managers, the keychain): the client refuses them.",
    {
      computer: z.string().optional().describe("The id of the computer (from list_computers). Optional when one is reachable."),
      path: z.string().describe("Path of the file: absolute, or relative to the folder the user gave this conversation on that computer"),
      explanation: z.string().optional().describe("Why you read it, for the user"),
      offset: z.number().int().min(0).optional().describe("Start at this character"),
      limit: z.number().int().min(1).optional().describe("At most this many characters"),
    },
    async (args) => {
      const place = await placeOf({ computer: args.computer, path: args.path });
      if ("error" in place) return refusal(place.error);
      const { computer, label } = place;
      const reply = await link.call(computer.id, "readFile", { ...place.args, offset: args.offset, limit: args.limit, ...forClient(`read ${label}`, args.explanation) });
      if (!reply.ok) {
        logEvent("computer.command.refused", { target: target(computer), data: { command: `read ${label}`, reason: reply.code ?? "failed" } });
        return { content: [{ type: "text" as const, text: explainFailure(computer, reply) }], isError: true };
      }
      const result = reply.result as ComputerFileResult;
      logEvent("computer.file.read", { target: target(computer), data: { path: label, bytes: result.size } });
      fileRecord(computer, `read ${label}`, args.explanation ?? "", `${result.size} B${result.truncated ? ", cut" : ""}`, "faible");
      return { content: [{ type: "text" as const, text: `${label} on ${computer.name} (${result.size} B${result.truncated ? ", cut" : ""}):\n${result.content}` }] };
    }
  );

  const listFolderTool = tool(
    "list_computer_folder",
    "Lists a folder on one of the user's computers (absolute path — or relative to the folder of that computer the user gave " +
      "this conversation, an empty path for that folder itself): name, kind, size, last change of each entry. The user " +
      "approves it on a card, but in that folder.",
    {
      computer: z.string().optional().describe("The id of the computer (from list_computers). Optional when one is reachable."),
      path: z.string().describe("Path of the folder: absolute, or relative to the folder the user gave this conversation on that computer"),
      explanation: z.string().optional().describe("Why you list it, for the user"),
    },
    async (args) => {
      const place = await placeOf({ computer: args.computer, path: args.path });
      if ("error" in place) return refusal(place.error);
      const { computer, label } = place;
      const reply = await link.call(computer.id, "listFolder", { ...place.args, ...forClient(`ls ${label}`, args.explanation) });
      if (!reply.ok) {
        logEvent("computer.command.refused", { target: target(computer), data: { command: `ls ${label}`, reason: reply.code ?? "failed" } });
        return { content: [{ type: "text" as const, text: explainFailure(computer, reply) }], isError: true };
      }
      const result = reply.result as ComputerFolderResult;
      logEvent("computer.file.read", { target: target(computer), data: { path: label, entries: result.entries.length, folder: true } });
      fileRecord(computer, `ls ${label}`, args.explanation ?? "", `${result.entries.length} entries`, "faible");
      const lines = result.entries.map((e) => `${e.kind === "folder" ? "d" : e.kind === "link" ? "l" : "-"} ${e.name}${e.size !== undefined ? ` (${e.size} B)` : ""}${e.modified ? ` ${e.modified}` : ""}${e.protected ? " (out of reach)" : ""}`);
      return { content: [{ type: "text" as const, text: `${label} on ${computer.name}: ${result.entries.length} entries\n${cutForModel(lines.join("\n"))}` }] };
    }
  );

  const writeTool = tool(
    "write_computer_file",
    "Writes a text file on one of the user's computers (absolute path — or relative to the folder of that computer the user " +
      "gave this conversation —, 20 MB at most; the folders are created, an existing " +
      "file is replaced — the client keeps a copy of what it replaces). The user approves it on a card. Never a program to " +
      "run at once: a file is written, nothing is executed.",
    {
      computer: z.string().optional().describe("The id of the computer (from list_computers). Optional when one is reachable."),
      path: z.string().describe("Path of the file: absolute, or relative to the folder the user gave this conversation on that computer"),
      content: z.string().describe("The whole content of the file"),
      explanation: z.string().describe("What the file is for, for the user"),
    },
    async (args) => {
      if (Buffer.byteLength(args.content) > COMPUTER_LIMITS.writeBytes) {
        return { content: [{ type: "text" as const, text: `Refused: ${Buffer.byteLength(args.content)} bytes, more than ${COMPUTER_LIMITS.writeBytes} in one call. Write it in pieces.` }], isError: true };
      }
      const place = await placeOf({ computer: args.computer, path: args.path, content: args.content });
      if ("error" in place) return refusal(place.error);
      const { computer, label } = place;
      const reply = await link.call(computer.id, "writeFile", {
        ...place.args,
        content: args.content,
        ...forClient(`write ${label} (${Buffer.byteLength(args.content)} B)`, args.explanation),
      });
      if (!reply.ok) {
        logEvent("computer.command.refused", { target: target(computer), data: { command: `write ${label}`, reason: reply.code ?? "failed" } });
        return { content: [{ type: "text" as const, text: explainFailure(computer, reply) }], isError: true };
      }
      const result = reply.result as ComputerWriteResult;
      logEvent("computer.file.written", { target: target(computer), data: { path: label, bytes: result.bytes } });
      fileRecord(computer, `write ${label} (${result.bytes} B)`, args.explanation, `${result.bytes} B written`, "moyen");
      return { content: [{ type: "text" as const, text: `${label} written on ${computer.name}: ${result.bytes} B.` }] };
    }
  );

  /* ---- The screen (lot 3, accessibility first) ----
     `computer_look` reads: the active window's tree of elements (the
     system's accessibility, as text, each element a ref), a text found on
     screen (the system's OCR, a ref too), a capture as an image — the last
     resort. `computer_act` plays a short sequence of gestures on refs, menus,
     applications, keys — pixels only after a capture —, then hands back the
     tree, or a capture, so the next step starts from what is there now.
     Reading may be approved for the session; a sequence, each time. */
  const refNames: ComputerRefNames = options.refNames ?? new Map();
  const lastShots = new Map<string, { display: number; width: number; height: number; scale: number }>();

  const noteTree = (computer: ComputerRecord, tree: ComputerUiTreeResult) => {
    const names = new Map<string, string>();
    for (const node of tree.nodes) names.set(node.ref, `${node.role}${node.name ? ` "${node.name.slice(0, 40)}"` : ""}`);
    refNames.set(computer.id, names);
  };

  /** The tree as the model reads it: one line an element, indented by depth. */
  const treeText = (computer: ComputerRecord, tree: ComputerUiTreeResult): string => {
    const lines = tree.nodes.map((n) => {
      const states = n.states?.length ? ` (${n.states.join(", ")})` : "";
      const value = n.value ? ` = "${n.value}"` : "";
      return `${"  ".repeat(Math.min(n.depth, 12))}[${n.ref}] ${n.role}${n.name ? ` "${n.name}"` : ""}${value}${states}`;
    });
    let text = `Window "${tree.window}" (app: ${tree.app}) on ${computer.name}: ${tree.nodes.length} elements${tree.truncated ? ", pruned" : ""}. Refs are valid until the next tree.\n${lines.join("\n")}`;
    if (text.length > COMPUTER_LIMITS.uiTreeChars) text = text.slice(0, COMPUTER_LIMITS.uiTreeChars) + "\n… (cut: read a smaller part, or look for a text)";
    return text;
  };

  /** A capture saved, shown in the thread, logged; its content for the model. */
  const keepShot = (computer: ComputerRecord, action: string, shot: ComputerScreenshotResult, start: number) => {
    const bytes = Buffer.from(shot.image, "base64");
    const timestamp = new Date().toISOString();
    const day = timestamp.slice(0, 10);
    const folder = join(dataDir, SCREENSHOTS_DIR_NAME, day);
    mkdirSync(folder, { recursive: true });
    const ext = shot.mimeType === "image/png" ? "png" : shot.mimeType === "image/webp" ? "webp" : "jpg";
    const name = `${timestamp.replace(/[:.]/g, "-")}-${computer.id}.${ext}`;
    writeFileSync(join(folder, name), bytes, { mode: 0o600 });
    const record: ImageRecord = {
      path: `${SCREENSHOTS_DIR_NAME}/${day}/${name}`,
      prompt: "",
      model: "",
      serviceLabel: computer.name,
      shape: shot.width >= shot.height ? "landscape" : "portrait",
      bytes: bytes.length,
      durationMs: Date.now() - start,
      screenshot: { computer: { id: computer.id, name: computer.name }, action, display: shot.display, width: shot.width, height: shot.height, scale: shot.scale },
    };
    try {
      appendHistoryEvent(sessionPath, { type: "image", timestamp, image: record });
    } catch {
      // The trace never fails the capture.
    }
    options.onImage?.(record, timestamp);
    // A zoom does not move the coordinate space: the pixel steps keep the last full capture's.
    if (action !== "zoom") lastShots.set(computer.id, { display: shot.display, width: shot.width, height: shot.height, scale: shot.scale });
    return [
      { type: "image" as const, data: shot.image, mimeType: shot.mimeType },
      {
        type: "text" as const,
        text:
          `${action === "zoom" ? "Zoom" : "Screenshot"} of ${computer.name}, display ${shot.display}${shot.displays ? ` of ${shot.displays}` : ""}: ${shot.width}×${shot.height} px.` +
          (action === "zoom" ? " The pixel steps keep the coordinates of the last full screenshot." : " The pixel steps (click_at, drag) take the coordinates of this image."),
      },
    ];
  };

  /** A look or a sequence in the thread, like a command: its words and what came back. */
  const record = (computer: ComputerRecord, label: string, explanation: string, output: string, risk: RiskLevel) => {
    const timestamp = new Date().toISOString();
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp,
      command: label,
      explanation,
      risk_level: risk,
      status: "validated",
      output: output.slice(0, COMPUTER_LIMITS.outputForModelChars),
      exitCode: 0,
      computer: { id: computer.id, name: computer.name },
    });
    options.onExecuted?.({ timestamp, command: label, explanation, riskLevel: risk, output: output.slice(0, COMPUTER_LIMITS.outputForModelChars), exitCode: 0, computer: { id: computer.id, name: computer.name } });
  };

  const lookTool = tool(
    "computer_look",
    "Reads the screen of one of the user's computers, when its settings allow it (list_computers says). " +
      "`tree` (start here): the elements of the active window — or of the application named in `app` — as text, " +
      "one line each, `[e12] button \"Next\" (disabled)`; act on them with computer_act by their ref. `find_text`: " +
      "where a text shows on screen (the system's text recognition), for what the tree does not hold — a ref `t3` " +
      "to act on. `screenshot`: the screen as an image, the last resort (costly, approximate); `zoom`: a region of it " +
      "at full size. Submitted to the user on a card; it may be approved for the rest of the session.",
    {
      computer: z.string().optional().describe("The id of the computer (from list_computers). Optional when one is reachable."),
      action: z.enum(["tree", "find_text", "screenshot", "zoom"]),
      app: z.string().optional().describe("tree: the application whose front window to read; the active window when absent"),
      text: z.string().optional().describe("find_text: the text to look for (part of a word is enough)"),
      display: z.number().int().min(0).optional().describe("screenshot: which display, 0 = the main one"),
      region: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe("zoom: [x, y, width, height] in the pixels of the last screenshot"),
      explanation: z.string().optional().describe("What you look for, for the user"),
    },
    async (args) => {
      // A folder given while the card waited: the conversation is confined from now on.
      const confined = options.folder?.current();
      if (confined) return refusal(outsideFolderWork(confined));
      const resolved = await resolveComputer(link, args.computer);
      if ("error" in resolved) return { content: [{ type: "text" as const, text: resolved.error }], isError: true };
      const computer = resolved.computer;
      const label = lookLabel(args as Record<string, unknown>);
      const start = Date.now();
      const fail = (reply: ComputerReply) => {
        logEvent("computer.command.refused", { target: target(computer), data: { command: label, reason: reply.code ?? "failed" } });
        return { content: [{ type: "text" as const, text: explainFailure(computer, reply) }], isError: true };
      };
      if (args.action === "tree") {
        const reply = await link.call(computer.id, "uiTree", { ...(args.app ? { app: args.app } : {}), maxNodes: COMPUTER_LIMITS.uiNodes, ...forClient(label, args.explanation) });
        if (!reply.ok) return fail(reply);
        const tree = reply.result as ComputerUiTreeResult;
        noteTree(computer, tree);
        const text = treeText(computer, tree);
        logEvent("computer.screen", { target: target(computer), data: { action: "tree", elements: tree.nodes.length } });
        record(computer, label, args.explanation ?? "", text, "faible");
        return { content: [{ type: "text" as const, text }] };
      }
      if (args.action === "find_text") {
        const reply = await link.call(computer.id, "findText", { text: args.text ?? "", display: args.display ?? 0, ...forClient(label, args.explanation) });
        if (!reply.ok) return fail(reply);
        const found = reply.result as ComputerFindTextResult;
        const names = refNames.get(computer.id) ?? new Map<string, string>();
        for (const m of found.matches) names.set(m.ref, `text "${m.text.slice(0, 40)}"`);
        refNames.set(computer.id, names);
        const text = found.matches.length
          ? `On ${computer.name}, "${args.text}" shows ${found.matches.length} time(s):\n${found.matches.map((m) => `[${m.ref}] "${m.text}"`).join("\n")}\nAct on them with computer_act by their ref.`
          : `"${args.text}" does not show on the screen of ${computer.name}.`;
        logEvent("computer.screen", { target: target(computer), data: { action: "find_text", matches: found.matches.length } });
        record(computer, label, args.explanation ?? "", text, "faible");
        return { content: [{ type: "text" as const, text }] };
      }
      const previous = lastShots.get(computer.id);
      const reply = await link.call(computer.id, "screenshot", {
        display: args.display ?? previous?.display ?? 0,
        ...(args.action === "zoom" && args.region ? { region: args.region, from: previous } : {}),
        maxWidth: COMPUTER_LIMITS.screenshotMaxWidth,
        ...forClient(label, args.explanation),
      });
      if (!reply.ok) return fail(reply);
      const shot = reply.result as ComputerScreenshotResult;
      if (!shot.image || !shot.width || !shot.height) {
        return { content: [{ type: "text" as const, text: `The computer "${computer.name}" sent no usable capture (empty, or larger than ${COMPUTER_LIMITS.screenshotBytes} bytes).` }], isError: true };
      }
      logEvent("computer.screen", { target: target(computer), data: { action: args.action, display: shot.display, width: shot.width, height: shot.height } });
      return { content: keepShot(computer, args.action, shot, start) };
    }
  );

  const stepSchema = z.object({
    action: z.enum(COMPUTER_STEP_ACTIONS as unknown as [string, ...string[]]),
    ref: z.string().optional().describe("The element: a ref of the last tree (e12) or of a text found (t3)"),
    text: z.string().optional().describe("set_value, type: the text; key: ctrl+s, Return, Escape, Tab…"),
    path: z.array(z.string()).optional().describe("menu: the path in the menu bar, [\"File\", \"Export…\"]"),
    name: z.string().optional().describe("open_app: the application's name"),
    x: z.number().optional(),
    y: z.number().optional(),
    x0: z.number().optional(),
    y0: z.number().optional(),
    direction: z.enum(["up", "down", "left", "right"]).optional(),
    amount: z.number().int().min(1).max(20).optional(),
    ms: z.number().int().min(0).max(COMPUTER_LIMITS.waitMaxMs).optional(),
  });

  const actTool = tool(
    "computer_act",
    "Plays a short sequence of gestures (1 to 8) on one of the user's computers, when its settings allow it. By ref " +
      "from the last tree or text found: `click`, `double_click`, `right_click`, `set_value` (fills a field with `text`), " +
      "`focus`, `toggle` (a check box), `expand`, `select` (an item of a list), `scroll`. Without ref: `menu` (`path` in " +
      "the menu bar), `open_app` (`name`), `type` (`text` where the focus is), `key` (`text`: ctrl+s, Return, Escape…), " +
      "`wait` (`ms`). In pixels of the last screenshot, the last resort: `click_at`, `double_click_at`, `right_click_at`, " +
      "`drag`. `then` says what comes back once played: `tree` (default: the window as it is now, new refs), " +
      "`screenshot`, or `none`. The user approves the sequence on one card, each time: keep it short and predictable, " +
      "one intention per sequence. Never type a password. If the person at the computer takes over (user-active), stop.",
    {
      computer: z.string().optional().describe("The id of the computer (from list_computers). Optional when one is reachable."),
      steps: z.array(stepSchema).min(1).max(COMPUTER_LIMITS.actSteps),
      then: z.enum(["tree", "screenshot", "none"]).optional(),
      explanation: z.string().describe("What the sequence does, in one sentence, for the user"),
    },
    async (args) => {
      // A folder given while the card waited: the conversation is confined from now on.
      const confined = options.folder?.current();
      if (confined) return refusal(outsideFolderWork(confined));
      const resolved = await resolveComputer(link, args.computer);
      if ("error" in resolved) return { content: [{ type: "text" as const, text: resolved.error }], isError: true };
      const computer = resolved.computer;
      const label = actLabel(args as unknown as Record<string, unknown>, refNames.get(computer.id));
      const start = Date.now();
      const steps = args.steps as ComputerStep[];
      const pixels = steps.some((step) => PIXEL_STEPS.has(step.action) || (step.action === "scroll" && !step.ref && step.x !== undefined));
      const last = lastShots.get(computer.id);
      if (pixels && !last) {
        return { content: [{ type: "text" as const, text: "Take a screenshot first: the pixel steps take the coordinates of the last screenshot of that computer." }], isError: true };
      }
      const then = args.then ?? "tree";
      const reply = await link.call(computer.id, "act", {
        steps: steps.map((step) => (step.action === "wait" ? { ...step, ms: Math.min(step.ms ?? 500, COMPUTER_LIMITS.waitMaxMs) } : step)),
        then,
        ...(pixels && last ? { image: last } : {}),
        ...(then === "screenshot" ? { maxWidth: COMPUTER_LIMITS.screenshotMaxWidth } : {}),
        ...forClient(label, args.explanation),
      });
      const done = (reply.result as { done?: number } | undefined)?.done ?? (reply.ok ? steps.length : 0);
      logEvent("computer.screen", { target: target(computer), data: { action: "act", steps: steps.length, done, ...(reply.ok ? {} : { reason: reply.code ?? "failed" }) } });
      if (!reply.ok) {
        record(computer, label, args.explanation, `${done}/${steps.length} — ${reply.code ?? "failed"}`, "moyen");
        return { content: [{ type: "text" as const, text: `${explainFailure(computer, reply)}\n${done} of ${steps.length} steps were played before.` }], isError: true };
      }
      const result = reply.result as ComputerActResult;
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
        { type: "text", text: `Played ${result.done} of ${steps.length} steps on ${computer.name}.` },
      ];
      let output = `${result.done}/${steps.length}`;
      if (result.tree) {
        noteTree(computer, result.tree);
        const text = treeText(computer, result.tree);
        content.push({ type: "text", text });
        output += `\n${text}`;
      }
      record(computer, label, args.explanation, output, "moyen");
      if (result.screenshot?.image) content.push(...keepShot(computer, "act", result.screenshot, start));
      if (!result.tree && !result.screenshot) content.push({ type: "text", text: "Check the result with computer_look before the next sequence." });
      return { content };
    }
  );

  return createSdkMcpServer({
    name: COMPUTERS_SERVER_NAME,
    version: "1.0.0",
    tools: [listTool, infoTool, runTool, readTool, listFolderTool, writeTool, ...(options.screen ? [lookTool, actTool] : [])],
  });
}
