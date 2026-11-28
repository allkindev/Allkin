/**
 * Tools built into Allkin — the `plugins/` folder of the repository.
 *
 * Decided on 2026-10-12 (reversing 2026-10-05): the file explorer, the text
 * editor, the markdown editor and the image editor ship with Allkin and are
 * no longer tools of the repositories. They keep the form of a plugin (a
 * manifest, a view, the same loader), so nothing else changes, but Allkin's
 * copy is their only source: put in place at every start when missing or at
 * another version, their declared rights granted with them (it is Allkin's
 * own code), never uninstalled, never offered by a catalogue. The ids are
 * NATIVE_PLUGIN_IDS (plugins-store.ts); a folder missing here is logged and
 * left alone.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installPluginFromDirectory } from "./plugins-repo.js";
import { loadPlugin, NATIVE_PLUGIN_IDS, parsePluginManifest, savePluginSettings } from "./plugins-store.js";

export const BUNDLED_PLUGINS_DIR = fileURLToPath(new URL("../plugins", import.meta.url));

function bundledDir(id: string): string {
  return join(BUNDLED_PLUGINS_DIR, id);
}

/** The version Allkin ships for this built-in tool, or null without a folder. */
export function bundledPluginVersion(id: string): string | null {
  try {
    return parsePluginManifest(JSON.parse(readFileSync(join(bundledDir(id), "plugin.json"), "utf-8"))).version;
  } catch {
    return null;
  }
}

/** Every right the tool declares: it is Allkin's own code, nothing to ask. */
function grantDeclaredRights(id: string): void {
  const manifest = loadPlugin(id)?.manifest;
  if (manifest) savePluginSettings(id, { grants: manifest.permissions.map((p) => p.id) });
}

/**
 * Puts the built-in tools in place: one missing, or at another version than
 * Allkin's copy, is installed from the folder. Returns the ids installed or
 * replaced; `onInstalled` is called for each (its agent, if any, is set up
 * there). A failure is logged and left for the next start.
 */
export function provisionBundledPlugins(onInstalled?: (id: string) => void): string[] {
  const done: string[] = [];
  for (const id of NATIVE_PLUGIN_IDS) {
    const source = bundledDir(id);
    const version = existsSync(source) ? bundledPluginVersion(id) : null;
    if (!version) {
      console.error(`[plugins] built-in tool ${id}: no folder in ${BUNDLED_PLUGINS_DIR}`);
      continue;
    }
    const installed = loadPlugin(id)?.manifest?.version ?? null;
    if (installed === version) continue;
    try {
      installPluginFromDirectory(id, source);
      grantDeclaredRights(id);
      done.push(id);
      onInstalled?.(id);
      console.log(`[plugins] built-in tool ${id} ${installed ? `${installed} → ${version}` : version} (shipped with Allkin)`);
    } catch (error) {
      console.error(`[plugins] unable to put the built-in tool ${id} in place:`, error instanceof Error ? error.message : error);
    }
  }
  return done;
}

/** Installs a built-in tool again from Allkin's copy, whatever its state
 *  here (Reinstall on the Tools page). Settings and rights stay. */
export function reinstallBundledPlugin(id: string): { previousVersion?: string; version: string } {
  const result = installPluginFromDirectory(id, bundledDir(id));
  grantDeclaredRights(id);
  return result;
}
