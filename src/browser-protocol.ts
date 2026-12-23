/**
 * The browser of the agent (2026-11-04): a Chrome of its own on Allkin's
 * machine, driven by the server (browser/engine.ts), watched live in a tab of
 * Allkin, used by the agent through five tools (browser-tool.ts). Since
 * 2026-11-06 (lot 2) the same engine drives the Chrome of one of the user's
 * PCs, launched by Allkin Client and reached through the page
 * (computers-protocol.ts, the `cdp` request): `where` names the place —
 * "server", or the id of a computer.
 *
 * Shared by the server (browser/engine.ts, server/browser-routes.ts), the
 * worker (browser-tool.ts) and, in spirit, the integration that shows it.
 * Plain data, no code: the file is imported from both processes.
 */

/** The requests the engine answers (one per tool). */
export type BrowserRequestKind = "navigate" | "read" | "act" | "screenshot" | "tabs";

export const BROWSER_REQUEST_KINDS: readonly BrowserRequestKind[] = ["navigate", "read", "act", "screenshot", "tabs"];

/** Where a browser is: Allkin's machine, or one of the user's computers
 *  (Allkin Client, lot 2). `where` of every request: "server" (the default)
 *  or the computer's id. */
export type BrowserPlace = { kind: "server" } | { kind: "computer"; id: string; name: string };

export const BROWSER_SERVER_PLACE = "server";

/** The key of a browser in the engine's registry: the agent, and the computer when it is a PC's. */
export function browserKey(agentId: string, computerId?: string): string {
  return computerId ? `${agentId}@${computerId}` : agentId;
}

/** Why a request got nothing. */
export type BrowserFailureCode =
  /** The browser is not downloaded on this machine (Settings › Browser and computers installs it). */
  | "not-installed"
  /** The browser is downloaded but Chrome closed as it started (a sandbox the system refuses, a missing library): the message says what Chrome wrote. */
  | "start-failed"
  /** As many browsers open as the setting allows; one must close first. */
  | "busy"
  /** The address is on the list of forbidden sites (Settings › Browser and computers). */
  | "forbidden-site"
  /** The address is on the machine's own network, kept out by default. */
  | "blocked-network"
  /** The user took the hand in the live view: the agent waits. */
  | "user-active"
  /** A ref of an older snapshot: read the page again. */
  | "stale-ref"
  /** A dialog of the page (alert, confirm, prompt) waits for an answer. */
  | "dialog"
  | "timeout"
  | "cancelled"
  | "too-large"
  /* The Chrome of a PC (lot 2): the computer is not reachable (Allkin Client
     closed, locked, or its level forbids the browser); no Chromium browser
     on the PC; the user closed the window; the client does not speak the
     `cdp` request; the client's level refused. */
  | "offline"
  | "no-browser"
  | "user-closed"
  | "unsupported"
  | "forbidden"
  | "failed";

/** One gesture of a sequence (`act`), by ref of the last snapshot. */
export const BROWSER_STEP_ACTIONS = ["click", "type", "select", "check", "uncheck", "press", "scroll", "hover", "upload", "dialog", "wait"] as const;
export type BrowserStepAction = (typeof BROWSER_STEP_ACTIONS)[number];

export interface BrowserStep {
  action: BrowserStepAction;
  /** The element (`e12`), for click, type, select, check, uncheck, hover, scroll, upload. */
  ref?: string;
  /** type: the text; dialog: the answer of a prompt. */
  text?: string;
  /** select: the option(s), by their label or value. */
  values?: string[];
  /** press: the key (`Enter`, `Tab`, `Escape`, `Control+a`…). */
  key?: string;
  direction?: "up" | "down";
  /** scroll: how many screens (1 by default). */
  amount?: number;
  /** upload: the file(s), relative to the agent's data/ folder or the shared folder. */
  paths?: string[];
  /** dialog: accept it (true) or dismiss it. */
  accept?: boolean;
  /** wait: milliseconds, waitMaxMs at most. */
  ms?: number;
}

export const BROWSER_LIMITS = {
  /** A snapshot sent to the model (characters). */
  snapshotChars: 16_000,
  /** The text of a page sent to the model, per call. */
  textChars: 20_000,
  actSteps: 8,
  waitMaxMs: 5_000,
  tabs: 5,
  navigateTimeoutMs: 30_000,
  actionTimeoutMs: 10_000,
  screenshotMaxWidth: 1280,
  screenshotBytes: 2_000_000,
  downloadBytes: 100 * 1024 * 1024,
  /** How long a reply waits for a download under way; it goes on after it, told at the next one. */
  downloadWaitMs: 45_000,
  /** What the thread keeps of a result. */
  outputChars: 4_000,
  /** How long a navigation waits for the check of a bot protection to let the browser through, before saying it is blocked. */
  wallWaitMs: 8_000,
  /** The viewport of the agent's browser: what the live view shows. */
  viewport: { width: 1280, height: 800 },
} as const;

export interface BrowserTab {
  index: number;
  url: string;
  title: string;
  active: boolean;
}

/** A dialog of the page waiting for an answer. */
export interface BrowserDialog {
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultValue?: string;
}

/** Who refused the page: a bot wall recognised in what came back (2026-11-06). */
export type BotWallKind = "datadome" | "akamai" | "cloudflare" | "human" | "imperva" | "aws-waf" | "captcha" | "forbidden";

/** The page is not the site's, but the wall of its bot protection: a
 *  challenge, a captcha, or a plain refusal. The agent is told, so that it
 *  stops instead of retrying; the user may answer the challenge themselves
 *  in the live view, or lend the Chrome of their own computer. */
export interface BrowserBlock {
  by: BotWallKind;
  /** The HTTP status of the document, when known. */
  status?: number;
}

export interface BrowserNavigateResult {
  url: string;
  title: string;
  /** The page as text with refs (`[ref=e12]`), once loaded. */
  snapshot: string;
  dialog?: BrowserDialog;
  blocked?: BrowserBlock;
  /** The address was a file, not a page: downloaded (the reply's `downloads`,
   *  once landed), the page shown is still the one before. */
  file?: true;
  /** The PDFs the page shows inside itself. */
  pdfs?: string[];
}

export interface BrowserReadResult {
  url: string;
  title: string;
  /** read `tree`, `find`: the snapshot (whole or the lines that match). */
  snapshot?: string;
  /** read `text`: the visible text of the page. */
  text?: string;
  /** read `text`: characters left after `offset` + what was sent. */
  remaining?: number;
  dialog?: BrowserDialog;
  /** The PDFs the page shows inside itself. */
  pdfs?: string[];
}

export interface BrowserActResult {
  /** Steps played. */
  done: number;
  url: string;
  title: string;
  snapshot?: string;
  screenshot?: BrowserScreenshotResult;
  dialog?: BrowserDialog;
  /** A step opened a tab, which is now the active one: the result is its page. */
  newTab?: true;
}

export interface BrowserScreenshotResult {
  /** Base64. */
  image: string;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
  url: string;
  title: string;
}

export interface BrowserTabsResult {
  tabs: BrowserTab[];
}

/** A download the page made, landed in the agent's data/Downloads/. */
export interface BrowserDownloadRecord {
  /** Relative to data/. */
  path: string;
  name: string;
  bytes: number;
  url: string;
  /** The folder already held it, byte for byte: nothing new was written. */
  known?: true;
}

/** A browser as the server lists it (Settings › Browser and computers, the live view). */
export interface BrowserState {
  agentId: string;
  agentName: string;
  /** The PC whose Chrome it is (lot 2); absent for the server's own. */
  computer?: { id: string; name: string };
  openedAt: string;
  lastUsedAt: string;
  url: string;
  title: string;
  tabs: BrowserTab[];
  /** Who has the hand: the agent, or the user in the live view. */
  hand: "agent" | "user";
  /** A dialog of the page waits (shown in the live view). */
  dialog?: BrowserDialog;
  /** How many live views are open on it. */
  viewers: number;
}

/** What the server says of the browser on this machine. */
export interface BrowserStatus {
  installed: boolean;
  /** The executable, when installed. */
  executable?: string;
  /** Which browser the agents get: the machine's Google Chrome, or Playwright's Chromium; its version. */
  browser?: { kind: "chrome" | "chromium"; version: string };
  /** Google Chrome is not on the machine and Allkin can install it (Debian or Ubuntu, x64). */
  chromeInstallable?: true;
  /** A download under way: its progress, 0 to 100, and the last line. */
  installing?: { percent: number; line: string };
  /** Why the last launch failed, when it did (missing libraries…). */
  lastError?: string;
  open: BrowserState[];
  maxOpen: number;
  idleMinutes: number;
}

/** A ref of a snapshot: `e12` in the page itself, `f2e12` inside its second
 *  frame (a cookie banner, an embedded sign-in form, a captcha). Until
 *  2026-12-23 only the first form was known: nothing inside a frame could be
 *  found nor acted on. */
export const SNAPSHOT_REF = "(?:f\\d+)?e\\d+";

/** The refs a snapshot holds. */
export function snapshotRefs(snapshot: string): Set<string> {
  return new Set([...snapshot.matchAll(new RegExp(`\\[ref=(${SNAPSHOT_REF})\\]`, "g"))].map((m) => m[1]!));
}

/** The names of the elements of the last snapshot, by ref: what the card
 *  says a step acts on (« click [e12] button "Next" »). */
export function snapshotRefNames(snapshot: string): Map<string, string> {
  const names = new Map<string, string>();
  const line = new RegExp(`^\\s*-\\s+([a-z]+)(?:\\s+"((?:[^"\\\\]|\\\\.)*)")?[^\\n]*?\\[ref=(${SNAPSHOT_REF})\\]`, "gm");
  let m: RegExpExecArray | null;
  while ((m = line.exec(snapshot))) {
    const name = m[2] ? ` "${m[2].length > 60 ? m[2].slice(0, 57) + "…" : m[2]}"` : "";
    names.set(m[3], `${m[1]}${name}`);
  }
  return names;
}

/** The registrable root of a host, as the card's "for this session, on this
 *  site" means it: `cfspart.impots.gouv.fr` → `impots.gouv.fr`. A two-label
 *  public suffix (co.uk, gouv.fr, com.au…) keeps three labels; an IP stays
 *  whole. Not a full public-suffix list: enough for the card to be honest. */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (/^[\d.]+$/.test(h) || h.includes(":")) return h;
  const parts = h.split(".");
  if (parts.length <= 2) return h;
  const last = parts[parts.length - 1];
  const second = parts[parts.length - 2];
  const twoLabelSuffix = (last.length === 2 && /^(co|com|org|net|gov|gouv|edu|ac|or|ne|go|asso|nom|prd|tm|gob|mil|ltd|plc|me)$/.test(second)) || (last === "uk" || last === "au" || last === "nz" || last === "za" || last === "br" || last === "jp");
  return parts.slice(twoLabelSuffix ? -3 : -2).join(".");
}
