/**
 * One pass at start (2026-10-28), when the list of the agents an agent may
 * call on became empty by default (the owner's rule: the right to talk opens
 * nobody by itself). Until then an agent.json without `allowedAgentIds` meant
 * every agent; from now on it means none. So that nothing changes for the
 * agents in place, each one that may talk and had no list is given, written
 * down, the agents it could reach that day. Integrations' agents talk to nobody. Runs once: the
 * config remembers it (`relationsExplicit`).
 */
import { writeFileSync } from "node:fs";
import { readConfig, writeConfig } from "./config.js";
import { agentMetaPath, listAgents, type AgentMeta } from "./agents-store.js";
import { resolveRights } from "./agent-rights.js";

export function migrateRelations(): void {
  const config = readConfig();
  if (config.relationsExplicit) return;
  const agents = listAgents();
  // What delegate_to_agent offered: every agent but the integrations' ones.
  const reachable = agents.filter((a) => !a.plugin).map((a) => a.id);
  for (const meta of agents) {
    if (meta.allowedAgentIds !== undefined || meta.plugin) continue;
    if (!resolveRights({ ...meta, allowedAgentIds: undefined }).canTalkToAgents) continue;
    const allowedAgentIds = reachable.filter((id) => id !== meta.id);
    const updated: AgentMeta = { ...meta, allowedAgentIds };
    writeFileSync(agentMetaPath(meta.id), JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
    console.log(`[agents] ${meta.id}: the agents it may call on are written down (${allowedAgentIds.length}), as they were`);
  }
  config.relationsExplicit = true;
  writeConfig(config);
}
