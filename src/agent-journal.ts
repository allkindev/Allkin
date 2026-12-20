/**
 * What changed in what an agent may do, for the journal (journal.ts). Called
 * by updateAgent (agents-store.ts) after every write, whoever asked — the
 * agent page, the conversation's switch, an approval card, a service that
 * goes, an agent with the right to manage agents: one place, every path. The
 * author is the request's (withActor), or the agent itself in a worker.
 *
 * Only what opens or closes something: the rights, the competences, the
 * services, the automatic approval and its list, the engine. A name, a
 * description, a category, the depth of reasoning are not rights.
 */
import type { AgentMeta } from "./agents-store.js";
import { readConfig } from "./config.js";
import { logEvent, type JournalTarget } from "./journal.js";

/** The switches of the agent page that give a power. */
const SWITCHES = [
  "canAdminSystem",
  "canReadSystem",
  "canManageAgents",
  "canTalkToAgents",
  "canTalkToAllAgents",
  "canSchedule",
  "canBrowseWeb",
  "canRemember",
  "memoryReview",
  "canUseSubagents",
  "servicesReadOnly",
] as const;

/** Rights that are not a switch: who it may talk to, how far its sub-tasks go. */
const SETTINGS = ["allowedAgentIds", "subagentsPerMessage", "subagentModel"] as const;

function listChange(before: readonly string[] | undefined, after: readonly string[] | undefined): { added: string[]; removed: string[] } | null {
  const was = new Set(before ?? []);
  const now = new Set(after ?? []);
  const added = [...now].filter((item) => !was.has(item));
  const removed = [...was].filter((item) => !now.has(item));
  return added.length || removed.length ? { added, removed } : null;
}

/** The name an account goes by, read where it is kept (never its secret). */
function accountLabel(id: string | undefined): string | null {
  if (!id) return null;
  try {
    return readConfig().accounts?.find((account) => account.id === id)?.label ?? id;
  } catch {
    return id;
  }
}

export function journalAgentChanges(before: AgentMeta, after: AgentMeta): void {
  const target: JournalTarget = { kind: "agent", id: after.id, name: after.name };

  const granted = SWITCHES.filter((key) => !before[key] && after[key]);
  const revoked = SWITCHES.filter((key) => before[key] && !after[key]);
  const changed = SETTINGS.filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null));
  if (granted.length || revoked.length || changed.length) {
    logEvent("agent.rights.changed", { target, data: { granted, revoked, changed } });
  }

  const skills = listChange(before.skillIds, after.skillIds);
  if (skills) logEvent("agent.skills.changed", { target, data: skills });

  const services = listChange(before.enabledServiceIds, after.enabledServiceIds);
  if (services) logEvent("agent.services.changed", { target, data: services });

  if (Boolean(before.autoApproveAll) !== Boolean(after.autoApproveAll)) {
    // On: every command of this agent now runs without a question.
    logEvent("agent.autoapprove.changed", {
      target,
      level: after.autoApproveAll ? "warning" : "info",
      data: { on: Boolean(after.autoApproveAll) },
    });
  }

  const patterns = listChange(before.autoApproveCommands, after.autoApproveCommands);
  if (patterns) logEvent("agent.patterns.changed", { target, data: patterns });

  /* The agents whose requests carry its automatic approval (2026-12-18): one
     added lets commands run without a card, as turning the approval on does. */
  const callers = listChange(before.autoApproveFrom, after.autoApproveFrom);
  if (callers) logEvent("agent.autoapprove.callers", { target, level: callers.added.length ? "warning" : "info", data: callers });

  if (Boolean(before.disabled) !== Boolean(after.disabled)) {
    logEvent(after.disabled ? "agent.disabled" : "agent.enabled", { target });
  }

  const accountChanged = (before.accountId ?? null) !== (after.accountId ?? null);
  const modelChanged = (before.model ?? null) !== (after.model ?? null);
  if (accountChanged || modelChanged) {
    logEvent("agent.engine.changed", {
      target,
      data: {
        ...(accountChanged ? { accountFrom: accountLabel(before.accountId), accountTo: accountLabel(after.accountId) } : {}),
        ...(modelChanged ? { modelFrom: before.model ?? null, modelTo: after.model ?? null } : {}),
      },
    });
  }
}
