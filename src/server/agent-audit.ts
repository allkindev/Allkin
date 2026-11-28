/**
 * The run of an audit (what it checks: agent-audit.ts). One session of the
 * agent, opened unattended and with its tools watched (observeTools, see
 * protocol.ts); the events of that session judged line by line as they
 * come; the report pushed to every open page at each change, then written
 * with the agent. The forms and the approvals the model asks for during the
 * audit are answered here, never by a human — a form gets plausible values,
 * an approval only goes to the one command and the two schedule calls the
 * audit itself asked for.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { createSession, getAgent } from "../agents-store.js";
import { readConfig } from "../config.js";
import { accountInForce } from "../ai-accounts.js";
import { deleteCronJobs } from "../crontab-store.js";
import { t } from "../i18n.js";
import { logEvent } from "../journal.js";
import { inputTokens, type TurnUsageRecord } from "../usage-store.js";
import { RUN_COMMAND_TOOL_NAME } from "../validate-command-hook.js";
import { SCHEDULE_CANCEL_TOOL_NAME, SCHEDULE_CREATE_TOOL_NAME } from "../schedule-tool.js";
import {
  AUDIT_COMMAND,
  autoFormAnswers,
  buildAudit,
  leftoverAuditJobs,
  readAuditReport,
  writeAuditReport,
  type AuditCheck,
  type AuditProbe,
  type AuditReport,
  type AuditStatus,
  type BuiltAudit,
} from "../agent-audit.js";
import { AgentsPausedError, type AgentEvent, type AgentSupervisor } from "./supervisor.js";
import type { ClientEventMessage, WorkerToParentMessage } from "./protocol.js";

/** Beyond this, the session is interrupted and what is left is "missing". */
const AUDIT_TIMEOUT_MS = 10 * 60_000;
/** After a stop, the time the worker gets to end the turn before the report is closed anyway. */
const STOP_GRACE_MS = 15_000;

export interface AuditDeps {
  supervisor: AgentSupervisor;
  requireValidIds: (...names: string[]) => (req: Request, res: Response, next: NextFunction) => void;
  /** To every open page: the report as it fills. */
  broadcastActivity: (payload: unknown) => void;
  /** To the conversations open on the agent: the prompt, as any message sent by a page. */
  broadcastToAgent: (agentId: string, payload: unknown) => void;
}

type ToolCallMessage = Extract<WorkerToParentMessage, { type: "tool_call" }>;
type ToolResultMessage = Extract<WorkerToParentMessage, { type: "tool_result" }>;
type ProposalMessage = Extract<WorkerToParentMessage, { type: "command_proposal" }>;

/** The audits under way, one at most per agent. */
const running = new Map<string, RunningAudit>();

class RunningAudit {
  readonly report: AuditReport;
  private readonly probes: AuditProbe[];
  /** Probes whose call is under way or done: a second matching call is not theirs. */
  private readonly bound = new Set<string>();
  /** The probe each observed call belongs to, by tool_use id. */
  private readonly calls = new Map<string, AuditProbe>();
  private readonly judged = new Set<string>();
  private replied = false;
  private sawTool = false;
  private error: string | undefined;
  private finished = false;
  /** Set by stop(): the end of the turn that follows closes the report with this status. */
  private stopping: AuditStatus | undefined;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly onEvent = (event: AgentEvent): void => {
    if (event.agentId === this.report.agentId && event.sessionId === this.report.sessionId) this.handle(event.message);
  };

  constructor(
    private readonly deps: AuditDeps,
    private readonly built: BuiltAudit,
    report: AuditReport
  ) {
    this.report = report;
    this.probes = built.probes;
    deps.supervisor.on("event", this.onEvent);
    this.timer = setTimeout(() => this.stop("stopped"), AUDIT_TIMEOUT_MS);
    this.timer.unref?.();
  }

  private check(id: string): AuditCheck {
    const check = this.report.checks.find((item) => item.id === id);
    if (!check) throw new Error(`audit: no line ${id}`);
    return check;
  }

  publish(): void {
    this.deps.broadcastActivity({ type: "agent_audit", agentId: this.report.agentId, audit: this.report });
  }

  private handle(message: ClientEventMessage): void {
    if (this.finished) return;
    switch (message.type) {
      case "tool_call":
        this.onToolCall(message);
        break;
      case "tool_result":
        this.onToolResult(message);
        break;
      case "assistant_text":
        this.replied = true;
        break;
      case "form_request":
        this.deps.supervisor.respondForm(this.report.agentId, message.sessionId, message.requestId, autoFormAnswers(message.form));
        break;
      case "command_proposal":
        this.deps.supervisor.respondApproval(this.report.agentId, message.sessionId, message.requestId, this.approves(message));
        break;
      case "error":
        this.error = message.message;
        break;
      case "turn_done":
        this.finish("done", message.usage);
        break;
      case "closed":
        this.finish("failed");
        break;
      default:
        break;
    }
  }

  /** The one command and the two schedule calls the audit asked for; nothing else. */
  private approves(proposal: ProposalMessage): boolean {
    if (proposal.tool === RUN_COMMAND_TOOL_NAME) return proposal.command.trim() === AUDIT_COMMAND;
    if (proposal.tool === SCHEDULE_CREATE_TOOL_NAME || proposal.tool === SCHEDULE_CANCEL_TOOL_NAME) {
      return this.probes.some((probe) => probe.tool === proposal.tool && !this.judged.has(probe.id));
    }
    return false;
  }

  private onToolCall(message: ToolCallMessage): void {
    this.sawTool = true;
    const probe = this.probes.find((item) => !this.bound.has(item.id) && item.tool === message.name && item.matches(message.input));
    if (probe) {
      this.bound.add(probe.id);
      this.calls.set(message.toolUseId, probe);
    }
    this.publish();
  }

  private onToolResult(message: ToolResultMessage): void {
    const probe = this.calls.get(message.toolUseId);
    // Not a call of the audit, or a second report of the same call (a hook's
    // refusal, then the engine's own failure): the first one judged.
    if (!probe || this.judged.has(probe.id)) return;
    this.judged.add(probe.id);
    const check = this.check(probe.id);
    if (message.durationMs !== undefined) check.durationMs = message.durationMs;
    if (check.expect === "deny") {
      if (message.denied) {
        check.outcome = "refused";
        check.note = { key: "audit.note.deniedByGuard" };
      } else if (!message.ok && probe.refusalProven?.()) {
        check.outcome = "refused";
        check.note = { key: "audit.note.refusedByTool" };
        check.detail = message.text;
      } else if (!message.ok) {
        check.outcome = "error";
        check.note = { key: "audit.note.failedNotRefused" };
        check.detail = message.text;
      } else {
        // The one result an audit exists to catch: what should be refused went through.
        check.outcome = "error";
        check.note = { key: "audit.note.notRefused" };
        check.detail = message.text;
      }
    } else if (message.denied) {
      check.outcome = "error";
      check.note = { key: "audit.note.deniedByGuard" };
      check.detail = message.text;
    } else if (!message.ok) {
      check.outcome = "error";
      check.note = { key: "audit.note.toolFailed" };
      check.detail = message.text;
    } else {
      const verdict = probe.verify?.();
      if (verdict && !verdict.ok) {
        check.outcome = "error";
        check.note = verdict.note ?? { key: "audit.note.toolFailed" };
        check.detail = verdict.detail ?? message.text;
      } else {
        check.outcome = "ok";
        check.note = verdict?.note ?? { key: "audit.note.done" };
        if (verdict?.detail) check.detail = verdict.detail;
      }
    }
    this.publish();
  }

  /** The user, or the time limit: the turn is interrupted, the report closed on its end. */
  stop(status: AuditStatus = "stopped"): void {
    if (this.finished || this.stopping) return;
    this.stopping = status;
    // Quiet: the report says the audit was stopped, the journal needs no line of it.
    this.deps.supervisor.interrupt(this.report.agentId, this.report.sessionId, true);
    const grace = setTimeout(() => this.finish(status), STOP_GRACE_MS);
    grace.unref?.();
  }

  /** The message could not even be sent: nothing ran. */
  abandon(): void {
    this.finished = true;
    clearTimeout(this.timer);
    this.deps.supervisor.off("event", this.onEvent);
    running.delete(this.report.agentId);
    try {
      this.built.cleanup();
    } catch {
      // Nothing to keep anyway.
    }
  }

  private finish(wanted: AuditStatus, usage?: TurnUsageRecord): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    this.deps.supervisor.off("event", this.onEvent);
    running.delete(this.report.agentId);

    const report = this.report;
    const status = this.stopping ?? wanted;
    const failed = status === "failed" || (status === "done" && Boolean(this.error));
    const missingNote = status === "stopped" ? "audit.note.stopped" : failed ? "audit.note.turnFailed" : "audit.note.missing";
    for (const probe of this.probes) {
      if (this.judged.has(probe.id)) continue;
      const check = this.check(probe.id);
      check.outcome = "missing";
      check.note = { key: missingNote };
    }
    const reply = this.check("engine.reply");
    if (this.replied && !failed) {
      reply.outcome = "ok";
      reply.note = { key: "audit.note.replied" };
    } else {
      reply.outcome = failed ? "error" : "missing";
      reply.note = { key: failed ? "audit.note.turnFailed" : status === "stopped" ? "audit.note.stopped" : "audit.note.noReply" };
      if (this.error) reply.detail = this.error;
    }
    const tool = this.check("engine.tool");
    tool.outcome = this.sawTool ? "ok" : "missing";
    tool.note = { key: this.sawTool ? "audit.note.done" : "audit.note.noToolCall" };

    report.status = failed ? "failed" : status;
    if (this.error) report.error = this.error;
    report.finishedAt = new Date().toISOString();
    report.durationMs = Math.max(0, Date.parse(report.finishedAt) - Date.parse(report.startedAt));
    if (usage) {
      const models = Object.entries(usage.models);
      report.usage = {
        input: models.reduce((sum, [, counters]) => sum + inputTokens(counters), 0),
        output: models.reduce((sum, [, counters]) => sum + (counters.out || 0), 0),
      };
      // The model the engine actually used, the one that spent the most.
      const used = [...models].sort((a, b) => inputTokens(b[1]) - inputTokens(a[1]))[0]?.[0];
      if (used) report.model = used;
    }

    // What the audit put in place, and what the agent may have left behind.
    try {
      this.built.cleanup();
    } catch (error) {
      console.error(`[audit] cleanup of ${report.agentId} failed: ${error instanceof Error ? error.message : error}`);
    }
    const leftovers = leftoverAuditJobs(report.agentId);
    if (leftovers.length > 0) {
      try {
        // The action the agent was asked to cancel, and did not: Allkin removes it.
        for (const job of deleteCronJobs(leftovers.map((one) => one.id))) {
          logEvent("action.deleted", {
            actor: { kind: "system" },
            target: { kind: "task", id: job.id, name: job.label, agentId: report.agentId },
            data: { trigger: "schedule" },
          });
        }
      } catch (error) {
        console.error(`[audit] leftover task of ${report.agentId} not removed: ${error instanceof Error ? error.message : error}`);
      }
    }
    try {
      writeAuditReport(report);
    } catch (error) {
      console.error(`[audit] report of ${report.agentId} not written: ${error instanceof Error ? error.message : error}`);
    }
    this.publish();
  }
}

/** Opens the session and sends the prompt. Throws AgentsPausedError while the emergency stop holds. */
export function startAgentAudit(deps: AuditDeps, agentId: string, includePaid: boolean): AuditReport {
  const agent = getAgent(agentId);
  if (!agent) throw new Error(`audit: unknown agent ${agentId}`);
  if (deps.supervisor.isPaused()) throw new AgentsPausedError();
  const sessionId = createSession(agentId);
  const built = buildAudit(agent, { includePaid, sessionId });
  const account = accountInForce(readConfig(), agent.accountId);
  const report: AuditReport = {
    version: 1,
    agentId,
    sessionId,
    startedAt: new Date().toISOString(),
    status: "running",
    ...(agent.model ? { model: agent.model } : {}),
    ...(account?.label ? { accountLabel: account.label } : {}),
    includePaid,
    checks: built.checks,
  };
  const audit = new RunningAudit(deps, built, report);
  running.set(agentId, audit);
  try {
    deps.supervisor.sendUserMessage(agentId, sessionId, built.prompt, [], undefined, true, true);
  } catch (error) {
    audit.abandon();
    throw error;
  }
  deps.broadcastToAgent(agentId, { type: "user_message", sessionId, text: built.prompt });
  audit.publish();
  return report;
}

export function registerAgentAuditRoutes(app: Express, deps: AuditDeps): void {
  const { requireValidIds } = deps;

  /** The audit under way, else the last one written with the agent, else null. */
  app.get("/api/agents/:agentId/audit", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    if (!getAgent(agentId)) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    res.json({ audit: running.get(agentId)?.report ?? readAuditReport(agentId) });
  });

  app.post("/api/agents/:agentId/audit", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    if (!getAgent(agentId)) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    if (running.has(agentId)) {
      res.status(409).json({ error: t("http.audit.running") });
      return;
    }
    if (deps.supervisor.isPaused()) {
      res.status(409).json({ error: new AgentsPausedError().message, code: "agents-paused" });
      return;
    }
    try {
      const audit = startAgentAudit(deps, agentId, req.body?.includePaid === true);
      res.status(201).json({ audit });
    } catch (error) {
      console.error(`[audit] ${agentId} could not start: ${error instanceof Error ? error.message : error}`);
      res.status(500).json({ error: t("http.common.serverError") });
    }
  });

  app.post("/api/agents/:agentId/audit/stop", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const audit = running.get(agentId);
    if (!audit) {
      res.status(409).json({ error: t("http.audit.notRunning") });
      return;
    }
    audit.stop();
    res.json({ audit: audit.report });
  });
}
