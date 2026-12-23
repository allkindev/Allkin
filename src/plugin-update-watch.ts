/**
 * Mises à jour de plugins : une notification par nouvelle version disponible,
 * avec « Ignorer » et « Installer » directement dedans (voir buildNotifRow
 * dans web/app.js).
 *
 * Le catalogue est relu au démarrage puis toutes les six heures, et chaque
 * fois que la page Plugins le demande. Une version donnée n'est annoncée
 * qu'une fois : lue ou effacée, sa notification ne revient pas ; ignorée, elle
 * est retenue dans plugin-data/updates.json et ne sera plus proposée —
 * la version suivante, elle, le sera.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { addNotification, listNotifications, removeNotificationsWhere } from "./notifications-store.js";
import { fetchPluginCatalogue, type PluginCatalogue } from "./plugins-repo.js";
import { provisionBundledPlugins } from "./bundled-plugins.js";
import { skillsOfCatalogue, syncSkillsFromCatalogue } from "./skills-repo.js";
import { compareVersions, listPlugins, isNativePlugin } from "./plugins-store.js";
import { t } from "./i18n.js";

/** { ignored: {id: version}, announced: {id: version} } */
const STATE_PATH = join(ALLKIN_DIR, "plugin-data", "updates.json");
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 30 * 1000;
/* Second passage peu après : les fichiers bruts de GitHub restent en cache
   quelques minutes chez eux — une publication faite juste avant un
   redémarrage passerait sinon inaperçue jusqu'au tour suivant. */
const SECOND_CHECK_DELAY_MS = 10 * 60 * 1000;

const keyOf = (pluginId: string, version: string) => `plugin-update:${pluginId}@${version}`;
const keyPrefix = (pluginId: string) => `plugin-update:${pluginId}@`;

interface WatchState {
  /** Versions écartées par « Ignorer ». */
  ignored: Record<string, string>;
  /** Versions déjà annoncées : lue ou effacée, une annonce ne revient pas. */
  announced: Record<string, string>;
  /** The last time a check replaced installed skills, and which ones. */
  skills?: { at: string; ids: string[] };
}

function readState(): WatchState {
  try {
    const parsed = JSON.parse(readFileSync(STATE_PATH, "utf-8")) as Partial<WatchState>;
    return { ignored: parsed.ignored ?? {}, announced: parsed.announced ?? {}, ...(Array.isArray(parsed.skills?.ids) ? { skills: parsed.skills } : {}) };
  } catch {
    return { ignored: {}, announced: {} };
  }
}

function writeState(state: WatchState): void {
  mkdirSync(join(ALLKIN_DIR, "plugin-data"), { recursive: true, mode: 0o700 });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
}

/** Ne plus proposer cette version de ce plugin, et retirer sa notification. */
export function ignorePluginUpdate(pluginId: string, version: string): void {
  const state = readState();
  state.ignored[pluginId] = version;
  writeState(state);
  removeNotificationsWhere((n) => n.key === keyOf(pluginId, version));
}

/** The version of this plugin set aside with "Ignore", if any. */
export function ignoredPluginUpdate(pluginId: string): string | undefined {
  return readState().ignored[pluginId];
}

/** Keeps which skills a check has just replaced: the Updates window says it. */
export function recordSkillUpdates(ids: readonly string[]): void {
  if (ids.length === 0) return;
  writeState({ ...readState(), skills: { at: new Date().toISOString(), ids: [...ids] } });
}

export function lastSkillUpdates(): { at: string; ids: string[] } | null {
  return readState().skills ?? null;
}

/** Le plugin vient d'être mis à jour (ou désinstallé) : ses annonces tombent. */
export function clearPluginUpdateNotifications(pluginId: string): void {
  removeNotificationsWhere((n) => Boolean(n.key?.startsWith(keyPrefix(pluginId))));
}

/** Compare ce qui est installé au catalogue, et annonce ce qui est nouveau. */
export function notifyPluginUpdates(catalogue: PluginCatalogue): void {
  const state = readState();
  const known = new Set(listNotifications().map((n) => n.key).filter(Boolean));
  let changed = false;
  const entries = new Map(catalogue.plugins.map((e) => [e.id, e]));
  for (const plugin of listPlugins()) {
    const installed = plugin.manifest?.version;
    const entry = entries.get(plugin.id);
    if (!installed || !entry) continue;
    // A built-in tool comes with Allkin: a catalogue still listing it (a
    // cache from before 2026-10-12) says nothing about it.
    if (isNativePlugin(plugin.id)) continue;
    // Up to date, or ahead of the catalogue (installed from another
    // repository): nothing left to announce.
    if (compareVersions(entry.version, installed) <= 0) {
      clearPluginUpdateNotifications(plugin.id);
      continue;
    }
    if (
      state.ignored[plugin.id] === entry.version ||
      state.announced[plugin.id] === entry.version ||
      known.has(keyOf(plugin.id, entry.version))
    ) {
      continue;
    }
    // Une version plus récente remplace l'annonce d'une précédente.
    clearPluginUpdateNotifications(plugin.id);
    addNotification({
      kind: "plugin_update",
      level: "info",
      title: t("server.pluginUpdates.title", { name: entry.name }),
      body: t("server.pluginUpdates.body", { version: entry.version, installed }),
      target: { view: "plugins", pluginId: plugin.id },
      plugin: { id: plugin.id, name: entry.name, version: entry.version },
      key: keyOf(plugin.id, entry.version),
    });
    state.announced[plugin.id] = entry.version;
    changed = true;
  }
  if (changed) writeState(state);
}

/** Called with each built-in tool installed by a check (its agent, if any, is set up there). */
let onNativeInstalled: ((id: string) => void) | undefined;

export async function checkPluginUpdates(): Promise<void> {
  // The built-in tools are always there: one missing comes back from
  // Allkin's own copy, with or without the network.
  provisionBundledPlugins(onNativeInstalled);
  try {
    const catalogue = await fetchPluginCatalogue({ refresh: true });
    notifyPluginUpdates(catalogue);
    // Every skill of the repositories comes here on its own (2026-10-14): a
    // new one, or a newer version, arrives with this check. The agents that
    // own a replaced one read its new text at their next start.
    recordSkillUpdates((await syncSkillsFromCatalogue(skillsOfCatalogue(catalogue))).updated);
  } catch (error) {
    // Hors ligne, dépôt injoignable : on réessaiera au prochain passage.
    console.error("[plugins] unable to check for updates:", error instanceof Error ? error.message : error);
  }
}

let started = false;

export function startPluginUpdateWatch(nativeInstalled?: (id: string) => void): void {
  if (started) return;
  started = true;
  onNativeInstalled = nativeInstalled;
  setTimeout(() => void checkPluginUpdates(), FIRST_CHECK_DELAY_MS).unref();
  setTimeout(() => void checkPluginUpdates(), SECOND_CHECK_DELAY_MS).unref();
  setInterval(() => void checkPluginUpdates(), CHECK_EVERY_MS).unref();
}
