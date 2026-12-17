/**
 * Routes of the Network window (2026-10-17), opened from its button in the tab
 * bar and from Settings › Network and SSH: the machine (network.ts) and Tailscale
 * (tailscale.ts).
 *
 *   GET  /api/network                      name, addresses, Tailscale, the choice of server
 *   GET  /api/network/outside[?refresh=1]  public address, reachable from the Internet
 *   PUT  /api/network/choice               { server, headscaleUrl }
 *   POST /api/network/tailscale/connect    { server, headscaleUrl?, authKey? }
 *   POST /api/network/tailscale/disconnect
 *   POST /api/network/tailscale/logout
 *   POST /api/network/tailscale/install
 *
 * The three servers: Tailscale's own; a personal Headscale, whose address the
 * user gives; the Allkin network, the distributor's Headscale
 * (allkin.config.json, `network.loginServer`), for subscribers only.
 *
 * And the firewall (2026-10-21, firewall.ts), read apart: each reading of the
 * machine's rules is a run of sudo, never one every two seconds.
 *
 *   GET  /api/network/firewall[?fresh=1]   the choice, the rules in force, the way this page comes
 *   PUT  /api/network/firewall             { mode, lan }: applied — closing waits for the confirmation
 *   POST /api/network/firewall/confirm     { token }: from a new connection, kept for good
 *   POST /api/network/firewall/install     nftables, from the distribution's packages
 */
import type { Express, Request, Response } from "express";
import { readConfig, writeConfig } from "../config.js";
import { hasSubscriberAccess } from "../allkin-account.js";
import { readDistributionConfig } from "../distribution.js";
import {
  changeFirewall,
  confirmFirewall,
  firewallChoice,
  FirewallError,
  firewallState,
  installNftables,
  restoreFirewall,
  type FirewallErrorCode,
} from "../firewall.js";
import { isFirewallMode } from "../firewall-rules.js";
import { t } from "../i18n.js";
import { logEvent } from "../journal.js";
import { machineState } from "../machine.js";
import { localAddresses, machineName, outsideAccess } from "../network.js";
import {
  connectTailscale,
  disconnectTailscale,
  installTailscale,
  logoutTailscale,
  TailscaleError,
  tailscaleState,
  type ServerKind,
  type TailscaleErrorCode,
} from "../tailscale.js";

export interface NetworkDeps {
  /** Where the server listens since it started (a change waits for the next start). */
  listening: { host: string; port: number };
  /** Closes the connections kept open between two requests, every page's:
   *  the next request of each opens a new one. */
  closeIdleConnections: () => void;
}

const SERVER_KINDS: ServerKind[] = ["tailscale", "headscale", "allkin"];

/** An error the window can act upon: its code decides, the text is shown. */
class NetworkError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The address of a Headscale server: http(s), nothing but a host, a port and
 *  a path. Throws a NetworkError the window shows under the field. */
function headscaleUrl(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  let url: URL | null = null;
  try {
    url = new URL(text);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) {
    throw new NetworkError(400, "invalid-url", t("http.network.invalidUrl"));
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

function allkinServer(): string {
  const url = readDistributionConfig().network.loginServer;
  if (!hasSubscriberAccess()) throw new NetworkError(403, "allkin-reserved", t("http.network.allkinReserved"));
  if (!url) throw new NetworkError(409, "allkin-unavailable", t("http.network.allkinUnavailable"));
  return url;
}

function serverOf(value: unknown): ServerKind {
  if (typeof value === "string" && (SERVER_KINDS as string[]).includes(value)) return value as ServerKind;
  throw new NetworkError(400, "invalid-server", t("http.network.unknownServer"));
}

/** The coordination server to join for a choice ("" = Tailscale's own). */
function targetUrl(server: ServerKind, url: unknown): string {
  if (server === "headscale") return headscaleUrl(url);
  if (server === "allkin") return allkinServer();
  return "";
}

function saveChoice(server: ServerKind, url: string | undefined): void {
  const config = readConfig();
  const network = { ...(config.network ?? {}), server };
  if (url !== undefined) {
    if (url) network.headscaleUrl = url;
    else delete network.headscaleUrl;
  }
  config.network = network;
  writeConfig(config);
}

/** The page is reached through Tailscale: by an address of this machine in
 *  the network, or through `tailscale serve`, which calls Allkin on the
 *  loopback and names the person in Tailscale-User-Login. Switching
 *  Tailscale off would cut that page off. */
export function viaTailscale(req: Request, ips: string[]): boolean {
  const local = (req.socket.localAddress ?? "").replace(/^::ffff:/, "");
  if (ips.includes(local)) return true;
  const remote = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  return (remote === "127.0.0.1" || remote === "::1") && typeof req.headers["tailscale-user-login"] === "string";
}

const TAILSCALE_ERRORS: Record<TailscaleErrorCode, number> = {
  "not-installed": 409,
  "needs-root": 403,
  "daemon-down": 503,
  busy: 409,
  failed: 502,
};

function tailscaleMessage(error: TailscaleError): string {
  switch (error.code) {
    case "not-installed":
      return t("http.network.notInstalled");
    case "needs-root":
      return t("http.network.needsRoot");
    case "daemon-down":
      return t("http.network.daemonDown");
    case "busy":
      return t("http.network.busy");
    default:
      return error.detail ? t("http.network.failed", { detail: error.detail }) : t("http.network.failedNoDetail");
  }
}

const FIREWALL_ERRORS: Record<FirewallErrorCode, number> = {
  "needs-root": 403,
  "no-nft": 409,
  "would-cut": 409,
  busy: 409,
  "unknown-token": 409,
  "no-manager": 409,
  "packages-busy": 409,
  failed: 502,
};

function firewallMessage(error: FirewallError): string {
  switch (error.code) {
    case "needs-root":
      return t("http.firewall.needsRoot");
    case "no-nft":
      return t("http.firewall.noNft");
    case "would-cut":
      return error.detail === "lan" ? t("http.firewall.wouldCutLan") : t("http.firewall.wouldCut");
    case "busy":
      return t("http.firewall.busy");
    case "unknown-token":
      return t("http.firewall.unknownToken");
    case "no-manager":
      return t("http.firewall.noManager");
    case "packages-busy":
      return t("http.firewall.packagesBusy");
    default:
      return error.detail ? t("http.firewall.failed", { detail: error.detail }) : t("http.firewall.failedNoDetail");
  }
}

/** A change of the firewall refused: its line (the reason as a code), then
 *  the answer — the code decides in the window, the text is shown. A page
 *  the rules would cut off is not a failure of the machine: no line. */
function sendFirewallError(res: Response, error: unknown, action: "apply" | "confirm" | "install"): void {
  const errorCode = error instanceof FirewallError ? error.code : "unexpected";
  if (errorCode !== "would-cut") logEvent("network.firewall.failed", { data: { action, errorCode } });
  if (error instanceof FirewallError) {
    if (error.code === "failed") console.warn(`[firewall] ${action}: ${error.detail || "no detail"}`);
    res.status(FIREWALL_ERRORS[error.code]).json({ error: firewallMessage(error), code: error.code });
    return;
  }
  console.error(`[firewall] ${action}: ${error instanceof Error ? error.message : error}`);
  res.status(500).json({ error: t("http.common.serverError") });
}

function sendError(res: Response, error: unknown, what: string): void {
  // A Tailscale action that failed leaves its line (the reason as a code, never a key).
  if (["connect", "disconnect", "logout", "install"].includes(what)) {
    const errorCode = error instanceof NetworkError || error instanceof TailscaleError ? error.code : "unexpected";
    logEvent("network.tailscale.failed", { data: { action: what, errorCode } });
  }
  if (error instanceof NetworkError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  if (error instanceof TailscaleError) {
    if (error.code === "failed") console.warn(`[network] ${what}: ${error.detail || "no detail"}`);
    res.status(TAILSCALE_ERRORS[error.code]).json({ error: tailscaleMessage(error), code: error.code });
    return;
  }
  console.error(`[network] ${what}: ${error instanceof Error ? error.message : error}`);
  res.status(500).json({ error: t("http.common.serverError") });
}

export function registerNetworkRoutes(app: Express, deps: NetworkDeps): void {
  const { listening } = deps;
  // The rules of the choice kept, as the machine should have them.
  void restoreFirewall(listening.port);

  async function networkInfo(req: Request) {
    const distribution = readDistributionConfig();
    const [addresses, tailscale] = await Promise.all([localAddresses(), tailscaleState(listening.port, distribution.network.loginServer)]);
    const stored = readConfig().network ?? {};
    // No choice made yet: the server Tailscale knows — it keeps it signed out
    // too; Tailscale's own on a machine that never joined anything.
    const server = stored.server ?? tailscale.server.kind;
    return {
      hostname: machineName(),
      addresses,
      listening,
      viaTailscale: viaTailscale(req, tailscale.self?.ips ?? []),
      tailscale,
      // The actions on the machine the window offers (machine.ts).
      machine: await machineState(tailscale),
      allkin: { offered: Boolean(distribution.network.loginServer), subscriber: hasSubscriberAccess() },
      choice: {
        server,
        headscaleUrl: stored.headscaleUrl ?? (tailscale.server.kind === "headscale" ? tailscale.server.url : ""),
      },
    };
  }

  app.get("/api/network", async (req: Request, res: Response) => {
    try {
      res.json(await networkInfo(req));
    } catch (error) {
      sendError(res, error, "state");
    }
  });

  // Goes to the network (see network.ts): only when the window asks.
  app.get("/api/network/outside", async (req: Request, res: Response) => {
    try {
      res.json(await outsideAccess(listening, req.query.refresh === "1"));
    } catch (error) {
      sendError(res, error, "outside access");
    }
  });

  // A choice is saved as it is made; it applies at the next connection.
  app.put("/api/network/choice", (req: Request, res: Response) => {
    try {
      const server = serverOf(req.body?.server);
      if (server === "allkin") allkinServer();
      // Absent: the address kept stays; empty: it goes.
      const raw: unknown = req.body?.headscaleUrl;
      const url = typeof raw === "string" ? (raw.trim() ? headscaleUrl(raw) : "") : undefined;
      saveChoice(server, url);
      logEvent("network.choice.saved", { data: { server, ...(url ? { url } : {}) } });
      res.json({ server, headscaleUrl: url ?? readConfig().network?.headscaleUrl ?? "" });
    } catch (error) {
      sendError(res, error, "choice");
    }
  });

  app.post("/api/network/tailscale/connect", async (req: Request, res: Response) => {
    try {
      const server = serverOf(req.body?.server);
      const url = targetUrl(server, req.body?.headscaleUrl);
      const rawKey = typeof req.body?.authKey === "string" ? req.body.authKey.trim() : "";
      // A key is one printable word: anything else is a paste gone wrong.
      if (rawKey && (rawKey.length > 4096 || !/^[\x21-\x7e]+$/.test(rawKey))) {
        throw new NetworkError(400, "invalid-key", t("http.network.invalidKey"));
      }
      // Joining another network leaves the one in force first.
      await keepTailscaleForFirewall({ server, url });
      saveChoice(server, server === "headscale" ? url : undefined);
      const result = await connectTailscale({ url, ...(rawKey ? { authKey: rawKey } : {}) });
      console.log(`[network] Tailscale connect (${server}): ${result.status}`);
      // Never the key, nor the sign-in address: whether there was a key, and where it stands.
      logEvent("network.tailscale.connect", { data: { server, status: result.status, withKey: Boolean(rawKey) } });
      res.json({ result, network: await networkInfo(req) });
    } catch (error) {
      sendError(res, error, "connect");
    }
  });

  /* While Allkin's firewall closes the Internet, a connected Tailscale is the
     way in that remains — the local network cannot be counted on: a VPS has
     none. It is then neither turned off, nor left, nor moved to another
     network from here (the owner's rule, 2026-10-21): the firewall is opened
     first. Turning it on, and joining the network it is on again, stay free. */
  async function keepTailscaleForFirewall(change?: { server: ServerKind; url: string }): Promise<void> {
    if (firewallChoice().mode === "off") return;
    const current = await tailscaleState(listening.port, readDistributionConfig().network.loginServer);
    if (current.backendState !== "Running") return;
    const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
    if (change && current.server.kind === change.server && sameUrl(current.server.url, change.url)) return;
    throw new NetworkError(409, "firewall-needs-tailscale", t("http.network.firewallNeedsTailscale"));
  }

  app.post("/api/network/tailscale/disconnect", async (req: Request, res: Response) => {
    try {
      await keepTailscaleForFirewall();
      await disconnectTailscale();
      console.log("[network] Tailscale disconnected");
      logEvent("network.tailscale.disconnected");
      res.json({ network: await networkInfo(req) });
    } catch (error) {
      sendError(res, error, "disconnect");
    }
  });

  app.post("/api/network/tailscale/logout", async (req: Request, res: Response) => {
    try {
      await keepTailscaleForFirewall();
      // Signing out empties the server Tailscale keeps (checked on 1.102):
      // without a choice of the user's, the one in force is kept first, so
      // the window still shows it and switching on goes back there.
      if (!readConfig().network?.server) {
        const state = await tailscaleState(listening.port, readDistributionConfig().network.loginServer);
        if (state.loggedIn) saveChoice(state.server.kind, state.server.kind === "headscale" ? state.server.url : undefined);
      }
      await logoutTailscale();
      console.log("[network] Tailscale signed out");
      logEvent("network.tailscale.loggedOut");
      res.json({ network: await networkInfo(req) });
    } catch (error) {
      sendError(res, error, "logout");
    }
  });

  app.post("/api/network/tailscale/install", async (req: Request, res: Response) => {
    try {
      const job = await installTailscale();
      console.log(`[network] Tailscale installation: ${job.status}`);
      logEvent("network.tailscale.install", { data: { job: job.status } });
      res.status(202).json({ job, network: await networkInfo(req) });
    } catch (error) {
      sendError(res, error, "install");
    }
  });

  // ---- The firewall ----

  app.get("/api/network/firewall", async (req: Request, res: Response) => {
    try {
      res.json(await firewallState(listening.port, req, req.query.fresh === "1"));
    } catch (error) {
      console.error(`[firewall] state: ${error instanceof Error ? error.message : error}`);
      res.status(500).json({ error: t("http.common.serverError") });
    }
  });

  app.put("/api/network/firewall", async (req: Request, res: Response) => {
    const mode: unknown = req.body?.mode;
    const lan: unknown = req.body?.lan;
    if (!isFirewallMode(mode) || typeof lan !== "boolean") {
      res.status(400).json({ error: t("http.common.badRequest") });
      return;
    }
    try {
      const before = firewallChoice();
      const trial = await changeFirewall({ mode, lan }, listening.port, req);
      if (!trial) {
        console.log("[firewall] rules taken away");
        logEvent("network.firewall.applied", { data: { mode, lan, port: listening.port, from: before.mode } });
      } else {
        console.log(`[firewall] rules "${mode}" (local network ${lan ? "open" : "closed"}) in force, waiting for the page`);
        // The confirmation must cross the new rules as a visitor would: on a
        // new connection, not on one opened before them (conntrack lets
        // those through).
        res.setHeader("Connection", "close");
        deps.closeIdleConnections();
      }
      res.json({ pending: trial, firewall: await firewallState(listening.port, req, true) });
    } catch (error) {
      sendFirewallError(res, error, "apply");
    }
  });

  app.post("/api/network/firewall/confirm", async (req: Request, res: Response) => {
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    try {
      const before = firewallChoice();
      const choice = await confirmFirewall(token);
      console.log(`[firewall] rules "${choice.mode}" confirmed by the page`);
      logEvent("network.firewall.applied", { data: { mode: choice.mode, lan: choice.lan, port: listening.port, from: before.mode } });
      res.json({ firewall: await firewallState(listening.port, req, true) });
    } catch (error) {
      sendFirewallError(res, error, "confirm");
    }
  });

  app.post("/api/network/firewall/install", async (req: Request, res: Response) => {
    try {
      const manager = await installNftables();
      console.log(`[firewall] nftables installed${manager ? ` (${manager})` : ""}`);
      logEvent("network.firewall.installed", { data: { manager } });
      res.json({ firewall: await firewallState(listening.port, req, true) });
    } catch (error) {
      sendFirewallError(res, error, "install");
    }
  });
}
