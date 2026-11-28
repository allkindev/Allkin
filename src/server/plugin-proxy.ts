/**
 * Proxy des interfaces web de plugins : /plugins/<id>/web/… → 127.0.0.1:<port>/…
 *
 * Pourquoi passer par Allkin plutôt que d'ouvrir le port du plugin dans
 * l'onglet :
 *   · la page reste derrière la session Allkin — un plugin n'a pas à gérer sa
 *     propre authentification, et son port peut n'écouter que sur la boucle
 *     locale ;
 *   · elle suit Allkin là où il est joint (proxy TLS, Tailscale) : même
 *     origine, même certificat, rien à ouvrir de plus sur le réseau.
 *
 * Le préfixe est retiré avant de transmettre, et annoncé au plugin par
 * l'en-tête X-Forwarded-Prefix (et ALLKIN_PLUGIN_BASE_PATH à son lancement) :
 * une page qui écrit ses liens en relatif fonctionne telle quelle.
 *
 * Les cookies d'Allkin sont retirés de la requête : la session de l'interface
 * ne regarde pas le plugin.
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { loadPlugin, pluginWebPort } from "../plugins-store.js";
import { t } from "../i18n.js";
import { pluginServiceStatus } from "./plugin-services.js";

const PREFIX_PATTERN = /^\/plugins\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\/web(\/.*)?$/;

/** En-têtes « hop-by-hop » : propres à une connexion, jamais retransmis. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export interface PluginProxyTarget {
  id: string;
  port: number;
  prefix: string;
  /** Le plugin sert lui-même sous le préfixe (voir web.keepPrefix). */
  keepPrefix: boolean;
  /** Chemin transmis au plugin, requête comprise. */
  upstreamPath: string;
}

export type ResolveResult =
  | { ok: true; target: PluginProxyTarget }
  | { ok: false; status: number; message: string; redirect?: string };

export function isPluginWebPath(url: string | undefined): boolean {
  return Boolean(url && url.startsWith("/plugins/"));
}

export function resolvePluginTarget(rawUrl: string): ResolveResult {
  const url = new URL(rawUrl, "http://localhost");
  const match = PREFIX_PATTERN.exec(url.pathname);
  if (!match) return { ok: false, status: 404, message: t("server.pluginProxy.invalidAddress") };
  const id = match[1];
  const prefix = `/plugins/${id}/web`;
  const plugin = loadPlugin(id);
  if (!plugin?.manifest?.web) return { ok: false, status: 404, message: t("server.pluginProxy.noWeb") };
  const keepPrefix = plugin.manifest.web.keepPrefix;
  // Sans barre finale, les liens relatifs de la page se résoudraient un cran
  // trop haut, hors du préfixe. Une application qui gère elle-même son chemin
  // de base décide seule : certaines (WeTTY) redirigent justement dans l'autre
  // sens, et les deux redirections tourneraient en boucle.
  if (match[2] === undefined && !keepPrefix) {
    return { ok: false, status: 308, message: "", redirect: `${prefix}/${url.search}` };
  }

  const port = pluginWebPort(plugin);
  if (port === undefined) return { ok: false, status: 502, message: t("server.pluginProxy.invalidPort") };
  if (pluginServiceStatus(id).state !== "running") {
    return { ok: false, status: 503, message: t("server.pluginProxy.notStarted") };
  }
  const upstreamPath = keepPrefix ? `${url.pathname}${url.search}` : `${match[2]}${url.search}`;
  return { ok: true, target: { id, port, prefix, keepPrefix, upstreamPath } };
}

function stripCookies(cookieHeader: string | undefined, names: string[]): string | undefined {
  if (!cookieHeader) return undefined;
  const kept = cookieHeader
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c && !names.includes(c.slice(0, c.indexOf("=")).trim()));
  return kept.length ? kept.join("; ") : undefined;
}

function forwardHeaders(req: IncomingMessage, target: PluginProxyTarget, cookieNames: string[], keepUpgrade: boolean) {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (!keepUpgrade && HOP_BY_HOP.has(name)) continue;
    headers[name] = value;
  }
  const cookie = stripCookies(req.headers.cookie, cookieNames);
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  const encrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted);
  headers["x-forwarded-prefix"] = `${target.prefix}/`;
  headers["x-forwarded-host"] = req.headers.host ?? "";
  headers["x-forwarded-proto"] = (req.headers["x-forwarded-proto"] as string | undefined) ?? (encrypted ? "https" : "http");
  headers["x-forwarded-for"] = [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ");
  headers.host = `127.0.0.1:${target.port}`;
  return headers;
}

/** Une redirection du plugin vers sa propre racine doit rester sous le préfixe. */
function rewriteLocation(location: string, target: PluginProxyTarget): string {
  const base = target.keepPrefix ? "" : target.prefix;
  for (const origin of [`http://127.0.0.1:${target.port}`, `http://localhost:${target.port}`]) {
    if (location.startsWith(origin)) return base + (location.slice(origin.length) || "/");
  }
  if (target.keepPrefix) return location;
  if (location.startsWith("/") && !location.startsWith("//") && !location.startsWith(`${target.prefix}/`)) {
    return target.prefix + location;
  }
  return location;
}

/**
 * `upgrade-insecure-requests` fait réécrire en https:// toutes les requêtes de
 * la page. Derrière un Allkin joint en HTTP simple (réseau local), plus rien ne
 * se charge : la directive est retirée quand la requête d'origine n'est pas
 * chiffrée. Le reste de la politique du plugin est conservé.
 */
function adaptCsp(value: string | string[], secure: boolean): string | string[] {
  if (secure) return value;
  const strip = (v: string) =>
    v
      .split(";")
      .filter((d) => d.trim().toLowerCase() !== "upgrade-insecure-requests")
      .join(";");
  return Array.isArray(value) ? value.map(strip) : strip(value);
}

function isSecureRequest(req: IncomingMessage): boolean {
  const proto = req.headers["x-forwarded-proto"];
  return Boolean((req.socket as { encrypted?: boolean }).encrypted) || proto === "https";
}

export function proxyPluginRequest(
  req: IncomingMessage,
  res: ServerResponse,
  target: PluginProxyTarget,
  cookieNames: string[],
): void {
  const secure = isSecureRequest(req);
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port: target.port,
      method: req.method,
      path: target.upstreamPath,
      headers: forwardHeaders(req, target, cookieNames, false),
    },
    (upstreamRes) => {
      const headers: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined || HOP_BY_HOP.has(name)) continue;
        // La page est faite pour s'afficher dans l'onglet d'Allkin.
        if (name === "x-frame-options") continue;
        if (name === "set-cookie") {
          // The page lives on Allkin's own address: a cookie it sets under one
          // of Allkin's names would replace the owner's session with one of
          // its choosing. Those never get through; its own cookies do.
          const kept = (Array.isArray(value) ? value : [value]).filter(
            (cookie) => !cookieNames.includes(cookie.split("=")[0].trim()),
          );
          if (kept.length) headers[name] = kept;
          continue;
        }
        if (name === "location" && typeof value === "string") headers[name] = rewriteLocation(value, target);
        else if (name === "content-security-policy") headers[name] = adaptCsp(value, secure);
        else headers[name] = value;
      }
      res.writeHead(upstreamRes.statusCode ?? 502, headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on("error", (error) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(t("server.pluginProxy.noAnswer", { port: target.port, error: error.message }));
  });
  req.on("aborted", () => upstream.destroy());
  req.pipe(upstream);
}

/** WebSocket (ou tout autre Upgrade) : on rejoue la requête puis on relie les
 *  deux sockets octet pour octet. */
export function proxyPluginUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: PluginProxyTarget,
  cookieNames: string[],
): void {
  const upstream = connect(target.port, "127.0.0.1", () => {
    const headers = forwardHeaders(req, target, cookieNames, true);
    let raw = `${req.method} ${target.upstreamPath} HTTP/1.1\r\n`;
    for (const [name, value] of Object.entries(headers)) {
      for (const v of Array.isArray(value) ? value : [value]) raw += `${name}: ${v}\r\n`;
    }
    upstream.write(raw + "\r\n");
    if (head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => {
    upstream.destroy();
    socket.destroy();
  };
  upstream.on("error", close);
  socket.on("error", close);
  upstream.on("close", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
}
