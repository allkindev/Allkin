/**
 * The tools an agent has on the machines of its SSH services (2026-10-29):
 * a command, a file read, a file written. Mounted when at least one of the
 * services granted to the agent is an SSH one (services/ssh), nothing else
 * mounts them. The protocol is ssh-transport.ts; this file turns the model's
 * call into a call on the machine, the answer into a text the model can use,
 * and leaves what happened in the thread and in the journal.
 *
 * THE CREDENTIALS NEVER REACH THE AGENT
 * -------------------------------------
 * The agent names a service; the account, the password and the key are read
 * from the connection here, in the worker, and handed to the protocol. That
 * is the point of the service: before it, an agent given a password in the
 * conversation typed `sshpass -p …` in plain sight — in the thread, at the
 * model's provider, in the journal.
 *
 * APPROVAL: AS A COMMAND OF THE MACHINE
 * -------------------------------------
 * The owner's choice: every call shows a card (createValidateSshHook) —
 * the machine, the command, the explanation, the risk —, which may approve
 * it once, for the rest of the session (that service only), or always,
 * through a pattern written on the agent as `ssh:<service> <pattern>`. The
 * service's own switch "Act without approval" lifts the card for every agent
 * and every session, unattended ones included: that, and nothing else, lets
 * an action or a delegation act on the machine with nobody there. The
 * commands refused to every agent (Settings › Agents) are refused here too,
 * before anything.
 */
import { tool, createSdkMcpServer, type HookCallback, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { appendHistoryEvent, type RiskLevel } from "./history.js";
import { createCommandMatcher } from "./command-whitelist.js";
import { preferences } from "./preferences.js";
import { logEvent } from "./journal.js";
import { ensureAgentDataDir, resolveDataPath } from "./agent-data.js";
import { getService, PROVIDER_PRESETS, type ServiceConnection } from "./services-store.js";
import { SSH_LIMITS, SshError, sshReadFile, sshRun, sshWriteFile } from "./ssh-transport.js";
import type { CommandExecutedRecord } from "./run-command-tool.js";
import type { SshTransport } from "./services/types.js";
import { SKILL_PATTERN_PREFIX } from "./skill-script-tool.js";

export const SSH_SERVER_NAME = "allkin-ssh";
export const SSH_RUN_TOOL_NAME = `mcp__${SSH_SERVER_NAME}__ssh_run`;
export const SSH_READ_FILE_TOOL_NAME = `mcp__${SSH_SERVER_NAME}__ssh_read_file`;
export const SSH_WRITE_FILE_TOOL_NAME = `mcp__${SSH_SERVER_NAME}__ssh_write_file`;
export const SSH_TOOL_NAMES = [SSH_RUN_TOOL_NAME, SSH_READ_FILE_TOOL_NAME, SSH_WRITE_FILE_TOOL_NAME] as const;

/** The tools mounted for an agent: the file read alone when it is read-only on the services. */
export function sshToolNames(readOnly: boolean): string[] {
  return readOnly ? [SSH_READ_FILE_TOOL_NAME] : [...SSH_TOOL_NAMES];
}

/** The prefix of a pattern of the agent's list that approves on one SSH
 *  service: `ssh:<service id> <pattern>`. The machine's own hook skips them. */
export const SSH_PATTERN_PREFIX = "ssh:";

/** What the model reads of an output; the thread keeps all of it. */
const OUTPUT_FOR_MODEL_CHARS = 8_000;

/** The SSH services among those granted to an agent, paused ones included
 *  (the tool says they are paused). */
export function sshServiceIds(enabledServiceIds: string[]): string[] {
  return enabledServiceIds.filter((id) => {
    const service = getService(id);
    return Boolean(service && PROVIDER_PRESETS[service.provider]?.ssh);
  });
}

/** The patterns of an agent's list that approve on that service, without their prefix. */
export function sshPatternsFor(patterns: string[], serviceId: string): string[] {
  const prefix = `${SSH_PATTERN_PREFIX}${serviceId} `;
  return patterns.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
}

/** The machine's list, without the SSH ones: a pattern approved for a remote
 *  machine never approves a command of Allkin's own. */
export function machinePatterns(patterns: string[]): string[] {
  return patterns.filter((p) => !p.startsWith(SSH_PATTERN_PREFIX) && !p.startsWith(SKILL_PATTERN_PREFIX));
}

/** How the card, the thread and a pattern name a call: the command itself,
 *  or `read <path>` / `write <path> (N B)`. Never a sentence. */
export function sshCallLabel(toolName: string, input: Record<string, unknown>): string {
  const path = typeof input.path === "string" ? input.path : "";
  if (toolName === SSH_RUN_TOOL_NAME) return typeof input.command === "string" ? input.command : "";
  if (toolName === SSH_READ_FILE_TOOL_NAME) return `read ${path}`;
  const bytes = typeof input.content === "string" ? Buffer.byteLength(input.content) : null;
  const from = typeof input.from_file === "string" ? input.from_file : "";
  return `write ${path}${bytes !== null ? ` (${bytes} B)` : from ? ` (from ${from})` : ""}`;
}

/** "Approve for this session" on an SSH card: per service, apart from the
 *  machine's switch and the computers'. */
export interface SshValidationState {
  approvedServices: Set<string>;
}

export interface SshProposal {
  command: string;
  explanation: string;
  riskLevel: RiskLevel;
  tool: string;
  ssh: { id: string; name: string };
  forSession: true;
}

export type SshApprovalRequester = (proposal: SshProposal) => Promise<boolean>;

function deny(reason: string) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } };
}

function sshOf(service: ServiceConnection | undefined): SshTransport | undefined {
  return service ? PROVIDER_PRESETS[service.provider]?.ssh : undefined;
}

/**
 * Before a command, a read or a write: the service is one of the agent's SSH
 * services, the command is not one forbidden to every agent, then — unless
 * the service acts without approval, a pattern of the agent covers it, or
 * this session was approved for that service — the user's card.
 */
export function createValidateSshHook(
  enabledServiceIds: () => string[],
  sessionPath: string,
  state: SshValidationState,
  requestApproval: SshApprovalRequester,
  /** The agent's list (empty in a supervised session). */
  autoApproveCommands: () => string[] = () => []
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const pre = input as PreToolUseHookInput;
    if (!(SSH_TOOL_NAMES as readonly string[]).includes(pre.tool_name)) return {};
    const args = (pre.tool_input ?? {}) as Record<string, unknown>;
    const serviceId = typeof args.service_id === "string" ? args.service_id : "";
    const service = enabledServiceIds().includes(serviceId) ? getService(serviceId) : undefined;
    // Unknown, not granted or not SSH: the tool says so in its own words.
    if (!service || !sshOf(service)) return {};

    const command = sshCallLabel(pre.tool_name, args);
    const explanation = typeof args.explanation === "string" ? args.explanation : "";
    const riskLevel: RiskLevel =
      pre.tool_name === SSH_RUN_TOOL_NAME
        ? args.risk_level === "élevé" || args.risk_level === "moyen" || args.risk_level === "faible"
          ? args.risk_level
          : "moyen"
        : pre.tool_name === SSH_WRITE_FILE_TOOL_NAME
          ? "moyen"
          : "faible";
    const where = { id: `${SSH_PATTERN_PREFIX}${service.id}`, name: service.label };
    const refused = () =>
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level: riskLevel,
        status: "refused",
        computer: where,
      });

    if (!command.trim()) return deny("Give the command (or the path) to run on that machine.");
    // Refused to every agent (Settings › Agents), read at each call, before anything else.
    if (pre.tool_name === SSH_RUN_TOOL_NAME && createCommandMatcher(preferences().commandDenyPatterns)(command)) {
      refused();
      return deny(
        "Refused by Allkin: this command matches a pattern the user forbids to every agent (Settings, Security, " +
          "Forbidden commands). Do not try another way to the same result: tell the user what you wanted to do and why."
      );
    }

    const approved =
      service.autoApprove === true ||
      state.approvedServices.has(service.id) ||
      createCommandMatcher(sshPatternsFor(autoApproveCommands(), service.id), "contained")(command) ||
      (await requestApproval({ command, explanation, riskLevel, tool: pre.tool_name, ssh: where, forSession: true }));
    if (!approved) {
      refused();
      return deny("Refused by the user. Do not run the same thing again: ask them what they prefer.");
    }
    return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const } };
  };
}

function cutForModel(text: string): string {
  if (text.length <= OUTPUT_FOR_MODEL_CHARS) return text;
  return text.slice(0, OUTPUT_FOR_MODEL_CHARS) + `\n… (${text.length - OUTPUT_FOR_MODEL_CHARS} more characters, kept in the conversation)`;
}

/** What the model is told when the machine could not be reached; English, for the model. */
function explainFailure(service: ServiceConnection, error: SshError): string {
  switch (error.code) {
    case "hostkey-unknown":
      return `The SSH service "${service.label}" was never tested: its host key is not trusted yet. Ask the user to open the service (Services page) and press Test; do not retry before.`;
    case "hostkey-changed":
      return (
        `Refused: the machine of "${service.label}" showed another host key (${error.seen ?? "?"}) than the one the user trusted. ` +
        "It may have been reinstalled, or another machine answers at its address. Tell the user: only they can trust the new key, on the service's page. Never retry."
      );
    case "auth":
      return `The machine of "${service.label}" refused the account (wrong password, or the key is not in its authorized_keys). Tell the user; never ask them for the password in the conversation.`;
    case "config":
      return `The SSH service "${service.label}" is not usable as configured (${error.detail}). Tell the user to fix it on the service's page.`;
    case "unreachable":
      return `The machine of "${service.label}" cannot be reached (${error.detail || "network"}). Tell the user; do not retry in a loop.`;
    case "timeout":
      return `The command on "${service.label}" ran out of time.`;
    default:
      return `SSH call on "${service.label}" failed: ${error.detail || error.code}`;
  }
}

export interface SshToolOptions {
  enabledServiceIds: string[];
  sessionPath: string;
  agentId: string;
  /** The right "read-only on the services": the file read alone, no command, no write. */
  readOnly?: boolean;
  /** Shown in the thread at once, like a command of the machine (agent-worker.ts). */
  onExecuted?: (record: CommandExecutedRecord & { computer: { id: string; name: string } }) => void;
}

export function createSshMcpServer(options: SshToolOptions) {
  const { enabledServiceIds, sessionPath, agentId } = options;

  const target = (s: ServiceConnection) => ({ kind: "service" as const, id: s.id, name: s.label });
  const where = (s: ServiceConnection) => ({ id: `${SSH_PATTERN_PREFIX}${s.id}`, name: s.label });

  /** The service, or the text that says why it cannot be called. */
  const serviceFor = (serviceId: string): { service: ServiceConnection; transport: SshTransport } | { error: string } => {
    if (!enabledServiceIds.includes(serviceId)) return { error: `Service "${serviceId}" is not granted to you.` };
    const service = getService(serviceId);
    const transport = sshOf(service);
    if (!service || !transport) return { error: `Service "${serviceId}" is not an SSH service: use call_external_service for it.` };
    if (service.paused) return { error: `Service "${service.label}" is paused by the user: it cannot be used until they resume it.` };
    return { service, transport };
  };

  const record = (service: ServiceConnection, command: string, explanation: string, risk: RiskLevel, output: string, exitCode: number | null) => {
    const timestamp = new Date().toISOString();
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp,
      command,
      explanation,
      risk_level: risk,
      status: "validated",
      output,
      exitCode,
      computer: where(service),
    });
    options.onExecuted?.({ timestamp, command, explanation, riskLevel: risk, output, exitCode, computer: where(service) });
  };

  /** A failure to reach the machine: a line, and the model's text. */
  const failed = (service: ServiceConnection, command: string, error: unknown) => {
    const e = error instanceof SshError ? error : new SshError("failed", error instanceof Error ? error.message : String(error));
    if (e.code === "hostkey-changed") {
      logEvent("ssh.remote.hostkey.changed", { target: target(service), data: { command, seen: e.seen?.slice(0, 16) ?? null, trusted: service.hostKey?.slice(0, 16) ?? null } });
    } else {
      logEvent("ssh.remote.failed", { target: target(service), data: { command, reason: e.code, ...(e.detail ? { detail: e.detail } : {}) } });
    }
    return { content: [{ type: "text" as const, text: explainFailure(service, e) }], isError: true };
  };

  const serviceIdArg = z.string().describe("The id of the SSH service (listed under External services)");

  const runTool = tool(
    "ssh_run",
    "Runs a shell command on the machine of one of your SSH services, in the login shell of its account, nothing " +
      "interactive (no editor, no pager, no prompt: `sudo -n`, `systemctl --no-pager`, `DEBIAN_FRONTEND=noninteractive`). " +
      "Calling this tool is how you ask: the user sees an approval card (the machine, the command, your explanation, the " +
      "risk) and it runs only if they accept — do not ask in prose first. The credentials are Allkin's: you never see them, " +
      "never ask for them, never use `ssh` or `sshpass` through run_command. Always give a clear explanation in plain " +
      "language and an honest risk level.",
    {
      service_id: serviceIdArg,
      command: z.string().describe("The exact command, for the shell of that machine"),
      explanation: z.string().describe("Plain-language explanation of what the command does, for the user"),
      risk_level: z.enum(["faible", "moyen", "élevé"]).describe("faible (low), moyen (medium) or élevé (high)"),
      timeout_seconds: z.number().int().min(1).max(SSH_LIMITS.runTimeoutMaxMs / 1000).optional().describe(`How long to wait, ${SSH_LIMITS.runTimeoutMs / 1000} by default, ${SSH_LIMITS.runTimeoutMaxMs / 1000} at most`),
    },
    async (args) => {
      const found = serviceFor(args.service_id);
      if ("error" in found) return { content: [{ type: "text" as const, text: found.error }], isError: true };
      const { service, transport } = found;
      let result;
      try {
        result = await sshRun(service, transport, args.command, (args.timeout_seconds ?? SSH_LIMITS.runTimeoutMs / 1000) * 1000);
      } catch (error) {
        return failed(service, args.command, error);
      }
      const output = `${result.stdout}${result.stderr ? (result.stdout ? "\n" : "") + result.stderr : ""}`;
      record(service, args.command, args.explanation, args.risk_level, output, result.exitCode);
      logEvent("ssh.remote.command", {
        target: target(service),
        data: {
          command: args.command,
          exitCode: result.exitCode,
          risk: args.risk_level,
          ...(result.timedOut ? { timedOut: true } : {}),
          ...(result.truncated ? { truncated: true } : {}),
        },
      });
      const text =
        `Machine: ${service.label}\nExit code: ${result.exitCode ?? "none"}${result.timedOut ? " (stopped: out of time)" : ""}${result.signal ? ` (signal ${result.signal})` : ""}${result.truncated ? " (output cut)" : ""}\n` +
        `--- stdout ---\n${cutForModel(result.stdout)}\n--- stderr ---\n${cutForModel(result.stderr)}`;
      return { content: [{ type: "text" as const, text }], ...(result.timedOut ? { isError: true } : {}) };
    }
  );

  const readTool = tool(
    "ssh_read_file",
    "Reads a file on the machine of one of your SSH services (absolute path, or relative to the account's home). " +
      `A text comes back in the answer (${OUTPUT_FOR_MODEL_CHARS} characters at most, the rest kept in the conversation); ` +
      "with save_as, the file is copied whole into your data folder instead — the way for a binary, a large log or an " +
      "archive. The user approves it on a card.",
    {
      service_id: serviceIdArg,
      path: z.string().describe("Path of the file on that machine"),
      explanation: z.string().optional().describe("Why you read it, for the user"),
      save_as: z.string().optional().describe("File name in your data folder to save it under, instead of returning it"),
    },
    async (args) => {
      const found = serviceFor(args.service_id);
      if ("error" in found) return { content: [{ type: "text" as const, text: found.error }], isError: true };
      const { service, transport } = found;
      const label = sshCallLabel(SSH_READ_FILE_TOOL_NAME, args);
      let read;
      try {
        read = await sshReadFile(service, transport, args.path);
      } catch (error) {
        return failed(service, label, error);
      }
      logEvent("ssh.remote.file.read", { target: target(service), data: { path: args.path, bytes: read.data.length, ...(read.truncated ? { truncated: true } : {}) } });
      if (args.save_as) {
        // A file name, not a path: the agent writes at home, and « ../ » has nothing to do there.
        const name = basename(args.save_as.replace(/\\/g, "/")).replace(/^\.+/, "").slice(0, 120) || basename(args.path) || "file";
        try {
          ensureAgentDataDir(agentId);
          writeFileSync(resolveDataPath(agentId, name), read.data);
        } catch (error) {
          return { content: [{ type: "text" as const, text: `Could not save it: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
        }
        record(service, label, args.explanation ?? "", "faible", `${read.data.length} B → ${name}`, 0);
        return {
          content: [
            {
              type: "text" as const,
              text: `${read.data.length} bytes of ${args.path} saved in your files as ${name}${read.truncated ? ` (cut at ${SSH_LIMITS.fileMaxBytes} bytes, the file is ${read.size})` : ""}.`,
            },
          ],
        };
      }
      const text = read.data.toString("utf8");
      record(service, label, args.explanation ?? "", "faible", text, 0);
      return {
        content: [
          {
            type: "text" as const,
            text: `${args.path} on ${service.label}${read.size !== null ? ` (${read.size} bytes)` : ""}${read.truncated ? " (cut)" : ""}:\n${cutForModel(text)}`,
          },
        ],
      };
    }
  );

  const writeTool = tool(
    "ssh_write_file",
    "Writes a whole file on the machine of one of your SSH services, replacing it if it exists: either `content` (a " +
      "text) or `from_file` (a file of your data folder, copied as it is — the way for a binary or a large file). The user " +
      "approves it on a card. To change a few lines, read the file, then write it whole.",
    {
      service_id: serviceIdArg,
      path: z.string().describe("Path of the file on that machine"),
      content: z.string().optional().describe("The text to write"),
      from_file: z.string().optional().describe("A file of your data folder to copy there, instead of content"),
      explanation: z.string().optional().describe("Why you write it, for the user"),
    },
    async (args) => {
      const found = serviceFor(args.service_id);
      if ("error" in found) return { content: [{ type: "text" as const, text: found.error }], isError: true };
      const { service, transport } = found;
      if ((args.content === undefined) === (args.from_file === undefined)) {
        return { content: [{ type: "text" as const, text: "Give either content or from_file, not both, not none." }], isError: true };
      }
      let data: Buffer;
      try {
        if (args.from_file !== undefined) {
          const source = resolveDataPath(agentId, args.from_file);
          if (statSync(source).size > SSH_LIMITS.fileMaxBytes) throw new Error(`larger than ${SSH_LIMITS.fileMaxBytes} bytes`);
          data = readFileSync(source);
        } else {
          data = Buffer.from(args.content ?? "", "utf8");
        }
      } catch (error) {
        return { content: [{ type: "text" as const, text: `Cannot read ${args.from_file}: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
      }
      const label = sshCallLabel(SSH_WRITE_FILE_TOOL_NAME, args);
      try {
        await sshWriteFile(service, transport, args.path, data);
      } catch (error) {
        return failed(service, label, error);
      }
      logEvent("ssh.remote.file.written", { target: target(service), data: { path: args.path, bytes: data.length } });
      record(service, label, args.explanation ?? "", "moyen", `${data.length} B`, 0);
      return { content: [{ type: "text" as const, text: `${data.length} bytes written to ${args.path} on ${service.label}.` }] };
    }
  );

  return createSdkMcpServer({ name: SSH_SERVER_NAME, version: "1.0.0", tools: options.readOnly ? [readTool] : [runTool, readTool, writeTool] });
}
