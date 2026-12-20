/**
 * Renaming an agent renames its id — the name of its folder, and of its
 * command, which are its name as it is written since 2026-11-21 (the owner's
 * rule: an agent's folder is its name) — and everything that refers to it by
 * that id, so that the agent
 * keeps its conversations, its files, its tasks and its place everywhere.
 *
 * Called by the PATCH route once the new name is saved, with the agent's
 * worker stopped (it restarts under the new id at the next message). Builtin
 * and plugin agents keep their id: others refer to them by it.
 *
 * What follows the agent:
 *   · its folder (agent.json, role, sessions, data/, avatar, usage…) and the
 *     `id` of its agent.json;
 *   · its uploads (uploads/<id>/);
 *   · the other agents' `allowedAgentIds` and `autoApproveFrom`, the orchestrator of the config;
 *   · the workspaces, the open windows, the notifications, the missions and
 *     their history;
 *   · the actions that wake it: on a schedule (`allkin run <id> …` in the
 *     crontab), on an event (event-triggers.json, which also follows the
 *     agent an action waits for);
 *   · the records of exchanges between agents (`originAgentId`,
 *     `targetAgentId` in the sessions; `delegations.jsonl`).
 * Free text (a role, a message, a path typed in a cron line) is left as it is.
 */
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentFolderName,
  agentDir,
  agentIdForName,
  agentMetaPath,
  cleanAgentName,
  getAgent,
  isAgentNameShape,
  isProtectedAgent,
  isReservedAgentName,
  listAgents,
  nameKey,
  numberedAgentName,
  updateAgent,
  type AgentMeta,
} from "./agents-store.js";
import { AGENTS_DIR } from "./config.js";
import { logEvent } from "./journal.js";
import { readConfig, UPLOADS_DIR, writeConfig } from "./config.js";
import { buildAgentCommand, listCronJobs, parseAgentCommand, updateCronJob } from "./crontab-store.js";
import { renameAgentInEventTriggers } from "./event-triggers-store.js";
import { renameAgentInMissions } from "./missions-store.js";
import { renameAgentInShortcuts } from "./shortcuts-store.js";
import { renameAgentInNotifications } from "./notifications-store.js";
import { renameAgentInWorkspaces } from "./workspaces-store.js";
import { renameAgentInUserMemory } from "./agent-memory.js";
import { renameAgentInOpenTabs } from "./open-tabs-store.js";

/** The id the agent should have under its current name; null when it keeps
 *  the one it has (same id, or an agent whose id is fixed). */
export function pendingAgentId(agentId: string): string | null {
  const agent = getAgent(agentId);
  if (!agent || isProtectedAgent(agent)) return null;
  const wanted = agentIdForName(agent.name, agentId);
  return wanted === agentId ? null : wanted;
}

/**
 * Moves the agent `oldId` to `newId` (see pendingAgentId). The folder is moved
 * first: if that fails, nothing else has changed. The rest is best-effort —
 * one reference left behind must not undo the others — and each failure is
 * logged.
 */
export function renameAgentId(oldId: string, newId: string): AgentMeta {
  const agent = getAgent(oldId);
  if (!agent) throw new Error(`unknown agent ${oldId}`);

  renameSync(agentDir(oldId), agentDir(newId));
  const moved: AgentMeta = { ...agent, id: newId };
  writeFileSync(agentMetaPath(newId), JSON.stringify(moved, null, 2) + "\n", { mode: 0o600 });

  const step = (what: string, run: () => void) => {
    try {
      run();
    } catch (error) {
      console.error(`[rename] ${oldId} → ${newId}: ${what} not updated: ${error instanceof Error ? error.message : error}`);
    }
  };

  step("uploads", () => {
    const from = join(UPLOADS_DIR, oldId);
    if (existsSync(from)) renameSync(from, join(UPLOADS_DIR, newId));
  });
  step("other agents", () => {
    for (const other of listAgents()) {
      if (other.allowedAgentIds?.includes(oldId)) {
        updateAgent(
          other.id,
          { allowedAgentIds: other.allowedAgentIds.map((id) => (id === oldId ? newId : id)) },
          { allowRightsChange: true }
        );
      }
    }
    // The agents whose automatic approval its requests carry: it is the same agent.
    for (const other of listAgents()) {
      if (other.autoApproveFrom?.includes(oldId)) {
        updateAgent(other.id, { autoApproveFrom: other.autoApproveFrom.map((id) => (id === oldId ? newId : id)) }, { allowRightsChange: true });
      }
    }
  });
  step("orchestrator", () => {
    const config = readConfig();
    if (config.orchestratorAgentId === oldId) writeConfig({ ...config, orchestratorAgentId: newId });
  });
  step("workspaces", () => renameAgentInWorkspaces(oldId, newId));
  step("notifications", () => renameAgentInNotifications(oldId, newId));
  step("missions", () => renameAgentInMissions(oldId, newId));
  step("shortcuts", () => renameAgentInShortcuts(oldId, newId));
  step("actions on a schedule", () => {
    for (const job of listCronJobs()) {
      const run = parseAgentCommand(job.command);
      if (run?.agentId === oldId) {
        updateCronJob(job.id, { command: buildAgentCommand(newId, run.instruction, run.autoApprove, run.untilDone) });
      }
    }
  });
  step("actions on an event", () => renameAgentInEventTriggers(oldId, newId));
  step("exchange records", () => renameInExchangeRecords(oldId, newId));
  step("shared memory", () => renameAgentInUserMemory(oldId, newId));
  step("open windows", () => renameAgentInOpenTabs(oldId, newId));
  return moved;
}

/** The fields that name an agent in the records of exchanges. */
const EXCHANGE_FIELDS = ["originAgentId", "targetAgentId"] as const;

/** Every session log and delegation log of every agent, rewritten where an
 *  exchange names `oldId`. A line is only parsed when it holds the id. */
function renameInExchangeRecords(oldId: string, newId: string): void {
  const quoted = JSON.stringify(oldId);
  const rewrite = (path: string) => {
    const text = readFileSync(path, "utf-8");
    if (!text.includes(quoted)) return;
    let touched = false;
    const lines = text.split("\n").map((line) => {
      if (!line.includes(quoted)) return line;
      try {
        const record = JSON.parse(line) as unknown;
        let changed = false;
        // The exchange may sit at any depth of the record (an event carries
        // it in `exchange`): every object is looked at.
        const visit = (value: unknown) => {
          if (!value || typeof value !== "object") return;
          if (Array.isArray(value)) return value.forEach(visit);
          const object = value as Record<string, unknown>;
          for (const field of EXCHANGE_FIELDS) {
            if (object[field] === oldId) {
              object[field] = newId;
              changed = true;
            }
          }
          Object.values(object).forEach(visit);
        };
        visit(record);
        if (!changed) return line;
        touched = true;
        return JSON.stringify(record);
      } catch {
        return line;
      }
    });
    if (touched) writeFileSync(path, lines.join("\n"), { mode: 0o600 });
  };
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = statSync(path);
      if (stat.isDirectory()) walk(path);
      else if (name.endsWith(".jsonl")) rewrite(path);
    }
  };
  for (const agent of listAgents()) {
    for (const sub of ["sessions", "delegations.jsonl"]) {
      const path = join(agentDir(agent.id), sub);
      if (!existsSync(path)) continue;
      if (statSync(path).isDirectory()) walk(path);
      else rewrite(path);
    }
  }
}

/**
 * At the start of the server, before any worker: every agent's folder is its
 * name in small letters without accents, spaces kept (agentFolderName), and
 * no two agents share one (2026-11-21, the owner's rule). An agent of before
 * — a name with characters out of the rule, a folder that was a slug of the
 * name ("admin-vps" for "Admin VPS"), or a name whose folder another agent
 * has too — is given a name of the rule if it needs one (what is not allowed
 * becomes "-", then "-2", "-3"… when taken; the oldest agent keeps the name)
 * and its folder moves with every reference (renameAgentId). Each one leaves
 * a line `agent.renamed`.
 *
 * An integration's agent keeps its folder (its integration's id, which others
 * use); its name is made free by its own sync (setPluginAgentIdentity), after
 * this one: the user's agents keep theirs.
 */
export function alignAgentFolders(): void {
  let agents: AgentMeta[];
  try {
    agents = listAgents();
  } catch {
    return;
  }
  // What a name may not be: a folder already there that holds no agent, an
  // integration's agent's folder, a name of the rule's reserved ones.
  const taken = new Set<string>();
  for (const entry of existsSync(AGENTS_DIR) ? readdirSync(AGENTS_DIR, { withFileTypes: true }) : []) {
    if (entry.isDirectory() && !getAgent(entry.name)) taken.add(nameKey(entry.name));
  }
  for (const agent of agents) if (isProtectedAgent(agent)) taken.add(nameKey(agent.id));
  const free = (name: string) => !taken.has(nameKey(name)) && !isReservedAgentName(name);

  const plan: { from: string; name: string; oldName: string; folder: string }[] = [];
  for (const agent of agents) {
    if (isProtectedAgent(agent)) continue;
    const own = agent.name.normalize("NFC").trim();
    const base = isAgentNameShape(own) ? own : cleanAgentName(own) || "agent";
    let name = base;
    for (let n = 2; !free(name); n++) name = numberedAgentName(base, n);
    taken.add(nameKey(name));
    const folder = agentFolderName(name);
    if (name !== agent.name || folder !== agent.id) plan.push({ from: agent.id, name, oldName: agent.name, folder });
  }
  if (!plan.length) return;

  // The names first, in the folders where they are: a move reads the agent again.
  for (const step of plan) {
    const meta = getAgent(step.from);
    if (!meta || meta.name === step.name) continue;
    try {
      writeFileSync(agentMetaPath(step.from), JSON.stringify({ ...meta, name: step.name }, null, 2) + "\n", { mode: 0o600 });
    } catch (error) {
      console.error(`[agents] ${step.from}: name not set to ${step.name}: ${error instanceof Error ? error.message : error}`);
    }
  }

  // Then the folders, each once its place is free — another agent may still
  // be sitting in it; a ring of such agents is broken by a passing folder.
  const moves = plan.map((step) => ({ ...step, at: step.from }));
  let pending = moves.filter((move) => move.at !== move.folder);
  let spare = 0;
  while (pending.length) {
    const ready = pending.find(
      (move) => !existsSync(agentDir(move.folder)) || move.at.toLowerCase() === move.folder.toLowerCase(),
    );
    const move = ready ?? pending[0];
    let to = move.folder;
    if (!ready) {
      do to = `moving${Date.now().toString(36)}${spare++}`;
      while (existsSync(agentDir(to)));
    }
    try {
      renameAgentId(move.at, to);
      move.at = to;
    } catch (error) {
      console.error(`[agents] ${move.at}: folder not moved to ${to}: ${error instanceof Error ? error.message : error}`);
      pending = pending.filter((other) => other !== move);
      continue;
    }
    if (to === move.folder) pending = pending.filter((other) => other !== move);
  }

  for (const move of moves) {
    // Not where it should be: the failure is said above.
    if (move.at !== move.folder) continue;
    logEvent("agent.renamed", {
      target: { kind: "agent", id: move.at, name: move.name },
      data: { oldName: move.oldName, ...(move.at !== move.from ? { oldId: move.from, newId: move.at } : {}), via: "rule" },
    });
    console.log(`[agents] ${move.from} → ${move.at} (name "${move.oldName}" → "${move.name}"): the folder is the name, small letters without accents.`);
  }
}
