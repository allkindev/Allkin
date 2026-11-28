/**
 * Home Assistant's WebSocket API, for the agents' tools (ha-tool.ts,
 * 2026-11-10): one connection, signed in, on which commands are sent and
 * events received.
 *
 * WHY THE WEBSOCKET, BESIDE THE REST API
 * --------------------------------------
 * The REST API reads states and calls services, and stops there. What the
 * interface of Home Assistant does beyond — renaming an entity, giving it a
 * room, saving a dashboard, including a Z-Wave device, hearing a new device
 * arrive — only exists here. The service's token is the same; the address is
 * the service's, `/api/websocket` on it, and nothing else is ever dialled:
 * the agent names a service, never a host.
 *
 * THE TOKEN GOES IN ONE FRAME
 * ---------------------------
 * `{ "type": "auth", "access_token": … }`, the first message, and nowhere
 * else: not in the URL, not in a header, not in an error.
 */
import { WebSocket } from "ws";

export const HA_LIMITS = {
  /** Connecting and signing in. */
  connectTimeoutMs: 10_000,
  /** One command's answer. */
  commandTimeoutMs: 30_000,
  /** `get_states` on a large installation is several megabytes. */
  maxPayloadBytes: 64 * 1024 * 1024,
  /** Commands in one call. */
  batchMax: 50,
  /** How long one call of ha_listen waits. */
  waitMaxSeconds: 120,
  /** How long a watch may stay open between calls. */
  watchMaxSeconds: 600,
  watchesPerSession: 3,
  subscriptionsPerWatch: 5,
  /** Events kept per watch; the oldest ones are dropped, and counted. */
  eventsKept: 500,
  /** A connection kept for the next command is closed after that long idle. */
  idleCloseMs: 30_000,
} as const;

export type HaFailureCode = "config" | "unreachable" | "auth" | "timeout" | "closed" | "failed";

export class HaError extends Error {
  constructor(
    readonly code: HaFailureCode,
    readonly detail = "",
    /** Home Assistant's own code for a refused command (`not_found`, `invalid_format`, `unknown_command`…). */
    readonly haCode?: string
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "HaError";
  }
}

/** `http://ha.local:8123` → `ws://ha.local:8123/api/websocket`. */
export function haWebsocketUrl(baseUrl: string | undefined): string {
  let url: URL;
  try {
    url = new URL((baseUrl ?? "").trim());
  } catch {
    throw new HaError("config", "the address of the service is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new HaError("config", "the address must start with http:// or https://");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  // An address written with its `/api` is the same installation.
  url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/api$/, "")}/api/websocket`;
  url.search = "";
  url.hash = "";
  url.username = "";
  url.password = "";
  return url.toString();
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (error: HaError) => void;
  timer: NodeJS.Timeout;
}

export class HaConnection {
  /** As Home Assistant announces it when the connection opens ("2026.11.1"). */
  haVersion = "";
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<number, (event: unknown) => void>();
  private readonly closeHandlers: Array<(error: HaError) => void> = [];
  private closed: HaError | null = null;

  private constructor(private readonly socket: WebSocket) {}

  /** Connects and signs in; rejects with an HaError that says which of the two failed. */
  static open(url: string, token: string, timeoutMs: number = HA_LIMITS.connectTimeoutMs): Promise<HaConnection> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let socket: WebSocket;
      try {
        socket = new WebSocket(url, { maxPayload: HA_LIMITS.maxPayloadBytes, handshakeTimeout: timeoutMs, followRedirects: false });
      } catch (error) {
        reject(new HaError("config", error instanceof Error ? error.message : String(error)));
        return;
      }
      const connection = new HaConnection(socket);
      const finish = (error: HaError | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          socket.removeAllListeners("message");
          try {
            socket.terminate();
          } catch {
            // Already gone.
          }
          reject(error);
        } else {
          resolve(connection);
        }
      };
      const timer = setTimeout(() => finish(new HaError("timeout", "Home Assistant did not answer in time")), timeoutMs);
      timer.unref();

      socket.on("error", (error) => {
        finish(new HaError("unreachable", error.message));
        connection.dropped(new HaError("closed", error.message));
      });
      socket.on("close", () => {
        finish(new HaError("unreachable", "the connection closed before signing in"));
        connection.dropped(new HaError("closed", "the connection closed"));
      });
      socket.on("message", (data) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(data.toString());
        } catch {
          return;
        }
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
          if (!message || typeof message !== "object") continue;
          const m = message as Record<string, unknown>;
          if (!settled) {
            if (m.type === "auth_required") {
              if (typeof m.ha_version === "string") connection.haVersion = m.ha_version;
              socket.send(JSON.stringify({ type: "auth", access_token: token }));
            } else if (m.type === "auth_ok") {
              if (typeof m.ha_version === "string") connection.haVersion = m.ha_version;
              finish(null);
            } else if (m.type === "auth_invalid") {
              finish(new HaError("auth", "Home Assistant refused the access token"));
            }
            continue;
          }
          connection.receive(m);
        }
      });
    });
  }

  get isOpen(): boolean {
    return this.closed === null && this.socket.readyState === WebSocket.OPEN;
  }

  private receive(message: Record<string, unknown>): void {
    const id = typeof message.id === "number" ? message.id : -1;
    if (message.type === "event") {
      this.listeners.get(id)?.(message.event);
      return;
    }
    const waiting = this.pending.get(id);
    if (!waiting) return;
    if (message.type === "pong") {
      this.settle(id, waiting, null, "pong");
    } else if (message.type === "result") {
      if (message.success === true) this.settle(id, waiting, null, message.result ?? null);
      else {
        const error = (message.error ?? {}) as { code?: unknown; message?: unknown };
        this.settle(id, waiting, new HaError("failed", typeof error.message === "string" ? error.message : "refused", typeof error.code === "string" ? error.code : undefined));
      }
    }
  }

  private settle(id: number, waiting: Pending, error: HaError | null, result?: unknown): void {
    this.pending.delete(id);
    clearTimeout(waiting.timer);
    if (error) waiting.reject(error);
    else waiting.resolve(result);
  }

  private dropped(error: HaError): void {
    if (this.closed) return;
    this.closed = error;
    for (const [id, waiting] of [...this.pending]) this.settle(id, waiting, error);
    this.listeners.clear();
    for (const handler of this.closeHandlers.splice(0)) handler(error);
  }

  /** Called once when the connection ends, whoever ended it. */
  onClose(handler: (error: HaError) => void): void {
    if (this.closed) handler(this.closed);
    else this.closeHandlers.push(handler);
  }

  private send(message: Record<string, unknown>, timeoutMs: number): { id: number; answer: Promise<unknown> } {
    const id = this.nextId++;
    const answer = new Promise<unknown>((resolve, reject) => {
      if (!this.isOpen) {
        reject(this.closed ?? new HaError("closed", "the connection is closed"));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.listeners.delete(id);
        reject(new HaError("timeout", `no answer to ${String(message.type)} in ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        // The id is ours: one the caller wrote would answer another command.
        this.socket.send(JSON.stringify({ ...message, id }));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new HaError("closed", error instanceof Error ? error.message : String(error)));
      }
    });
    return { id, answer };
  }

  /** One command, its result — or an HaError: `failed` when Home Assistant refused it. */
  command(message: Record<string, unknown>, timeoutMs: number = HA_LIMITS.commandTimeoutMs): Promise<unknown> {
    return this.send(message, timeoutMs).answer;
  }

  /** A command whose answers keep coming (`subscribe_events`, `zwave_js/add_node`…):
   *  its first result, and every event after it to `onEvent`, until the connection closes. */
  async subscribe(message: Record<string, unknown>, onEvent: (event: unknown) => void, timeoutMs: number = HA_LIMITS.commandTimeoutMs): Promise<unknown> {
    const { id, answer } = this.send(message, timeoutMs);
    // Set before the answer: an event may come in the same frame as the result.
    this.listeners.set(id, onEvent);
    try {
      return await answer;
    } catch (error) {
      this.listeners.delete(id);
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    this.dropped(new HaError("closed", "closed"));
    try {
      this.socket.close();
    } catch {
      // Already gone.
    }
    const kill = setTimeout(() => {
      try {
        this.socket.terminate();
      } catch {
        // Already gone.
      }
    }, 1_000);
    kill.unref();
  }
}
