/**
 * The browser of the agent (2026-11-04): one Chrome per agent on Allkin's
 * machine, launched by the server at the agent's first request, its profile
 * kept in the agent's folder (out of data/, out of the reach of its file
 * tools), closed after a while without a request nor a viewer. See
 * browser-protocol.ts for the picture.
 *
 * The browser is Playwright's full Chromium (playwright-core, pinned),
 * downloaded on demand into the cache of Allkin's user — never the
 * distribution's package, whose version moves under us — and run in its
 * new headless mode, with an ordinary user agent and without the
 * `--enable-automation` flag (2026-11-06: the headless shell of the first
 * two days announced itself as a robot — "HeadlessChrome",
 * `navigator.webdriver` — and the bot walls of eBay or Leboncoin refused it
 * at the door; the full Chromium is the same browser as a desktop Chrome,
 * which is what an agent of the user should look like, no more: nothing
 * here hides what the browser is beyond that). Its sandbox stays on: never
 * `--no-sandbox`. What it reaches is filtered twice: on every request, by
 * its address (the route below, which also answers the agent why), and on
 * every connection, by a proxy of Allkin's own that resolves the name and
 * connects to the address it judged (net-filter.ts, 2026-11-29: a redirect
 * never reached the route, and went inside). The machine's own network
 * stays out unless the setting opens it, the forbidden sites of the Settings
 * always.
 *
 * The agent reads the page as Playwright's aria snapshot with refs
 * (`[ref=e12]`) and acts by ref (`aria-ref=e12`). The live view gets the
 * screencast of the active tab (CDP Page.startScreencast) and sends back
 * mouse and keyboard while the user has the hand: a page whose hand is the
 * user's answers the agent `user-active`, and a hand given back makes every
 * ref stale until the agent reads again.
 *
 * The Chrome of the user's PC (lot 2, 2026-11-06): the same class drives a
 * Chrome that Allkin Client launched on one of the user's computers, in a
 * profile "Allkin" of its own, with the protocol tunnelled through the
 * page (server/computers.ts, openCdpChannel). The tube is presented to
 * playwright-core as a websocket of this machine (`connectOverCDP` on
 * 127.0.0.1, a random port, a secret path, one connection), so every
 * request works the same; what differs is the place: no viewport imposed
 * (the window is the user's), downloads left where their Chrome puts them,
 * the hand taken by the user's own gestures in the window and given back
 * fifteen seconds after their last one, the network of the PC judged on the
 * address alone (no lookup from here), and the window closed by the user
 * closing the browser.
 */
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Dialog, type Download, type Page, type Request } from "playwright-core";
import { AGENTS_DIR } from "../config.js";
import { ensureAgentDataDir } from "../agent-data.js";
import { SHARE_DIR } from "../share.js";
import { logEvent } from "../journal.js";
import { preferences } from "../preferences.js";
import { filterProxy } from "./net-filter.js";
import { checkAddress, judgeConnection } from "./address-judge.js";
import { keepFile, safeFileName } from "../downloads.js";
import { computerName, openCdpChannel, type CdpChannel } from "../server/computers.js";
import {
  BROWSER_LIMITS,
  browserKey,
  siteOf,
  type BrowserPlace,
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
  type BrowserState,
  type BrowserStatus,
  type BrowserStep,
  type BrowserTab,
  type BrowserTabsResult,
} from "../browser-protocol.js";

export interface BrowserReply {
  ok: boolean;
  result?: unknown;
  code?: BrowserFailureCode;
  message?: string;
  /** The downloads that landed since the last reply: told to the model once. */
  downloads?: BrowserDownloadRecord[];
}

class BrowserFailure extends Error {
  constructor(
    readonly code: BrowserFailureCode,
    message: string
  ) {
    super(message);
  }
}

/* ---- Where the browser is, and how it gets there ---------------------------- */

const require = createRequire(import.meta.url);

/** The full Chromium of Playwright's pinned build, in its cache:
 *  `chromium-<build>/chrome-linux64/chrome`. (The headless shell beside it,
 *  `chromium_headless_shell-<build>/`, was the browser until 2026-11-06; it
 *  is not looked for any more — a machine that has only it installs the
 *  full one from Settings › Browser and computers.) */
export function browserExecutable(): string {
  return chromium.executablePath();
}

export function browserInstalled(): boolean {
  return existsSync(browserExecutable());
}

/** The version of the Chromium Playwright pins (`151.0.7922.34`), read from
 *  its `browsers.json`: what the user agent says. */
function pinnedChromiumVersion(): string {
  try {
    const dir = dirname(require.resolve("playwright-core/package.json"));
    const list = JSON.parse(readFileSync(join(dir, "browsers.json"), "utf-8")) as { browsers?: { name: string; browserVersion?: string }[] };
    const entry = list.browsers?.find((b) => b.name === "chromium");
    if (entry?.browserVersion && /^\d+(\.\d+)*$/.test(entry.browserVersion)) return entry.browserVersion;
  } catch {
    /* an unexpected package layout: the fallback below */
  }
  return "0.0.0.0";
}

/** The user agent of a desktop Chrome of the same major version on this
 *  system — what the full Chromium says once it is not headless. In its
 *  headless mode Chrome writes "HeadlessChrome" there, which is the one
 *  word the bot walls read first; nothing else is changed. */
export function ordinaryUserAgent(): string {
  const major = pinnedChromiumVersion().split(".")[0];
  const system = process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

let installing: { percent: number; line: string } | null = null;
let lastError: string | undefined;
const emitter = new EventEmitter();

/** Called whenever the list of open browsers, their state, or the install changes. */
export function onBrowsersChanged(listener: () => void): void {
  emitter.on("changed", listener);
}
function changed(): void {
  emitter.emit("changed");
}

/** The script of playwright-core's own command line, found by its
 *  `package.json` (its `bin`): the package's `exports` do not list the
 *  script, so `require.resolve("playwright-core/cli.js")` throws
 *  ERR_PACKAGE_PATH_NOT_EXPORTED. */
function playwrightCli(): string {
  const manifest = require.resolve("playwright-core/package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf-8")) as { bin?: string | Record<string, string> };
  const bin = typeof pkg.bin === "string" ? pkg.bin : (pkg.bin?.["playwright-core"] ?? "cli.js");
  const cli = join(dirname(manifest), bin);
  if (!existsSync(cli)) throw new Error(`playwright-core has no command line at ${cli}`);
  return cli;
}

/** Downloads the full Chromium (without its headless shell) with
 *  Playwright's own installer (its cache, its checksums), the progress told
 *  as it goes. One at a time. */
export function installBrowser(): Promise<{ ok: boolean; message?: string }> {
  if (installing) return Promise.resolve({ ok: false, message: "already installing" });
  if (browserInstalled()) return Promise.resolve({ ok: true });
  installing = { percent: 0, line: "" };
  changed();
  return new Promise((resolveDone) => {
    let cli: string;
    try {
      cli = playwrightCli();
    } catch (error) {
      // A package that does not have its installer where expected: said as a failure, never thrown.
      installing = null;
      lastError = error instanceof Error ? error.message : String(error);
      logEvent("browser.install.failed", { data: { executable: browserExecutable(), reason: lastError } });
      changed();
      resolveDone({ ok: false, message: lastError });
      return;
    }
    const child = spawn(process.execPath, [cli, "install", "chromium", "--no-shell"], {
      env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_GC: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "";
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      tail = (tail + text).slice(-2000);
      const percent = [...text.matchAll(/(\d{1,3})%/g)].map((m) => Number(m[1])).filter((n) => n >= 0 && n <= 100);
      const line = text.split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean).pop();
      if (installing) {
        if (percent.length) installing.percent = percent[percent.length - 1];
        if (line) installing.line = line.slice(0, 200);
      }
      changed();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (error) => {
      installing = null;
      lastError = error.message;
      changed();
      resolveDone({ ok: false, message: error.message });
    });
    child.on("exit", (code) => {
      installing = null;
      const ok = code === 0 && browserInstalled();
      lastError = ok ? undefined : `install exited with ${code}: ${tail.trim().split("\n").pop() ?? ""}`;
      logEvent(ok ? "browser.installed" : "browser.install.failed", { data: { executable: browserExecutable(), ...(ok ? {} : { reason: lastError ?? "" }) } });
      changed();
      resolveDone(ok ? { ok: true } : { ok: false, message: lastError });
    });
  });
}

/* How long the user's own gestures in the Chrome of their PC hold the hand
   after the last one: the agent answers `user-active` meanwhile, then reads
   the page again. */
const USER_GESTURE_HOLD_MS = 15_000;

/* ---- One agent's browser ---------------------------------------------------- */

export interface BrowserViewer {
  /** A frame of the screencast (JPEG, base64) or the state. */
  send(message: Record<string, unknown>): void;
  /** The browser closed: the view is told, then its socket ends. */
  close?(): void;
}

export function browserProfileDir(agentId: string): string {
  return join(AGENTS_DIR, agentId, "browser", "profile");
}

/**
 * Chrome saves the PDFs it meets instead of showing them (2026-12-16): its
 * viewer is a page nobody can read — no text, no element —, where a file in
 * `Downloads/` opens with read_pdf. Chrome's own setting, written in the
 * profile before it starts, so that it holds for a link, a new tab, the
 * answer of a form, whatever leads to the PDF.
 */
function downloadPdfs(profile: string): void {
  const file = join(profile, "Default", "Preferences");
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
  } catch {
    // A profile never opened has none; one cut short, Chrome would start over too.
  }
  const plugins = settings.plugins && typeof settings.plugins === "object" ? (settings.plugins as Record<string, unknown>) : {};
  if (plugins.always_open_pdf_externally === true) return;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ ...settings, plugins: { ...plugins, always_open_pdf_externally: true } }), { mode: 0o600 });
  } catch (error) {
    console.error(`[browser] the profile's setting for PDFs was not written: ${error instanceof Error ? error.message : error}`);
  }
}

/** A dialog as the agent and the view see it. */
function describeDialog(dialog: Dialog): BrowserDialog {
  return { type: dialog.type() as BrowserDialog["type"], message: dialog.message().slice(0, 2000), ...(dialog.type() === "prompt" ? { defaultValue: dialog.defaultValue() } : {}) };
}

/** What a bot wall leaves in the page it serves instead of the site's: the
 *  scripts and ids of the known protections, their titles, then a bare
 *  refusal (403 with next to nothing in it) or a captcha alone on the page.
 *  Read once after a navigation, cheaply (one evaluate on the document);
 *  a page that is the site's own is never mistaken for a wall on its
 *  status alone: a 403 counts only when the page is nearly empty. */
async function botWall(page: Page, status: number | undefined): Promise<BrowserBlock | undefined> {
  if (!/^https?:/.test(page.url())) return undefined;
  let seen: { title: string; text: string; html: string; captcha: boolean };
  try {
    seen = await page.evaluate(() => {
      const d = document;
      const text = (d.body?.innerText ?? "").replace(/\s+/g, " ").trim();
      const html = d.documentElement.outerHTML;
      const captcha = !!d.querySelector('iframe[src*="hcaptcha.com"], iframe[src*="recaptcha"], iframe[src*="captcha-delivery.com"], iframe[src*="challenges.cloudflare.com"], #px-captcha, #captcha-container, .g-recaptcha, .h-captcha');
      return { title: d.title ?? "", text: text.slice(0, 4000), html: html.slice(0, 200_000), captcha };
    });
  } catch {
    return undefined;
  }
  const { title, text, html, captcha } = seen;
  const short = text.length < 1500;
  const by: BotWallKind | undefined =
    /captcha-delivery\.com|datadome/i.test(html) && (short || captcha) ? "datadome"
    : /errors\.edgesuite\.net|akamai/i.test(html) && /access denied|reference #/i.test(text) ? "akamai"
    : /cf-chl|challenges\.cloudflare\.com|cf_chl|cdn-cgi\/challenge-platform/i.test(html) || /^just a moment|attention required! \| cloudflare/i.test(title) ? "cloudflare"
    : /px-captcha|_pxhc|perimeterx|humansecurity/i.test(html) && short ? "human"
    : /_Incapsula_Resource|incapsula incident/i.test(html) ? "imperva"
    : /aws-waf-token|awswaf|AwsWafIntegration/i.test(html) && short ? "aws-waf"
    : captcha && short ? "captcha"
    : status === 403 && text.length < 400 ? "forbidden"
    : undefined;
  return by ? { by, ...(status ? { status } : {}) } : undefined;
}

class AgentBrowser {
  private context: BrowserContext | null = null;
  /** The remote browser (a PC's Chrome): what `connectOverCDP` gave, with its tube and the local socket that carries it. */
  private remote: { browser: Browser; channel: CdpChannel; server: WebSocketServer } | null = null;
  private active: Page | null = null;
  readonly openedAt = new Date().toISOString();
  lastUsedAt = Date.now();
  hand: "agent" | "user" = "agent";
  /** Set when the hand came back: refs of before are stale until a read. */
  private staleRefs = false;
  /** Set while the engine itself acts on the page: its own events are not the user's. */
  private acting = false;
  private pendingDialog: { page: Page; dialog: Dialog } | null = null;
  private readonly viewers = new Set<BrowserViewer>();
  private cast: { page: Page; cdp: CDPSession } | null = null;
  private inputCdp: { page: Page; cdp: CDPSession } | null = null;
  private closed = false;
  /** On a PC: the user's gestures hold the hand until this expires. */
  private gestureHold: NodeJS.Timeout | null = null;
  /** Why the remote tube ended, for the journal and the view. */
  private endedBy?: string;

  constructor(
    readonly agentId: string,
    readonly place: BrowserPlace,
    private readonly options: {
      agentName: () => string;
      onDownload: (record: BrowserDownloadRecord) => void;
      onChanged: () => void;
      onClosed: () => void;
    }
  ) {}

  /* ---- Life ---- */

  get isRemote(): boolean {
    return this.place.kind === "computer";
  }

  /** The size of the page: the viewport imposed on the server's browser, the window's on a PC. */
  private viewport(page?: Page | null): { width: number; height: number } {
    return page?.viewportSize() ?? { ...BROWSER_LIMITS.viewport };
  }

  async open(): Promise<void> {
    const downloads = join(ensureAgentDataDir(this.agentId), "Downloads");
    mkdirSync(downloads, { recursive: true });
    const context = this.place.kind === "computer" ? await this.openRemote(this.place) : await this.openLocal();
    this.context = context;
    // The filter: every request, the address resolved (judged as written on a PC).
    const remote = this.isRemote;
    await context.route("**/*", async (route) => {
      let code: BrowserFailureCode | null = null;
      try {
        code = await checkAddress(new URL(route.request().url()), remote);
      } catch {
        code = "blocked-network";
      }
      if (code) {
        await route.abort("blockedbyclient").catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });
    /* A page's own events while the engine is not acting: the user is there.
       On the server's browser the live view says so itself (the hand is
       taken with a click); on a PC the gesture in the window is the taking
       of the hand, held fifteen seconds past the last one. */
    await context.exposeBinding("__allkinUserInput", () => {
      if (this.acting) return;
      this.lastUsedAt = Date.now();
      if (this.isRemote) this.holdHandByGesture();
    });
    await context.addInitScript(() => {
      for (const kind of ["mousedown", "keydown", "wheel", "touchstart"]) {
        window.addEventListener(kind, (event) => {
          if (event.isTrusted) (window as unknown as { __allkinUserInput?: (k: string) => void }).__allkinUserInput?.(kind);
        }, true);
      }
    });
    this.watchOpenings(context);
    context.on("page", (page) => this.watchPage(page, downloads));
    for (const page of context.pages()) this.watchPage(page, downloads);
    context.on("close", () => this.gone());
    this.active = context.pages().find((p) => !p.isClosed()) ?? (await context.newPage());
    if (this.place.kind === "computer") {
      logEvent("browser.computer.opened", { target: this.target(), data: { computer: this.place.name, browser: this.remote?.channel.opened.browser ?? "chromium" } });
    } else {
      logEvent("browser.opened", { target: this.target(), data: { profile: "kept" } });
    }
  }

  /** The server's own Chrome: the full Chromium, new headless, on the agent's profile. */
  private async openLocal(): Promise<BrowserContext> {
    const profile = browserProfileDir(this.agentId);
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    downloadPdfs(profile);
    try {
      // Every connection of this Chrome goes through Allkin's proxy, the
      // loopback included (Playwright adds `<-loopback>` to the bypass list,
      // without which Chrome would reach 127.0.0.1 directly).
      const proxy = await filterProxy(judgeConnection);
      return await chromium.launchPersistentContext(profile, {
        proxy: { server: proxy.server, username: proxy.username, password: proxy.password },
        executablePath: browserExecutable(),
        // The full Chromium reads `--headless` as its new headless mode: the same browser as on a desktop, without a window.
        headless: true,
        // The sandbox of Chrome, always (Playwright would pass --no-sandbox otherwise).
        chromiumSandbox: true,
        // Playwright's default flag puts Chrome in its test-automation mode (the infobar, navigator.webdriver): not for a browser of the user's.
        ignoreDefaultArgs: ["--enable-automation"],
        userAgent: ordinaryUserAgent(),
        viewport: { ...BROWSER_LIMITS.viewport },
        acceptDownloads: true,
        // Nothing of the machine's services, nothing extra: the page is the agent's.
        // The headless mode switches navigator.webdriver on by itself (the Blink feature AutomationControlled): a desktop Chrome says false.
        args: ["--disable-blink-features=AutomationControlled", "--disable-extensions", "--disable-background-networking", "--disable-default-apps", "--no-first-run", "--disable-sync", "--disable-features=TranslateUI",
          // Nothing leaves beside the proxy: no UDP of WebRTC, no QUIC.
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic"],
        serviceWorkers: "block",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n").slice(0, 3).join(" ").slice(0, 400) : String(error);
      lastError = message;
      throw new BrowserFailure("not-installed", `the browser could not start: ${message}`);
    }
  }

  /**
   * The Chrome of a PC: the tube opened through the page, then presented to
   * playwright-core as a websocket of this machine — 127.0.0.1, a port the
   * system picks, a path nobody guesses, one connection accepted and the
   * listener closed behind it. Every message goes down the tube as it is.
   */
  private async openRemote(place: { kind: "computer"; id: string; name: string }): Promise<BrowserContext> {
    let socket: WsSocket | null = null;
    const opened = await openCdpChannel(
      place.id,
      { agent: { id: this.agentId, name: this.options.agentName() }, explanation: "Opens a browser on this computer for the agent" },
      {
        onMessage: (msg) => {
          if (socket && socket.readyState === socket.OPEN) socket.send(msg);
        },
        onClose: (code, message) => {
          this.endedBy = code;
          if (code === "user-closed") logEvent("browser.computer.user-closed", { target: this.target(), data: { computer: place.name } });
          else if (code !== "disconnected") logEvent("browser.computer.failed", { target: this.target(), data: { computer: place.name, reason: message ?? code } });
          try {
            socket?.close();
          } catch {
            // Already gone.
          }
          this.gone();
        },
      }
    );
    if (!opened.ok) {
      const code: BrowserFailureCode = opened.code === "offline" || opened.code === "disconnected" ? "offline" : opened.code === "no-browser" ? "no-browser" : opened.code === "unsupported" ? "unsupported" : opened.code === "forbidden" || opened.code === "confirm-refused" ? "forbidden" : opened.code === "busy" ? "busy" : opened.code === "timeout" ? "timeout" : "failed";
      throw new BrowserFailure(code, opened.message ?? `the browser of ${place.name} could not open (${opened.code})`);
    }
    const channel = opened.channel;
    const path = `/${randomBytes(24).toString("hex")}`;
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path });
    await new Promise<void>((resolveListening, rejectListening) => {
      server.once("listening", () => resolveListening());
      server.once("error", rejectListening);
    });
    server.on("connection", (ws) => {
      if (socket) {
        ws.close();
        return;
      }
      socket = ws;
      ws.on("message", (raw: Buffer) => channel.send(raw.toString("utf-8")));
      ws.on("close", () => {
        socket = null;
        channel.close();
      });
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    let browser: Browser;
    try {
      browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${path}`, { timeout: BROWSER_LIMITS.navigateTimeoutMs });
    } catch (error) {
      channel.close();
      server.close();
      const message = error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : String(error);
      throw new BrowserFailure("failed", `the browser of ${place.name} opened but did not answer: ${message}`);
    }
    // Nobody else connects: the one connection is made.
    server.close();
    this.remote = { browser, channel, server };
    browser.on("disconnected", () => this.gone());
    // Downloads stay where the user's Chrome puts them (playwright-core would send them to a folder of this machine, which the PC has not).
    try {
      const cdp = await browser.newBrowserCDPSession();
      await cdp.send("Browser.setDownloadBehavior", { behavior: "default" });
      await cdp.detach();
    } catch {
      // A browser that refuses it keeps its own behaviour.
    }
    return browser.contexts()[0] ?? (await browser.newContext());
  }

  /** On a PC, a gesture of the user in the window takes the hand; the hand comes back on its own. */
  private holdHandByGesture(): void {
    const first = this.hand === "agent";
    if (first) {
      this.hand = "user";
      this.staleRefs = true;
      logEvent("browser.user.took-over", { target: this.target(), data: { by: "gesture" } });
    }
    if (this.gestureHold) clearTimeout(this.gestureHold);
    this.gestureHold = setTimeout(() => {
      this.gestureHold = null;
      if (this.hand !== "user" || this.closed) return;
      this.hand = "agent";
      this.staleRefs = true;
      logEvent("browser.user.handed-back", { target: this.target(), data: { by: "gesture" } });
      this.options.onChanged();
    }, USER_GESTURE_HOLD_MS);
    this.gestureHold.unref();
    if (first) this.options.onChanged();
  }

  private async keepDownload(download: Download, downloads: string): Promise<void> {
    this.lastDownloadFailure = null;
    const wanted = safeFileName(download.suggestedFilename());
    const coming = join(downloads, `.${randomUUID()}.part`);
    try {
      await download.saveAs(coming);
      const size = statSync(coming).size;
      if (size > BROWSER_LIMITS.downloadBytes) {
        unlinkSync(coming);
        logEvent("browser.download.refused", { target: this.target(), data: { name: wanted, bytes: size, reason: "too-large" } });
        this.lastDownloadFailure = "too-large";
        return;
      }
      const { name, bytes, known } = keepFile(downloads, wanted, coming, true);
      if (!known) logEvent("browser.downloaded", { target: this.target(), data: { name, bytes } });
      this.options.onDownload({ path: `Downloads/${name}`, name, bytes, url: download.url().slice(0, 500), ...(known ? { known: true as const } : {}) });
    } catch (error) {
      this.lastDownloadFailure = "failed";
      logEvent("browser.download.refused", { target: this.target(), data: { name: wanted, reason: error instanceof Error ? error.message.slice(0, 200) : "failed" } });
      rmSync(coming, { force: true });
    }
  }

  /** The downloads seen since the opening, and those still coming. */
  private downloadsSeen = 0;
  private readonly landing = new Set<Promise<void>>();
  private lastDownloadFailure: string | null = null;
  /** The PDFs each page shows inside itself (a frame, a viewer of its own), by address. */
  private readonly pagePdfs = new WeakMap<Page, Set<string>>();

  /** The pages being asked for, in any tab, whose answer has not come. */
  private readonly opening = new Set<Request>();

  private watchOpenings(context: BrowserContext): void {
    const over = (request: Request) => this.opening.delete(request);
    context.on("request", (request) => {
      if (request.isNavigationRequest()) this.opening.add(request);
    });
    context.on("response", (response) => over(response.request()));
    context.on("requestfailed", over);
    context.on("requestfinished", over);
  }

  /** A click may lead to a page or a file, here or in another tab, a moment
   *  after it: the reply waits for what it started to show itself. */
  private async settleClick(): Promise<void> {
    const until = Date.now() + 5_000;
    do await new Promise((r) => setTimeout(r, 250));
    while (this.opening.size > 0 && Date.now() < until);
  }

  /** Waits for what is being downloaded, so that the reply names it. */
  async settleDownloads(): Promise<void> {
    if (this.landing.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.landing]), new Promise((r) => (timer = setTimeout(r, BROWSER_LIMITS.downloadWaitMs)))]);
    clearTimeout(timer);
  }

  private pdfsOf(page: Page): { pdfs?: string[] } {
    const found = [...(this.pagePdfs.get(page) ?? [])];
    return found.length ? { pdfs: found.slice(0, 5) } : {};
  }

  private watchPage(page: Page, downloads: string): void {
    page.on("response", (response) => {
      if (!/^application\/(x-)?pdf\b/i.test(response.headers()["content-type"] ?? "")) return;
      const url = response.url();
      if (!/^https?:/.test(url)) return;
      const known = this.pagePdfs.get(page) ?? new Set<string>();
      this.pagePdfs.set(page, known.add(url));
    });
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      // Another page: its PDFs go with it, but the one it is itself (a PC's Chrome shows it).
      const known = this.pagePdfs.get(page);
      const self = page.url();
      if (known) this.pagePdfs.set(page, new Set(known.has(self) ? [self] : []));
    });
    page.on("dialog", (dialog) => {
      this.pendingDialog = { page, dialog };
      this.options.onChanged();
    });
    // On a PC the file lands in the user's Downloads, Chrome's own way: nothing to save here.
    if (!this.isRemote) page.on("download", (download) => {
      this.downloadsSeen += 1;
      this.pagePdfs.get(page)?.delete(download.url());
      const landed = this.keepDownload(download, downloads).finally(() => this.landing.delete(landed));
      this.landing.add(landed);
    });
    page.on("close", () => {
      if (this.active === page) this.active = this.context?.pages().find((p) => !p.isClosed()) ?? null;
      if (this.cast?.page === page) this.stopCast();
      if (this.inputCdp?.page === page) this.inputCdp = null;
      this.options.onChanged();
      void this.restartCast();
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) this.options.onChanged();
    });
    page.on("load", () => this.options.onChanged());
  }

  /** The views are told the browser is gone, and let go. */
  private dismissViewers(): void {
    for (const viewer of this.viewers) {
      viewer.send({ type: "closed" });
      viewer.close?.();
    }
    this.viewers.clear();
  }

  private gone(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopCast();
    this.dismissViewers();
    if (this.gestureHold) clearTimeout(this.gestureHold);
    this.context = null;
    this.active = null;
    const remote = this.remote;
    this.remote = null;
    if (remote) {
      remote.channel.close();
      remote.server.close();
      remote.browser.close().catch(() => {});
    }
    this.logClosed();
    this.options.onClosed();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    const context = this.context;
    const remote = this.remote;
    this.closed = true;
    this.stopCast();
    this.dismissViewers();
    if (this.gestureHold) clearTimeout(this.gestureHold);
    this.context = null;
    this.active = null;
    this.remote = null;
    try {
      // A PC's Chrome: closing the browser closes its window on the PC (Browser.close), then the tube.
      if (remote) await Promise.race([remote.browser.close(), new Promise((r) => setTimeout(r, 5_000))]);
      else await context?.close();
    } catch {
      // Already gone.
    }
    if (remote) {
      remote.channel.close();
      remote.server.close();
    }
    this.logClosed();
    this.options.onClosed();
  }

  private logClosed(): void {
    if (this.place.kind === "computer") logEvent("browser.computer.closed", { target: this.target(), data: { computer: this.place.name, ...(this.endedBy ? { reason: this.endedBy } : {}) } });
    else logEvent("browser.closed", { target: this.target() });
  }

  get viewerCount(): number {
    return this.viewers.size;
  }

  private target() {
    return { kind: "browser" as const, id: this.agentId, name: this.options.agentName() };
  }

  /* ---- State ---- */

  private page(): Page {
    const page = this.active;
    if (!page || page.isClosed() || !this.context) throw new BrowserFailure("failed", "the browser is closed");
    return page;
  }

  tabs(): BrowserTab[] {
    const pages = this.context?.pages().filter((p) => !p.isClosed()) ?? [];
    return pages.map((p, index) => ({ index, url: p.url(), title: "", active: p === this.active }));
  }

  async state(): Promise<BrowserState> {
    const tabs = this.tabs();
    const pages = this.context?.pages().filter((p) => !p.isClosed()) ?? [];
    for (const [i, p] of pages.entries()) {
      try {
        tabs[i].title = await Promise.race([p.title(), new Promise<string>((r) => setTimeout(() => r(""), 500))]);
      } catch {
        tabs[i].title = "";
      }
    }
    const active = tabs.find((t) => t.active);
    return {
      agentId: this.agentId,
      agentName: this.options.agentName(),
      ...(this.place.kind === "computer" ? { computer: { id: this.place.id, name: this.place.name } } : {}),
      openedAt: this.openedAt,
      lastUsedAt: new Date(this.lastUsedAt).toISOString(),
      url: active?.url ?? "",
      title: active?.title ?? "",
      tabs,
      hand: this.hand,
      ...(this.pendingDialog ? { dialog: describeDialog(this.pendingDialog.dialog) } : {}),
      viewers: this.viewers.size,
    };
  }

  /* ---- The hand ---- */

  takeHand(): void {
    if (this.hand === "user") return;
    this.hand = "user";
    this.lastUsedAt = Date.now();
    logEvent("browser.user.took-over", { target: this.target() });
    this.options.onChanged();
  }

  giveHand(): void {
    if (this.hand === "agent") return;
    this.hand = "agent";
    this.staleRefs = true;
    this.lastUsedAt = Date.now();
    logEvent("browser.user.handed-back", { target: this.target() });
    this.options.onChanged();
  }

  private requireAgentHand(): void {
    if (this.hand !== "user") return;
    if (this.isRemote && this.gestureHold) throw new BrowserFailure("user-active", "the user is acting in this browser themselves: wait a moment (the hand comes back fifteen seconds after their last gesture), then read the page again");
    throw new BrowserFailure("user-active", "the user has the hand on this browser: wait until they give it back");
  }

  /* ---- The agent's requests ---- */

  private async withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
    this.lastUsedAt = Date.now();
    this.acting = true;
    try {
      return await fn(this.page());
    } catch (error) {
      if (error instanceof BrowserFailure) throw error;
      const message = error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : String(error);
      if (/aria-ref|not found|no element|resolved to 0/i.test(message)) throw new BrowserFailure("stale-ref", message);
      if (/Timeout|timeout/.test(message)) throw new BrowserFailure("timeout", message);
      if (/ERR_BLOCKED_BY_CLIENT/.test(message)) throw new BrowserFailure("blocked-network", "the address is out of reach of the browser (the machine's network, or a forbidden site)");
      if (/dialog/i.test(message) && this.pendingDialog) throw new BrowserFailure("dialog", "a dialog of the page waits for an answer");
      throw new BrowserFailure("failed", message);
    } finally {
      this.acting = false;
      this.options.onChanged();
    }
  }

  private dialogOf(page: Page): BrowserDialog | undefined {
    return this.pendingDialog && this.pendingDialog.page === page ? describeDialog(this.pendingDialog.dialog) : undefined;
  }

  /** The refs of the last snapshot: a step on another one is stale at once, not after a timeout. */
  private lastRefs = new Set<string>();

  private async snapshot(page: Page): Promise<string> {
    const text = await page.locator(":root").ariaSnapshot({ mode: "ai", timeout: BROWSER_LIMITS.actionTimeoutMs });
    this.staleRefs = false;
    this.lastRefs = new Set([...text.matchAll(/\[ref=(e\d+)\]/g)].map((m) => m[1]));
    return text.length > BROWSER_LIMITS.snapshotChars ? text.slice(0, BROWSER_LIMITS.snapshotChars) + "\n… (cut: use read `find` for an element, or `text` to read)" : text;
  }

  private async titled(page: Page): Promise<{ url: string; title: string }> {
    let title = "";
    try {
      title = await page.title();
    } catch {
      title = "";
    }
    return { url: page.url(), title };
  }

  async navigate(args: { url?: string; action?: string }): Promise<BrowserNavigateResult> {
    this.requireAgentHand();
    return this.withPage(async (page) => {
      const action = args.action ?? "goto";
      const opts = { timeout: BROWSER_LIMITS.navigateTimeoutMs, waitUntil: "domcontentloaded" as const };
      let status: number | undefined;
      const seen = this.downloadsSeen;
      if (action === "back") status = (await page.goBack(opts))?.status();
      else if (action === "forward") status = (await page.goForward(opts))?.status();
      else if (action === "reload") status = (await page.reload(opts))?.status();
      else {
        const raw = (args.url ?? "").trim();
        const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          throw new BrowserFailure("failed", `not an address: ${raw}`);
        }
        const code = await checkAddress(parsed);
        if (code) throw new BrowserFailure(code, code === "forbidden-site" ? `${parsed.hostname} is on the list of forbidden sites` : `${parsed.hostname} is out of reach of the browser`);
        try {
          status = (await page.goto(parsed.toString(), opts))?.status();
        } catch (error) {
          // A file, not a page: Chrome gives the navigation up and downloads it.
          for (let i = 0; i < 10 && this.downloadsSeen === seen; i++) await new Promise((r) => setTimeout(r, 50));
          if (this.downloadsSeen === seen) throw error;
          await this.settleDownloads();
          if (this.landing.size === 0 && this.lastDownloadFailure) {
            throw new BrowserFailure(this.lastDownloadFailure === "too-large" ? "too-large" : "failed", this.lastDownloadFailure === "too-large" ? `this address is a file larger than ${BROWSER_LIMITS.downloadBytes / 1024 / 1024} MB` : "this address is a file, and its download did not end well");
          }
          return { ...(await this.titled(page)), snapshot: "", file: true as const };
        }
      }
      await page.waitForLoadState("load", { timeout: 5_000 }).catch(() => {});
      // Where the navigation landed, redirects followed: a hop is not a
      // request the route sees. The server's Chrome was stopped at the proxy;
      // this is the wall of a PC's Chrome, and a second one here. The page is
      // emptied before anything of it is read.
      let landed: URL | null = null;
      try {
        landed = new URL(page.url());
      } catch {
        landed = null;
      }
      const landedCode = landed ? await checkAddress(landed, this.isRemote) : null;
      if (landed && landedCode) {
        await page.goto("about:blank").catch(() => {});
        throw new BrowserFailure(landedCode, landedCode === "forbidden-site" ? `${landed.hostname} is on the list of forbidden sites` : `the page led to ${landed.hostname}, which is out of reach of the browser`);
      }
      const { url, title } = await this.titled(page);
      const dialog = this.dialogOf(page);
      const snapshot = dialog ? "" : await this.snapshot(page);
      const blocked = dialog ? undefined : await botWall(page, status);
      return { url, title, snapshot, ...(dialog ? { dialog } : {}), ...(blocked ? { blocked } : {}), ...this.pdfsOf(page) };
    });
  }

  async read(args: { what?: string; query?: string; offset?: number }): Promise<BrowserReadResult> {
    if (this.hand === "user" && args.what !== "text") this.requireAgentHand();
    return this.withPage(async (page) => {
      const { url, title } = await this.titled(page);
      const dialog = this.dialogOf(page);
      if (dialog) return { url, title, dialog };
      if (args.what === "text") {
        const whole = await page.locator("body").innerText({ timeout: BROWSER_LIMITS.actionTimeoutMs });
        const offset = Math.max(0, Math.floor(args.offset ?? 0));
        const text = whole.slice(offset, offset + BROWSER_LIMITS.textChars);
        return { url, title, text, remaining: Math.max(0, whole.length - offset - text.length), ...this.pdfsOf(page) };
      }
      const snapshot = await this.snapshot(page);
      if (args.what === "find") {
        const needle = (args.query ?? "").toLowerCase();
        const lines = snapshot.split("\n").filter((line) => line.toLowerCase().includes(needle) && /\[ref=e\d+\]/.test(line));
        return { url, title, snapshot: lines.length ? lines.map((l) => l.trim()).join("\n") : "" };
      }
      return { url, title, snapshot, ...this.pdfsOf(page) };
    });
  }

  async act(args: { steps: BrowserStep[]; then?: string }): Promise<BrowserActResult> {
    this.requireAgentHand();
    const needsRefs = args.steps.some((s) => s.ref);
    if (needsRefs && this.staleRefs) throw new BrowserFailure("stale-ref", "the user had the hand: read the page again before acting (its refs may have changed)");
    const unknown = args.steps.find((s) => s.ref && !this.lastRefs.has(s.ref));
    if (unknown) throw new BrowserFailure("stale-ref", `[${unknown.ref}] is not in the last snapshot: read the page again and use its refs`);
    let done = 0;
    return this.withPage(async (page) => {
      const timeout = BROWSER_LIMITS.actionTimeoutMs;
      const dataDir = ensureAgentDataDir(this.agentId);
      for (const step of args.steps) {
        if (this.pendingDialog && step.action !== "dialog") throw new BrowserFailure("dialog", `a dialog of the page waits for an answer (${done} of ${args.steps.length} steps played)`);
        const el = step.ref ? page.locator(`aria-ref=${step.ref}`) : null;
        switch (step.action) {
          case "click":
            await el!.click({ timeout });
            break;
          case "hover":
            await el!.hover({ timeout });
            break;
          case "type":
            await el!.fill(step.text ?? "", { timeout });
            break;
          case "select":
            await el!.selectOption((step.values ?? []).map((v) => ({ label: v })), { timeout }).catch(() => el!.selectOption(step.values ?? [], { timeout }));
            break;
          case "check":
            await el!.check({ timeout });
            break;
          case "uncheck":
            await el!.uncheck({ timeout });
            break;
          case "press":
            if (el) await el.press(step.key ?? "Enter", { timeout });
            else await page.keyboard.press(step.key ?? "Enter");
            break;
          case "scroll": {
            if (el) await el.scrollIntoViewIfNeeded({ timeout });
            else {
              const screens = Math.max(1, Math.min(10, Math.floor(step.amount ?? 1)));
              await page.mouse.wheel(0, (step.direction === "up" ? -1 : 1) * screens * this.viewport(page).height * 0.9);
            }
            await page.waitForTimeout(150);
            break;
          }
          case "upload": {
            const files = (step.paths ?? []).map((p) => confinedUpload(dataDir, p));
            await el!.setInputFiles(files, { timeout });
            break;
          }
          case "dialog": {
            const pending = this.pendingDialog;
            if (!pending) break;
            this.pendingDialog = null;
            if (step.accept === false) await pending.dialog.dismiss();
            else await pending.dialog.accept(step.text);
            break;
          }
          case "wait":
            await page.waitForTimeout(Math.min(step.ms ?? 500, BROWSER_LIMITS.waitMaxMs));
            break;
        }
        done += 1;
      }
      if (!this.pendingDialog && args.steps.some((s) => s.action === "click" || s.action === "press")) await this.settleClick();
      await page.waitForLoadState("domcontentloaded", { timeout: 3_000 }).catch(() => {});
      const { url, title } = await this.titled(page);
      const dialog = this.dialogOf(page);
      const then = args.then ?? "tree";
      const result: BrowserActResult = { done, url, title, ...(dialog ? { dialog } : {}) };
      if (then === "tree" && !dialog) result.snapshot = await this.snapshot(page);
      if (then === "screenshot" && !dialog) result.screenshot = await this.shot(page, {});
      return result;
    }).catch((error) => {
      if (error instanceof BrowserFailure) error.message = `${error.message} (${done} of ${args.steps.length} steps played)`;
      throw error;
    });
  }

  private async shot(page: Page, args: { ref?: string; type?: string }): Promise<BrowserScreenshotResult> {
    const type: "png" | "jpeg" = args.type === "png" ? "png" : "jpeg";
    const options = { type, ...(type === "jpeg" ? { quality: 70 } : {}), timeout: BROWSER_LIMITS.actionTimeoutMs, animations: "disabled" as const, scale: "css" as const };
    const buffer = args.ref ? await page.locator(`aria-ref=${args.ref}`).screenshot(options) : await page.screenshot(options);
    if (buffer.length > BROWSER_LIMITS.screenshotBytes) throw new BrowserFailure("too-large", "the capture is larger than allowed");
    const { url, title } = await this.titled(page);
    const size = imageSize(buffer, type);
    return { image: buffer.toString("base64"), mimeType: type === "png" ? "image/png" : "image/jpeg", width: size.width, height: size.height, url, title };
  }

  async screenshot(args: { ref?: string; type?: string }): Promise<BrowserScreenshotResult> {
    return this.withPage((page) => this.shot(page, args));
  }

  async manageTabs(args: { action?: string; index?: number; url?: string }): Promise<BrowserTabsResult> {
    const action = args.action ?? "list";
    if (action !== "list") this.requireAgentHand();
    this.lastUsedAt = Date.now();
    const context = this.context;
    if (!context) throw new BrowserFailure("failed", "the browser is closed");
    const pages = () => context.pages().filter((p) => !p.isClosed());
    if (action === "new") {
      if (pages().length >= BROWSER_LIMITS.tabs) throw new BrowserFailure("failed", `${BROWSER_LIMITS.tabs} tabs at most: close one first`);
      const page = await context.newPage();
      this.active = page;
      this.staleRefs = false;
      if (args.url) await this.navigate({ url: args.url });
    } else if (action === "switch" || action === "close") {
      const page = pages()[args.index ?? -1];
      if (!page) throw new BrowserFailure("failed", `no tab ${args.index}`);
      if (action === "switch") {
        this.active = page;
        this.staleRefs = true;
        await page.bringToFront().catch(() => {});
      } else {
        await page.close();
        if (pages().length === 0) this.active = await context.newPage();
      }
    }
    await this.restartCast();
    this.options.onChanged();
    return { tabs: (await this.state()).tabs };
  }

  /* ---- The live view ---- */

  async addViewer(viewer: BrowserViewer): Promise<void> {
    this.viewers.add(viewer);
    this.lastUsedAt = Date.now();
    viewer.send({ type: "state", state: await this.state() });
    await this.restartCast();
    this.options.onChanged();
  }

  removeViewer(viewer: BrowserViewer): void {
    this.viewers.delete(viewer);
    if (this.viewers.size === 0) this.stopCast();
    this.options.onChanged();
  }

  async broadcastState(): Promise<void> {
    if (this.viewers.size === 0 || this.closed) return;
    const state = await this.state();
    for (const v of this.viewers) v.send({ type: "state", state });
  }

  private stopCast(): void {
    const cast = this.cast;
    this.cast = null;
    if (!cast) return;
    cast.cdp.send("Page.stopScreencast").catch(() => {});
    cast.cdp.detach().catch(() => {});
  }

  /** The screencast of the active tab, to every viewer; started again when the active tab changes. */
  private async restartCast(): Promise<void> {
    if (this.closed || this.viewers.size === 0) return;
    const page = this.active;
    if (!page || page.isClosed()) return;
    if (this.cast?.page === page) return;
    this.stopCast();
    try {
      const cdp = await this.context!.newCDPSession(page);
      const cast = { page, cdp };
      this.cast = cast;
      cdp.on("Page.screencastFrame", (frame: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
        if (this.cast !== cast) return;
        cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
        const message = { type: "frame", data: frame.data, width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight };
        for (const v of this.viewers) v.send(message);
      });
      const size = this.viewport(page);
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: size.width, maxHeight: size.height, everyNthFrame: 1 });
    } catch {
      this.cast = null;
    }
  }

  /** Mouse, keyboard and text from the live view: only while the user has the hand. */
  async input(message: Record<string, unknown>): Promise<void> {
    if (this.hand !== "user") return;
    const page = this.active;
    if (!page || page.isClosed() || !this.context) return;
    this.lastUsedAt = Date.now();
    if (this.inputCdp?.page !== page) {
      this.inputCdp = { page, cdp: await this.context.newCDPSession(page) };
    }
    const cdp = this.inputCdp.cdp;
    const n = (v: unknown, max = 100_000) => Math.max(-max, Math.min(max, Number(v) || 0));
    const modifiers = n(message.modifiers, 15);
    switch (message.type) {
      case "mouse": {
        const kind = message.kind;
        const type = kind === "down" ? "mousePressed" : kind === "up" ? "mouseReleased" : "mouseMoved";
        const button = message.button === 2 ? "right" : message.button === 1 ? "middle" : "left";
        await cdp.send("Input.dispatchMouseEvent", { type, x: n(message.x), y: n(message.y), button: kind === "move" ? "none" : button, clickCount: kind === "move" ? 0 : Math.max(1, Math.min(3, n(message.clickCount, 3) || 1)), modifiers }).catch(() => {});
        break;
      }
      case "wheel":
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: n(message.x), y: n(message.y), deltaX: n(message.dx, 2000), deltaY: n(message.dy, 2000), modifiers }).catch(() => {});
        break;
      case "key": {
        const key = typeof message.key === "string" ? message.key.slice(0, 32) : "";
        const code = typeof message.code === "string" ? message.code.slice(0, 32) : "";
        const text = typeof message.text === "string" ? message.text.slice(0, 8) : "";
        const vk = Math.max(0, Math.min(255, n(message.vk, 255)));
        if (message.kind === "up") {
          await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers }).catch(() => {});
        } else {
          await cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text, unmodifiedText: text } : {}) }).catch(() => {});
        }
        break;
      }
      case "text": {
        const text = typeof message.text === "string" ? message.text.slice(0, 4000) : "";
        if (text) await cdp.send("Input.insertText", { text }).catch(() => {});
        break;
      }
      case "touch": {
        const points = Array.isArray(message.points) ? (message.points as Array<{ x: unknown; y: unknown }>).slice(0, 2).map((p) => ({ x: n(p.x), y: n(p.y) })) : [];
        const type = message.kind === "start" ? "touchStart" : message.kind === "end" ? "touchEnd" : "touchMove";
        await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : points }).catch(() => {});
        break;
      }
    }
  }

  /** The user answers a dialog from the live view. */
  async answerDialog(accept: boolean, text?: string): Promise<void> {
    const pending = this.pendingDialog;
    if (!pending) return;
    this.pendingDialog = null;
    if (accept) await pending.dialog.accept(text).catch(() => {});
    else await pending.dialog.dismiss().catch(() => {});
    this.options.onChanged();
  }

  /** The user drives the address bar and the tabs from the live view. */
  async userNavigate(args: { url?: string; action?: string }): Promise<void> {
    if (this.hand !== "user") throw new BrowserFailure("failed", "take the hand first");
    const hand = this.hand;
    this.hand = "agent";
    try {
      await this.navigate(args);
    } finally {
      this.hand = hand;
      this.staleRefs = true;
    }
  }

  async userTabs(args: { action?: string; index?: number; url?: string }): Promise<void> {
    if (this.hand !== "user") throw new BrowserFailure("failed", "take the hand first");
    const hand = this.hand;
    this.hand = "agent";
    try {
      await this.manageTabs(args);
    } finally {
      this.hand = hand;
      this.staleRefs = true;
    }
  }
}

/** A file to upload: in the agent's data/ or the shared folder, nowhere else. */
function confinedUpload(dataDir: string, given: string): string {
  const roots = [resolve(dataDir), resolve(SHARE_DIR)];
  const candidates = given.startsWith("/") ? [resolve(given)] : roots.map((root) => resolve(root, given));
  for (const candidate of candidates) {
    if (roots.some((root) => candidate === root || candidate.startsWith(root + sep)) && existsSync(candidate)) return candidate;
  }
  throw new BrowserFailure("failed", `upload: "${given}" is not a file of your data/ folder or of the shared folder`);
}

/** Width and height of a JPEG or PNG, from its header. */
function imageSize(buffer: Buffer, type: "jpeg" | "png"): { width: number; height: number } {
  try {
    if (type === "png") return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1];
      const length = buffer.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
  } catch {
    // Fall through.
  }
  return { width: BROWSER_LIMITS.viewport.width, height: BROWSER_LIMITS.viewport.height };
}

/* ---- The registry: one browser per agent and place, a ceiling on the machine ---------- */

const browsers = new Map<string, AgentBrowser>();
const opening = new Map<string, Promise<AgentBrowser>>();
const pendingDownloads = new Map<string, BrowserDownloadRecord[]>();

export interface EngineHooks {
  agentName(agentId: string): string;
  /** A download landed: the worker's tool shows it in the thread at its next result. */
  onDownload?(agentId: string, record: BrowserDownloadRecord): void;
}

let hooks: EngineHooks = { agentName: (id) => id };

export function configureBrowserEngine(given: EngineHooks): void {
  hooks = given;
}

function makeBrowser(agentId: string, place: BrowserPlace): AgentBrowser {
  const key = browserKey(agentId, place.kind === "computer" ? place.id : undefined);
  return new AgentBrowser(agentId, place, {
    agentName: () => hooks.agentName(agentId),
    onDownload: (record) => {
      const list = pendingDownloads.get(agentId) ?? [];
      list.push(record);
      pendingDownloads.set(agentId, list);
      hooks.onDownload?.(agentId, record);
    },
    onChanged: () => {
      changed();
      void browsers.get(key)?.broadcastState();
    },
    onClosed: () => {
      browsers.delete(key);
      changed();
    },
  });
}

/** `where` of a request: "server" (the default) or a computer's id. */
function placeOf(where: unknown): BrowserPlace {
  if (typeof where !== "string" || !where || where === "server") return { kind: "server" };
  return { kind: "computer", id: where, name: computerName(where) ?? where };
}

/** The server's own browsers open: what the ceiling of the Settings counts. */
function localOpenCount(): number {
  return [...browsers.values()].filter((b) => !b.isRemote).length;
}

/** The downloads since the last request's result: handed to the model once. */
export function takeDownloads(agentId: string): BrowserDownloadRecord[] {
  const list = pendingDownloads.get(agentId) ?? [];
  pendingDownloads.delete(agentId);
  return list;
}

async function acquire(agentId: string, place: BrowserPlace): Promise<AgentBrowser> {
  const key = browserKey(agentId, place.kind === "computer" ? place.id : undefined);
  const open = browsers.get(key);
  if (open) return open;
  const pending = opening.get(key);
  if (pending) return pending;
  if (place.kind === "computer") {
    if (!computerName(place.id)) throw new BrowserFailure("offline", `no computer "${place.id}" is reachable now: list_computers says which are`);
  } else {
    if (!browserInstalled()) throw new BrowserFailure("not-installed", "the browser is not installed on this machine: the user installs it in Settings › Browser and computers");
    const max = preferences().browser.maxOpen;
    if (localOpenCount() >= max) {
      const holders = [...browsers.values()].filter((b) => !b.isRemote).map((b) => b.agentId).join(", ");
      throw new BrowserFailure("busy", `${max} browser(s) open at most on this machine, held by: ${holders}. The user closes one in Settings › Browser and computers, or waits for it to close by itself`);
    }
  }
  const promise = (async () => {
    const browser = makeBrowser(agentId, place);
    browsers.set(key, browser);
    try {
      await browser.open();
    } catch (error) {
      browsers.delete(key);
      throw error;
    }
    changed();
    return browser;
  })();
  opening.set(key, promise);
  try {
    return await promise;
  } finally {
    opening.delete(key);
  }
}

/** A request of an agent's tool (browser-tool.ts, through the supervisor).
 *  `args.where` says the place: "server" (the default) or a computer's id. */
export async function requestBrowser(agentId: string, kind: BrowserRequestKind, args: Record<string, unknown>): Promise<BrowserReply> {
  try {
    const browser = await acquire(agentId, placeOf(args.where));
    let result: unknown;
    switch (kind) {
      case "navigate":
        result = await browser.navigate(args as { url?: string; action?: string });
        break;
      case "read":
        result = await browser.read(args as { what?: string; query?: string; offset?: number });
        break;
      case "act":
        result = await browser.act(args as { steps: BrowserStep[]; then?: string });
        break;
      case "screenshot":
        result = await browser.screenshot(args as { ref?: string; type?: string });
        break;
      case "tabs":
        result = await browser.manageTabs(args as { action?: string; index?: number; url?: string });
        break;
      default:
        return { ok: false, code: "failed", message: `unknown request ${String(kind)}` };
    }
    await browser.settleDownloads();
    const downloads = takeDownloads(agentId);
    return { ok: true, result, ...(downloads.length ? { downloads } : {}) };
  } catch (error) {
    if (error instanceof BrowserFailure) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: "failed", message: error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : String(error) };
  }
}

export function openBrowser(agentId: string, computerId?: string): AgentBrowser | undefined {
  return browsers.get(browserKey(agentId, computerId));
}

export async function listBrowsers(): Promise<BrowserState[]> {
  return Promise.all([...browsers.values()].map((b) => b.state()));
}

export async function browserStatus(): Promise<BrowserStatus> {
  const prefs = preferences().browser;
  return {
    installed: browserInstalled(),
    ...(browserInstalled() ? { executable: browserExecutable() } : {}),
    ...(installing ? { installing: { ...installing } } : {}),
    ...(lastError ? { lastError } : {}),
    open: await listBrowsers(),
    maxOpen: prefs.maxOpen,
    idleMinutes: prefs.idleMinutes,
  };
}

export async function closeBrowser(agentId: string, computerId?: string): Promise<boolean> {
  const browser = browsers.get(browserKey(agentId, computerId));
  if (!browser) return false;
  await browser.close();
  return true;
}

/** Every browser, on a stop of the server or the emergency stop. */
export async function closeAllBrowsers(): Promise<number> {
  const all = [...browsers.values()];
  await Promise.all(all.map((b) => b.close().catch(() => {})));
  return all.length;
}

/* A browser left alone — no request, no viewer — closes by itself; the
   profile stays. Checked every minute. */
const sweeper = setInterval(() => {
  const idle = preferences().browser.idleMinutes * 60_000;
  const now = Date.now();
  for (const browser of browsers.values()) {
    if (browser.viewerCount === 0 && now - browser.lastUsedAt > idle) void browser.close();
  }
}, 60_000);
sweeper.unref();

export { AgentBrowser };
export type { BrowserFailure };
