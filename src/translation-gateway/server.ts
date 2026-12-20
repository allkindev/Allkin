/**
 * The translation gateway: where the engine finds, on this machine, an API in
 * the one format it speaks, for the providers that speak another (2026-12-18).
 *
 * The engine is given the gateway's address in place of the provider's
 * (`ANTHROPIC_BASE_URL`, config.ts): it posts its Messages requests there,
 * the gateway translates each one, sends it to the provider and translates
 * the answer back (call.ts). It keeps nothing of a conversation.
 *
 * It listens on 127.0.0.1 only, on a port the system picks, in the process
 * that launches the engine, and is started the first time it is needed.
 *
 * The provider's key never leaves this process. The engine is handed a
 * ticket — a random value made here, which stands for one provider and one
 * key — where it expects its token: it presents the ticket, the gateway
 * presents the key. A ticket opens this gateway and nothing else, and dies
 * with the process.
 *
 *   POST /<provider>/v1/messages     translated, as a stream or as one message
 *   POST /<provider>/<door>/v1/messages   the same, for an engine whose wait
 *                                    is watched (watchGateway)
 *   anything else                    404 — counting tokens included: the
 *                                    engine then estimates by itself
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { callUpstream } from "./call.js";
import { errorBody, statusOf, type GatewayError } from "./errors.js";
import { isObject, str } from "./request.js";
import { messageOf, type AnthropicEvent } from "./stream.js";
import { upstreamOf, type Upstream } from "./upstreams.js";

/** What the engine is given to reach a provider through the gateway. */
export interface GatewayDoor {
  /** `http://127.0.0.1:<port>/<provider>`, or `…/<provider>/<door>` for an
   *  engine with a door of its own: the engine adds `/v1/messages`. */
  url: string;
  /** The ticket, to present as a bearer token. */
  token: string;
}

/** A request of the engine holds a whole conversation, pictures included. */
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** A sign of life while the provider says nothing — a model that thinks
 *  before it writes: Anthropic's API sends the same. */
const PING_MS = 15_000;

interface Ticket {
  value: Buffer;
  upstream: Upstream;
  key: string;
}
const tickets: Ticket[] = [];

/** The name of a door: what tells the requests of one engine from another's. */
const DOOR = /^[A-Za-z0-9_-]{1,64}$/;

/** A provider that keeps a request waiting. */
export interface GatewayWait {
  /** The provider's name. */
  provider: string;
  model: string;
  /** Since when it has said nothing, in milliseconds since the epoch. */
  since: number;
  /** Whether the request offered tools: the requests the engine sends on
   *  its own account — naming the session — offer none. */
  tools: boolean;
}
/** Who watches a door. The gateway keeps nothing of what it tells. */
export interface GatewayWatcher {
  /**
   * The longest wait of the moment behind the door, or nothing once no
   * request waits any more: a state, told each time it may have changed.
   */
  waiting(wait: GatewayWait | undefined): void;
  /** A wait given up: the provider had the request and said nothing for `ms`. */
  gaveUp?(wait: GatewayWait, ms: number): void;
  /** A request refused because it alone asks more tokens than the account
   *  may spend in a minute (GatewayError.overQuota). */
  overQuota?(wait: GatewayWait): void;
  /** How long a provider may say nothing before the wait is told, in milliseconds: ten seconds when not given. */
  patienceMs?: number;
  /** The waits this watcher is told of, when not all of them. */
  only?(wait: GatewayWait): boolean;
}
interface Watcher {
  watcher: GatewayWatcher;
  patience: number;
}
const watchers = new Map<string, Watcher>();
/** The requests each door keeps waiting, the oldest first. */
const waits = new Map<string, GatewayWait[]>();

/**
 * Watches the requests that come through one door (openGateway): the
 * watcher is told when the provider has said nothing to one of them for its
 * patience — before its first word, or in the middle of an answer —, when
 * none of them waits any more, and when a wait is given up. A conversation
 * can then say what it waits for instead of looking stuck. Returns what
 * ends the watch.
 */
export function watchGateway(door: string, watcher: GatewayWatcher): () => void {
  const entry: Watcher = { watcher, patience: watcher.patienceMs ?? 10_000 };
  watchers.set(door, entry);
  return () => {
    if (watchers.get(door) === entry) watchers.delete(door);
  };
}

/** Tells who watches `door`; what a watcher throws stays with it. */
function tellWatcher(door: string | undefined, tell: (watcher: GatewayWatcher) => void): void {
  const entry = door ? watchers.get(door) : undefined;
  if (!entry) return;
  try {
    tell(entry.watcher);
  } catch (error) {
    console.error(`[translation-gateway] watcher failed: ${error instanceof Error ? error.message : error}`);
  }
}

function tellDoor(door: string): void {
  tellWatcher(door, (watcher) => watcher.waiting(waits.get(door)?.find((wait) => !watcher.only || watcher.only(wait))));
}

let origin: string | undefined;
let starting: Promise<string> | undefined;

/** Starts the gateway of this process, once: its address. */
function listen(): Promise<string> {
  if (origin) return Promise.resolve(origin);
  starting ??= new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      handle(req, res).catch((error) => {
        console.error(`[translation-gateway] request not handled: ${error instanceof Error ? error.message : error}`);
        if (!res.headersSent) sendError(res, { status: 500, type: "api_error", message: "The translation gateway failed on this request." });
        else res.end();
      });
    });
    server.once("error", (error) => {
      starting = undefined;
      reject(error);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      // Listening must not keep a process alive, and a later error must not end it.
      server.unref();
      server.on("error", (error) => console.error(`[translation-gateway] ${error.message}`));
      resolve(origin);
    });
  });
  return starting;
}

/**
 * The way to `provider` with `key`, for an engine this process launches.
 * The same provider and key get the same ticket: one per account, however
 * many conversations it runs. `door` names a way in of its own for one
 * engine, whose waits can then be watched (watchGateway): a name, not a
 * secret — the ticket is what opens.
 */
export async function openGateway(provider: string | Upstream, key: string, door?: string): Promise<GatewayDoor> {
  // A provider of the list, by its id — or one whose address the user typed (manualUpstream).
  const upstream = typeof provider === "string" ? upstreamOf(provider) : provider;
  if (!upstream) throw new Error(`No provider "${String(provider)}" behind the translation gateway.`);
  if (door !== undefined && !DOOR.test(door)) throw new Error("A door of the translation gateway is named in letters, digits, - and _.");
  const base = await listen();
  let ticket = tickets.find((known) => known.upstream.id === upstream.id && known.upstream.baseUrl === upstream.baseUrl && known.key === key);
  if (!ticket) {
    ticket = { value: Buffer.from(randomBytes(32).toString("hex")), upstream, key };
    tickets.push(ticket);
  }
  return { url: `${base}/${upstream.id}${door ? `/${door}` : ""}`, token: ticket.value.toString() };
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, error: GatewayError): void {
  sendJson(res, error.status, errorBody(error), {
    ...(error.retryAfter ? { "retry-after": error.retryAfter } : {}),
    // What the engine reads to stop at once instead of asking again.
    ...(error.final ? { "x-should-retry": "false" } : {}),
  });
}

/** The ticket a request presents, when it is one of this gateway's. */
function ticketOf(req: IncomingMessage): Ticket | undefined {
  const header = str(req.headers.authorization);
  const given = Buffer.from(/^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "") : str(req.headers["x-api-key"]));
  let found: Ticket | undefined;
  // Every ticket is compared, each in constant time.
  for (const ticket of tickets) if (given.length === ticket.value.length && timingSafeEqual(given, ticket.value)) found = ticket;
  return found;
}

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      // Too large: the rest is read and dropped. A caller reads its answer
      // once it has sent everything — closing on it would only show a
      // connection lost, which it takes for a reason to send it all again.
      if (size > MAX_BODY_BYTES) chunks.length = 0;
      else chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > MAX_BODY_BYTES) reject(new BodyTooLarge());
      else resolve(Buffer.concat(chunks).toString("utf-8"));
    });
    req.on("error", reject);
    // Closed before its end: nothing will come, and nobody waits for an answer.
    req.on("close", () => reject(new Error("request closed")));
  });
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = (req.url ?? "/").split("?")[0]!;
  const route = /^\/([a-z0-9-]+)(?:\/([A-Za-z0-9_-]{1,64}))?\/v1\/messages$/.exec(path);
  if (req.method !== "POST" || !route) {
    req.resume();
    sendError(res, { status: 404, type: "not_found_error", message: "Not found." });
    return;
  }
  const ticket = ticketOf(req);
  if (!ticket || ticket.upstream.id !== route[1]) {
    req.resume();
    sendError(res, { status: 401, type: "authentication_error", message: "This request does not come from an engine of this gateway.", final: true });
    return;
  }

  let body: unknown;
  try {
    body = JSON.parse(await readBody(req));
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof BodyTooLarge) sendError(res, { status: 413, type: "request_too_large", message: "The request is too large." });
    else sendError(res, { status: 400, type: "invalid_request_error", message: "The request is not valid JSON." });
    return;
  }

  // The engine left (a stop, a timeout of its own): the provider is told too.
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });

  /* What the provider makes this request wait for, told to who watches its
     door: from the moment the request leaves until the provider says
     something of an answer — its accepting the request is not yet a word. */
  const door = route[2];
  const model = isObject(body) ? str(body.model) : "";
  const tools = isObject(body) && Array.isArray(body.tools) && body.tools.length > 0;
  const asked = Date.now();
  let quietSince = asked;
  let wait: GatewayWait | undefined;
  const heard = () => {
    quietSince = Date.now();
    if (!wait || !door) return;
    const others = (waits.get(door) ?? []).filter((other) => other !== wait);
    if (others.length > 0) waits.set(door, others);
    else waits.delete(door);
    wait = undefined;
    tellDoor(door);
  };
  const quiet = setInterval(() => {
    if (!door || wait) return;
    const watcher = watchers.get(door);
    if (!watcher || Date.now() - quietSince < watcher.patience) return;
    wait = { provider: ticket.upstream.label, model, since: quietSince, tools };
    waits.set(door, [...(waits.get(door) ?? []), wait].sort((a, b) => a.since - b.since));
    tellDoor(door);
  }, 250);
  /** An event that carries something of the answer, not a sign of life. */
  const speaks = (event: AnthropicEvent) => event.type !== "message_start" && event.type !== "ping";

  try {
    let answer: Awaited<ReturnType<typeof callUpstream>>;
    try {
      answer = await callUpstream(ticket.upstream, ticket.key, body, abort.signal);
    } catch (error) {
      if (abort.signal.aborted) return;
      throw error;
    }
    if (!answer.ok) {
      // Told before the engine is: what it says next is about this.
      const { silent } = answer.error;
      const given = { provider: ticket.upstream.label, model, since: asked, tools };
      if (silent !== undefined) tellWatcher(door, (watcher) => (!watcher.only || watcher.only(given)) && watcher.gaveUp?.(given, silent));
      if (answer.error.overQuota) tellWatcher(door, (watcher) => (!watcher.only || watcher.only(given)) && watcher.overQuota?.(given));
      sendError(res, answer.error);
      return;
    }

    if (isObject(body) && body.stream === true) {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
      const write = (event: AnthropicEvent) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      let last = Date.now();
      const ping = setInterval(() => {
        if (Date.now() - last >= PING_MS) {
          write({ type: "ping" });
          last = Date.now();
        }
      }, PING_MS / 3);
      try {
        for await (const event of answer.events) {
          if (res.destroyed) break;
          if (speaks(event)) heard();
          write(event);
          last = Date.now();
        }
      } finally {
        clearInterval(ping);
        res.end();
      }
      return;
    }

    const events: AnthropicEvent[] = [];
    for await (const event of answer.events) {
      if (speaks(event)) heard();
      events.push(event);
    }
    if (abort.signal.aborted) return;
    const failure = events.find((event) => event.type === "error");
    if (failure) {
      const error = isObject(failure.error) ? failure.error : {};
      const type = str(error.type) || "api_error";
      sendError(res, { status: statusOf(type), type, message: str(error.message) });
      return;
    }
    sendJson(res, 200, messageOf(events));
  } finally {
    clearInterval(quiet);
    heard();
  }
}
