/**
 * Agents de plugin — « un plugin = un agent ».
 *
 * Un plugin peut déclarer, dans son manifeste, un agent qui lui est dédié
 * (champ `agent`, droit `agent`). Allkin le crée quand le plugin est installé
 * avec tous ses droits accordés, lui donne pour rôle le fichier Markdown que
 * le plugin fournit, et le tient à jour à chaque version. L'interface du
 * plugin lui confie ensuite ses tâches par POST /api/plugins/:id/agent/run
 * (voir server/http.ts) — c'est ainsi que Promptr fait écrire ses prompts.
 *
 * Ce que cet agent n'est pas :
 *   · un agent ordinaire : aucun droit sur la machine ni sur les autres agents,
 *     et personne ne peut lui en donner (updateAgent) ; il n'apparaît pas dans
 *     l'annuaire des autres agents et ne peut pas être sollicité par eux ;
 *   · un agent qu'on supprime à la main : il part avec son plugin, à la
 *     désinstallation (et lui seul peut le faire, removeAgent byPlugin).
 *
 * Son rôle appartient au plugin : il est réécrit dès qu'il diffère de celui
 * que le plugin livre. Son modèle et sa profondeur de raisonnement, eux,
 * restent réglables par l'utilisateur, comme pour tout agent.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createAgent,
  getAgent,
  listAgents,
  readAgentClaudeMd,
  removeAgent,
  setPluginAgentIdentity,
  setPluginAgentSetup,
  writeAgentClaudeMd,
} from "../agents-store.js";
import { listPlugins, loadPlugin, pluginDataDir, type LoadedPlugin } from "../plugins-store.js";
import { ensurePluginRepo, removePluginRepo } from "../repos.js";
import { t } from "../i18n.js";
import type { AgentSupervisor } from "./supervisor.js";

/** L'identifiant de l'agent d'un plugin : stable, et distinct des noms qu'un
 *  utilisateur donne à ses agents. */
export function pluginAgentId(pluginId: string): string {
  return `plugin-${pluginId}`;
}

/** Le plugin a-t-il droit à son agent en ce moment ? Déclaré, et tous les
 *  droits du plugin accordés — comme son interface ou son service. */
export function pluginAgentReady(plugin: LoadedPlugin | undefined): boolean {
  const manifest = plugin?.manifest;
  if (!plugin || !manifest?.agent || plugin.error) return false;
  return manifest.permissions.every((p) => plugin.settings.grants.includes(p.id));
}

/** The role: the plugin's Markdown files, joined in the order it lists them. */
function readPluginPrompt(plugin: LoadedPlugin): string | null {
  const files = plugin.manifest?.agent?.prompt;
  if (!files?.length) return null;
  const parts: string[] = [];
  for (const file of files) {
    const path = join(plugin.dir, file);
    if (!existsSync(path)) return null;
    parts.push(readFileSync(path, "utf-8").trim());
  }
  return parts.join("\n\n---\n\n") + "\n";
}

/**
 * The working folder of a plugin's agent that asked for one (`agent.workspace`):
 * under the plugin's data, which survive an uninstall — what the agent wrote
 * there is the user's work, it does not leave with the plugin.
 */
export function pluginWorkspaceDir(pluginId: string): string {
  return join(pluginDataDir(pluginId), "workspace");
}

/** Workspace, web access and repository: what the manifest says, applied. */
function applyPluginAgentSetup(plugin: LoadedPlugin, agentId: string): void {
  const manifest = plugin.manifest!;
  const spec = manifest.agent!;
  let dataDir: string | undefined;
  if (spec.workspace) {
    dataDir = pluginWorkspaceDir(plugin.id);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (manifest.repository) {
      // The layout of a repository, ready for the first plugin or service.
      mkdirSync(join(dataDir, "plugins"), { recursive: true, mode: 0o700 });
      mkdirSync(join(dataDir, "services"), { recursive: true, mode: 0o700 });
    }
  }
  setPluginAgentSetup(agentId, { dataDir, canBrowseWeb: spec.web === true });
  if (manifest.repository && dataDir) ensurePluginRepo(plugin.id, manifest.name, dataDir);
  else removePluginRepo(plugin.id);
}

/**
 * Met l'agent d'un plugin en accord avec lui : le crée s'il manque, réécrit
 * son rôle s'il a changé. Sans effet si le plugin n'y a pas droit. Rend
 * l'identifiant de l'agent, ou null.
 */
export function ensurePluginAgent(
  pluginId: string,
  supervisor: AgentSupervisor,
  options: { refreshDescription?: boolean } = {}
): string | null {
  const plugin = loadPlugin(pluginId);
  if (!pluginAgentReady(plugin)) return null;
  const spec = plugin!.manifest!.agent!;
  const prompt = readPluginPrompt(plugin!);
  if (prompt === null) {
    console.error(`[plugins] ${pluginId}: role file not found (${spec.prompt.join(", ")}), agent not created.`);
    return null;
  }
  const id = pluginAgentId(pluginId);
  const existing = getAgent(id);

  if (existing && existing.plugin !== pluginId) {
    // Un agent ordinaire porte déjà cet identifiant : on ne le touche pas.
    console.error(`[plugins] ${pluginId}: the id ${id} is taken by another agent, agent not created.`);
    return null;
  }

  if (!existing) {
    createAgent({
      id,
      name: spec.name,
      description: spec.description ?? t("server.pluginAgents.description", { name: plugin!.manifest!.name }),
      model: spec.model,
      claudeMd: prompt,
      plugin: pluginId,
      canTalkToAgents: false,
      ...(spec.effort ? { effort: spec.effort } : {}),
      ...(spec.thinking ? { thinking: spec.thinking } : {}),
    });
    applyPluginAgentSetup(plugin!, id);
    supervisor.spawnAgent(id);
    return id;
  }

  // Le rôle est relu à chaque session, et chaque tâche en ouvre une neuve :
  // réécrire le fichier suffit, sans redémarrer l'agent.
  if (readAgentClaudeMd(id) !== prompt) writeAgentClaudeMd(id, prompt);
  // The name follows the manifest (a tool renamed renames its agent); the
  // description only with a new version of the tool, the user being free to
  // change it on the Agent page in between.
  setPluginAgentIdentity(id, {
    name: spec.name,
    ...(options.refreshDescription && spec.description ? { description: spec.description } : {}),
  });
  applyPluginAgentSetup(plugin!, id);
  return id;
}

/** L'agent d'un plugin désinstallé part avec lui. */
export function removePluginAgent(pluginId: string, supervisor: AgentSupervisor): void {
  const id = pluginAgentId(pluginId);
  // Its repository leaves the list; the folder and what was written there stay.
  removePluginRepo(pluginId);
  const agent = getAgent(id);
  if (!agent || agent.plugin !== pluginId) return;
  supervisor.stopAgent(id);
  try {
    removeAgent(id, { byPlugin: true });
  } catch (error) {
    console.error(`[plugins] ${pluginId}: unable to remove the agent:`, error);
  }
}

/**
 * Au démarrage, et après tout changement de plugins : chaque plugin qui y a
 * droit a son agent, et un agent dont le plugin a disparu part avec lui.
 */
export function syncPluginAgents(supervisor: AgentSupervisor): void {
  const installed = new Set<string>();
  for (const plugin of listPlugins()) {
    installed.add(plugin.id);
    try {
      ensurePluginAgent(plugin.id, supervisor);
    } catch (error) {
      console.error(`[plugins] ${plugin.id}: agent not synchronised:`, error);
    }
  }
  for (const agent of listAgents()) {
    if (agent.plugin && !installed.has(agent.plugin)) removePluginAgent(agent.plugin, supervisor);
  }
}
