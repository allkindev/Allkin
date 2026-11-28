/**
 * The user's computers reachable now, and the requests sent to them
 * (2026-10-28). See computers-protocol.ts for the picture.
 *
 * A computer is a page of Allkin shown by Allkin Client, on the activity
 * websocket: the page sends `computer_hello` once the client says agents may
 * reach this PC, the server keeps the socket under the computer's id, and
 * every request of an agent (computers-tool.ts, through the supervisor) goes
 * down that socket as `computer_request` and comes back as `computer_result`
 * — or `computer_chunk` meanwhile, for a long command. The socket closed, the
 * computer is gone: nothing is paired, nothing is kept.
 *
 * Two pages of the same computer (two windows of the client) carry the same
 * id: the last one to say hello holds it. A page reloaded says goodbye and
 * hello within a second: a short grace keeps the journal from writing a
 * disconnection and a connection for every reload.
 *
 * The browser of the PC (lot 2, 2026-11-06): a `cdp` request opens the
 * Chrome of the PC and its tube; the messages of the protocol then travel
 * as `computer_cdp {id, msg}` both ways (openCdpChannel), until a
 * `computer_cdp_close` from either side — or the page's socket, which the
 * tube cannot outlive: a reload ends the browser's session.
 */
import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import {
  COMPUTER_LIMITS,
  COMPUTER_REQUEST_KINDS,
  readComputerHello,
  type ComputerCdpCloseCode,
  type ComputerCdpOpenResult,
  type ComputerFailureCode,
  type ComputerRecord,
  type ComputerRequestKind,
} from "../computers-protocol.js";
import { logEvent } from "../journal.js";

export interface ComputerReply {
  ok: boolean;
  result?: unknown;
  code?: ComputerFailureCode;
  message?: string;
  /** The id of the request on the wire: a `cdp` request keeps it as the id of its tube. */
  callId?: string;
}

interface Connected {
  record: ComputerRecord;
  ws: WebSocket;
  /** Set while the computer's socket is gone and a replacement may come. */
  leaving?: NodeJS.Timeout;
}

interface PendingCall {
  computerId: string;
  sessionId?: string;
  kind: ComputerRequestKind;
  resolve: (reply: ComputerReply) => void;
  timer: NodeJS.Timeout;
  /** What came in chunks so far: handed back with a timeout or a cut. */
  out: string[];
  err: string[];
}

/* How long a computer whose page's socket dropped stays listed, a request
   to it waiting for the page to come back (a reload, a network blip, a Mac
   waking from App Nap): measured on 2026-10-28 with the first real client,
   which came back in 4 to 9 seconds — 5 were too short. */
const GOODBYE_GRACE_MS = 30_000;
/* Protocol-level pings on the sockets that declared a computer: they keep a
   NAT, a proxy or App Nap from dropping a quiet socket, and find a dead one
   (no pong twice) sooner than TCP does. A ping is no message: it does not
   refresh the session, so a remembered device still locks itself. */
const PING_EVERY_MS = 20_000;

const computers = new Map<string, Connected>();
const socketComputer = new WeakMap<WebSocket, string>();
const calls = new Map<string, PendingCall>();
/** The tubes open to the Chrome of a PC, by the id of the request that opened them. */
const channels = new Map<string, CdpChannelImpl>();
const emitter = new EventEmitter();
/** Requests waiting for a computer to come back, by computer id. */
const waitingForReturn = new Map<string, Set<() => void>>();
const alive = new WeakMap<WebSocket, boolean>();

const pinger = setInterval(() => {
  for (const entry of computers.values()) {
    if (entry.leaving) continue;
    const ws = entry.ws;
    if (alive.get(ws) === false) {
      // No pong since the last ping: the socket is dead, whatever TCP thinks.
      try {
        ws.terminate();
      } catch {
        // Already gone.
      }
      continue;
    }
    alive.set(ws, false);
    try {
      ws.ping();
    } catch {
      // Closing: its close event does the rest.
    }
  }
}, PING_EVERY_MS);
pinger.unref();

/** Called whenever the list of reachable computers changes. */
export function onComputersChanged(listener: () => void): void {
  emitter.on("changed", listener);
}

function changed(): void {
  emitter.emit("changed");
}

function target(record: ComputerRecord) {
  return { kind: "computer" as const, id: record.id, name: record.name };
}

/** The computers reachable now, the most recent first. */
export function listComputers(): ComputerRecord[] {
  return [...computers.values()]
    .map((c) => (c.leaving ? { ...c.record, reconnecting: true } : c.record))
    .sort((a, b) => b.connectedAt.localeCompare(a.connectedAt));
}

export function getComputer(id: string): ComputerRecord | undefined {
  return computers.get(id)?.record;
}

/** Resolves once the computer's page is back (true), or when the grace ends (false). */
function waitForReturn(computerId: string): Promise<boolean> {
  return new Promise((resolve) => {
    let set = waitingForReturn.get(computerId);
    if (!set) waitingForReturn.set(computerId, (set = new Set()));
    const done = (back: boolean) => {
      clearTimeout(timer);
      set!.delete(onBack);
      resolve(back);
    };
    const onBack = () => done(true);
    const timer = setTimeout(() => done(false), GOODBYE_GRACE_MS);
    set.add(onBack);
  });
}

function wakeWaiting(computerId: string): void {
  const set = waitingForReturn.get(computerId);
  if (!set) return;
  waitingForReturn.delete(computerId);
  for (const wake of set) wake();
}

/** The computer's name for a line of the thread or of the journal. */
export function computerName(id: string): string | undefined {
  return computers.get(id)?.record.name;
}

function newCallId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function settle(callId: string, reply: ComputerReply): void {
  const call = calls.get(callId);
  if (!call) return;
  calls.delete(callId);
  clearTimeout(call.timer);
  call.resolve(reply);
}

/** What a call that ends without a result still brings back: the output so far. */
function partialResult(call: PendingCall): unknown {
  if (call.kind !== "run" || (call.out.length === 0 && call.err.length === 0)) return undefined;
  return { exitCode: null, stdout: call.out.join(""), stderr: call.err.join(""), truncated: true };
}

/** Timeout for a kind of request, the agent's own ask for a run capped. */
function timeoutFor(kind: ComputerRequestKind, args: Record<string, unknown>): number {
  if (kind === "run") {
    const asked = typeof args.timeoutMs === "number" ? args.timeoutMs : COMPUTER_LIMITS.runTimeoutMs;
    return Math.min(Math.max(1_000, asked), COMPUTER_LIMITS.runTimeoutMaxMs);
  }
  if (kind === "info") return COMPUTER_LIMITS.infoTimeoutMs;
  if (kind === "screenshot") return COMPUTER_LIMITS.screenshotTimeoutMs;
  if (kind === "uiTree") return COMPUTER_LIMITS.uiTimeoutMs;
  if (kind === "findText") return COMPUTER_LIMITS.findTextTimeoutMs;
  if (kind === "act") return COMPUTER_LIMITS.actTimeoutMs;
  if (kind === "cdp") return COMPUTER_LIMITS.cdpOpenTimeoutMs;
  return COMPUTER_LIMITS.fileTimeoutMs;
}

/* ---- The browser of the PC: the tube (lot 2, 2026-11-06) ---- */

export interface CdpChannelHandlers {
  /** One message of the protocol from Chrome (a JSON string). */
  onMessage(msg: string): void;
  /** The tube ended: the user closed the window, the client failed, the page left. */
  onClose(code: ComputerCdpCloseCode, message?: string): void;
}

/** A tube open to the Chrome of a PC: what the engine speaks through. */
export interface CdpChannel {
  readonly id: string;
  readonly computerId: string;
  readonly opened: ComputerCdpOpenResult;
  /** One message of the protocol to Chrome (a JSON string). */
  send(msg: string): void;
  /** Ends the tube: the client closes the browser. */
  close(): void;
}

class CdpChannelImpl implements CdpChannel {
  private ended = false;
  constructor(
    readonly id: string,
    readonly computerId: string,
    readonly opened: ComputerCdpOpenResult,
    private ws: WebSocket,
    private readonly handlers: CdpChannelHandlers
  ) {}

  send(msg: string): void {
    if (this.ended) return;
    sendTo(this.ws, { type: "computer_cdp", id: this.id, msg });
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    channels.delete(this.id);
    sendTo(this.ws, { type: "computer_cdp_close", id: this.id });
  }

  /** The other side ended it, or the socket went. */
  endedBy(code: ComputerCdpCloseCode, message?: string): void {
    if (this.ended) return;
    this.ended = true;
    channels.delete(this.id);
    this.handlers.onClose(code, message);
  }

  deliver(msg: string): void {
    if (!this.ended) this.handlers.onMessage(msg);
  }
}

/**
 * Opens the Chrome of a PC and the tube to it. The client launches the
 * browser (its "Allkin" profile, `--remote-debugging-pipe`) and answers the
 * request once the tube is ready; the messages then flow through the
 * channel. `ok: false` says why nothing opened: `offline`, `forbidden` (the
 * level set in the client), `no-browser`, `unsupported` (a client without
 * `remoteVersion` 3), `busy` (a tube already open on that PC), `timeout`.
 */
export async function openCdpChannel(
  computerId: string,
  args: Record<string, unknown>,
  handlers: CdpChannelHandlers,
  options: { sessionId?: string } = {}
): Promise<{ ok: true; channel: CdpChannel } | { ok: false; code: ComputerFailureCode; message?: string }> {
  const entry = computers.get(computerId);
  if (!entry || entry.leaving || entry.ws.readyState !== entry.ws.OPEN) return { ok: false, code: "offline" };
  if (!entry.record.capabilities.browser) return { ok: false, code: "forbidden", message: "the level set in Allkin Client does not let agents open a browser on this computer" };
  if ([...channels.values()].some((c) => c.computerId === computerId)) return { ok: false, code: "busy", message: "a browser of an agent is already open on this computer" };
  const ws = entry.ws;
  const reply = await send(entry, computerId, "cdp", args, options);
  if (!reply.ok) return { ok: false, code: reply.code ?? "failed", ...(reply.message ? { message: reply.message } : {}) };
  const id = reply.callId ?? "";
  // The socket may have turned over while the browser launched: the tube lives on the one that answered.
  const live = computers.get(computerId);
  if (!live || live.ws !== ws || ws.readyState !== ws.OPEN) return { ok: false, code: "disconnected" };
  const channel = new CdpChannelImpl(id, computerId, reply.result as ComputerCdpOpenResult, ws, handlers);
  channels.set(id, channel);
  return { ok: true, channel };
}

function endChannelsOf(computerId: string, code: ComputerCdpCloseCode): void {
  for (const channel of [...channels.values()]) {
    if (channel.computerId === computerId) channel.endedBy(code);
  }
}

/**
 * Sends one request to a computer and waits for its answer. Never throws:
 * a computer gone, a timeout, a cancellation come back as `ok: false` with a
 * code the tool explains to the model.
 */
export async function requestComputer(
  computerId: string,
  kind: ComputerRequestKind,
  args: Record<string, unknown>,
  options: { sessionId?: string } = {}
): Promise<ComputerReply> {
  let entry = computers.get(computerId);
  if (!entry) return { ok: false, code: "offline" };
  // Its page dropped a moment ago: wait for it to come back, within the grace.
  if (entry.leaving || entry.ws.readyState !== entry.ws.OPEN) {
    if (!(await waitForReturn(computerId))) return { ok: false, code: "offline" };
    entry = computers.get(computerId);
    if (!entry || entry.leaving || entry.ws.readyState !== entry.ws.OPEN) return { ok: false, code: "offline" };
  }
  return send(entry, computerId, kind, args, options);
}

function send(entry: Connected, computerId: string, kind: ComputerRequestKind, args: Record<string, unknown>, options: { sessionId?: string }): Promise<ComputerReply> {
  const id = newCallId();
  const timeoutMs = timeoutFor(kind, args);
  return new Promise((resolve) => {
    const call: PendingCall = {
      computerId,
      sessionId: options.sessionId,
      kind,
      resolve,
      out: [],
      err: [],
      timer: setTimeout(() => {
        const partial = partialResult(call);
        settle(id, { ok: false, code: "timeout", ...(partial !== undefined ? { result: partial } : {}) });
        sendTo(entry.ws, { type: "computer_cancel", id });
      }, timeoutMs + 2_000),
    };
    calls.set(id, call);
    // The client applies its own timeout, the server's is the safety net.
    sendTo(entry.ws, { type: "computer_request", id, kind, args: { ...args, timeoutMs } });
  });
}

function sendTo(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

/** Cancels the calls of one session, or all of them (emergency stop). */
export function cancelComputerCalls(filter: { sessionId?: string } = {}): number {
  let count = 0;
  for (const [id, call] of [...calls]) {
    if (filter.sessionId && call.sessionId !== filter.sessionId) continue;
    const entry = computers.get(call.computerId);
    if (entry) sendTo(entry.ws, { type: "computer_cancel", id });
    settle(id, { ok: false, code: "cancelled", result: partialResult(call) });
    count += 1;
  }
  return count;
}

/** Cancels one call by its id (the worker gave up waiting). */
export function cancelComputerCall(callId: string): void {
  const call = calls.get(callId);
  if (!call) return;
  const entry = computers.get(call.computerId);
  if (entry) sendTo(entry.ws, { type: "computer_cancel", id: callId });
  settle(callId, { ok: false, code: "cancelled", result: partialResult(call) });
}

function failCallsOf(computerId: string, code: ComputerFailureCode): void {
  for (const [id, call] of [...calls]) {
    if (call.computerId === computerId) settle(id, { ok: false, code, result: partialResult(call) });
  }
}

function cutOutput(text: unknown): string {
  const value = typeof text === "string" ? text : "";
  return value.length > COMPUTER_LIMITS.outputChars ? value.slice(0, COMPUTER_LIMITS.outputChars) : value;
}

/** The result as the page sent it, bounded: nothing of the client's is trusted for size. */
function readResult(kind: ComputerRequestKind, value: unknown, call: PendingCall): { result: unknown; cut: boolean } {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  if (kind === "run") {
    // The final result holds the whole output; the chunks were a live preview
    // (the contract), kept only for a result that never came.
    const stdout = typeof v.stdout === "string" ? v.stdout : call.out.join("");
    const stderr = typeof v.stderr === "string" ? v.stderr : call.err.join("");
    const out = cutOutput(stdout);
    const err = cutOutput(stderr);
    const cut = out.length < (typeof stdout === "string" ? stdout.length : 0) || err.length < (typeof stderr === "string" ? stderr.length : 0);
    return {
      result: {
        exitCode: typeof v.exitCode === "number" || v.exitCode === null ? v.exitCode : null,
        stdout: out,
        stderr: err,
        ...(cut || v.truncated === true ? { truncated: true } : {}),
      },
      cut,
    };
  }
  if (kind === "readFile") {
    const content = typeof v.content === "string" ? v.content : "";
    const cut = content.length > COMPUTER_LIMITS.readBytes;
    return {
      result: {
        content: cut ? content.slice(0, COMPUTER_LIMITS.readBytes) : content,
        size: typeof v.size === "number" ? v.size : content.length,
        ...(cut || v.truncated === true ? { truncated: true } : {}),
      },
      cut,
    };
  }
  if (kind === "listFolder") {
    const entries = Array.isArray(v.entries) ? v.entries.slice(0, COMPUTER_LIMITS.folderEntries) : [];
    return {
      result: {
        entries: entries
          .filter((e) => e && typeof e === "object" && typeof (e as Record<string, unknown>).name === "string")
          .map((e) => {
            const r = e as Record<string, unknown>;
            return {
              name: String(r.name).slice(0, 255),
              kind: r.kind === "folder" || r.kind === "link" || r.kind === "file" ? r.kind : "other",
              ...(typeof r.size === "number" ? { size: r.size } : {}),
              ...(typeof r.modified === "string" ? { modified: r.modified.slice(0, 40) } : {}),
            };
          }),
      },
      cut: Array.isArray(v.entries) && v.entries.length > COMPUTER_LIMITS.folderEntries,
    };
  }
  if (kind === "writeFile") return { result: { bytes: typeof v.bytes === "number" ? v.bytes : 0 }, cut: false };
  if (kind === "cdp") return { result: { browser: short(v.browser, 20) || "chromium", ...(short(v.version, 40) ? { version: short(v.version, 40) } : {}) }, cut: false };
  if (kind === "screenshot") return { result: readShot(v), cut: false };
  if (kind === "uiTree") return { result: readTree(v), cut: false };
  if (kind === "findText") {
    const matches = Array.isArray(v.matches) ? v.matches.slice(0, 50) : [];
    return {
      result: {
        matches: matches
          .filter((m) => m && typeof m === "object" && typeof (m as Record<string, unknown>).ref === "string")
          .map((m) => ({ ref: short((m as Record<string, unknown>).ref, 12), text: short((m as Record<string, unknown>).text, 200) })),
      },
      cut: false,
    };
  }
  if (kind === "act") {
    return {
      result: {
        done: typeof v.done === "number" ? Math.max(0, Math.round(v.done)) : 0,
        ...(v.tree && typeof v.tree === "object" ? { tree: readTree(v.tree as Record<string, unknown>) } : {}),
        ...(v.screenshot && typeof v.screenshot === "object" ? { screenshot: readShot(v.screenshot as Record<string, unknown>) } : {}),
      },
      cut: false,
    };
  }
  // info: an object of facts, kept as it is, bounded in size by the socket.
  return { result: v, cut: false };
}

function short(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, max) : "";
}

/** A capture as the client sent it. Base64 is 4/3 of the bytes: past the cap
 *  the image is dropped, not cut (a cut image is no image). */
function readShot(v: Record<string, unknown>) {
  const image = typeof v.image === "string" && /^[A-Za-z0-9+/=\s]*$/.test(v.image) ? v.image.replace(/\s+/g, "") : "";
  const tooBig = image.length > Math.ceil((COMPUTER_LIMITS.screenshotBytes * 4) / 3) + 4;
  const mimeType = v.mimeType === "image/png" || v.mimeType === "image/webp" ? v.mimeType : "image/jpeg";
  return {
    image: tooBig ? "" : image,
    mimeType,
    width: typeof v.width === "number" ? Math.round(v.width) : 0,
    height: typeof v.height === "number" ? Math.round(v.height) : 0,
    scale: typeof v.scale === "number" && v.scale > 0 ? v.scale : 1,
    display: typeof v.display === "number" ? v.display : 0,
    ...(typeof v.displays === "number" ? { displays: v.displays } : {}),
  };
}

/** A window's tree as the client sent it, bounded: never trusted for size. */
function readTree(v: Record<string, unknown>) {
  const raw = Array.isArray(v.nodes) ? v.nodes : [];
  const nodes = raw
    .slice(0, COMPUTER_LIMITS.uiNodes)
    .filter((n) => n && typeof n === "object" && typeof (n as Record<string, unknown>).ref === "string")
    .map((n) => {
      const r = n as Record<string, unknown>;
      return {
        ref: short(r.ref, 12),
        role: short(r.role, 30).toLowerCase() || "element",
        ...(short(r.name, 200) ? { name: short(r.name, 200) } : {}),
        ...(short(r.value, 200) ? { value: short(r.value, 200) } : {}),
        ...(Array.isArray(r.states) ? { states: r.states.filter((x) => typeof x === "string").slice(0, 8).map((x) => short(x, 20)) } : {}),
        depth: typeof r.depth === "number" ? Math.max(0, Math.min(30, Math.round(r.depth))) : 0,
      };
    });
  return {
    app: short(v.app, 80),
    window: short(v.window, 160),
    nodes,
    ...(v.truncated === true || raw.length > COMPUTER_LIMITS.uiNodes ? { truncated: true } : {}),
  };
}

const FAILURE_CODES = new Set<string>(["offline", "disconnected", "cancelled", "timeout", "forbidden", "confirm-refused", "locked", "not-found", "too-large", "unsupported", "user-active", "secure-desktop", "no-display", "stale-ref", "no-browser", "busy", "failed"]);

/**
 * A message of a page's activity socket that concerns the computers. Returns
 * true when it was one — the caller ignores it otherwise.
 */
export function handleComputerSocketMessage(ws: WebSocket, msg: Record<string, unknown>): boolean {
  if (msg.type === "computer_hello") {
    const hello = readComputerHello(msg);
    if (!hello) return true;
    register(ws, hello);
    return true;
  }
  if (msg.type === "computer_bye") {
    forgetSocket(ws, false);
    return true;
  }
  /* The tube of the Chrome of the PC (lot 2): a message of the protocol,
     or its end. Only the computer the tube went to speaks on it. */
  if (msg.type === "computer_cdp" && typeof msg.id === "string") {
    const channel = channels.get(msg.id);
    if (!channel || socketComputer.get(ws) !== channel.computerId) return true;
    if (typeof msg.msg === "string" && msg.msg.length <= COMPUTER_LIMITS.cdpMessageChars) channel.deliver(msg.msg);
    return true;
  }
  if (msg.type === "computer_cdp_close" && typeof msg.id === "string") {
    const channel = channels.get(msg.id);
    if (!channel || socketComputer.get(ws) !== channel.computerId) return true;
    const code = msg.code === "user-closed" || msg.code === "failed" ? msg.code : "failed";
    channel.endedBy(code, typeof msg.message === "string" ? msg.message.slice(0, 300) : undefined);
    return true;
  }
  if (msg.type === "computer_chunk" && typeof msg.id === "string") {
    const call = calls.get(msg.id);
    if (!call || socketComputer.get(ws) !== call.computerId) return true;
    const text = typeof msg.text === "string" ? msg.text : "";
    const bucket = msg.stream === "err" ? call.err : call.out;
    if (bucket.join("").length < COMPUTER_LIMITS.outputChars) bucket.push(text);
    return true;
  }
  if (msg.type === "computer_result" && typeof msg.id === "string") {
    const call = calls.get(msg.id);
    // Only the computer the request went to answers it.
    if (!call || socketComputer.get(ws) !== call.computerId) return true;
    const entry = computers.get(call.computerId);
    if (entry) {
      entry.record.lastActionAt = new Date().toISOString();
    }
    if (msg.ok === true) {
      const { result } = readResult(call.kind, msg.result, call);
      settle(msg.id, { ok: true, result, callId: msg.id });
    } else {
      const code = typeof msg.code === "string" && FAILURE_CODES.has(msg.code) ? (msg.code as ComputerFailureCode) : "failed";
      // A sequence stopped midway says how many steps it did.
      const done =
        call.kind === "act" && msg.result && typeof msg.result === "object" && typeof (msg.result as Record<string, unknown>).done === "number"
          ? { done: Math.max(0, Math.round((msg.result as Record<string, number>).done)) }
          : undefined;
      settle(msg.id, {
        ok: false,
        code,
        ...(typeof msg.message === "string" ? { message: msg.message.slice(0, 500) } : {}),
        result: done ?? partialResult(call),
      });
    }
    return true;
  }
  return false;
}

function register(ws: WebSocket, hello: ReturnType<typeof readComputerHello> & object): void {
  const previous = computers.get(hello.id);
  const previousSocketId = socketComputer.get(ws);
  // The same socket speaking for another id: the first one is left.
  if (previousSocketId && previousSocketId !== hello.id) forgetSocket(ws, true);
  if (previous) {
    if (previous.leaving) {
      clearTimeout(previous.leaving);
      previous.leaving = undefined;
    }
    if (previous.ws !== ws) {
      // Another page took the computer: the old socket no longer speaks for it.
      socketComputer.delete(previous.ws);
    }
    previous.ws = ws;
    previous.record = { ...hello, connectedAt: previous.record.connectedAt, ...(previous.record.lastActionAt ? { lastActionAt: previous.record.lastActionAt } : {}) };
  } else {
    computers.set(hello.id, { record: { ...hello, connectedAt: new Date().toISOString() }, ws });
    logEvent("computer.connected", {
      target: target(computers.get(hello.id)!.record),
      data: {
        os: hello.os,
        ...(hello.user ? { user: hello.user } : {}),
        ...(hello.clientVersion ? { client: hello.clientVersion } : {}),
        ...(hello.remoteVersion ? { remote: hello.remoteVersion } : {}),
        // What the level set in the client allows, as declared: the names of the capabilities on.
        can: (Object.keys(hello.capabilities) as (keyof typeof hello.capabilities)[]).filter((key) => hello.capabilities[key]),
      },
    });
  }
  socketComputer.set(ws, hello.id);
  alive.set(ws, true);
  if (!ws.listenerCount("pong")) ws.on("pong", () => alive.set(ws, true));
  wakeWaiting(hello.id);
  changed();
}

/**
 * The socket is gone (closed) or said goodbye. `graceful`: a reload may
 * bring it back at once, so the computer waits a few seconds before it is
 * written off; a goodbye is written off now.
 */
export function forgetSocket(ws: WebSocket, graceful: boolean): void {
  const id = socketComputer.get(ws);
  if (!id) return;
  socketComputer.delete(ws);
  const entry = computers.get(id);
  if (!entry || entry.ws !== ws) return;
  // A tube cannot outlive the page's socket: the browser's session ends with it.
  endChannelsOf(id, "disconnected");
  const leave = () => {
    const current = computers.get(id);
    if (!current || current.ws !== ws) return;
    computers.delete(id);
    failCallsOf(id, "disconnected");
    logEvent("computer.disconnected", { target: target(current.record) });
    changed();
  };
  if (!graceful) {
    leave();
    return;
  }
  // Calls in flight cannot wait for the grace: their page is gone.
  failCallsOf(id, "disconnected");
  entry.leaving = setTimeout(leave, GOODBYE_GRACE_MS);
  entry.leaving.unref();
  changed();
}

/** The kinds a page may be asked for: what the tool names, nothing else. */
export function isComputerRequestKind(value: unknown): value is ComputerRequestKind {
  return typeof value === "string" && (COMPUTER_REQUEST_KINDS as readonly string[]).includes(value);
}
