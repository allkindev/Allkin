/**
 * What the agent's browser may connect to, enforced where connections are
 * made (2026-11-29).
 *
 * The first filter judged the address of each request as Playwright hands it
 * to a route (engine.ts). Two things went past it:
 *
 *   - a redirect: Playwright continues a redirected request by itself, the
 *     route is never called for the hop — a public page answering
 *     `302 Location: http://127.0.0.1:8384/` took the browser inside;
 *   - an address written another way: `[::ffff:127.0.0.1]` is the loopback,
 *     and a test made on the text of the address did not know it.
 *
 * So the judgment moved to two places that cannot be gone round:
 *
 *   - `isPrivateAddress` reads an address as bytes — IPv4, IPv6, and the
 *     IPv4 address an IPv6 one carries (mapped, compatible, NAT64, 6to4);
 *   - the server's Chrome reaches the network through a proxy of Allkin's
 *     own, on the loopback: every connection it opens — a page, a redirect,
 *     a picture, a frame, a script's fetch, a WebSocket — asks the proxy,
 *     which resolves the name itself, judges the addresses and connects to
 *     the one it judged. The name is resolved once, by the one that judges:
 *     a name that changes its answer between the check and the connection
 *     gains nothing.
 *
 * The proxy listens on 127.0.0.1 on a port the system picks and asks for a
 * credential made at its start, known to the browsers Allkin launches only:
 * another program of the machine cannot borrow it.
 *
 * The Chrome of a user's PC does not go through it — its network is the
 * PC's, not this machine's: there the route filter and the check of the
 * address a navigation landed on stand alone (engine.ts).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";

/* ---- Addresses, as bytes ---------------------------------------------------- */

function ipv4Bytes(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return bytes.every((byte) => byte >= 0 && byte <= 255) ? bytes : null;
}

/** The sixteen bytes of an IPv6 address, `::` and a dotted tail understood. */
function ipv6Bytes(text: string): number[] | null {
  let address = text.split("%")[0]!.toLowerCase(); // a zone index names an interface, not an address
  let tail: number[] = [];
  const lastColon = address.lastIndexOf(":");
  if (address.includes(".")) {
    const v4 = ipv4Bytes(address.slice(lastColon + 1));
    if (!v4) return null;
    tail = v4;
    address = address.slice(0, lastColon) + ":0:0"; // two groups stand for the four bytes
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  if (!head || !rest) return null;
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 0 : missing !== 0) return null;
  const all = [...head, ...new Array<number>(Math.max(missing, 0)).fill(0), ...rest];
  const bytes = all.flatMap((group) => [group >> 8, group & 0xff]);
  if (tail.length === 4) bytes.splice(12, 4, ...tail);
  return bytes.length === 16 ? bytes : null;
}

/** IPv4 ranges that are this machine, its networks, or nobody's. */
function privateV4([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return true; // "this" network, private, loopback
  if (a === 100 && b! >= 64 && b! <= 127) return true; // carrier-grade NAT: Tailscale
  if (a === 169 && b === 254) return true; // link-local, the cloud's metadata
  if (a === 172 && b! >= 16 && b! <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true; // protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  return a! >= 224; // multicast, reserved, broadcast
}

/**
 * Whether an address belongs to the machine or to its networks. Anything that
 * does not read as an address is private: what cannot be judged is refused.
 */
export function isPrivateAddress(address: string): boolean {
  const text = address.replace(/^\[|\]$/g, "");
  const v4 = ipv4Bytes(text);
  if (v4) return privateV4(v4);
  const v6 = ipv6Bytes(text);
  if (!v6) return true;
  const zeros = (from: number, to: number) => v6.slice(from, to).every((byte) => byte === 0);
  // ::, ::1, and the IPv4 addresses written in IPv6: ::a.b.c.d, ::ffff:a.b.c.d
  if (zeros(0, 12)) return zeros(12, 15) && v6[15]! <= 1 ? true : privateV4(v6.slice(12));
  if (zeros(0, 10) && v6[10] === 0xff && v6[11] === 0xff) return privateV4(v6.slice(12));
  // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address too.
  if (v6[0] === 0x00 && v6[1] === 0x64 && v6[2] === 0xff && v6[3] === 0x9b && zeros(4, 12)) return privateV4(v6.slice(12));
  if (v6[0] === 0x20 && v6[1] === 0x02) return privateV4(v6.slice(2, 6));
  if (v6[0] === 0x20 && v6[1] === 0x01 && v6[2] === 0 && v6[3] === 0) return true; // Teredo: an IPv4 address hidden in it
  if ((v6[0]! & 0xfe) === 0xfc) return true; // fc00::/7, unique local
  if (v6[0] === 0xfe && (v6[1]! & 0x80) === 0x80) return true; // fe80::/10 link-local, fec0::/10 site-local
  return v6[0] === 0xff; // multicast
}

/* ---- The proxy -------------------------------------------------------------- */

/** The answer of the judge: the address to connect to, or why not. */
export type Verdict = { ok: true; address: string } | { ok: false; reason: string };

/** Judges a host a browser asks for: resolves it, and names the address to use. */
export type Judge = (host: string) => Promise<Verdict>;

export interface FilterProxy {
  /** `http://127.0.0.1:<port>`, for Chrome's proxy setting. */
  server: string;
  username: string;
  password: string;
}

const IDLE_MS = 5 * 60_000;

function splitHostPort(target: string, fallbackPort: number): { host: string; port: number } | null {
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(target);
  if (!match) return null;
  const port = match[2] ? Number(match[2]) : fallbackPort;
  if (!(port > 0 && port < 65536)) return null;
  return { host: match[1]!.replace(/^\[|\]$/g, ""), port };
}

function refuse(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

let running: Promise<FilterProxy> | null = null;

/**
 * The proxy of the browsers, started at the first one and kept: one for the
 * machine, the judge called at every connection (so a setting changed in the
 * Settings holds at the next one).
 */
export function filterProxy(judge: Judge): Promise<FilterProxy> {
  running ??= start(judge);
  return running;
}

function start(judge: Judge): Promise<FilterProxy> {
  const username = "allkin";
  const password = randomBytes(24).toString("hex");
  const expected = Buffer.from(`Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`);
  const authorised = (req: IncomingMessage): boolean => {
    const given = Buffer.from(String(req.headers["proxy-authorization"] ?? ""));
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const askCredential = "407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"allkin\"";

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    // A plain http:// request: the whole address is on the request line.
    void (async () => {
      if (!authorised(req)) {
        res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="allkin"', "Content-Length": 0 }).end();
        return;
      }
      let url: URL;
      try {
        url = new URL(req.url ?? "");
      } catch {
        res.writeHead(400, { "Content-Length": 0 }).end();
        return;
      }
      if (url.protocol !== "http:") {
        res.writeHead(400, { "Content-Length": 0 }).end();
        return;
      }
      const verdict = await judge(url.hostname.replace(/^\[|\]$/g, ""));
      if (!verdict.ok) {
        res.writeHead(403, { "Content-Length": 0, "X-Allkin-Refused": verdict.reason }).end();
        return;
      }
      const headers = { ...req.headers };
      for (const name of Object.keys(headers)) if (name.startsWith("proxy-")) delete headers[name];
      const upstream = httpRequest(
        { host: verdict.address, family: isIP(verdict.address) || undefined, port: url.port ? Number(url.port) : 80, method: req.method, path: url.pathname + url.search, headers, setHost: false },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.statusMessage, answer.rawHeaders);
          answer.pipe(res);
        },
      );
      upstream.setTimeout(IDLE_MS, () => upstream.destroy());
      upstream.on("error", () => {
        if (!res.headersSent) res.writeHead(502, { "Content-Length": 0 });
        res.end();
      });
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(502, { "Content-Length": 0 });
      res.end();
    });
  });

  // https://, and a WebSocket: a tunnel to host:port.
  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on("error", () => {});
    void (async () => {
      if (!authorised(req)) return refuse(client, askCredential);
      const target = splitHostPort(req.url ?? "", 443);
      if (!target) return refuse(client, "400 Bad Request");
      const verdict = await judge(target.host);
      if (!verdict.ok) return refuse(client, "403 Forbidden");
      const upstream = connect({ host: verdict.address, port: target.port });
      upstream.setTimeout(IDLE_MS, () => upstream.destroy());
      let established = false;
      upstream.on("error", () => (established ? client.destroy() : refuse(client, "502 Bad Gateway")));
      upstream.once("connect", () => {
        established = true;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
    })().catch(() => refuse(client, "502 Bad Gateway"));
  });
  server.on("clientError", (_error, socket) => socket.destroy());

  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      // The proxy never keeps the server from stopping.
      server.unref();
      resolvePromise({ server: `http://127.0.0.1:${port}`, username, password });
    });
  });
}
