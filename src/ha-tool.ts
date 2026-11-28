/**
 * The tools an agent has on the Home Assistant installations of its services
 * (2026-11-10): `ha_command` sends commands of the WebSocket API, `ha_listen`
 * hears what happens there for a while. Mounted when at least one of the
 * services granted to the agent is a Home Assistant one; `call_external_service`
 * stays the way to the REST API (states, calling a service of a device).
 *
 * WHY THESE TWO, AND NOT HOME ASSISTANT'S MCP SERVER
 * --------------------------------------------------
 * The owner's choice (2026-11-10): the token and the WebSocket API. It is the
 * API of Home Assistant's own interface — registries, areas, dashboards,
 * pairing, config flows —, it works on every version, and it pushes events,
 * which the MCP server does not: hearing a new device arrive needs them.
 *
 * THE TOKEN NEVER REACHES THE AGENT
 * ---------------------------------
 * The agent names a service; the address and the token are read from the
 * connection here, in the worker, and handed to the protocol (ha-websocket.ts).
 *
 * APPROVAL: READS GO, CHANGES SHOW A CARD
 * ---------------------------------------
 * ha-commands.ts tells a read from a change from the command itself. A read
 * goes without a card. A change shows one (createValidateHaHook) — the
 * installation, the commands, the explanation, the risk —, approved once or
 * for the rest of the session on that service; never ahead, never a pattern.
 * The service's own switch "Act without approval" lifts the card for every
 * agent and every session: that, and nothing else, lets an action or a
 * delegation change the installation with nobody there. What ha-commands.ts
 * forbids is refused before anything, and the right "read-only on the
 * services" leaves the reads alone.
 */
import { tool, createSdkMcpServer, type HookCallback, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendHistoryEvent, type RiskLevel } from "./history.js";
import { logEvent } from "./journal.js";
import { ensureAgentDataDir } from "./agent-data.js";
import { extraire, ExtractionError } from "./json-extract.js";
import { recordServiceCall } from "./service-usage.js";
import { getService, PROVIDER_PRESETS, type ServiceConnection } from "./services-store.js";
import { classifyHaCommands, haCommandLabel, haCommandsLabel, type HaCommand } from "./ha-commands.js";
import { HA_LIMITS, HaConnection, HaError, haWebsocketUrl } from "./ha-websocket.js";
import type { CommandExecutedRecord } from "./run-command-tool.js";

export const HA_SERVER_NAME = "allkin-home-assistant";
export const HA_COMMAND_TOOL_NAME = `mcp__${HA_SERVER_NAME}__ha_command`;
export const HA_LISTEN_TOOL_NAME = `mcp__${HA_SERVER_NAME}__ha_listen`;
export const HA_TOOL_NAMES = [HA_COMMAND_TOOL_NAME, HA_LISTEN_TOOL_NAME] as const;

/** How a card, a record of the thread and the journal name the installation:
 *  `service:<id>`, apart from a computer's id and an SSH machine's. */
export const HA_WHERE_PREFIX = "service:";

/** What the model reads of an answer; more is written in the agent's files. */
const OUTPUT_FOR_MODEL_CHARS = 8_000;
/** What is kept of one event in an answer. */
const EVENT_CHARS = 3_000;
/** After the number of events asked for arrived: the rest of the burst. */
const SETTLE_MS = 1_500;

/** The Home Assistant services among those granted to an agent, paused ones
 *  included (the tool says they are paused). */
export function haServiceIds(enabledServiceIds: string[]): string[] {
  return enabledServiceIds.filter((id) => {
    const service = getService(id);
    return Boolean(service && PROVIDER_PRESETS[service.provider]?.homeAssistant);
  });
}

function isHa(service: ServiceConnection | undefined): service is ServiceConnection {
  return Boolean(service && PROVIDER_PRESETS[service.provider]?.homeAssistant);
}

/** The commands a call carries, as the hook and the tool both read them —
 *  null when the call is not shaped as one (the tool says so). */
export function haCallCommands(toolName: string, input: Record<string, unknown>): HaCommand[] | null {
  const raw = toolName === HA_COMMAND_TOOL_NAME ? input.commands : input.subscribe;
  if (raw === undefined && toolName === HA_LISTEN_TOOL_NAME) return [];
  if (!Array.isArray(raw)) return null;
  const commands: HaCommand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof (item as { type?: unknown }).type !== "string") return null;
    commands.push(item as HaCommand);
  }
  return commands;
}

/** "Approve for this session" on a Home Assistant card: per service. */
export interface HaValidationState {
  approvedServices: Set<string>;
}

export interface HaProposal {
  command: string;
  explanation: string;
  riskLevel: RiskLevel;
  tool: string;
  service: { id: string; name: string };
  forSession: true;
}

export type HaApprovalRequester = (proposal: HaProposal) => Promise<boolean>;

function deny(reason: string) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } };
}

const READ_ONLY_REFUSAL =
  "Refused: you are read-only on the external services, and this changes the Home Assistant installation. Tell the user what should be changed; only they can open writing to you, from this agent's page.";

/**
 * Before a call: nothing for a read. A command no agent sends is refused; a
 * change is refused to a read-only agent, then — unless the service acts
 * without approval or this session was approved for it — waits for the card.
 */
export function createValidateHaHook(
  enabledServiceIds: () => string[],
  sessionPath: string,
  state: HaValidationState,
  requestApproval: HaApprovalRequester,
  readOnly: () => boolean = () => false
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const pre = input as PreToolUseHookInput;
    if (!(HA_TOOL_NAMES as readonly string[]).includes(pre.tool_name)) return {};
    const args = (pre.tool_input ?? {}) as Record<string, unknown>;
    const serviceId = typeof args.service_id === "string" ? args.service_id : "";
    const service = enabledServiceIds().includes(serviceId) ? getService(serviceId) : undefined;
    // Unknown, not granted, not Home Assistant, badly shaped: the tool says so in its own words.
    if (!isHa(service)) return {};
    const commands = haCallCommands(pre.tool_name, args);
    if (!commands || commands.length === 0) return {};

    const verdict = classifyHaCommands(commands);
    if (verdict.kind === "read") return {};

    const command = haCommandsLabel(commands);
    const explanation = typeof args.explanation === "string" ? args.explanation : "";
    const where = { id: `${HA_WHERE_PREFIX}${service.id}`, name: service.label };
    const refused = () =>
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level: verdict.risk,
        status: "refused",
        computer: where,
      });

    if (verdict.kind === "denied") {
      refused();
      return deny(
        `Refused by Allkin: ${haCommandLabel(verdict.denied ?? commands[0], 120)} is open to no agent — ${verdict.reason} ` +
          "Do not try another way to the same result: tell the user what you wanted to do and why."
      );
    }
    if (readOnly()) return deny(READ_ONLY_REFUSAL);

    const approved =
      service.autoApprove === true ||
      state.approvedServices.has(service.id) ||
      (await requestApproval({ command, explanation, riskLevel: verdict.risk, tool: pre.tool_name, service: { id: service.id, name: service.label }, forSession: true }));
    if (!approved) {
      refused();
      return deny("Refused by the user. Do not send the same thing again: ask them what they prefer.");
    }
    return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const } };
  };
}

/** What the model is told when the installation could not be reached; English, for the model. */
function explainFailure(service: ServiceConnection, error: HaError): string {
  switch (error.code) {
    case "auth":
      return `Home Assistant refused the access token of "${service.label}" (revoked, or not the right one). Tell the user to put a new long-lived access token in the service; never ask them for it in the conversation.`;
    case "config":
      return `The service "${service.label}" is not usable as configured (${error.detail}). Tell the user to fix its address on the service's page.`;
    case "unreachable":
      return `Home Assistant of "${service.label}" cannot be reached (${error.detail || "network"}). Tell the user; do not retry in a loop.`;
    case "timeout":
      return `Home Assistant of "${service.label}" did not answer in time (${error.detail}).`;
    case "closed":
      return `The connection to "${service.label}" closed before the answer (${error.detail || "closed"}). It may be restarting: wait before trying once more.`;
    default:
      return `Home Assistant of "${service.label}" refused: ${error.detail || error.code}`;
  }
}

export interface HaToolOptions {
  enabledServiceIds: string[];
  sessionPath: string;
  agentId: string;
  /** The right "read-only on the services": reads and listening alone. */
  readOnly?: boolean;
  /** Shown in the thread at once, like a command of the machine (agent-worker.ts). */
  onExecuted?: (record: CommandExecutedRecord & { computer: { id: string; name: string } }) => void;
}

interface Watch {
  id: string;
  service: ServiceConnection;
  connection: HaConnection;
  events: unknown[];
  /** Events dropped because nobody read them in time. */
  dropped: number;
  /** Why it ended, once it has. */
  ended: string | null;
  expiry: NodeJS.Timeout | null;
  /** Wakes the call that waits on it. */
  wake: (() => void) | null;
  busy: boolean;
}

interface Pooled {
  connection: HaConnection;
  url: string;
  token: string;
  idle: NodeJS.Timeout | null;
}

export function createHaTools(options: HaToolOptions) {
  const { enabledServiceIds, sessionPath, agentId } = options;
  const readOnly = options.readOnly === true;

  const target = (s: ServiceConnection) => ({ kind: "service" as const, id: s.id, name: s.label });
  const where = (s: ServiceConnection) => ({ id: `${HA_WHERE_PREFIX}${s.id}`, name: s.label });
  const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], ...(isError ? { isError: true } : {}) });

  /** The service, or the text that says why it cannot be called. */
  const serviceFor = (serviceId: string): { service: ServiceConnection; url: string; token: string } | { error: string } => {
    if (!enabledServiceIds.includes(serviceId)) return { error: `Service "${serviceId}" is not granted to you.` };
    const service = getService(serviceId);
    if (!isHa(service)) return { error: `Service "${serviceId}" is not a Home Assistant service: use call_external_service for it.` };
    if (service.paused) return { error: `Service "${service.label}" is paused by the user: it cannot be used until they resume it.` };
    if (!service.apiKey) return { error: `Service "${service.label}" has no access token: tell the user to set it on the service's page.` };
    try {
      return { service, url: haWebsocketUrl(service.apiBaseUrl), token: service.apiKey };
    } catch (error) {
      return { error: explainFailure(service, error instanceof HaError ? error : new HaError("config", String(error))) };
    }
  };

  /** An API that echoes the token it was called with would hand it to the agent. */
  const mask = (value: string, service: ServiceConnection): string =>
    service.apiKey && service.apiKey.length >= 12 && value.includes(service.apiKey) ? value.replaceAll(service.apiKey, "«masked»") : value;

  /* ---- The connection kept between two commands ---- */
  const pool = new Map<string, Pooled>();
  const release = (serviceId: string) => {
    const pooled = pool.get(serviceId);
    if (!pooled) return;
    if (pooled.idle) clearTimeout(pooled.idle);
    pooled.idle = setTimeout(() => {
      if (pool.get(serviceId) === pooled) pool.delete(serviceId);
      pooled.connection.close();
    }, HA_LIMITS.idleCloseMs);
    pooled.idle.unref();
  };
  const connect = async (service: ServiceConnection, url: string, token: string): Promise<HaConnection> => {
    const pooled = pool.get(service.id);
    if (pooled) {
      if (pooled.idle) clearTimeout(pooled.idle);
      pooled.idle = null;
      // The same installation, the same token, still open: one sign-in for a run of commands.
      if (pooled.connection.isOpen && pooled.url === url && pooled.token === token) return pooled.connection;
      pool.delete(service.id);
      pooled.connection.close();
    }
    const connection = await HaConnection.open(url, token);
    pool.set(service.id, { connection, url, token, idle: null });
    return connection;
  };

  /** A failure to reach the installation: a line, and the model's text. */
  const failed = (service: ServiceConnection, command: string, error: unknown) => {
    const e = error instanceof HaError ? error : new HaError("failed", error instanceof Error ? error.message : String(error));
    recordServiceCall(service.id, false);
    logEvent("homeassistant.failed", { target: target(service), data: { command: command.slice(0, 300), reason: e.code, ...(e.detail ? { detail: e.detail.slice(0, 200) } : {}) } });
    return text(explainFailure(service, e), true);
  };

  /** A read, in the thread: the line of a service call. */
  const trace = (service: ServiceConnection, path: string, ok: boolean, error?: string) => {
    recordServiceCall(service.id, ok);
    try {
      appendHistoryEvent(sessionPath, {
        type: "service_call",
        timestamp: new Date().toISOString(),
        service: { serviceId: service.id, serviceLabel: service.label, method: "WS", path, status: null, ok, ...(error ? { error } : {}) },
      });
    } catch {
      // Leaving a trace must never fail the call itself.
    }
  };

  /** A change, in the thread and in the journal: as a command of a machine. */
  const record = (service: ServiceConnection, command: string, explanation: string, risk: RiskLevel, output: string, ok: boolean, count: number, failedCount: number) => {
    const timestamp = new Date().toISOString();
    recordServiceCall(service.id, ok);
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp,
      command,
      explanation,
      risk_level: risk,
      status: "validated",
      output,
      exitCode: ok ? 0 : 1,
      computer: where(service),
    });
    options.onExecuted?.({ timestamp, command, explanation, riskLevel: risk, output, exitCode: ok ? 0 : 1, computer: where(service) });
    logEvent("homeassistant.command", { target: target(service), data: { command: command.slice(0, 600), risk, commands: count, ...(failedCount > 0 ? { failed: failedCount } : {}) } });
  };

  /** An answer too large for a turn is written in the agent's files rather than cut. */
  const deliver = (head: string, body: string, fileBase: string): string => {
    if (body.length <= OUTPUT_FOR_MODEL_CHARS) return `${head}\n${body}`;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const name = `${fileBase.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "home-assistant"}-${stamp}.json`;
    try {
      writeFileSync(join(ensureAgentDataDir(agentId), name), body, "utf-8");
      return (
        `${head}\nAn answer of ${body.length.toLocaleString("en-US")} characters, too large to be read here.\n\n` +
        `It is saved in your files: ${name}\nSearch it with Grep, then Read with offset and limit; or send the command again with \`extract\` ` +
        `to keep only what you need. Do not ask for it whole again: it would come back just as large.\n\nStart of the content, as a hint:\n${body.slice(0, 1_500)}\n[…]`
      );
    } catch (error) {
      return `${head}\n${body.slice(0, OUTPUT_FOR_MODEL_CHARS)}\n\n[CUT at ${OUTPUT_FOR_MODEL_CHARS} characters of ${body.length}: this is NOT the whole answer, and saving it failed (${error instanceof Error ? error.message : String(error)}).]`;
    }
  };

  const serviceIdArg = z.string().describe("The id of the Home Assistant service (listed under External services)");
  const commandShape = z.record(z.string(), z.unknown());

  const commandTool = tool(
    "ha_command",
    "Sends commands of Home Assistant's WebSocket API to one of your Home Assistant services — the API of Home Assistant's " +
      "own interface: the entity, device, area, floor and label registries (`config/entity_registry/list`, `…/update` to " +
      "rename an entity, change its entity_id or give it an area), the config entries and their flows, the dashboards " +
      "(`lovelace/config`, `lovelace/config/save`), ZHA and Z-Wave JS (`zha/devices`, `zwave_js/network_status`…), " +
      "`call_service`, `get_states`, `render_template`. Each command is an object: its `type`, then its fields at the same " +
      "level; never an `id`, Allkin numbers them. Several commands go in order in one call (stopping at the first refused, " +
      "unless continue_on_error) — the way to rename twenty entities in one go. A read runs at once. A change shows the user " +
      "ONE approval card for the whole call (the installation, the commands, your explanation): calling this tool is how you " +
      "ask, do not ask in prose first. The token is Allkin's: you never see it and never ask for it. To switch a device or " +
      "read one state, call_external_service on the REST API is lighter.",
    {
      service_id: serviceIdArg,
      commands: z.array(commandShape).min(1).max(HA_LIMITS.batchMax).describe(`1 to ${HA_LIMITS.batchMax} commands, each { "type": "…", …its fields }`),
      explanation: z.string().describe("Plain-language explanation of what these commands do, for the user"),
      continue_on_error: z.boolean().optional().describe("Keep going after a command Home Assistant refused (default: stop there)"),
      extract: z
        .string()
        .optional()
        .describe(
          "With ONE command: the fragment of its result to return instead of the whole — `a.b` a key, `a.0` a rank, `a[]` each " +
            "element, `a[field=value]` the elements filtered. Example on config/entity_registry/list: [platform=zha]. Filtered here: what is left out costs nothing."
        ),
      save_as: z.string().optional().describe("File name in your data folder to save the result under (JSON), instead of returning it"),
    },
    async (args) => {
      const found = serviceFor(args.service_id);
      if ("error" in found) return text(found.error, true);
      const { service, url, token } = found;
      const commands = haCallCommands(HA_COMMAND_TOOL_NAME, args as Record<string, unknown>);
      if (!commands) return text('Each command is an object with a string `type`: [{ "type": "config/area_registry/list" }].', true);
      if (commands.some((c) => "id" in c)) return text("Do not give an `id` in a command: Allkin numbers them. An entity or a device is named by its own field (entity_id, device_id…).", true);
      if (args.extract && commands.length !== 1) return text("`extract` applies to the result of one command: send that command alone.", true);

      // The hook judged already; judged again here, so the tool never depends on it alone.
      const verdict = classifyHaCommands(commands);
      if (verdict.kind === "denied") return text(`Refused by Allkin: ${haCommandLabel(verdict.denied ?? commands[0], 120)} is open to no agent — ${verdict.reason}`, true);
      const changes = verdict.kind === "change";
      if (changes && readOnly) return text(READ_ONLY_REFUSAL, true);

      const label = haCommandsLabel(commands);
      let connection: HaConnection;
      try {
        connection = await connect(service, url, token);
      } catch (error) {
        return failed(service, label, error);
      }

      const results: { type: string; ok: boolean; result?: unknown; error?: { code: string; message: string } }[] = [];
      try {
        for (const command of commands) {
          try {
            results.push({ type: command.type, ok: true, result: await connection.command(command) });
          } catch (error) {
            // Home Assistant answered, and said no: that command failed, the connection did not.
            if (error instanceof HaError && error.code === "failed") {
              results.push({ type: command.type, ok: false, error: { code: error.haCode ?? "failed", message: error.detail } });
              if (!args.continue_on_error) break;
              continue;
            }
            throw error;
          }
        }
      } catch (error) {
        // The connection itself failed: what ran before it stays done, and is said.
        const done = results.filter((r) => r.ok).length;
        if (changes && done > 0) record(service, label, args.explanation, verdict.risk, `${done} of ${commands.length} done, then the connection failed`, false, commands.length, commands.length - done);
        const failure = failed(service, label, error);
        return done > 0 ? text(`${done} of ${commands.length} commands were done before this:\n${failure.content[0].text}`, true) : failure;
      } finally {
        release(service.id);
      }

      const failedCount = results.filter((r) => !r.ok).length;
      const notRun = commands.length - results.length;
      const allOk = failedCount === 0 && notRun === 0;
      const summary =
        `${service.label} — ${results.length - failedCount} of ${commands.length} command${commands.length > 1 ? "s" : ""} done` +
        (failedCount > 0 ? `, ${failedCount} refused by Home Assistant` : "") +
        (notRun > 0 ? `, ${notRun} not sent (stopped at the first refusal)` : "") +
        ".";
      const errors = results.map((r, i) => (r.ok ? null : `#${i + 1} ${r.type}: ${r.error?.code} — ${r.error?.message}`)).filter(Boolean) as string[];

      if (changes) record(service, label, args.explanation, verdict.risk, [summary, ...errors].join("\n"), allOk, commands.length, failedCount + notRun);
      else trace(service, commands.length === 1 ? commands[0].type : `${commands.length} commands (${[...new Set(commands.map((c) => c.type))].slice(0, 3).join(", ")})`, allOk, errors[0]?.slice(0, 200));

      const payload: unknown = commands.length === 1 ? (results[0].ok ? results[0].result : { error: results[0].error }) : results;
      let body: string;
      if (args.extract && results[0].ok) {
        try {
          body = JSON.stringify(extraire(results[0].result, args.extract), null, 2);
        } catch (error) {
          if (error instanceof ExtractionError) {
            return text(`${summary}\nThe command was done, but the extraction "${args.extract}" failed: ${error.message}\nSend it again with a corrected expression, or without \`extract\` to explore the result.`, true);
          }
          throw error;
        }
      } else {
        body = JSON.stringify(payload, null, commands.length === 1 ? 2 : 0) ?? "null";
      }
      body = mask(body, service);

      if (args.save_as) {
        // A file name, not a path: the agent writes at home, and « ../ » has nothing to do there.
        const name = args.save_as.replace(/[/\\]/g, "_").replace(/^\.+/, "").slice(0, 120) || "home-assistant.json";
        try {
          writeFileSync(join(ensureAgentDataDir(agentId), name), body, "utf-8");
        } catch (error) {
          return text(`${summary}\nCould not save it: ${error instanceof Error ? error.message : String(error)}`, true);
        }
        return text(`${summary}\n${body.length.toLocaleString("en-US")} characters saved in your files: ${name}${errors.length ? `\n${errors.join("\n")}` : ""}`, !allOk);
      }
      return text(deliver(summary, body, `${service.id}-${commands[0].type}`), !allOk);
    }
  );

  /* ---- Listening ---- */
  const watches = new Map<string, Watch>();
  const endWatch = (watch: Watch, reason: string) => {
    if (watch.ended) return;
    watch.ended = reason;
    if (watch.expiry) clearTimeout(watch.expiry);
    watch.expiry = null;
    watch.connection.close();
    watch.wake?.();
  };
  /** Waits for the time given, the number of events asked for, or the end of the watch. */
  const waitOn = (watch: Watch, seconds: number, until: number): Promise<void> =>
    new Promise((resolve) => {
      const deadline = Date.now() + seconds * 1000;
      let settle: NodeJS.Timeout | null = null;
      const done = () => {
        clearTimeout(timer);
        if (settle) clearTimeout(settle);
        watch.wake = null;
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, seconds * 1000));
      watch.wake = () => {
        if (watch.ended) return done();
        if (until > 0 && watch.events.length >= until && !settle) {
          // A new device comes as a burst — the device, then its entities: leave it the time to land.
          settle = setTimeout(done, Math.max(0, Math.min(SETTLE_MS, deadline - Date.now())));
        }
      };
      watch.wake();
    });

  const listenTool = tool(
    "ha_listen",
    "Hears what happens on one of your Home Assistant services for a while: sends one or several SUBSCRIPTION commands of " +
      "the WebSocket API on a connection of their own, waits, and returns the events that arrived. To see new devices " +
      'arrive: [{ "type": "subscribe_events", "event_type": "device_registry_updated" }, { "type": "subscribe_events", ' +
      '"event_type": "entity_registry_updated" }] — always name the event_type, never subscribe to everything. A command ' +
      "that opens a network while it reports is a subscription too (`zwave_js/add_node`, `zha/devices/permit`): it shows the " +
      `user an approval card first. One call waits ${HA_LIMITS.waitMaxSeconds} seconds at most; to hear longer, or to answer ` +
      "what an inclusion asks while it runs (ha_command, then listen again), give keep_seconds: the watch stays open and you " +
      "call again with its watch_id — events are kept meanwhile. Closing a watch ends its subscriptions (an inclusion goes on " +
      "until its own timeout: stop it with its own command).",
    {
      service_id: serviceIdArg,
      subscribe: z
        .array(commandShape)
        .min(1)
        .max(HA_LIMITS.subscriptionsPerWatch)
        .optional()
        .describe(`To start a watch: 1 to ${HA_LIMITS.subscriptionsPerWatch} subscription commands, each { "type": "…", …its fields }`),
      watch_id: z.string().optional().describe("To go on with a watch kept open by an earlier call, instead of subscribe"),
      wait_seconds: z.number().int().min(0).max(HA_LIMITS.waitMaxSeconds).optional().describe(`How long this call waits for events (default 30, at most ${HA_LIMITS.waitMaxSeconds}; 0 returns what already arrived)`),
      until_events: z.number().int().min(1).max(HA_LIMITS.eventsKept).optional().describe("Return as soon as that many events arrived, without waiting the whole time"),
      keep_seconds: z.number().int().min(0).max(HA_LIMITS.watchMaxSeconds).optional().describe(`Keep the watch open that long after this call, to call again with watch_id (default 0: closed when the call returns; at most ${HA_LIMITS.watchMaxSeconds})`),
      close: z.boolean().optional().describe("With watch_id: close the watch now, returning what arrived"),
      explanation: z.string().optional().describe("Why you listen, for the user"),
    },
    async (args) => {
      const found = serviceFor(args.service_id);
      if ("error" in found) return text(found.error, true);
      const { service, url, token } = found;
      if ((args.subscribe === undefined) === (args.watch_id === undefined)) return text("Give either subscribe (to start a watch) or watch_id (to go on with one), not both, not none.", true);

      let watch: Watch;
      const started: string[] = [];
      if (args.watch_id !== undefined) {
        const known = watches.get(args.watch_id);
        if (!known || known.service.id !== service.id) return text(`No watch "${args.watch_id}" on "${service.label}": it was closed, or it expired. Start a new one with subscribe.`, true);
        if (known.busy) return text(`The watch "${args.watch_id}" is already being read by another call: wait for it.`, true);
        watch = known;
      } else {
        const commands = haCallCommands(HA_LISTEN_TOOL_NAME, args as Record<string, unknown>);
        if (!commands || commands.length === 0) return text('Each subscription is an object with a string `type`: [{ "type": "subscribe_events", "event_type": "device_registry_updated" }].', true);
        if (commands.some((c) => "id" in c)) return text("Do not give an `id` in a command: Allkin numbers them.", true);
        const verdict = classifyHaCommands(commands);
        if (verdict.kind === "denied") return text(`Refused by Allkin: ${haCommandLabel(verdict.denied ?? commands[0], 120)} is open to no agent — ${verdict.reason}`, true);
        const changes = verdict.kind === "change";
        if (changes && readOnly) return text(READ_ONLY_REFUSAL, true);
        if ([...watches.values()].filter((w) => !w.ended).length >= HA_LIMITS.watchesPerSession) {
          return text(`${HA_LIMITS.watchesPerSession} watches are already open (${[...watches.keys()].join(", ")}): close one first (watch_id + close).`, true);
        }

        const label = `listen: ${haCommandsLabel(commands)}`;
        let connection: HaConnection;
        try {
          connection = await HaConnection.open(url, token);
        } catch (error) {
          return failed(service, label, error);
        }
        const id = `w${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;
        watch = { id, service, connection, events: [], dropped: 0, ended: null, expiry: null, wake: null, busy: false };
        const created = watch;
        connection.onClose((error) => endWatch(created, error.detail === "closed" ? "closed" : `the connection ended (${error.detail || error.code})`));
        const onEvent = (event: unknown) => {
          created.events.push(event);
          if (created.events.length > HA_LIMITS.eventsKept) {
            created.events.shift();
            created.dropped += 1;
          }
          created.wake?.();
        };
        try {
          for (const command of commands) {
            const result = await connection.subscribe(command, onEvent);
            started.push(`${command.type}: subscribed${result === null || result === undefined ? "" : ` — ${mask(JSON.stringify(result), service).slice(0, 400)}`}`);
          }
        } catch (error) {
          endWatch(created, "refused");
          if (error instanceof HaError && error.code === "failed") {
            if (changes) record(service, label, args.explanation ?? "", verdict.risk, `${error.haCode ?? "failed"} — ${error.detail}`, false, commands.length, 1);
            else trace(service, label, false, error.detail.slice(0, 200));
            return text(`Home Assistant of "${service.label}" refused the subscription: ${error.haCode ?? "failed"} — ${error.detail}`, true);
          }
          return failed(service, label, error);
        }
        watches.set(id, watch);
        if (changes) record(service, label, args.explanation ?? "", verdict.risk, started.join("\n"), true, commands.length, 0);
        else trace(service, label.slice(0, 200), true);
      }

      watch.busy = true;
      if (watch.expiry) clearTimeout(watch.expiry);
      watch.expiry = null;
      try {
        if (!args.close && !watch.ended) await waitOn(watch, args.wait_seconds ?? 30, args.until_events ?? 0);
      } finally {
        watch.busy = false;
      }

      const events = watch.events.splice(0);
      const dropped = watch.dropped;
      watch.dropped = 0;
      const keep = args.close ? 0 : (args.keep_seconds ?? 0);
      let status: string;
      if (watch.ended) {
        watches.delete(watch.id);
        status = `Watch ${watch.id}: ended — ${watch.ended}.`;
      } else if (keep > 0) {
        const kept = watch;
        kept.expiry = setTimeout(() => {
          endWatch(kept, "expired");
          // Kept a while so a late call is told it expired, then forgotten.
          setTimeout(() => watches.delete(kept.id), 60_000).unref();
        }, keep * 1000);
        kept.expiry.unref();
        status = `Watch ${watch.id}: still open for ${keep} s — call ha_listen again with watch_id "${watch.id}" to read what arrives meanwhile.`;
      } else {
        endWatch(watch, "closed");
        watches.delete(watch.id);
        status = `Watch ${watch.id}: closed.`;
      }

      const head = [
        `${service.label} — ${events.length} event${events.length === 1 ? "" : "s"}${dropped > 0 ? ` (${dropped} older ones dropped: read more often, or subscribe to less)` : ""}.`,
        ...started,
        status,
      ].join("\n");
      if (events.length === 0) return text(head);
      const lines = events.map((event) => {
        const line = mask(JSON.stringify(event) ?? "null", service);
        return line.length > EVENT_CHARS ? `${line.slice(0, EVENT_CHARS)}… (cut)` : line;
      });
      return text(deliver(head, lines.join("\n"), `${service.id}-events-${watch.id}`));
    }
  );

  return { commandTool, listenTool };
}

export function createHaMcpServer(options: HaToolOptions) {
  const { commandTool, listenTool } = createHaTools(options);
  return createSdkMcpServer({ name: HA_SERVER_NAME, version: "1.0.0", tools: [commandTool, listenTool] });
}
