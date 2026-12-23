/**
 * The browser of the agent, for the interface (2026-11-04): what Settings ›
 * Browser shows and does (the browser installed or not, the download, the
 * browsers open and their closing), and what the live view of the
 * integration "Browser" needs — the state of an agent's browser, the hand
 * taken and given back, the address bar and the tabs driven by the user,
 * a dialog answered, and the websocket that carries the screencast down
 * and the mouse and keyboard up. See browser/engine.ts.
 *
 * The websocket is opened with the session cookie like the activity
 * socket (server/http.ts checks it at the upgrade and at every message);
 * a browser that is not open answers `closed` and the socket ends. What
 * the user types in the view goes to Chrome and nowhere else: not in the
 * journal, not in the thread.
 *
 * The Chrome of a PC (lot 2, 2026-11-06) is reached the same way, with
 * `?computer=<id>` on every route and on the socket: the view then shows
 * what the user sees on their own screen (from a phone, say).
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Express, Request, Response } from "express";
import type { WebSocket, WebSocketServer } from "ws";
import { getAgent, isValidId } from "../agents-store.js";
import { t } from "../i18n.js";
import { logEvent } from "../journal.js";
import { browserStatus, closeBrowser, configureBrowserEngine, installBrowser, installChrome, onBrowsersChanged, openBrowser, requestBrowser, type BrowserViewer } from "../browser/engine.js";

export interface BrowserRoutesDeps {
  requireValidIds(...paramNames: string[]): (req: Request, res: Response, next: () => void) => void;
  broadcastActivity(payload: unknown): void;
  wss: WebSocketServer;
  verifySession(token: string | undefined): boolean;
}

export function registerBrowserRoutes(app: Express, deps: BrowserRoutesDeps): { handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, sessionToken: string | undefined): boolean } {
  const { requireValidIds, broadcastActivity, wss } = deps;

  configureBrowserEngine({ agentName: (agentId) => getAgent(agentId)?.name ?? agentId });

  /* Every change of the list — a browser opened or closed, a page turned,
     the hand taken, the download's progress — reaches every page, at most a
     few times a second. */
  let pushTimer: NodeJS.Timeout | null = null;
  onBrowsersChanged(() => {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      void browserStatus().then((status) => broadcastActivity({ type: "browsers_changed", status }));
    }, 300);
  });

  app.get("/api/browser", async (_req: Request, res: Response) => {
    res.json(await browserStatus());
  });

  /** Starts the download of the browser (Playwright's full Chromium); the progress comes on the activity socket. */
  app.post("/api/browser/install", (_req: Request, res: Response) => {
    installBrowser().catch((error: unknown) => console.error("[browser] install failed:", error));
    res.json({ ok: true });
  });

  /** Installs Google Chrome on the machine (Playwright's installer, as root through sudo); the progress and a failure come the same way. */
  app.post("/api/browser/install-chrome", (_req: Request, res: Response) => {
    installChrome().catch((error: unknown) => console.error("[browser] Chrome install failed:", error));
    res.json({ ok: true });
  });

  /** `?computer=<id>`: the Chrome of that PC rather than the agent's own on this machine. */
  const computerOf = (req: Request): string | undefined => {
    const value = req.query.computer ?? req.body?.computer;
    return typeof value === "string" && /^[A-Za-z0-9_-]{4,80}$/.test(value) ? value : undefined;
  };

  app.get("/api/browser/:agentId", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const browser = openBrowser(req.params.agentId as string, computerOf(req));
    if (!browser) {
      res.status(404).json({ error: t("http.browser.notOpen"), code: "browser-not-open" });
      return;
    }
    res.json({ state: await browser.state() });
  });

  /** Opens the agent's browser ahead of the agent (to sign in to a site, say). */
  app.post("/api/browser/:agentId/open", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    if (!getAgent(agentId)) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    const computer = computerOf(req);
    const reply = await requestBrowser(agentId, "tabs", { action: "list", ...(computer ? { where: computer } : {}) });
    if (!reply.ok) {
      res.status(reply.code === "not-installed" ? 409 : reply.code === "busy" ? 429 : reply.code === "offline" || reply.code === "forbidden" || reply.code === "unsupported" || reply.code === "no-browser" ? 409 : 500).json({ error: reply.message ?? reply.code, code: reply.code });
      return;
    }
    res.json({ state: await openBrowser(agentId, computer)?.state() });
  });

  app.post("/api/browser/:agentId/close", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const closed = await closeBrowser(req.params.agentId as string, computerOf(req));
    res.json({ ok: closed });
  });

  /** The hand: `user` takes it (the agent waits), `agent` gives it back. */
  app.post("/api/browser/:agentId/hand", requireValidIds("agentId"), (req: Request, res: Response) => {
    const browser = openBrowser(req.params.agentId as string, computerOf(req));
    if (!browser) {
      res.status(404).json({ error: t("http.browser.notOpen"), code: "browser-not-open" });
      return;
    }
    if (req.body?.hand === "user") browser.takeHand();
    else browser.giveHand();
    res.json({ ok: true, hand: browser.hand });
  });

  const userAction = (fn: (browser: NonNullable<ReturnType<typeof openBrowser>>, body: Record<string, unknown>) => Promise<unknown>) => async (req: Request, res: Response) => {
    const browser = openBrowser(req.params.agentId as string, computerOf(req));
    if (!browser) {
      res.status(404).json({ error: t("http.browser.notOpen"), code: "browser-not-open" });
      return;
    }
    try {
      await fn(browser, (req.body ?? {}) as Record<string, unknown>);
      res.json({ ok: true, state: await browser.state() });
    } catch (error) {
      const code = (error as { code?: string }).code ?? "failed";
      res.status(code === "user-active" ? 409 : 400).json({ error: error instanceof Error ? error.message : String(error), code });
    }
  };

  app.post("/api/browser/:agentId/navigate", requireValidIds("agentId"), userAction((browser, body) => browser.userNavigate({ url: typeof body.url === "string" ? body.url : undefined, action: typeof body.action === "string" ? body.action : undefined })));
  app.post("/api/browser/:agentId/tabs", requireValidIds("agentId"), userAction((browser, body) => browser.userTabs({ action: typeof body.action === "string" ? body.action : "list", index: typeof body.index === "number" ? body.index : undefined, url: typeof body.url === "string" ? body.url : undefined })));
  app.post("/api/browser/:agentId/dialog", requireValidIds("agentId"), userAction((browser, body) => browser.answerDialog(body.accept !== false, typeof body.text === "string" ? body.text : undefined)));

  /* ---- The live view's socket: /ws/browser?agentId=… ---- */
  const sockets = new Map<WebSocket, string>();

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, sessionToken: string | undefined): boolean {
    const url = new URL(req.url ?? "", "http://localhost");
    if (url.pathname !== "/ws/browser") return false;
    const agentId = url.searchParams.get("agentId") ?? "";
    const computerParam = url.searchParams.get("computer") ?? "";
    const computer = /^[A-Za-z0-9_-]{4,80}$/.test(computerParam) ? computerParam : undefined;
    // An agent's id is its folder: accents and inner spaces included (isValidId), never a pattern of its own here.
    if (!isValidId(agentId) || !getAgent(agentId)) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return true;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.set(ws, sessionToken ?? "");
      const browser = openBrowser(agentId, computer);
      if (!browser) {
        ws.send(JSON.stringify({ type: "closed" }));
        ws.close(4004, "browser not open");
        return;
      }
      const viewer: BrowserViewer = {
        send: (message) => {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
        },
        // The browser closed: the socket ends with the code the view knows (it shows "closed").
        close: () => ws.close(4004, "browser closed"),
      };
      void browser.addViewer(viewer);
      logEvent("browser.viewed", { target: { kind: "browser", id: agentId, name: getAgent(agentId)?.name } });
      ws.on("close", () => {
        sockets.delete(ws);
        browser.removeViewer(viewer);
      });
      ws.on("message", (raw: Buffer) => {
        if (!deps.verifySession(sockets.get(ws))) {
          ws.close(4001, "session revoked");
          return;
        }
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw.toString("utf-8"));
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object") return;
        const current = openBrowser(agentId, computer);
        if (!current) {
          viewer.send({ type: "closed" });
          ws.close(4004, "browser closed");
          return;
        }
        if (msg.type === "hand") {
          if (msg.hand === "user") current.takeHand();
          else current.giveHand();
          return;
        }
        if (msg.type === "mouse" || msg.type === "wheel" || msg.type === "key" || msg.type === "text" || msg.type === "touch") {
          // A gesture on a page that is closing, or a malformed one, fails:
          // a rejection nobody handles would stop the server.
          current.input(msg).catch(() => {});
        }
      });
    });
    return true;
  }

  return { handleUpgrade };
}
