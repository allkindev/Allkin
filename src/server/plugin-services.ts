/**
 * Services de plugins : un processus par plugin autorisé, lancé par Allkin,
 * arrêté avec lui.
 *
 * LANCEMENT
 * ---------
 * Aucun shell : `service.command` et `service.args` du manifeste partent tels
 * quels. Une commande qui commence par « ./ » est cherchée dans le dossier du
 * plugin, les autres dans le PATH. Le répertoire de travail est le dossier du
 * plugin.
 *
 * Le processus reçoit sa configuration par l'environnement :
 *   ALLKIN_PLUGIN_ID, ALLKIN_PLUGIN_DIR, ALLKIN_PLUGIN_DATA
 *   ALLKIN_PLUGIN_SETTINGS   tous les réglages, en JSON
 *   PLUGIN_<CLÉ>             chaque réglage, clé en majuscules
 *   PORT, ALLKIN_PLUGIN_BASE_PATH   quand le plugin sert une interface web
 *   ALLKIN_SOCKET, ALLKIN_DIR       only with the "agents" right: the Unix
 *                                   socket of Allkin (same protocol as the
 *                                   CLI: attach, message, approvals) and the
 *                                   data folder — what a bridge to a chat
 *                                   network needs to make an agent talk
 *
 * Changer un réglage suppose donc un redémarrage : c'est ce que fait la route
 * d'enregistrement quand le service tournait.
 *
 * PLANTAGES
 * ---------
 * Un service qui meurt sans qu'on l'ait arrêté est relancé, avec une attente
 * qui double. Cinq morts de suite en moins de 30 s chacune et on abandonne :
 * relancer indéfiniment un programme qui ne démarre pas ne fait que remplir le
 * journal.
 */
import { ensureShareDir, pluginShareDir } from "../share.js";
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readSync, renameSync, statSync, writeSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { addNotification } from "../notifications-store.js";
import { ALLKIN_DIR, SOCKET_PATH } from "../config.js";
import { t } from "../i18n.js";
import {
  effectiveValues,
  listPlugins,
  loadPlugin,
  pluginDataDir,
  pluginWebPort,
  serviceBlockers,
  PluginError,
} from "../plugins-store.js";

export type PluginServiceState = "stopped" | "running" | "restarting" | "crashed";

export interface PluginServiceStatus {
  state: PluginServiceState;
  pid?: number;
  startedAt?: string;
  lastExit?: { code: number | null; signal: string | null; at: string };
  lastError?: string;
}

interface Entry {
  child?: ChildProcess;
  status: PluginServiceStatus;
  /** Arrêt demandé : la sortie qui suit n'est pas un plantage. */
  stopping: boolean;
  crashes: number;
  retryTimer?: NodeJS.Timeout;
}

const MAX_CRASHES = 5;
const HEALTHY_AFTER_MS = 30_000;
const STOP_GRACE_MS = 5_000;
/** Au-delà, le journal est renommé en service.log.1 au prochain lancement. */
const LOG_ROTATE_BYTES = 2_000_000;

const entries = new Map<string, Entry>();

function entryOf(id: string): Entry {
  let entry = entries.get(id);
  if (!entry) {
    entry = { status: { state: "stopped" }, stopping: false, crashes: 0 };
    entries.set(id, entry);
  }
  return entry;
}

export function pluginServiceStatus(id: string): PluginServiceStatus {
  return { ...entryOf(id).status };
}

export function pluginLogPath(id: string): string {
  return join(pluginDataDir(id), "service.log");
}

function openLog(id: string): number {
  const dataDir = pluginDataDir(id);
  mkdirSync(join(dataDir, "data"), { recursive: true, mode: 0o700 });
  const path = pluginLogPath(id);
  try {
    if (statSync(path).size > LOG_ROTATE_BYTES) renameSync(path, `${path}.1`);
  } catch {
    // Pas encore de journal.
  }
  return openSync(path, "a", 0o600);
}

function logLine(fd: number, text: string): void {
  try {
    writeSync(fd, `[allkin ${new Date().toISOString()}] ${text}\n`);
  } catch {
    // Journal fermé entre-temps : rien d'utile à faire.
  }
}

/** Les dernières lignes du journal, pour la page du plugin. */
export function readPluginLogTail(id: string, maxBytes = 16_000): string {
  const path = pluginLogPath(id);
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fd = openSync(path, "r");
    readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString("utf-8");
    // Un début tronqué au milieu d'une ligne se lit mal : on le retire.
    return size > maxBytes ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Démarre le service. Lève PluginError si quelque chose l'en empêche. */
/** Le service a planté pour de bon : l'utilisateur doit le savoir, il ne
 *  repartira pas seul. */
function notifyCrashed(id: string, message: string | undefined): void {
  let name = id;
  try {
    name = loadPlugin(id)?.manifest?.name || id;
  } catch {
    // Plugin illisible : son identifiant suffira.
  }
  addNotification({
    kind: "plugin_crashed",
    level: "error",
    title: t("server.pluginServices.crashed.title", { name }),
    body: message,
    target: { view: "plugins", pluginId: id },
    key: `plugin:${id}`,
  });
}

export function startPluginService(id: string): PluginServiceStatus {
  const plugin = loadPlugin(id);
  if (!plugin) throw new PluginError(t("server.pluginServices.notFound"), 404);
  const blockers = serviceBlockers(plugin);
  if (blockers.length) throw new PluginError(blockers.join(" "), 409);

  const entry = entryOf(id);
  if (entry.child) return pluginServiceStatus(id);
  clearTimeout(entry.retryTimer);
  entry.retryTimer = undefined;
  entry.stopping = false;

  const manifest = plugin.manifest!;
  const service = manifest.service!;
  const values = effectiveValues(manifest, plugin.settings);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...service.env,
    ALLKIN_PLUGIN_ID: id,
    ALLKIN_PLUGIN_DIR: plugin.dir,
    ALLKIN_PLUGIN_DATA: join(pluginDataDir(id), "data"),
    // The folder every agent and plugin shares, and the one this plugin may
    // own in it — named after it, created by the plugin if it wants one.
    ALLKIN_SHARE: ensureShareDir(),
    ALLKIN_PLUGIN_SHARE: pluginShareDir(id),
    ALLKIN_PLUGIN_SETTINGS: JSON.stringify(values),
  };
  // Allkin n'a aucune raison de transmettre sa propre clé aux plugins — nor
  // the token of the provider or of the Anthropic account, which its service
  // may carry in its environment as well.
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) delete env[name];
  // The socket hands over the agents entirely: only a plugin granted the
  // "agents" right learns where it is.
  if (plugin.settings.grants.includes("agents")) {
    env.ALLKIN_SOCKET = SOCKET_PATH;
    env.ALLKIN_DIR = ALLKIN_DIR;
  }
  for (const [key, value] of Object.entries(values)) env[`PLUGIN_${key.toUpperCase()}`] = String(value);
  const port = pluginWebPort(plugin);
  if (port !== undefined) {
    env.PORT = String(port);
    env.ALLKIN_PLUGIN_BASE_PATH = `/plugins/${id}/web/`;
  }

  // « node » désigne le Node qui fait tourner Allkin : le PATH d'une unité
  // systemd ne contient pas forcément celui qu'a installé nvm.
  const command =
    service.command === "node"
      ? process.execPath
      : service.command.startsWith("./") || service.command.startsWith("../")
        ? resolve(plugin.dir, service.command)
        : service.command;
  if (isAbsolute(command) && !command.startsWith(plugin.dir + "/") && service.command.startsWith(".")) {
    throw new PluginError(t("server.pluginServices.commandOutside"));
  }

  const log = openLog(id);
  logLine(log, `starting: ${[command, ...service.args].join(" ")}`);

  const child = spawn(command, service.args, {
    cwd: plugin.dir,
    env,
    stdio: ["ignore", log, log],
    // Son propre groupe : l'arrêt doit emporter aussi ce que le service a lancé.
    detached: true,
  });
  const startedAt = Date.now();
  entry.child = child;
  entry.status = { state: "running", pid: child.pid, startedAt: new Date(startedAt).toISOString() };

  const finish = (code: number | null, signal: string | null, error?: Error) => {
    if (entry.child !== child) return;
    entry.child = undefined;
    const at = new Date().toISOString();
    if (error) logLine(log, `unable to start the service: ${error.message}`);
    else logLine(log, `stopped (code ${code ?? "—"}, signal ${signal ?? "—"})`);
    closeSync(log);

    const lastExit = { code, signal, at };
    if (entry.stopping) {
      entry.status = { state: "stopped", lastExit };
      return;
    }
    entry.crashes = Date.now() - startedAt < HEALTHY_AFTER_MS ? entry.crashes + 1 : 1;
    const lastError = error
      ? `${error.message}.`
      : signal
        ? t("server.pluginServices.exitedSignal", { code: code ?? "—", signal })
        : t("server.pluginServices.exited", { code: code ?? "—" });
    if (entry.crashes >= MAX_CRASHES) {
      entry.status = {
        state: "crashed",
        lastExit,
        lastError: t("server.pluginServices.gaveUp", { error: lastError, count: MAX_CRASHES }),
      };
      notifyCrashed(id, entry.status.lastError);
      return;
    }
    const delay = Math.min(1000 * 2 ** entry.crashes, 60_000);
    entry.status = { state: "restarting", lastExit, lastError };
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = undefined;
      try {
        startPluginService(id);
      } catch (e) {
        entry.status = { state: "crashed", lastExit, lastError: (e as Error).message };
        notifyCrashed(id, (e as Error).message);
      }
    }, delay);
  };
  child.once("error", (error) => finish(null, null, error));
  child.once("exit", (code, signal) => finish(code, signal));

  return pluginServiceStatus(id);
}

/** Arrête le service (SIGTERM au groupe, SIGKILL après 5 s). Résout à la sortie. */
export function stopPluginService(id: string): Promise<PluginServiceStatus> {
  const entry = entryOf(id);
  clearTimeout(entry.retryTimer);
  entry.retryTimer = undefined;
  entry.crashes = 0;
  const child = entry.child;
  if (!child || child.pid === undefined) {
    if (entry.status.state !== "running") entry.status = { ...entry.status, state: "stopped", lastError: undefined };
    return Promise.resolve(pluginServiceStatus(id));
  }
  entry.stopping = true;
  return new Promise((done) => {
    const killTimer = setTimeout(() => signalGroup(child.pid!, "SIGKILL"), STOP_GRACE_MS);
    child.once("exit", () => {
      clearTimeout(killTimer);
      // Laisse le gestionnaire « exit » de startPluginService écrire le statut.
      setImmediate(() => done(pluginServiceStatus(id)));
    });
    signalGroup(child.pid!, "SIGTERM");
  });
}

export async function restartPluginService(id: string): Promise<PluginServiceStatus> {
  await stopPluginService(id);
  return startPluginService(id);
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Déjà mort.
    }
  }
}

/** Au démarrage d'Allkin : relance chaque service autorisé et prêt. */
export function startAllowedPluginServices(): void {
  for (const plugin of listPlugins()) {
    if (!plugin.manifest?.service || !plugin.settings.serviceAllowed) continue;
    if (serviceBlockers(plugin).length) {
      console.warn(`[plugins] ${plugin.id} not started: ${serviceBlockers(plugin).join(" ")}`);
      continue;
    }
    try {
      startPluginService(plugin.id);
      console.log(`[plugins] service ${plugin.id} started`);
    } catch (error) {
      console.warn(`[plugins] ${plugin.id}: ${(error as Error).message}`);
    }
  }
}

/** À l'arrêt d'Allkin : les services partent avec lui. Synchrone — on est
 *  dans un gestionnaire de signal, juste avant process.exit. */
export function stopAllPluginServices(): void {
  for (const [, entry] of entries) {
    clearTimeout(entry.retryTimer);
    if (entry.child?.pid !== undefined) {
      entry.stopping = true;
      signalGroup(entry.child.pid, "SIGTERM");
    }
  }
}
