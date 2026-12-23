import { createServer, connect, type Socket } from "node:net";
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { SOCKET_PATH } from "../config.js";
import { createAgent, createSession, getAgent, listAgents, removeAgent, type CreateAgentInput } from "../agents-store.js";
import type { FormValues } from "../form-tool.js";
import { t } from "../i18n.js";
import { addNotification } from "../notifications-store.js";
import { withActor } from "../journal.js";
import { callServiceForScript } from "../service-call-tool.js";
import { runScheduledAction, runScheduledMission } from "./actions.js";
import type { AgentEvent, AgentSupervisor } from "./supervisor.js";

type ClientMessage =
  | { type: "list_agents" }
  | { type: "create_agent"; name: string; description?: string }
  | { type: "remove_agent"; agentId: string }
  | { type: "attach"; agentId: string; sessionId?: string }
  // `action`: sent by `allkin run` (cron, at an action's time) — run as an action (server/actions.ts).
  | { type: "message"; agentId: string; sessionId: string; text: string; unattended?: boolean; action?: boolean; untilDone?: boolean; context?: string }
  // `allkin mission`: a mission sent at an action's time (server/actions.ts).
  | { type: "mission_action"; missionId: string; autoApprove?: boolean; untilDone?: boolean }
  | { type: "approval_response"; agentId: string; sessionId: string; requestId: string; approved: boolean }
  // values null = formulaire annulé (refus explicite, ou exécution non interactive).
  | { type: "form_response"; agentId: string; sessionId: string; requestId: string; values: FormValues | null }
  | { type: "set_auto_approve"; agentId: string; sessionId: string; value: boolean }
  | { type: "set_reasoning"; agentId: string; sessionId: string; effort?: string; thinking?: string; model?: string }
  // `allkin notify`: a notification written by a script.
  | { type: "notify"; title: string; body?: string }
  // `allkin service call`: a connected service, its key placed by the server.
  | { type: "service_call"; service: string; method: string; path: string; query?: Record<string, string>; body?: string };

function writeLine(socket: Socket, payload: unknown): void {
  socket.write(JSON.stringify(payload) + "\n");
}

function handleConnection(socket: Socket, supervisor: AgentSupervisor): void {
  let attachedAgentId: string | undefined;
  let attachedSessionId: string | undefined;
  let buffer = "";

  const onEvent = (e: AgentEvent) => {
    if (e.agentId !== attachedAgentId || e.sessionId !== attachedSessionId) return;
    writeLine(socket, { ...e.message, agentId: e.agentId, sessionId: e.sessionId });
  };
  supervisor.on("event", onEvent);

  socket.on("close", () => {
    supervisor.off("event", onEvent);
  });

  // Un client qui meurt brutalement (terminal fermé, Ctrl-C pendant qu'il
  // attend une validation ou un formulaire) fait remonter un ECONNRESET sur sa
  // socket. Sans écouteur, node en fait une exception non rattrapée : le
  // service entier tombait, tous agents confondus, à cause d'un seul client.
  socket.on("error", () => {
    // Rien à faire : la socket est perdue, "close" suivra et fera le ménage.
  });

  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf-8");
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      if (!line.trim()) continue;

      let message: ClientMessage;
      try {
        message = JSON.parse(line);
      } catch {
        writeLine(socket, { type: "error", message: t("server.socket.invalidJson") });
        continue;
      }

      try {
        switch (message.type) {
          case "list_agents":
            writeLine(socket, { type: "agents", agents: listAgents() });
            break;
          case "create_agent": {
            const input: CreateAgentInput = { name: message.name, description: message.description };
            const agent = withActor({ kind: "cli" }, () => createAgent(input));
            supervisor.spawnAgent(agent.id);
            writeLine(socket, { type: "agent_created", agent });
            break;
          }
          case "remove_agent": {
            // Checked before the worker stops: removeAgent would refuse an
            // integration's agent anyway, but it would be stopped for nothing.
            const target = getAgent(message.agentId);
            if (target?.plugin) {
              writeLine(socket, { type: "error", message: t("server.socket.pluginAgent", { name: target.name, plugin: target.plugin }) });
              break;
            }
            supervisor.stopAgent(message.agentId);
            withActor({ kind: "cli" }, () => removeAgent(message.agentId));
            writeLine(socket, { type: "ok" });
            break;
          }
          case "attach": {
            const meta = getAgent(message.agentId);
            if (!meta) {
              writeLine(socket, {
                type: "error",
                message: t("server.socket.unknownAgent", { agent: message.agentId }),
              });
              break;
            }
            attachedAgentId = message.agentId;
            attachedSessionId = message.sessionId ?? createSession(message.agentId);
            writeLine(socket, { type: "attached", agentId: attachedAgentId, sessionId: attachedSessionId, name: meta.name });
            break;
          }
          case "message":
            /* An action's time: the one runner of the actions runs it in the
               session this command is attached to, and answers what nobody is
               there to answer; the command prints the agent's text and ends
               with the turn. What could not even start is said to it. */
            if (message.action === true) {
              void runScheduledAction(supervisor, message.agentId, message.sessionId, message.text, message.unattended !== true, message.untilDone === true).then((outcome) => {
                // A run until it is done has many turns: its end is said.
                if (message.untilDone === true) writeLine(socket, { type: "action_done", ok: outcome.ok, ...(outcome.error ? { error: outcome.error } : {}) });
                else if (!outcome.ok) writeLine(socket, { type: "error", message: outcome.error ?? t("server.socket.actionFailed") });
              });
              break;
            }
            supervisor.sendUserMessage(
              message.agentId,
              message.sessionId,
              message.text,
              [],
              undefined,
              message.unattended === true,
              false,
              // What a bridge tells the model of its chat: the thread keeps the words alone.
              typeof message.context === "string" && message.context.trim() ? `${message.context.slice(0, 2000)}\n\n${message.text}` : undefined
            );
            break;
          case "mission_action":
            void runScheduledMission(supervisor, String(message.missionId ?? ""), message.autoApprove === true, message.untilDone === true).then((outcome) => {
              writeLine(socket, { type: "mission_done", ok: outcome.ok, ...(outcome.error ? { error: outcome.error } : {}) });
            });
            break;
          // A decision taken from the terminal (or by `allkin run`, which
          // refuses what nobody is there to approve): signed so in the journal.
          case "approval_response":
            withActor({ kind: "cli" }, () =>
              supervisor.respondApproval(message.agentId, message.sessionId, message.requestId, message.approved),
            );
            break;
          case "form_response":
            supervisor.respondForm(message.agentId, message.sessionId, message.requestId, message.values ?? null);
            break;
          case "set_auto_approve":
            withActor({ kind: "cli" }, () => supervisor.setAutoApprove(message.agentId, message.sessionId, message.value));
            break;
          case "notify": {
            const title = String(message.title ?? "").trim().slice(0, 200);
            if (!title) throw new Error(t("cli.notify.usage"));
            addNotification({
              kind: "script",
              level: "info",
              title,
              ...(message.body ? { body: String(message.body).slice(0, 1000) } : {}),
            });
            writeLine(socket, { type: "ok" });
            break;
          }
          case "service_call": {
            const method = String(message.method ?? "").toUpperCase();
            if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method) || typeof message.path !== "string" || !message.path.startsWith("/")) {
              throw new Error(t("cli.service.usage"));
            }
            const query: Record<string, string> = {};
            for (const [key, value] of Object.entries(message.query ?? {})) query[String(key)] = String(value);
            callServiceForScript(String(message.service ?? ""), method, message.path, query, typeof message.body === "string" ? message.body : undefined)
              .then((result) => writeLine(socket, { type: "service_result", ...result }))
              .catch((error) => writeLine(socket, { type: "error", message: error instanceof Error ? error.message : String(error) }));
            break;
          }
          case "set_reasoning":
            supervisor.setReasoning(message.agentId, message.sessionId, message.effort, message.thinking, message.model);
            break;
        }
      } catch (error) {
        writeLine(socket, { type: "error", message: error instanceof Error ? error.message : String(error) });
      }
    }
  });
}

function isSocketLive(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect(path);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

export async function startUnixSocketServer(supervisor: AgentSupervisor): Promise<void> {
  if (existsSync(SOCKET_PATH)) {
    if (await isSocketLive(SOCKET_PATH)) {
      throw new Error(t("server.socket.alreadyActive", { path: SOCKET_PATH }));
    }
    unlinkSync(SOCKET_PATH);
  }

  const server = createServer((socket) => handleConnection(socket, supervisor));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(SOCKET_PATH, () => {
      chmodSync(SOCKET_PATH, 0o600);
      resolve();
    });
  });
}
