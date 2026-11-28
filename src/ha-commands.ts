/**
 * What a command of Home Assistant's WebSocket API is, for the agents' tools
 * (ha-tool.ts, 2026-11-10): a read, a change, or something no agent sends.
 *
 * THE SERVER JUDGES, NOT THE MODEL
 * --------------------------------
 * A read goes without a card; a change waits for the user's approval; a
 * forbidden command is refused whatever the agent's rights. The agent does not
 * say which one its command is: this file tells from the command itself.
 *
 * Home Assistant's API has no list of its read commands, and each integration
 * adds its own. So the rule starts from the safe side: a command is a change
 * unless its name says it reads — the exact names below, or the convention
 * every integration follows (`…/list`, `…/get`, `…/info`, `get_…`,
 * `subscribe_…`). A command nobody foresaw is then a change, and shows a card.
 *
 * No import on purpose: pure functions, tested alone.
 */

export type HaCommandKind = "read" | "change" | "denied";
export type HaRisk = "faible" | "moyen" | "élevé";

export interface HaCommand {
  type: string;
  [key: string]: unknown;
}

export interface HaVerdict {
  kind: HaCommandKind;
  risk: HaRisk;
  /** Why it is refused, in English, for the model. */
  reason?: string;
}

/** The shape of a command's name: `config/entity_registry/update`, `get_states`. */
export const HA_TYPE_PATTERN = /^[a-z0-9_]+(?:\/[a-z0-9_]+)*$/;

/** Reads the naming convention does not cover. */
const READ_TYPES = new Set([
  "ping",
  "auth/current_user",
  "lovelace/config",
  "lovelace/resources",
  "search/related",
  "entity/source",
  "extract_from_target",
  "automation/config",
  "script/config",
  "trace/contexts",
  "validate_config",
  "test_condition",
  "render_template",
  "history/history_during_period",
  "history/stream",
  "logbook/event_stream",
  "integration/descriptions",
  "zha/devices",
  "zha/groups",
  "zha/devices/groupable",
  "zha/devices/bindable",
  "zha/devices/clusters",
  "zha/devices/clusters/attributes",
  "zha/devices/clusters/commands",
  "zha/network/settings",
  "zwave_js/node_metadata",
  "zwave_js/node_alerts",
  "zwave_js/supports_feature",
  "mqtt/device/debug_info",
  // Hearing a topic (Zigbee2MQTT's bridge events): a subscription that reads.
  "mqtt/subscribe",
  "energy/validate",
  "application_credentials/config",
]);

/** The last word of a name that reads, by the convention of the integrations. */
const READ_LAST_SEGMENT = /^(?:list|get|info|status|config_info|list_for_display|get_entries|progress)$|^(?:get|list)_|_(?:status|info|during_period)$/;

/** Never sent, whatever the agent's rights: what hands out a secret, what
 *  touches the accounts' passwords. The reason is said to the model. */
const DENIED_TYPES: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /^auth\/(?:long_lived_access_token|sign_path|refresh_tokens|delete_refresh_token|delete_all_refresh_tokens|refresh_token_set_expiry)$/,
    reason: "it creates, lists or revokes access tokens of Home Assistant — a secret no agent holds, and the token Allkin itself signs in with.",
  },
  {
    pattern: /^config\/auth_provider\//,
    reason: "it sets the password of a Home Assistant account, which would have to be written in this conversation.",
  },
  {
    pattern: /^application_credentials\/(?!config$)/,
    reason: "it reads or writes OAuth client secrets, which never go through a conversation.",
  },
];

/** A service that switches Home Assistant or its host off: nobody is there to
 *  switch it back on. A restart stays allowed, on its card. */
const SHUTDOWN_SERVICES = new Set(["homeassistant.stop", "hassio.host_shutdown"]);
const SHUTDOWN_SUPERVISOR_ENDPOINTS = /^\/(?:host\/shutdown|core\/stop)\/?$/;
const SHUTDOWN_REASON =
  "it switches Home Assistant or its machine off, and nobody could switch it back on from here. A restart is allowed (homeassistant.restart, hassio.host_reboot), on its card.";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** `domain.service` named anywhere in a payload — a script's sequence, an
 *  automation's actions: a best effort, the text of the payload is searched. */
function namesShutdown(command: HaCommand): boolean {
  if (command.type === "call_service" && SHUTDOWN_SERVICES.has(`${str(command.domain)}.${str(command.service)}`)) return true;
  if (command.type === "supervisor/api" && SHUTDOWN_SUPERVISOR_ENDPOINTS.test(str(command.endpoint).trim().toLowerCase())) return true;
  let text: string;
  try {
    text = JSON.stringify(command);
  } catch {
    return false;
  }
  for (const service of SHUTDOWN_SERVICES) if (text.includes(`"${service}"`)) return true;
  return false;
}

/** What removes, resets or overwrites for good: said as a high risk on the card. */
const HIGH_RISK = /(?:^|\/)(?:remove|delete|reset|hard_reset|purge|clear|restore|wipe|factory)(?:_|$)|(?:^|_)(?:remove|delete|purge|clear)(?:_|$)/;

function riskOf(command: HaCommand): HaRisk {
  const last = command.type.split("/").pop() ?? "";
  if (HIGH_RISK.test(last) || HIGH_RISK.test(command.type)) return "élevé";
  if (command.type === "call_service") {
    const name = `${str(command.domain)}.${str(command.service)}`;
    if (/^(?:homeassistant\.(?:restart|reload_all)|hassio\.|recorder\.purge|backup\.restore)/.test(name) || HIGH_RISK.test(str(command.service))) return "élevé";
  }
  if (command.type === "supervisor/api") return "élevé";
  return "moyen";
}

export function classifyHaCommand(command: HaCommand): HaVerdict {
  const type = str(command?.type);
  if (!HA_TYPE_PATTERN.test(type) || type === "auth") {
    return { kind: "denied", risk: "élevé", reason: "its `type` is not the name of a WebSocket command (letters, digits, `_`, segments separated by `/`)." };
  }
  for (const rule of DENIED_TYPES) if (rule.pattern.test(type)) return { kind: "denied", risk: "élevé", reason: rule.reason };
  if (namesShutdown(command)) return { kind: "denied", risk: "élevé", reason: SHUTDOWN_REASON };

  // The Supervisor's API has a method of its own: only a GET reads.
  if (type === "supervisor/api") {
    const method = str(command.method).toLowerCase() || "get";
    return method === "get" ? { kind: "read", risk: "faible" } : { kind: "change", risk: "élevé" };
  }
  const last = type.split("/").pop() ?? "";
  if (READ_TYPES.has(type) || type.startsWith("subscribe_") || READ_LAST_SEGMENT.test(last)) return { kind: "read", risk: "faible" };
  return { kind: "change", risk: riskOf(command) };
}

/** The verdict of several commands sent together: refused if one is, a change if one is. */
export function classifyHaCommands(commands: HaCommand[]): HaVerdict & { denied?: HaCommand } {
  let risk: HaRisk = "faible";
  let kind: HaCommandKind = "read";
  const order: HaRisk[] = ["faible", "moyen", "élevé"];
  for (const command of commands) {
    const verdict = classifyHaCommand(command);
    if (verdict.kind === "denied") return { ...verdict, denied: command };
    if (verdict.kind === "change") kind = "change";
    if (order.indexOf(verdict.risk) > order.indexOf(risk)) risk = verdict.risk;
  }
  return { kind, risk };
}

/** How the card, the thread and the journal name a command: its type, then
 *  what it carries, on one line. Never a sentence. */
export function haCommandLabel(command: HaCommand, max = 240): string {
  const { type, ...rest } = command;
  let payload = "";
  try {
    payload = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : "";
  } catch {
    payload = "";
  }
  const label = `${str(type)}${payload}`;
  return label.length > max ? `${label.slice(0, max)}…` : label;
}

/** Several commands on a card: one per line, the first twelve. */
export function haCommandsLabel(commands: HaCommand[]): string {
  if (commands.length === 1) return haCommandLabel(commands[0]);
  const shown = commands.slice(0, 12).map((c) => haCommandLabel(c, 160));
  const more = commands.length - shown.length;
  return [`${commands.length} commands:`, ...shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
}
