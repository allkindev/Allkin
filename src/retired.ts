/**
 * What left Allkin, taken away from a machine that still holds it
 * (2026-11-14, the owner's decision):
 *
 *   - the three SYSTEM AGENTS — Master, Helper and Coder, installed at the
 *     first start without being asked from 2026-11-01 — are gone: nothing is
 *     imposed any more, the first setup offers the models of agents instead
 *     (server/http.ts, POST /api/onboarding/agents). An agent.json that still
 *     carries the `builtin` marker names one of them: the agent is removed —
 *     its folder, its conversations, its command —, and the locked "System"
 *     category with it;
 *   - the FORGE, the integration that drove Coder, is uninstalled: an agent
 *     that holds a workshop competence does the job (agent-rights.ts,
 *     canUseWorkshop);
 *   - the AGENT OF THE PAGE (2026-11-20), a floating window replaced by the
 *     work file of a conversation (server/work-file.ts): its list of one
 *     conversation per file (page-sessions.json) and the files it kept for
 *     its undo (page-undo/) go. The conversations stay the agents';
 *   - the SYSTEM COMMAND PER AGENT (2026-11-27): every agent had a command of
 *     its own name next to `allkin` — a link to the same program, which read
 *     the name it was started under. It is set aside: an agent is talked to
 *     with `allkin <agent> ["<message>"]` or `allkin -a <agent> -m "<message>"`
 *     (cli.ts). The links left next to the command are taken away; an agent
 *     may now bear the name of a command of the system;
 *   - the FOUR REPOSITORIES of Allkin's (2026-12-15) — one per kind, agents,
 *     integrations, competences, services — are one, the Allkin Hub
 *     (repos.ts). The copies of their catalogues kept on the disk go, the
 *     list of services handed to the Hub first, so that the services exist
 *     until its catalogue has been read once.
 *
 * The one thing kept: what Coder had made. Its workspace (plugins/, services/,
 * skills/) is moved to the shared folder before the agent goes — the user's
 * work is never deleted with it.
 *
 * Run at every start of the server, before anything reads the agents; it
 * finds nothing to do once done.
 */
import { cpSync, existsSync, lstatSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { agentDir, listAgents, removeAgent } from "./agents-store.js";
import { removeSystemCategory } from "./categories-store.js";
import { loadPlugin } from "./plugins-store.js";
import { cachePath as pluginCatalogueCachePath, uninstallPlugin } from "./plugins-repo.js";
import { builtinRepos, FORMER_REPO_IDS, removePluginRepo } from "./repos.js";
import { adoptFormerServiceList, remoteCachePath as serviceListCachePath } from "./services-repo.js";
import { ensureShareDir } from "./share.js";
import { ALLKIN_DIR, CACHE_DIR } from "./config.js";

/** The integrations that left Allkin's repositories for good. */
const RETIRED_PLUGIN_IDS = ["forge"] as const;

/** Where the workspace of a retired system agent is kept, in the shared folder. */
const KEPT_WORKSPACE_PREFIX = "workshop-";

function holdsProjects(workspace: string): boolean {
  for (const kind of ["plugins", "services", "skills"]) {
    try {
      if (readdirSync(join(workspace, kind)).length > 0) return true;
    } catch {
      // No such folder: nothing of that kind was made.
    }
  }
  return false;
}

/** Moves what a system agent made to the shared folder; the name it got there, or null. */
function keepWorkspace(agentId: string): string | null {
  const workspace = join(agentDir(agentId), "workspace");
  if (!existsSync(workspace) || !holdsProjects(workspace)) return null;
  const share = ensureShareDir();
  let name = `${KEPT_WORKSPACE_PREFIX}${agentId}`;
  for (let n = 2; existsSync(join(share, name)); n++) name = `${KEPT_WORKSPACE_PREFIX}${agentId}-${n}`;
  const target = join(share, name);
  try {
    renameSync(workspace, target);
  } catch {
    // Another file system: copied, then removed with the agent's folder.
    cpSync(workspace, target, { recursive: true });
    rmSync(workspace, { recursive: true, force: true });
  }
  return name;
}

/** Removes the system agents still there. Returns their names. */
export function retireSystemAgents(): string[] {
  const retired: string[] = [];
  for (const meta of listAgents()) {
    const marker = (meta as unknown as { builtin?: unknown }).builtin;
    if (typeof marker !== "string" || !marker) continue;
    try {
      const kept = keepWorkspace(meta.id);
      // The repository its workspace was (Coder's) leaves the list with it.
      removePluginRepo(meta.id);
      removeAgent(meta.id, { retired: true });
      retired.push(meta.name);
      console.log(`[retired] system agent ${meta.name} (${meta.id}) removed${kept ? ` — what it had made is kept in the shared folder, ${kept}/` : ""}`);
    } catch (error) {
      console.error(`[retired] ${meta.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    removeSystemCategory();
  } catch (error) {
    console.error(`[retired] System category: ${error instanceof Error ? error.message : String(error)}`);
  }
  return retired;
}

/** Uninstalls the integrations that left Allkin. Returns their ids. */
export function retirePlugins(): string[] {
  const retired: string[] = [];
  for (const id of RETIRED_PLUGIN_IDS) {
    if (!loadPlugin(id)) continue;
    try {
      uninstallPlugin(id);
      removePluginRepo(id);
      retired.push(id);
      console.log(`[retired] integration ${id} uninstalled`);
    } catch (error) {
      console.error(`[retired] ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return retired;
}

/**
 * The four repositories the Allkin Hub took the place of (2026-12-15): what
 * was kept of their catalogues is removed. The services were all in one of
 * them: its list, signed, goes to the Hub first (services-repo.ts).
 */
export function retireFormerRepos(): void {
  try {
    const [hub] = builtinRepos();
    if (hub && adoptFormerServiceList("allkin-services", "https://raw.githubusercontent.com/allkindev/allkin-services/main", hub)) {
      console.log("[retired] the list of services of the former repository handed to the Allkin Hub");
    }
    let removed = 0;
    for (const id of FORMER_REPO_IDS) {
      for (const path of [pluginCatalogueCachePath(id), serviceListCachePath(id), join(CACHE_DIR, "allkin-service-readmes", id)]) {
        if (!existsSync(path)) continue;
        rmSync(path, { recursive: true, force: true });
        removed += 1;
      }
    }
    if (removed > 0) console.log("[retired] the kept catalogues of Allkin's four former repositories removed");
  } catch (error) {
    console.error(`[retired] former repositories: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** What the agent of the page kept, gone with it (2026-11-20). */
export function retirePageAgent(): void {
  for (const name of ["page-sessions.json", "page-undo"]) {
    const path = join(ALLKIN_DIR, name);
    if (!existsSync(path)) continue;
    rmSync(path, { recursive: true, force: true });
    console.log(`[retired] ${name} of the agent of the page removed`);
  }
}

/**
 * Takes away the commands per agent (2026-11-27). They were links, in the
 * folder of the `allkin` command, to the very program `allkin` leads to:
 * every such link but the command itself goes. Nothing else is touched — a
 * file, or a link that leads elsewhere, is not Allkin's.
 *
 * The folder is known only when the server was started through the `allkin`
 * link (npm link, the systemd unit); started otherwise (`npm run dev`), no
 * command per agent was ever created from here, and nothing is looked for.
 * Returns the names removed.
 */
export function retireAgentCommands(): string[] {
  const invoked = process.argv[1];
  if (!invoked) return [];
  let binDir: string;
  let target: string;
  try {
    if (!lstatSync(invoked).isSymbolicLink()) return [];
    binDir = dirname(invoked);
    target = realpathSync(invoked);
  } catch {
    return [];
  }
  const own = basename(invoked);
  let names: string[];
  try {
    names = readdirSync(binDir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (name === own) continue;
    const path = join(binDir, name);
    try {
      if (!lstatSync(path).isSymbolicLink() || realpathSync(path) !== target) continue;
      unlinkSync(path);
      removed.push(name);
    } catch {
      // A broken link, or one that cannot be removed: left where it is.
    }
  }
  if (removed.length > 0) console.log(`[retired] commands per agent removed from ${binDir}: ${removed.join(", ")}`);
  return removed;
}
