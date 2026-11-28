/**
 * The shared folder, ~/.allkin/share/: one place every agent and every plugin
 * may read, write, add to and delete from — where one leaves a file for
 * another. No owner, no approval: it is common ground.
 *
 *   · a plugin that wants a folder of its own takes `share/<plugin id>/`, and
 *     only that name (its service is given the path, see plugin-services.ts).
 *     It is not private: every agent may edit what is in it. Only the folder
 *     itself is kept while the plugin is installed — neither deleted nor
 *     moved — so that the plugin always finds it where it left it;
 *   · `Trash/` is the bin of the shared folder, as `data/Trash/` is an
 *     agent's: deleting moves there, deleting from there erases.
 *
 * Everything that handles files of an agent's `data/` handles this folder
 * too, under the reserved scope SHARE_SCOPE in place of an agent id (see
 * agentDataDir in agent-data.ts): the routes /api/agents/share/data/*, the
 * file explorer, the editors, the bin. The agents reach it with the SDK file
 * tools, confined to their own folder and to this one (file-tools-hook.ts).
 */
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join, relative, sep, isAbsolute } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { isValidPluginId, pluginDir } from "./plugins-store.js";

export const SHARE_DIR = join(ALLKIN_DIR, "share");
export const SHARE_TRASH_NAME = "Trash";

/** The id that designates the shared folder where an agent id is expected.
 *  No agent may take it (see RESERVED_AGENT_NAMES in agents-store.ts). */
export const SHARE_SCOPE = "share";

export function ensureShareDir(): string {
  mkdirSync(join(SHARE_DIR, SHARE_TRASH_NAME), { recursive: true, mode: 0o700 });
  return SHARE_DIR;
}

/** The folder a plugin may own in the shared folder: named after it, nothing else. */
export function pluginShareDir(pluginId: string): string {
  if (!isValidPluginId(pluginId)) throw new Error(`invalid plugin id: ${pluginId}`);
  return join(SHARE_DIR, pluginId);
}

/** Whether a folder at the root of the shared folder is the one of an installed plugin. */
export function isPluginShareFolder(name: string): boolean {
  return isValidPluginId(name) && existsSync(pluginDir(name));
}

/** The path of `absolutePath` relative to the shared folder, or null when it is not in it. */
export function sharePath(absolutePath: string): string | null {
  let root: string;
  try {
    root = realpathSync(ensureShareDir());
  } catch {
    return null;
  }
  const rel = relative(root, absolutePath);
  if (rel.startsWith("..") || isAbsolute(rel) || rel.includes("\0")) return null;
  return rel.split(sep).join("/");
}
