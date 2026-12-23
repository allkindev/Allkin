/**
 * What travels between Allkin and one of the user's computers (2026-10-28).
 *
 * The computer is Allkin Client, the owner's desktop app (Tauri), showing the
 * interface of this server: the page it shows holds the activity websocket
 * (/ws/activity), declares the computer on it (`computer_hello`) and relays
 * every request to `window.allkinClient.remote`, the client's native side,
 * which executes — or refuses, by the level the user set for this server in
 * the client ("the wall of the PC"). Nothing is paired, nothing is kept: a
 * computer is reachable while Allkin Client is open on this server and
 * unlocked, and gone the moment it is not.
 *
 * Shared by the server (server/computers.ts), the worker (computers-tool.ts)
 * and, in spirit, the page (web/app.js) and the client (the contract doc).
 * Plain data, no code: the file is imported from both processes.
 */

/** What the computer's level lets agents do. All false = nothing reachable. */
export interface ComputerCapabilities {
  /** Run a command in the shell of the system. */
  commands: boolean;
  /** Read, list and write files anywhere the client leaves in reach: the
   *  user's own choice in the client, off by default since `remoteVersion` 4. */
  files: boolean;
  /** Read, list and write in the folders the user chose, and only there
   *  (`remoteVersion` 4, computer-folder.ts): requests carry a `scope`. */
  folders: boolean;
  /** Run a command as administrator (the system's own prompt, on the PC). */
  admin: boolean;
  /** Take a screenshot (lot 3, not served yet). */
  screenView: boolean;
  /** Mouse and keyboard (lot 3, not served yet). */
  screenControl: boolean;
  /** A Chrome of the PC, launched by the client in its "Allkin" profile and
   *  driven by the server through the page (the `cdp` request; lot 2 of the
   *  browser, 2026-11-06, `remoteVersion` 3). */
  browser: boolean;
}

/** What the page declares when Allkin Client lets agents reach this computer. */
export interface ComputerHello {
  /** Stable, given by the client: the same PC in two windows is one computer. */
  id: string;
  /** The machine's name. */
  name: string;
  /** "windows", "macos", "linux" — the client's word, shown as is. */
  os: string;
  osVersion?: string;
  /** The session account the client runs under. */
  user?: string;
  clientVersion?: string;
  /** The version of the `remote` API the client speaks. */
  remoteVersion?: number;
  /** "x11", "wayland", "windows", "macos"…: what the screen tools may expect. */
  display?: string;
  capabilities: ComputerCapabilities;
}

/** A computer as the server lists it. */
export interface ComputerRecord extends ComputerHello {
  connectedAt: string;
  lastActionAt?: string;
  /** Its page's socket dropped a moment ago: a request waits for it to come back (server/computers.ts). */
  reconnecting?: boolean;
}

/** The requests a computer answers. `info`: the facts of the machine, read
 *  natively, no command. `cdp`: opens the Chrome of the PC and its tube (the
 *  browser, lot 2): the result says the tube is open, and the messages of
 *  the protocol then travel as `computer_cdp` both ways until a
 *  `computer_cdp_close`. */
export type ComputerRequestKind = "info" | "run" | "readFile" | "listFolder" | "writeFile" | "uiTree" | "findText" | "screenshot" | "act" | "cdp";

export const COMPUTER_REQUEST_KINDS: readonly ComputerRequestKind[] = ["info", "run", "readFile", "listFolder", "writeFile", "uiTree", "findText", "screenshot", "act", "cdp"];

/* ---- The browser of the PC (lot 2 of the browser, 2026-11-06) ----
   The client launches the Chrome installed on the PC (Chrome, Edge, Brave,
   Chromium: the first found) on a profile "Allkin" of its own with
   `--remote-debugging-pipe` — no port opened on the PC —, and relays the
   messages of the Chrome DevTools Protocol between that pipe and the page:
   `computer_cdp {id, msg}` down (the server speaks) and up (Chrome answers),
   `msg` one message of the protocol as a JSON string. The server drives
   that Chrome exactly as its own (browser/engine.ts, `connectOverCDP` on
   the tube): the client knows no gesture of the browser. The tube ends with
   a `computer_cdp_close` from either side, and with the page's socket. */

/** What the client answers once the tube is open. */
export interface ComputerCdpOpenResult {
  /** "chrome", "edge", "brave", "chromium": what was launched. */
  browser: string;
  version?: string;
}

/** Why the tube closed (`computer_cdp_close` from the client). */
export type ComputerCdpCloseCode = "user-closed" | "failed" | "disconnected";

/* ---- The screen (lot 3, reshaped on 2026-10-28: accessibility first) ----
   The model reads the active window as text — the accessibility tree of the
   system (UI Automation, AX, AT-SPI), each element with a ref — and acts by
   ref; it looks for a text on screen (the system's OCR) when the tree does not
   hold it; it takes a screenshot and clicks in pixels only as a last resort.
   Gestures go in short sequences (`act`), one card for the sequence. */

/** One element of the active window, as the client prunes the tree. */
export interface ComputerUiNode {
  /** `e<N>`: valid until the next tree of that computer (`stale-ref` after). */
  ref: string;
  /** The system's role, lower case: button, edit, checkbox, menuitem, link, text, list, listitem, tab, combobox, window… */
  role: string;
  name?: string;
  value?: string;
  /** disabled, checked, selected, expanded, collapsed, focused, offscreen… */
  states?: string[];
  /** Depth in the tree, 0 = the window. */
  depth: number;
}

export interface ComputerUiTreeResult {
  app: string;
  window: string;
  nodes: ComputerUiNode[];
  /** The client pruned more than `maxNodes`. */
  truncated?: boolean;
}

/** A text found on screen by the system's OCR: a ref `t<N>` the steps act on. */
export interface ComputerTextMatch {
  ref: string;
  text: string;
}

export interface ComputerFindTextResult {
  matches: ComputerTextMatch[];
}

/** One gesture of a sequence. By ref (`e…` from the tree, `t…` from a text
 *  found), by name, or — the last resort — in the pixels of the last screenshot. */
export type ComputerStepAction =
  | "click"
  | "double_click"
  | "right_click"
  | "set_value"
  | "focus"
  | "toggle"
  | "expand"
  | "select"
  | "scroll"
  | "menu"
  | "open_app"
  | "type"
  | "key"
  | "wait"
  | "click_at"
  | "double_click_at"
  | "right_click_at"
  | "drag";

export const COMPUTER_STEP_ACTIONS: readonly ComputerStepAction[] = [
  "click",
  "double_click",
  "right_click",
  "set_value",
  "focus",
  "toggle",
  "expand",
  "select",
  "scroll",
  "menu",
  "open_app",
  "type",
  "key",
  "wait",
  "click_at",
  "double_click_at",
  "right_click_at",
  "drag",
];

export interface ComputerStep {
  action: ComputerStepAction;
  ref?: string;
  /** set_value, type: the text; key: `ctrl+s`, `Return`, `Escape`, `alt+F4`… */
  text?: string;
  /** menu: the path, ["File", "Export…"]. */
  path?: string[];
  /** open_app: the application's name as the system knows it. */
  name?: string;
  /** Pixel steps: in the pixels of the last screenshot (`image` of the request). */
  x?: number;
  y?: number;
  x0?: number;
  y0?: number;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  /** wait: milliseconds, 5,000 at most. */
  ms?: number;
}

/** What the client sends back once the sequence is played: how many steps it
 *  did, then what the agent asked to see (`then`). */
export interface ComputerActResult {
  done: number;
  tree?: ComputerUiTreeResult;
  screenshot?: ComputerScreenshotResult;
}

/** Why a request got no result: the client's codes, and the server's own. */
export type ComputerFailureCode =
  | "offline"
  | "disconnected"
  | "cancelled"
  /* The browser of the PC (lot 2): no Chromium browser found on the PC;
     the tube was already open (one browser per computer at a time). */
  | "no-browser"
  | "busy"
  | "timeout"
  | "forbidden"
  | "confirm-refused"
  | "locked"
  | "not-found"
  | "too-large"
  /* A folder of the PC (computer-folder.ts, `remoteVersion` 4): the path
     leaves it, holds a secret, is written while read only; the folder is
     gone, taken back or unknown to the client. */
  | "outside"
  | "protected"
  | "read-only"
  | "scope-gone"
  | "unsupported"
  /* The screen (lot 3): the person at the PC moved the mouse or typed, the
     secure desktop (UAC) or a DRM frame holds the screen, no display to show. */
  | "user-active"
  | "secure-desktop"
  | "no-display"
  /* An element of an older tree, or one gone from the window. */
  | "stale-ref"
  | "failed";

export interface ComputerRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** The output was cut by the client or the server. */
  truncated?: boolean;
}

export interface ComputerFileResult {
  content: string;
  size: number;
  truncated?: boolean;
}

export interface ComputerFolderEntry {
  name: string;
  kind: "file" | "folder" | "link" | "other";
  size?: number;
  modified?: string;
  /** Shown by its name, never opened: a secret of the folder. */
  protected?: boolean;
}

export interface ComputerFolderResult {
  entries: ComputerFolderEntry[];
}

export interface ComputerWriteResult {
  bytes: number;
}

/** A capture of the screen: the image as the client scaled it (never wider
 *  than `maxWidth`), and the scale from the image's pixels to the screen's. */
export interface ComputerScreenshotResult {
  /** Base64, no data: prefix. */
  image: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  /** Screen pixels per image pixel (1 = full size). */
  scale: number;
  /** The display captured, 0 = the main one. */
  display: number;
  /** How many displays the computer has. */
  displays?: number;
}



/** Where an agent's screenshots of a PC go, under its data/ folder (kept a few days: retention.ts). */
export const SCREENSHOTS_DIR_NAME = "screens";

/** Caps the server applies whatever the client says: what a turn can take. */
export const COMPUTER_LIMITS = {
  /** A command's output kept and shown (the rest is cut, `truncated`). */
  outputChars: 20_000,
  /** What the model reads of it; the whole output stays in the session file. */
  outputForModelChars: 4_000,
  /** A file read in one call. */
  readBytes: 1024 * 1024,
  /** A file written in one call. */
  writeBytes: 20 * 1024 * 1024,
  /** Entries of a folder listed. */
  folderEntries: 2_000,
  runTimeoutMs: 5 * 60_000,
  runTimeoutMaxMs: 30 * 60_000,
  infoTimeoutMs: 20_000,
  fileTimeoutMs: 60_000,
  /** A screenshot's bytes (decoded) and width asked of the client. */
  screenshotBytes: 2 * 1024 * 1024,
  screenshotMaxWidth: 1280,
  screenshotTimeoutMs: 20_000,
  /** The tree of a window: elements kept, and what the model reads of it. */
  uiNodes: 400,
  uiTreeChars: 16_000,
  uiTimeoutMs: 20_000,
  findTextTimeoutMs: 30_000,
  /** Gestures in one sequence, and the time it may take. */
  actSteps: 8,
  actTimeoutMs: 60_000,
  waitMaxMs: 5_000,
  /** Opening the Chrome of the PC: finding it, launching it, the first message. */
  cdpOpenTimeoutMs: 30_000,
  /** One message of the protocol on the tube (a screencast frame is the largest). */
  cdpMessageChars: 4 * 1024 * 1024,
} as const;

/** A string the page and the server accept as one of ours: short, printable. */
export function cleanComputerText(value: unknown, max = 120): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}

export function readCapabilities(value: unknown): ComputerCapabilities {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    commands: v.commands === true,
    files: v.files === true,
    folders: v.folders === true,
    admin: v.admin === true,
    screenView: v.screenView === true,
    screenControl: v.screenControl === true,
    browser: v.browser === true,
  };
}

/** Reads a `computer_hello` as the page sends it; null when it is not one. */
export function readComputerHello(msg: Record<string, unknown>): ComputerHello | null {
  const id = cleanComputerText(msg.id, 80);
  const name = cleanComputerText(msg.name, 80);
  const os = cleanComputerText(msg.os, 20).toLowerCase();
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(id) || !name || !os) return null;
  const capabilities = readCapabilities(msg.capabilities);
  return {
    id,
    name,
    os,
    ...(cleanComputerText(msg.osVersion, 60) ? { osVersion: cleanComputerText(msg.osVersion, 60) } : {}),
    ...(cleanComputerText(msg.user, 60) ? { user: cleanComputerText(msg.user, 60) } : {}),
    ...(cleanComputerText(msg.clientVersion, 30) ? { clientVersion: cleanComputerText(msg.clientVersion, 30) } : {}),
    ...(typeof msg.remoteVersion === "number" && Number.isInteger(msg.remoteVersion) ? { remoteVersion: msg.remoteVersion } : {}),
    ...(cleanComputerText(msg.display, 20) ? { display: cleanComputerText(msg.display, 20).toLowerCase() } : {}),
    capabilities,
  };
}
