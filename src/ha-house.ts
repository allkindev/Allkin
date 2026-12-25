/**
 * The devices of a Home Assistant installation, for the page of an action
 * (2026-12-23): what the panel "In the house" lists — every entity with its
 * name, its room, its state as Home Assistant words it and the states it may
 * take —, and the notify services an agent's answer may be sent to.
 *
 * Read on demand through the service's own connection (address and token
 * stay here, on the server), over the WebSocket API: the states, the three
 * registries (entities, devices, areas) and Home Assistant's own translations
 * of the states, in Allkin's language — no dictionary of Allkin's names a
 * state. Nothing is kept, nothing is written, nothing goes in the journal.
 */
import { HaConnection, HaError, haWebsocketUrl } from "./ha-websocket.js";
import { getService, PROVIDER_PRESETS } from "./services-store.js";

export interface HouseEntity {
  id: string;
  name: string;
  /** The name of its room; empty when it has none. */
  area: string;
  domain: string;
  deviceClass?: string;
  state: string;
  /** The state in words (Home Assistant's translation), or the state itself. */
  stateName: string;
  unit?: string;
  /** Its state is a number: an action may wait for it to cross a value. */
  numeric: boolean;
  /** The states it may take, in words: what "becomes…" offers. */
  states: { value: string; label: string }[];
}

export interface House {
  version: string;
  entities: HouseEntity[];
  areas: string[];
  notify: { id: string; name: string }[];
}

/** What says nothing an action could wait for. */
const SKIPPED_DOMAINS: ReadonlySet<string> = new Set([
  "ai_task", "automation", "conversation", "image", "notify", "persistent_notification", "scene", "script", "stt", "tag", "tts", "update", "wake_word", "zone",
]);
/** Not states of a device: it is missing. */
const NO_STATE: ReadonlySet<string> = new Set(["unavailable", "unknown"]);
const NUMERIC_DOMAINS: ReadonlySet<string> = new Set(["sensor", "number", "input_number", "counter"]);

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The Home Assistant service, ready to be dialled — or an HaError that says why not. */
export function haAccess(serviceId: string): { id: string; label: string; url: string; token: string } {
  const service = getService(serviceId);
  if (!service || !PROVIDER_PRESETS[service.provider]?.homeAssistant) throw new HaError("config", "not a Home Assistant service");
  if (service.paused) throw new HaError("config", "paused");
  if (!service.apiKey) throw new HaError("auth", "no access token");
  return { id: service.id, label: service.label, url: haWebsocketUrl(service.apiBaseUrl), token: service.apiKey };
}

export async function readHouse(serviceId: string, language: string): Promise<House> {
  const access = haAccess(serviceId);
  const connection = await HaConnection.open(access.url, access.token);
  try {
    // A token that is not an administrator's may be refused the registries:
    // the devices are listed all the same, without their rooms.
    const soft = (message: Record<string, unknown>): Promise<unknown> => connection.command(message).catch(() => null);
    const [states, entityRegistry, deviceRegistry, areaRegistry, services, translations, ownTranslations] = await Promise.all([
      connection.command({ type: "get_states" }),
      soft({ type: "config/entity_registry/list" }),
      soft({ type: "config/device_registry/list" }),
      soft({ type: "config/area_registry/list" }),
      soft({ type: "get_services" }),
      soft({ type: "frontend/get_translations", language, category: "entity_component" }),
      // The states an integration names itself (a heating mode, a step of a backup).
      soft({ type: "frontend/get_translations", language, category: "entity" }),
    ]);
    const areaNames = new Map(list(areaRegistry).map((area) => [text(area.area_id), text(area.name)]));
    const deviceAreas = new Map(list(deviceRegistry).map((device) => [text(device.id), text(device.area_id)]));
    const registry = new Map(list(entityRegistry).map((entry) => [text(entry.entity_id), entry]));
    const words = record(record(translations).resources);
    const ownWords = record(record(ownTranslations).resources);
    const under = (source: Record<string, unknown>, prefix: string, found: Map<string, string>): void => {
      for (const [key, value] of Object.entries(source)) {
        if (key.startsWith(prefix) && typeof value === "string" && !key.slice(prefix.length).includes(".")) found.set(key.slice(prefix.length), value);
      }
    };
    /** The states of a domain and device class, in words. */
    const wordsOf = (domain: string, deviceClass: string, platform: string, translationKey: string): Map<string, string> => {
      const found = new Map<string, string>();
      for (const group of ["_", deviceClass]) {
        if (group) under(words, `component.${domain}.entity_component.${group}.state.`, found);
      }
      // The integration's own words come last: they are the most precise.
      if (platform && translationKey) under(ownWords, `component.${platform}.entity.${domain}.${translationKey}.state.`, found);
      return found;
    };

    const entities: HouseEntity[] = [];
    for (const one of list(states)) {
      const id = text(one.entity_id);
      const domain = id.split(".")[0] ?? "";
      if (!id || SKIPPED_DOMAINS.has(domain)) continue;
      const entry = registry.get(id);
      // Hidden, switched off, or a setting of its device: not what one waits for.
      if (entry && (entry.disabled_by || entry.hidden_by || entry.entity_category)) continue;
      const attributes = record(one.attributes);
      const deviceClass = text(attributes.device_class);
      const state = text(one.state);
      const unit = text(attributes.unit_of_measurement);
      const named = wordsOf(domain, deviceClass, text(entry?.platform), text(entry?.translation_key));
      const numeric = NUMERIC_DOMAINS.has(domain) && (Boolean(unit) || Boolean(attributes.state_class) || (state !== "" && Number.isFinite(Number(state))));
      const options = Array.isArray(attributes.options) ? attributes.options.filter((option): option is string => typeof option === "string") : [];
      const values = numeric ? [] : [...new Set([...options, ...[...named.keys()].filter((value) => !NO_STATE.has(value)), ...(NO_STATE.has(state) || !state ? [] : [state])])];
      // A state that is a date (a button, an event) is not something to wait for by name.
      const stamp = /^\d{4}-\d\d-\d\dT/.test(state);
      const areaId = text(entry?.area_id) || deviceAreas.get(text(entry?.device_id)) || "";
      entities.push({
        id,
        name: text(attributes.friendly_name) || id,
        area: areaNames.get(areaId) ?? "",
        domain,
        ...(deviceClass ? { deviceClass } : {}),
        state,
        stateName: named.get(state) ?? state,
        ...(unit ? { unit } : {}),
        numeric,
        states: stamp ? [] : values.slice(0, 40).map((value) => ({ value, label: named.get(value) ?? value })),
      });
    }
    const notify = Object.entries(record(record(services).notify))
      // `send_message` wants an entity, not a text alone.
      .filter(([id]) => id !== "send_message" && /^[a-z0-9_]+$/.test(id))
      .map(([id, service]) => ({ id: `notify.${id}`, name: text(record(service).name) || id }));
    return { version: connection.haVersion, entities, areas: [...new Set(entities.map((entity) => entity.area).filter(Boolean))], notify };
  } finally {
    connection.close();
  }
}
