/**
 * The devices of Home Assistant, as events of the journal (2026-12-23).
 *
 * An action may wait for a device of the house: "when the front door opens,
 * wake this agent". The journal is the only source of events an action knows
 * (server/actions.ts), so what the device did becomes a line there —
 * `homeassistant.state`, about the action — and the action starts through the
 * one runner, with every guard of an action on an event. It takes the place
 * of the Home Assistant bridge's rules.
 *
 * WHAT IS WATCHED. Only the devices an action waits on: one connection per
 * Home Assistant service named by such an action, one subscription per
 * action. No action, no connection: nothing is listened to for nobody.
 *
 * HOW. Home Assistant judges: each action is a trigger of its own
 * (`subscribe_trigger` — a state reached, kept for some minutes, a number
 * crossed), as an automation written there would be. A change from or to
 * "unavailable" / "unknown" is not the device doing something — it is Home
 * Assistant starting, or the device gone — and starts nothing.
 *
 * The line carries the service, the entity, its new state and the one before.
 * The agent reads the rest through the service, with its own rights.
 */
import { createHash } from "node:crypto";
import { getAgent } from "./agents-store.js";
import { getEventTrigger, listEventTriggers, type EventTrigger, type HaWatch } from "./event-triggers-store.js";
import { haAccess } from "./ha-house.js";
import { HaConnection } from "./ha-websocket.js";
import { logEvent } from "./journal.js";
import { HA_EVENT } from "./journal-events.js";

const LOOK_MS = 60_000;
const FIRST_LOOK_MS = 15_000;
const RETRY_MIN_MS = 10_000;
const RETRY_MAX_MS = 300_000;
/** What a notification carries of an answer. */
const NOTIFY_CHARS = 4_000;
const MISSING: ReadonlySet<string> = new Set(["unavailable", "unknown"]);

interface Live {
  /** The address, the token and the actions it was opened for. */
  signature: string;
  connection: HaConnection | null;
  opening: boolean;
  failures: number;
  retryAt: number;
}

const lives = new Map<string, Live>();

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** The trigger Home Assistant is asked to watch for an action. */
export function haTriggerOf(watch: HaWatch): Record<string, unknown> {
  if (watch.mode === "above" || watch.mode === "below") return { platform: "numeric_state", entity_id: watch.entity, [watch.mode]: watch.value };
  // `to: null`: a change of the state itself, whatever it becomes — not of an attribute.
  if (watch.mode === "any") return { platform: "state", entity_id: watch.entity, to: null };
  return { platform: "state", entity_id: watch.entity, to: watch.state, ...(watch.forMinutes ? { for: { minutes: watch.forMinutes } } : {}) };
}

/** A trigger fired: the line of the journal, unless the device was only missing. */
function onFired(triggerId: string, serviceId: string, event: unknown): void {
  const trigger = getEventTrigger(triggerId);
  if (!trigger?.ha || trigger.ha.serviceId !== serviceId) return;
  const fired = record(record(record(event).variables).trigger);
  const to = record(fired.to_state);
  const from = record(fired.from_state);
  const state = typeof to.state === "string" ? to.state : "";
  const before = typeof from.state === "string" ? from.state : "";
  if (!state || !before || MISSING.has(state) || MISSING.has(before)) return;
  if (trigger.ha.mode === "any" && state === before) return;
  const name = record(to.attributes).friendly_name;
  logEvent(HA_EVENT, {
    target: { kind: "task", id: trigger.id, name: trigger.label },
    data: { service: serviceId, entity: trigger.ha.entity, ...(typeof name === "string" ? { name: name.slice(0, 200) } : {}), state: state.slice(0, 255), from: before.slice(0, 255) },
  });
}

function drop(serviceId: string): void {
  const live = lives.get(serviceId);
  lives.delete(serviceId);
  live?.connection?.close();
}

async function open(serviceId: string, live: Live, access: ReturnType<typeof haAccess>, triggers: EventTrigger[]): Promise<void> {
  live.opening = true;
  try {
    const connection = await HaConnection.open(access.url, access.token);
    // Changed or dropped while it opened: this one is nobody's.
    if (lives.get(serviceId) !== live) {
      connection.close();
      return;
    }
    live.connection = connection;
    connection.onClose(() => {
      if (lives.get(serviceId) !== live || live.connection !== connection) return;
      live.connection = null;
      live.retryAt = Date.now() + RETRY_MIN_MS;
      console.log(`[ha-watch] "${access.label}": connection closed, opening it again.`);
    });
    for (const trigger of triggers) {
      try {
        await connection.subscribe({ type: "subscribe_trigger", trigger: haTriggerOf(trigger.ha!) }, (event) => onFired(trigger.id, serviceId, event));
      } catch (error) {
        console.error(`[ha-watch] "${access.label}": the action ${trigger.id} is not watched: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (live.failures > 0) console.log(`[ha-watch] "${access.label}" answers again.`);
    live.failures = 0;
  } catch (error) {
    // Said once per failure, not at every try.
    if (live.failures === 0) console.error(`[ha-watch] "${access.label}" not reached: ${error instanceof Error ? error.message : String(error)}`);
    live.failures += 1;
    live.retryAt = Date.now() + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(live.failures, 6));
  } finally {
    live.opening = false;
  }
}

/** Puts the connections in step with the actions: one per service an action watches. */
export function syncHaWatch(): void {
  try {
    const wanted = new Map<string, EventTrigger[]>();
    for (const trigger of listEventTriggers()) {
      if (!trigger.ha) continue;
      wanted.set(trigger.ha.serviceId, [...(wanted.get(trigger.ha.serviceId) ?? []), trigger]);
    }
    for (const serviceId of [...lives.keys()]) if (!wanted.has(serviceId)) drop(serviceId);
    for (const [serviceId, triggers] of wanted) {
      let access: ReturnType<typeof haAccess>;
      try {
        access = haAccess(serviceId);
      } catch {
        // Paused, without a token, or gone: nothing to dial.
        drop(serviceId);
        continue;
      }
      const signature = JSON.stringify([access.url, createHash("sha256").update(access.token).digest("hex"), triggers.map((trigger) => [trigger.id, haTriggerOf(trigger.ha!)])]);
      let live = lives.get(serviceId);
      if (live && live.signature !== signature) {
        drop(serviceId);
        live = undefined;
      }
      if (!live) {
        live = { signature, connection: null, opening: false, failures: 0, retryAt: 0 };
        lives.set(serviceId, live);
      }
      if (live.connection?.isOpen || live.opening || Date.now() < live.retryAt) continue;
      void open(serviceId, live, access, triggers);
    }
  } catch (error) {
    console.error(`[ha-watch] ${error instanceof Error ? error.message : String(error)}`);
  }
}

let soon: NodeJS.Timeout | null = null;
/** An action changed: the watch follows at once. */
export function syncHaWatchSoon(): void {
  if (!timer || soon) return;
  soon = setTimeout(() => {
    soon = null;
    syncHaWatch();
  }, 500);
  soon.unref();
}

let timer: NodeJS.Timeout | null = null;

/** Starts the watch: to call once the server answers. */
export function startHaWatch(): void {
  if (timer) return;
  setTimeout(syncHaWatch, FIRST_LOOK_MS).unref();
  timer = setInterval(syncHaWatch, LOOK_MS);
  timer.unref();
}

/**
 * The answer of an action's agent, sent to the notify service its owner chose
 * on that installation. The watch's own connection when it is open, one of
 * its own otherwise. A failure is a line of the journal, never an error of
 * the run: the answer is in the conversation all the same.
 */
export async function notifyHaAnswer(trigger: EventTrigger, answer: string): Promise<void> {
  const watch = trigger.ha;
  const message = answer.trim();
  if (!watch?.notify || !message) return;
  let label = watch.serviceId;
  let own: HaConnection | null = null;
  try {
    const access = haAccess(watch.serviceId);
    label = access.label;
    const live = lives.get(watch.serviceId)?.connection;
    const connection = live?.isOpen ? live : (own = await HaConnection.open(access.url, access.token));
    await connection.command({
      type: "call_service",
      domain: "notify",
      service: watch.notify.replace(/^notify\./, ""),
      service_data: { title: `Allkin — ${getAgent(trigger.agentId)?.name ?? trigger.agentId}`, message: message.length > NOTIFY_CHARS ? `${message.slice(0, NOTIFY_CHARS)}…` : message },
    });
  } catch (error) {
    console.error(`[ha-watch] "${label}": answer of the action ${trigger.id} not sent: ${error instanceof Error ? error.message : String(error)}`);
    logEvent("homeassistant.failed", { target: { kind: "service", id: watch.serviceId, name: label }, data: { reason: "notify", command: watch.notify } });
  } finally {
    own?.close();
  }
}
