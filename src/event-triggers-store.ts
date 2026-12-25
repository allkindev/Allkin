/**
 * The Actions that run on an event of the journal (2026-10-22).
 *
 * An action wakes an agent with a message. A scheduled one lives in the
 * crontab (crontab-store.ts), and cron starts it at its time; one that waits
 * for an event cannot live there — cron only knows the clock —, so it lives
 * here, in ~/.allkin/event-triggers.json, and the server starts it when the
 * journal writes a line it matches (server/actions.ts, the one runner of
 * both). The page and the API show both as one list, "Actions".
 *
 * An action on an event always wakes an agent, never a command of the
 * machine: an event can come from outside (a stranger failing to sign in),
 * and a command has no agent whose rights would bound what it does.
 *
 * What it waits for is a type of the journal's catalogue, narrowed if one
 * wants by the level, by the agent the line is about or done by, by who acted
 * and by one target. Two settings hold back a burst: `cooldown`, the least
 * time between two starts (what comes meanwhile waits for the next run, all
 * of it in one), and `maxPerHour`. The starts of the last hour are kept here,
 * so that a restart does not reset them.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR, ensureAllkinDir } from "./config.js";
import { getAgent } from "./agents-store.js";
import { isMissionId, readMission } from "./missions-store.js";
import { canTriggerAction, HA_EVENT, WEBHOOK_EVENT, type JournalLevel, type JournalType } from "./journal-events.js";
import type { JournalActorKind, JournalTarget } from "./journal.js";
import { t } from "./i18n.js";
import { getService, PROVIDER_PRESETS } from "./services-store.js";

export const EVENT_TRIGGERS_PATH = join(ALLKIN_DIR, "event-triggers.json");

/** Who may have acted, for a filter: every kind but an action's own. */
export const TRIGGER_ACTOR_KINDS: readonly JournalActorKind[] = ["user", "cli", "agent", "tool", "webhook", "system"];

const TARGET_KINDS: readonly JournalTarget["kind"][] = ["agent", "session", "plugin", "skill", "service", "task", "setting", "device", "file", "shortcut", "mission"];

/** The waits one can choose between two runs, in seconds. */
export const TRIGGER_COOLDOWNS: readonly number[] = [60, 300, 900, 3600, 21_600, 86_400];
export const DEFAULT_COOLDOWN = 300;
export const DEFAULT_MAX_PER_HOUR = 6;
export const MAX_PER_HOUR = 60;
export const MAX_TRIGGERS = 100;
const LABEL_MAX = 120;
const INSTRUCTION_MAX = 10_000;
const HOUR_MS = 3_600_000;

const ID_PATTERN = /^e-[a-f0-9]{10}$/;
// An agent's id is its name (2026-11-21): the same form as isValidId (agents-store.ts).
const AGENT_ID = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}_ -]{0,62}[\p{L}\p{M}\p{N}_-])?$/u;

export const isEventTriggerId = (id: unknown): id is string => typeof id === "string" && ID_PATTERN.test(id);

export interface EventFilter {
  /** A type of the journal's catalogue (canTriggerAction). */
  type: JournalType;
  /** The lowest level it reacts to; none: any. */
  level?: Exclude<JournalLevel, "info">;
  /** Only the lines done by this agent, or about it. */
  agentId?: string;
  /** Only the lines of this kind of author. */
  actor?: JournalActorKind;
  /** Only the lines about this target (its name, for the page). */
  target?: { kind: JournalTarget["kind"]; id: string; name?: string };
}

export interface EventTrigger {
  id: string;
  label: string;
  /** For a mission: its agent when the action was saved — the run reads the
   *  mission's own when it leaves. */
  agentId: string;
  /** Empty when the action sends a mission. */
  instruction: string;
  /** The mission it sends (2026-11-05), in place of a message. */
  missionId?: string;
  /** The owner's say only: the agent's automatic approval applies to the run. */
  autoApprove: boolean;
  /** The run goes on until what it asks is done (server/goals.ts), instead of
   *  one answer. */
  untilDone?: boolean;
  event: EventFilter;
  /** Seconds between two starts, at least. */
  cooldown: number;
  maxPerHour: number;
  /** "user" (the page), or the agent that asked. */
  requestedBy: string;
  createdAt: string;
  updatedAt?: string;
  /** The starts of the last hour, oldest first (the limit of the hour). */
  runs?: string[];
  /** The last start, however old (the wait between two runs can be a day). */
  lastStart?: string;
  /** How the last run ended. */
  lastRun?: { at: string; ok: boolean; sessionId?: string };
  /** An action "on a webhook" (2026-11-17): the key of its address
   *  (/api/webhook/action/<token>). A key: no answer of the server carries
   *  it but the route that gives the address to the owner. */
  webhookToken?: string;
  /** The owner's choice: a GET of the address starts the action too (a
   *  browser, a bookmark — and the preview of a link pasted somewhere).
   *  Without it, a POST only. */
  webhookGet?: boolean;
  /** An action "in the house" (2026-12-23): the device of a Home Assistant
   *  installation it watches, and what that device must do (ha-watch.ts). */
  ha?: HaWatch;
}

/** What an action "in the house" waits for. The names are the ones Home
 *  Assistant showed when the action was saved, kept for the page. */
export interface HaWatch {
  /** The Home Assistant service of Allkin whose installation is watched. */
  serviceId: string;
  /** The entity's id there (`binary_sensor.front_door`). */
  entity: string;
  name?: string;
  /** `to`: it takes the state `state`; `any`: its state changes; `above` /
   *  `below`: its number crosses `value`. */
  mode: "to" | "any" | "above" | "below";
  state?: string;
  stateName?: string;
  value?: number;
  unit?: string;
  /** With `to`: only once it has kept that state for so many minutes. */
  forMinutes?: number;
  /** The notify service of that installation the agent's answer is sent to
   *  (`notify.mobile_app_phone`); none: it stays in the conversation. */
  notify?: string;
  notifyName?: string;
}

/** An action started by a device of Home Assistant: it waits for the line
 *  the watch writes, about itself. */
export const isHaTrigger = (trigger: Pick<EventTrigger, "event">): boolean => trigger.event.type === HA_EVENT;

export const HA_FOR_MINUTES_MAX = 1440;
const HA_ENTITY = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const HA_NOTIFY = /^notify\.[a-z0-9_]+$/;

/** A Home Assistant service of this machine, by its id. */
export function isHaService(serviceId: unknown): serviceId is string {
  const service = typeof serviceId === "string" ? getService(serviceId) : undefined;
  return Boolean(service && PROVIDER_PRESETS[service.provider]?.homeAssistant);
}

/** What the page may set of the device an action watches; `previous` stands
 *  for a change that leaves it out. */
function parseHa(raw: unknown, previous?: HaWatch): HaWatch {
  if (raw === undefined || raw === null) {
    if (previous) return previous;
    fail("ha", t("stores.triggers.haInvalid"));
  }
  const r = asRecord(raw);
  const text = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
  if (!isHaService(r.serviceId)) fail("ha", t("stores.triggers.haService"));
  const entity = text(r.entity, 255);
  const mode = (["to", "any", "above", "below"] as const).find((one) => one === r.mode);
  if (!HA_ENTITY.test(entity) || !mode) fail("ha", t("stores.triggers.haInvalid"));
  const watch: HaWatch = { serviceId: r.serviceId as string, entity, mode: mode! };
  const name = text(r.name, 200);
  if (name) watch.name = name;
  if (mode === "to") {
    const state = text(r.state, 255);
    if (!state) fail("ha", t("stores.triggers.haInvalid"));
    watch.state = state;
    const stateName = text(r.stateName, 200);
    if (stateName) watch.stateName = stateName;
    if (r.forMinutes !== undefined && r.forMinutes !== null && r.forMinutes !== "" && r.forMinutes !== 0) {
      const minutes = Number(r.forMinutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > HA_FOR_MINUTES_MAX) fail("ha", t("stores.triggers.haInvalid"));
      watch.forMinutes = minutes;
    }
  } else if (mode === "above" || mode === "below") {
    const value = typeof r.value === "number" ? r.value : typeof r.value === "string" && r.value.trim() ? Number(r.value.trim().replace(",", ".")) : NaN;
    if (!Number.isFinite(value)) fail("ha", t("stores.triggers.haInvalid"));
    watch.value = value;
    const unit = text(r.unit, 20);
    if (unit) watch.unit = unit;
  }
  const notify = text(r.notify, 255);
  if (notify) {
    if (!HA_NOTIFY.test(notify)) fail("ha", t("stores.triggers.haInvalid"));
    watch.notify = notify;
    const notifyName = text(r.notifyName, 200);
    if (notifyName) watch.notifyName = notifyName;
  }
  return watch;
}

/** An action started by a call of its own address: it waits for the line that
 *  call writes, about itself. */
export const isWebhookTrigger = (trigger: Pick<EventTrigger, "event">): boolean => trigger.event.type === WEBHOOK_EVENT;

/** A key for the address of an action: 32 random bytes, easy to paste in a URL. */
export const newWebhookKey = (): string => randomBytes(32).toString("hex");

/**
 * The key an action on a webhook takes when it is made: the one the page was
 * given beforehand (POST /api/cron/webhook-address), so that the owner reads
 * the address before saving — it must have the shape of a key and belong to
 * no other action —, else a new one.
 */
function webhookKeyFor(raw: unknown, others: EventTrigger[]): string {
  if (raw === undefined || raw === null || raw === "") return newWebhookKey();
  if (typeof raw !== "string" || !/^[0-9a-f]{64}$/.test(raw) || others.some((one) => one.webhookToken === raw)) fail("webhook", t("stores.triggers.webhookKeyInvalid"));
  return raw as string;
}

const asRecord = (raw: unknown): Record<string, unknown> => (raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {});

export class TriggerError extends Error {
  constructor(
    message: string,
    public status = 400,
    /** The field at fault, shown under it by the interface. */
    public field?: string,
  ) {
    super(message);
  }
}

const fail = (field: string, message: string): never => {
  throw new TriggerError(message, 400, field);
};

/* ---- The file ------------------------------------------------------------- */

interface StoreFile {
  version: 1;
  triggers: EventTrigger[];
}

/** Read for every line of the journal (server/actions.ts): kept while the
 *  file does not change on the disk. */
let cache: { mtimeMs: number; size: number; triggers: EventTrigger[] } | null = null;

function readAll(): EventTrigger[] {
  let stat;
  try {
    stat = statSync(EVENT_TRIGGERS_PATH);
  } catch {
    cache = null;
    return [];
  }
  if (cache && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) return cache.triggers.map(copy);
  let triggers: EventTrigger[] = [];
  try {
    const parsed = JSON.parse(readFileSync(EVENT_TRIGGERS_PATH, "utf-8")) as Partial<StoreFile>;
    if (Array.isArray(parsed.triggers)) {
      triggers = parsed.triggers.filter((one) => one && typeof one === "object" && isEventTriggerId(one.id) && one.event && typeof one.event === "object");
    }
  } catch {
    // A file that cannot be read holds no action: the page says none, nothing runs.
  }
  cache = { mtimeMs: stat.mtimeMs, size: stat.size, triggers };
  return triggers.map(copy);
}

/** Callers change what they read: never the cache itself. */
function copy(trigger: EventTrigger): EventTrigger {
  return structuredClone(trigger);
}

function writeAll(triggers: EventTrigger[]): void {
  ensureAllkinDir();
  const file: StoreFile = { version: 1, triggers };
  // In one move: a reader meanwhile sees the old list or the new one, never a torn file.
  writeFileSync(`${EVENT_TRIGGERS_PATH}.tmp`, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  renameSync(`${EVENT_TRIGGERS_PATH}.tmp`, EVENT_TRIGGERS_PATH);
  cache = null;
}

/* ---- Reading what the page sends ------------------------------------------ */

function parseLabel(raw: unknown): string {
  const label = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!label) fail("label", t("stores.cron.labelRequired"));
  return label.slice(0, LABEL_MAX);
}

/** An agent that exists, and not a tool's: those work for their tool only. */
function parseAgent(raw: unknown, field: string): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!id) fail(field, t("stores.triggers.agentMissing"));
  if (!AGENT_ID.test(id)) fail(field, t("stores.cron.invalidAgentId", { id }));
  const agent = getAgent(id);
  if (!agent) fail(field, t("stores.triggers.agentUnknown", { id }));
  if (field === "agentId" && agent?.plugin) fail(field, t("stores.triggers.agentTool"));
  return id;
}

function parseInstruction(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) fail("instruction", t("stores.triggers.instructionEmpty"));
  if (text.length > INSTRUCTION_MAX) fail("instruction", t("stores.triggers.instructionTooLong", { max: String(INSTRUCTION_MAX) }));
  return text;
}

function parseEvent(raw: unknown): EventFilter {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (!r.type) fail("event", t("stores.triggers.eventRequired"));
  // The line of a webhook is never chosen as an event: an action "on a
  // webhook" is set as such (parseInput), and waits for its own calls only.
  if (!canTriggerAction(r.type) || r.type === WEBHOOK_EVENT || r.type === HA_EVENT) fail("event", t("stores.triggers.eventInvalid"));
  const filter: EventFilter = { type: r.type as JournalType };
  if (r.level !== undefined && r.level !== null && r.level !== "") {
    if (r.level !== "warning" && r.level !== "error") fail("level", t("stores.triggers.filterInvalid"));
    filter.level = r.level as "warning" | "error";
  }
  if (r.agentId !== undefined && r.agentId !== null && r.agentId !== "") filter.agentId = parseAgent(r.agentId, "eventAgent");
  if (r.actor !== undefined && r.actor !== null && r.actor !== "") {
    if (!TRIGGER_ACTOR_KINDS.includes(r.actor as JournalActorKind)) fail("actor", t("stores.triggers.filterInvalid"));
    filter.actor = r.actor as JournalActorKind;
  }
  if (r.target !== undefined && r.target !== null && r.target !== "") {
    const target = r.target && typeof r.target === "object" ? (r.target as Record<string, unknown>) : {};
    const kind = TARGET_KINDS.find((candidate) => candidate === target.kind);
    const id = typeof target.id === "string" ? target.id.trim() : "";
    if (!kind || !id || id.length > 1000 || id.includes("\0")) fail("target", t("stores.triggers.filterInvalid"));
    const name = typeof target.name === "string" ? target.name.trim().slice(0, 200) : "";
    filter.target = { kind: kind!, id, ...(name ? { name } : {}) };
  }
  return filter;
}

function parseCooldown(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_COOLDOWN;
  const seconds = Number(raw);
  if (!TRIGGER_COOLDOWNS.includes(seconds)) fail("cooldown", t("stores.triggers.cooldownInvalid"));
  return seconds;
}

function parseMaxPerHour(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_MAX_PER_HOUR;
  const count = Number(raw);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PER_HOUR) fail("maxPerHour", t("stores.triggers.maxPerHourInvalid", { max: String(MAX_PER_HOUR) }));
  return count;
}

/** A mission that exists and has its agents: its id, and the first of them
 *  (each one checked; the run reads them all again when it leaves). */
function parseMission(raw: unknown): { missionId: string; agentId: string } {
  const id = typeof raw === "string" ? raw.trim() : "";
  const mission = isMissionId(id) ? readMission(id) : null;
  if (!mission) fail("missionId", t("stores.triggers.missionUnknown"));
  if (mission!.agentIds.length === 0) fail("missionId", t("stores.triggers.missionNoAgent"));
  const agentIds = mission!.agentIds.map((agentId) => parseAgent(agentId, "missionId"));
  return { missionId: id, agentId: agentIds[0]! };
}

/** What the page may set; `previous` fills what a change leaves out. A
 *  mission (`missionId`) takes the place of the agent and its message; an
 *  empty `missionId` turns the action back into a message. */
function parseInput(raw: unknown, id: string, previous?: EventTrigger): Pick<EventTrigger, "label" | "agentId" | "instruction" | "missionId" | "autoApprove" | "untilDone" | "event" | "cooldown" | "maxPerHour"> {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const pick = <K extends keyof EventTrigger>(key: K): unknown => (r[key] !== undefined ? r[key] : previous?.[key]);
  const missionRaw = pick("missionId");
  const mission = missionRaw ? parseMission(missionRaw) : null;
  // On a webhook (`trigger: "webhook"`, or an action that is one and is not
  // moved to an event): the event is its own address being called.
  const webhook = r.trigger === "webhook" || (r.trigger === undefined && previous !== undefined && isWebhookTrigger(previous));
  // In the house (`trigger: "ha"`): the event is the watch's own line, about this action.
  const house = r.trigger === "ha" || (r.trigger === undefined && previous !== undefined && isHaTrigger(previous));
  const own = previous !== undefined && (isWebhookTrigger(previous) || isHaTrigger(previous));
  const event: EventFilter = webhook
    ? { type: WEBHOOK_EVENT, target: { kind: "task", id } }
    : house
      ? { type: HA_EVENT, target: { kind: "task", id } }
      : parseEvent(r.event !== undefined || !previous || own ? r.event : previous.event);
  return {
    label: parseLabel(pick("label")),
    ...(mission
      ? { agentId: mission.agentId, instruction: "", missionId: mission.missionId }
      : { agentId: parseAgent(pick("agentId"), "agentId"), instruction: parseInstruction(pick("instruction")), missionId: undefined }),
    autoApprove: pick("autoApprove") === true,
    untilDone: pick("untilDone") === true,
    event,
    cooldown: parseCooldown(pick("cooldown")),
    maxPerHour: parseMaxPerHour(pick("maxPerHour")),
  };
}

function newId(existing: EventTrigger[]): string {
  for (;;) {
    const id = `e-${randomBytes(5).toString("hex")}`;
    if (!existing.some((one) => one.id === id)) return id;
  }
}

/* ---- API ------------------------------------------------------------------ */

export function listEventTriggers(): EventTrigger[] {
  return readAll();
}

export function getEventTrigger(id: string): EventTrigger | undefined {
  return readAll().find((one) => one.id === id);
}

export function createEventTrigger(raw: unknown, requestedBy: string): EventTrigger {
  const all = readAll();
  if (all.length >= MAX_TRIGGERS) throw new TriggerError(t("stores.triggers.tooMany", { max: String(MAX_TRIGGERS) }), 409);
  const id = newId(all);
  const trigger: EventTrigger = { id, ...parseInput(raw, id), requestedBy, createdAt: new Date().toISOString() };
  if (!trigger.missionId) delete trigger.missionId;
  if (isWebhookTrigger(trigger)) {
    trigger.webhookToken = webhookKeyFor(asRecord(raw).webhookKey, all);
    if (asRecord(raw).webhookGet === true) trigger.webhookGet = true;
  }
  if (isHaTrigger(trigger)) trigger.ha = parseHa(asRecord(raw).ha);
  all.push(trigger);
  writeAll(all);
  return trigger;
}

/** A change keeps the runs and the last run: the limits still count them. */
export function updateEventTrigger(id: string, raw: unknown): { before: EventTrigger; after: EventTrigger } {
  const all = readAll();
  const index = all.findIndex((one) => one.id === id);
  if (index < 0) throw new TriggerError(t("stores.triggers.notFound"), 404);
  const before = all[index]!;
  const after: EventTrigger = { ...before, ...parseInput(raw, id, before), updatedAt: new Date().toISOString() };
  if (!after.missionId) delete after.missionId;
  // Moved to a webhook: its address is made; moved away: its address dies.
  if (isWebhookTrigger(after)) {
    after.webhookToken ??= webhookKeyFor(asRecord(raw).webhookKey, all.filter((one) => one.id !== id));
    const get = asRecord(raw).webhookGet;
    if (get !== undefined) after.webhookGet = get === true;
    if (!after.webhookGet) delete after.webhookGet;
  } else {
    delete after.webhookToken;
    delete after.webhookGet;
  }
  if (isHaTrigger(after)) after.ha = parseHa(asRecord(raw).ha, isHaTrigger(before) ? before.ha : undefined);
  else delete after.ha;
  all[index] = after;
  writeAll(all);
  return { before, after };
}

/** A new address for an action on a webhook: the old one stops working at once. */
export function rotateTriggerWebhook(id: string): EventTrigger {
  const all = readAll();
  const trigger = all.find((one) => one.id === id);
  if (!trigger || !isWebhookTrigger(trigger)) throw new TriggerError(t("stores.triggers.notFound"), 404);
  trigger.webhookToken = newWebhookKey();
  writeAll(all);
  return trigger;
}

/** The action whose address holds this key, if any. Every action is compared,
 *  in constant time: how long the answer takes says nothing of the key. */
export function findWebhookTrigger(token: string): EventTrigger | undefined {
  const candidate = Buffer.from(token);
  let found: EventTrigger | undefined;
  for (const trigger of readAll()) {
    if (!trigger.webhookToken || !isWebhookTrigger(trigger)) continue;
    const stored = Buffer.from(trigger.webhookToken);
    if (stored.length === candidate.length && timingSafeEqual(stored, candidate)) found = trigger;
  }
  return found;
}

/** Removes several at once; unknown ids are ignored (the list may have changed meanwhile). */
export function deleteEventTriggers(ids: string[]): EventTrigger[] {
  const wanted = new Set(ids);
  const all = readAll();
  const removed = all.filter((one) => wanted.has(one.id));
  if (removed.length) writeAll(all.filter((one) => !wanted.has(one.id)));
  return removed;
}

/** A run starts: kept with the others of the hour. */
export function noteTriggerRun(id: string, at = new Date()): void {
  const all = readAll();
  const trigger = all.find((one) => one.id === id);
  if (!trigger) return;
  trigger.runs = [...recentTriggerRuns(trigger, at.getTime()), at.toISOString()];
  trigger.lastStart = at.toISOString();
  writeAll(all);
}

/** A run ended. */
export function noteTriggerEnd(id: string, ok: boolean, sessionId?: string): void {
  const all = readAll();
  const trigger = all.find((one) => one.id === id);
  if (!trigger) return;
  trigger.lastRun = { at: new Date().toISOString(), ok, ...(sessionId ? { sessionId } : {}) };
  writeAll(all);
}

/** The starts of the hour before `now`, oldest first. */
export function recentTriggerRuns(trigger: EventTrigger, now = Date.now()): string[] {
  return (trigger.runs ?? []).filter((at) => {
    const ms = Date.parse(at);
    return Number.isFinite(ms) && ms > now - HOUR_MS && ms <= now;
  });
}

/** An agent renamed takes a new id: the actions that wake it, or wait for
 *  its lines, follow (agent-rename.ts). */
export function renameAgentInEventTriggers(oldId: string, newId: string): boolean {
  if (!existsSync(EVENT_TRIGGERS_PATH)) return false;
  const all = readAll();
  let changed = false;
  for (const trigger of all) {
    if (trigger.agentId === oldId) {
      trigger.agentId = newId;
      changed = true;
    }
    if (trigger.event.agentId === oldId) {
      trigger.event.agentId = newId;
      changed = true;
    }
    if (trigger.event.target?.kind === "agent" && trigger.event.target.id === oldId) {
      trigger.event.target.id = newId;
      changed = true;
    }
  }
  if (changed) writeAll(all);
  return changed;
}

/** One line for an agent's tool (list_scheduled_tasks): the action, what it
 *  waits for, what it does. */
export function describeEventTrigger(trigger: EventTrigger): string {
  const filters = [
    trigger.event.level ? `level ≥ ${trigger.event.level}` : "",
    trigger.event.agentId ? `agent ${trigger.event.agentId}` : "",
    trigger.event.actor ? `by ${trigger.event.actor}` : "",
    trigger.event.target ? `target ${trigger.event.target.kind} ${trigger.event.target.id}` : "",
  ].filter(Boolean);
  const house = trigger.ha ? `${trigger.ha.entity} of the Home Assistant service ${trigger.ha.serviceId} ${trigger.ha.mode === "to" ? `taking the state "${trigger.ha.state}"` : trigger.ha.mode === "any" ? "changing state" : `going ${trigger.ha.mode} ${trigger.ha.value}`}` : "";
  const on = house ? house : isWebhookTrigger(trigger) ? "its own address being called (a webhook)" : filters.length ? `${trigger.event.type} (${filters.join(", ")})` : trigger.event.type;
  const does = trigger.missionId ? `sends the mission ${trigger.missionId}` : `${trigger.agentId}: ${trigger.instruction.replace(/\s+/g, " ")}`;
  return `[${trigger.id}] ${trigger.label} — on ${isWebhookTrigger(trigger) || house ? on : `the event “${on}”`} → ${does}${trigger.untilDone ? " — until it is done" : ""} (for ${trigger.requestedBy})`;
}
