/**
 * The workshop of an agent (2026-11-14) — what Coder, the system agent, and
 * the Forge were for, given to ANY agent by a competence: "Create
 * integrations" or "Create services" (WORKSHOP_SKILL_IDS, agent-rights.ts).
 *
 * An agent that holds one of them gets:
 *   - a folder of its own, `workshop/` in its data folder — plugins/,
 *     services/, skills/, the layout of a repository —, written with its
 *     ordinary file tools: nothing more than it already reaches;
 *   - that folder registered as a repository of the user's own (repos.ts,
 *     `agent`), so that what the agent makes shows in the Add window of the
 *     Integrations page and on the Services page — pending, like anything
 *     that does not come from Allkin's own repository. ONLY THE USER INSTALLS;
 *   - the workshop tools (workshop-tool.ts), read-only on that folder.
 *
 * A competence never widens a right: no shell, no network, no installation
 * comes with it. The repository leaves the list when the competence is taken
 * back or the agent removed; the folder and what it holds stay.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { agentDir, listAgents, type AgentMeta } from "./agents-store.js";
import { canUseWorkshop } from "./agent-rights.js";
import { ensureAgentRepo, listExtraRepos, removeAgentRepo, type RepoSource } from "./repos.js";

/** `workshop/` in the agent's data folder. An integration's agent has none. */
export function agentWorkshopDir(agentId: string): string {
  return join(agentDir(agentId), "data", "workshop");
}

/** The repository the workshop of this agent is, or undefined. */
export function agentWorkshopRepo(agentId: string): RepoSource | undefined {
  return listExtraRepos().find((r) => r.agent === agentId && r.path);
}

/** Puts the workshop of one agent in accord with its competences. True when the list of repositories changed. */
export function syncAgentWorkshop(meta: AgentMeta | undefined): boolean {
  if (!meta) return false;
  if (!canUseWorkshop(meta)) return removeAgentRepo(meta.id);
  const dir = agentWorkshopDir(meta.id);
  for (const kind of ["plugins", "services", "skills"]) mkdirSync(join(dir, kind), { recursive: true, mode: 0o700 });
  return ensureAgentRepo(meta.id, meta.name, dir);
}

/** Every agent's workshop, at the start of the server; the repository of an agent that is gone leaves. */
export function syncAgentWorkshops(): void {
  const agents = listAgents();
  for (const repo of listExtraRepos()) {
    if (repo.agent && !agents.some((a) => a.id === repo.agent)) removeAgentRepo(repo.agent);
  }
  for (const meta of agents) {
    try {
      syncAgentWorkshop(meta);
    } catch (error) {
      console.error(`[workshop] ${meta.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
