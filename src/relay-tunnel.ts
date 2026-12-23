/**
 * The address of this machine on the Allkin site (2026-12-21): https://<address>.ui.allk.in,
 * served by the site's relay through a tunnel that Allkin opens from here — nothing to open
 * on the router. Each exchange of machine-sync.ts tells whether the site gives the machine an
 * address (`relay.url`); the preference remoteAddress (off by default) must allow it as well.
 *
 * The relay lets nothing through before the owner has signed in to the site. Here every
 * request still reaches the local server as one from the internet: the headers the server
 * trusts from its loopback (Tailscale-User-Login, X-Forwarded-*, X-Real-IP, Forwarded) are
 * dropped, and only the client address the relay states is set.
 *
 * Frames on the tunnel: [type:1][stream:4][payload], heads and closes in JSON — the same
 * numbers as the relay's (allkin-relais/relais.mjs).
 */
import http from "node:http";
import { BlockList, isIP } from "node:net";
import { WebSocket, type RawData } from "ws";
import { accountToken } from "./allkin-account.js";
import { DEFAULT_WEB_HOST, DEFAULT_WEB_PORT, readConfig } from "./config.js";
import { preferences } from "./preferences.js";

const F = {
  REQ_HEAD: 1, REQ_BODY: 2, REQ_END: 3,
  RES_HEAD: 4, RES_BODY: 5, RES_END: 6,
  RESET: 7, PAUSE: 8, RESUME: 9,
  WS_OPEN: 10, WS_ACCEPT: 11, WS_REFUSE: 12, WS_MSG: 13, WS_CLOSE: 14,
  HELLO: 15,
} as const;

const CHUNK = 64 * 1024;
const HIGH_WATER = 4 * 1024 * 1024;
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 5 * 60_000;
/** Refused by the site (no address, rights withdrawn, version too old): asked again rarely. */
const REFUSED_RETRY_MS = 10 * 60_000;
/** The relay pings every 25 s; silent longer than this, the tunnel is dead. */
const SILENCE_MS = 70_000;

export type RelayState = "off" | "connecting" | "connected" | "refused";

interface Stream {
  frame(type: number, payload: Buffer): void;
  abort(): void;
}

let wantedUrl: string | null = null;
let tunnel: WebSocket | null = null;
let state: RelayState = "off";
let failures = 0;
let retryTimer: NodeJS.Timeout | null = null;
let watchTimer: NodeJS.Timeout | null = null;
let lastHeard = 0;
let address = "";
const streams = new Map<number, Stream>();

/** What the member area is told of the tunnel. */
export function relayState(): RelayState {
  return state;
}

/** The address the relay gave this machine, while the tunnel is up. */
export function relayAddress(): string {
  return state === "connected" ? address : "";
}

/** A machine nobody owns yet only listens on itself (http.ts): it is never put on the internet. */
function owned(): boolean {
  const config = readConfig();
  return Boolean(config.webPasswordHash || config.webInitialPassword);
}

/** The relay's address as the site gives it: wss only — ws to this machine (*.localhost) for tests. */
function validUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  try {
    const url = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.hostname.endsWith(".localhost");
    if (url.protocol === "wss:" || (url.protocol === "ws:" && loopback)) return url.href;
  } catch {
    // A malformed address opens nothing.
  }
  return null;
}

/** Called after each exchange with the site: the relay to use, or null to close the tunnel. */
export function updateRelay(raw: unknown): void {
  const url = validUrl(raw);
  if (!url || !preferences().remoteAddress || !owned() || !accountToken()) {
    stopRelay();
    return;
  }
  if (url === wantedUrl && (tunnel || retryTimer)) return;
  stopRelay();
  wantedUrl = url;
  connect();
  // The preference switched off closes the tunnel at once, not at the next exchange.
  watchTimer = setInterval(() => {
    if (!preferences().remoteAddress || !owned()) stopRelay();
    else if (tunnel && state === "connected" && Date.now() - lastHeard > SILENCE_MS) tunnel.terminate();
  }, 5_000);
  watchTimer.unref();
}

export function stopRelay(): void {
  wantedUrl = null;
  if (retryTimer) clearTimeout(retryTimer);
  if (watchTimer) clearInterval(watchTimer);
  retryTimer = null;
  watchTimer = null;
  const open = tunnel;
  tunnel = null;
  if (open) open.terminate();
  closeStreams();
  if (state !== "off") console.log("[relay] tunnel closed");
  state = "off";
  address = "";
}

function connect(): void {
  const token = accountToken();
  if (!wantedUrl || !token) return;
  state = "connecting";
  let refusedStatus = 0;
  const socket = new WebSocket(wantedUrl, {
    headers: { authorization: `Bearer ${token}` },
    maxPayload: 1024 * 1024,
    handshakeTimeout: 15_000,
  });
  tunnel = socket;
  // Refused by the relay (the site said no, or the relay is down): terminate() is what makes
  // `ws` emit close, and with it the next attempt; destroying the request leaves it hanging.
  socket.on("unexpected-response", (_req, res) => {
    refusedStatus = res.statusCode ?? 0;
    res.resume();
    socket.terminate();
  });
  socket.on("open", () => {
    failures = 0;
    lastHeard = Date.now();
    state = "connected";
    console.log("[relay] tunnel open");
  });
  socket.on("ping", () => {
    lastHeard = Date.now();
  });
  socket.on("message", (data: RawData, isBinary: boolean) => {
    lastHeard = Date.now();
    if (isBinary) receive(toBuffer(data));
  });
  socket.on("error", (error) => {
    if (!refusedStatus) console.warn(`[relay] tunnel error: ${error.message}`);
  });
  socket.on("close", () => {
    if (tunnel !== socket) return;
    tunnel = null;
    closeStreams();
    address = "";
    if (!wantedUrl) {
      state = "off";
      return;
    }
    const refused = refusedStatus === 401 || refusedStatus === 403;
    state = refused ? "refused" : "connecting";
    failures += 1;
    const delay = refused
      ? REFUSED_RETRY_MS
      : Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(failures, 8)) * (0.75 + Math.random() / 2);
    if (refused) console.log(`[relay] tunnel refused by the site (${refusedStatus})`);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
    retryTimer.unref();
  });
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function send(type: number, stream: number, payload?: Buffer | object): void {
  if (!tunnel || tunnel.readyState !== WebSocket.OPEN) return;
  const body = payload === undefined ? Buffer.alloc(0) : Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const out = Buffer.allocUnsafe(5 + body.length);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(stream, 1);
  body.copy(out, 5);
  tunnel.send(out);
}

function parse(payload: Buffer): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(payload.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function closeStreams(): void {
  for (const stream of streams.values()) stream.abort();
  streams.clear();
}

function receive(data: Buffer): void {
  if (data.length < 5) return;
  const type = data.readUInt8(0);
  const id = data.readUInt32BE(1);
  const payload = data.subarray(5);
  if (type === F.HELLO) {
    const given = parse(payload)?.address;
    address = typeof given === "string" && /^[a-z0-9.-]{1,253}$/.test(given) ? given : "";
    return;
  }
  if (type === F.REQ_HEAD) return openRequest(id, payload);
  if (type === F.WS_OPEN) return openWebSocket(id, payload);
  streams.get(id)?.frame(type, payload);
}

/** Where the local server listens: its loopback when it listens on every interface. */
function localTarget(): { host: string; port: number } {
  const config = readConfig();
  const host = config.webHost ?? DEFAULT_WEB_HOST;
  return { host: host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host, port: config.webPort ?? DEFAULT_WEB_PORT };
}

const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "trailers", "transfer-encoding", "upgrade", "http2-settings", "host"]);

/** Headers that a proxy, a framework or this server might read as said by a proxy of the machine. */
const SPOOFED = new Set(["forwarded", "x-forwarded", "x-real-ip", "true-client-ip", "x-client-ip", "client-ip",
  "cf-connecting-ip", "x-cluster-client-ip", "x-original-url", "x-original-uri", "x-rewrite-url", "x-host",
  "x-http-method-override", "x-http-method", "x-method-override"]);

/** Client addresses never stated to the server: its own (loopback, unspecified) and Tailscale's,
 *  which the server would read as a request from the tailnet (firewall.ts, requestPath). */
const TRUSTED_RANGES = new BlockList();
TRUSTED_RANGES.addSubnet("127.0.0.0", 8, "ipv4");
TRUSTED_RANGES.addSubnet("0.0.0.0", 8, "ipv4");
TRUSTED_RANGES.addSubnet("100.64.0.0", 10, "ipv4");
TRUSTED_RANGES.addSubnet("::1", 128, "ipv6");
TRUSTED_RANGES.addSubnet("::", 128, "ipv6");
TRUSTED_RANGES.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

function statedClient(value: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value)?.[1];
  const address = mapped ?? value;
  const family = isIP(address);
  if (!family) return "";
  try {
    return TRUSTED_RANGES.check(address, family === 4 ? "ipv4" : "ipv6") ? "" : address;
  } catch {
    return "";
  }
}

/** The headers of a request from the relay, as the local server must read them. */
function localHeaders(raw: unknown, websocket: boolean): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  const given = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  for (const [key, value] of Object.entries(given)) {
    const name = key.toLowerCase();
    if (HOP.has(name) || SPOOFED.has(name) || name.startsWith("x-forwarded-") || name.startsWith("tailscale-")) continue;
    if (websocket && name.startsWith("sec-websocket-")) continue;
    if (typeof value === "string") out[name] = value;
    else if (Array.isArray(value) && value.every((v) => typeof v === "string")) out[name] = value as string[];
  }
  const client = typeof given["x-forwarded-for"] === "string" ? statedClient(given["x-forwarded-for"].trim()) : "";
  // An address of the documentation range stands in when the relay states none, or one the server
  // would trust: never the loopback, never Tailscale's.
  out["x-forwarded-for"] = client || "192.0.2.1";
  out["x-forwarded-proto"] = "https";
  if (address) {
    out["x-forwarded-host"] = address;
    out.host = address;
  }
  return out;
}

function validPath(path: unknown): path is string {
  return typeof path === "string" && path.startsWith("/") && path.length <= 8192 && !/[\r\n\s]/.test(path);
}

/** Each request asks again: the preference switched off, or the machine reset, closes the tunnel. */
function stillOpen(): boolean {
  if (preferences().remoteAddress && owned()) return true;
  stopRelay();
  return false;
}

function openRequest(id: number, payload: Buffer): void {
  if (!stillOpen()) return;
  const head = parse(payload);
  const method = head?.method;
  if (!head || typeof method !== "string" || !/^[A-Z]{1,16}$/.test(method) || !validPath(head.path)) {
    send(F.RESET, id);
    return;
  }
  const { host, port } = localTarget();
  let response: http.IncomingMessage | null = null;
  let ended = false;
  const finish = (): void => {
    ended = true;
    streams.delete(id);
  };
  const request = http.request({ host, port, method, path: head.path, headers: localHeaders(head.headers, false) }, (res) => {
    response = res;
    send(F.RES_HEAD, id, { status: res.statusCode, headers: res.headers });
    res.on("data", (chunk: Buffer) => {
      for (let i = 0; i < chunk.length; i += CHUNK) send(F.RES_BODY, id, chunk.subarray(i, i + CHUNK));
      if (tunnel && tunnel.bufferedAmount > HIGH_WATER) {
        res.pause();
        const wait = setInterval(() => {
          if (ended || !tunnel || tunnel.bufferedAmount <= HIGH_WATER / 2) {
            clearInterval(wait);
            if (!ended) res.resume();
          }
        }, 20);
      }
    });
    res.on("end", () => {
      if (ended) return;
      send(F.RES_END, id);
      finish();
    });
    res.on("error", () => {
      if (ended) return;
      send(F.RESET, id);
      finish();
    });
  });
  request.on("error", () => {
    if (ended) return;
    if (!response) send(F.RES_HEAD, id, { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } });
    send(F.RES_END, id);
    finish();
  });
  streams.set(id, {
    frame(type, body) {
      if (type === F.REQ_BODY) {
        if (!request.write(body)) {
          send(F.PAUSE, id);
          request.once("drain", () => send(F.RESUME, id));
        }
      } else if (type === F.REQ_END) request.end();
      else if (type === F.PAUSE) response?.pause();
      else if (type === F.RESUME) response?.resume();
      else if (type === F.RESET) {
        finish();
        request.destroy();
        response?.destroy();
      }
    },
    abort() {
      ended = true;
      request.destroy();
      response?.destroy();
    },
  });
}

function openWebSocket(id: number, payload: Buffer): void {
  if (!stillOpen()) return;
  const head = parse(payload);
  if (!head || !validPath(head.path)) {
    send(F.WS_REFUSE, id, { status: 400 });
    return;
  }
  const { host, port } = localTarget();
  const given = head.headers && typeof head.headers === "object" ? (head.headers as Record<string, unknown>) : {};
  const protocols = typeof given["sec-websocket-protocol"] === "string"
    ? given["sec-websocket-protocol"].split(",").map((p) => p.trim()).filter(Boolean)
    : [];
  let opened = false;
  let closed = false;
  const queue: Buffer[] = [];
  let local: WebSocket;
  try {
    local = new WebSocket(`ws://${host.includes(":") ? `[${host}]` : host}:${port}${head.path}`, protocols, {
      headers: localHeaders(given, true),
      maxPayload: 16 * 1024 * 1024,
      handshakeTimeout: 10_000,
    });
  } catch {
    // A protocol list `ws` refuses (repeated, malformed): refused, not thrown.
    send(F.WS_REFUSE, id, { status: 400 });
    return;
  }
  const finish = (): void => {
    closed = true;
    streams.delete(id);
  };
  local.on("unexpected-response", (_req, res) => {
    send(F.WS_REFUSE, id, { status: res.statusCode });
    res.resume();
    finish();
    local.terminate();
  });
  local.on("open", () => {
    opened = true;
    send(F.WS_ACCEPT, id, { protocol: local.protocol });
    for (const message of queue) relayToLocal(message);
    queue.length = 0;
  });
  local.on("message", (data: RawData, isBinary: boolean) => {
    send(F.WS_MSG, id, Buffer.concat([Buffer.from([isBinary ? 1 : 0]), toBuffer(data)]));
  });
  local.on("close", (code: number, reason: Buffer) => {
    if (closed) return;
    send(F.WS_CLOSE, id, { code, reason: reason.toString("utf8").slice(0, 120) });
    finish();
  });
  local.on("error", () => {
    if (closed) return;
    if (!opened) send(F.WS_REFUSE, id, { status: 502 });
    else send(F.WS_CLOSE, id, { code: 1011, reason: "" });
    finish();
  });
  function relayToLocal(message: Buffer): void {
    if (message.length && local.readyState === WebSocket.OPEN) local.send(message.subarray(1), { binary: message[0] === 1 });
  }
  streams.set(id, {
    frame(type, body) {
      if (type === F.WS_MSG) {
        if (opened) relayToLocal(body);
        else queue.push(Buffer.from(body));
      } else if (type === F.WS_CLOSE || type === F.RESET) {
        const close = parse(body);
        const code = Number(close?.code);
        finish();
        if (code >= 3000 && code <= 4999) local.close(code);
        else if (opened) local.close(1000);
        else local.terminate();
      }
    },
    abort() {
      closed = true;
      local.terminate();
    },
  });
}
