/**
 * Restauration d'une sauvegarde depuis l'interface (archives de 2 Go au plus —
 * au-delà, la page donne la marche à suivre à la main, en SFTP).
 *
 * Trois temps :
 *   1. RÉCEPTION  l'archive arrive par morceaux (quelques Mo chacun) et
 *                 s'écrit dans ~/.allkin-restauration/. Aucune requête ne dure
 *                 longtemps, et un morceau raté se renvoie seul.
 *   2. EXAMEN     on lit son sommaire : est-ce bien une sauvegarde Allkin ?
 *                 De quand, combien d'agents, avec ou sans secrets ? Rien n'est
 *                 touché tant que l'utilisateur n'a pas confirmé.
 *   3. APPLICATION les agents sont arrêtés, chaque fichier que l'archive va
 *                 remplacer est d'abord mis de côté (~/.allkin-restauration/
 *                 avant-<date>/), puis l'archive est décompressée par-dessus
 *                 ~/.allkin. Allkin redémarre ensuite.
 *
 * Ce que l'archive ne contient pas est conservé : un agent créé après la
 * sauvegarde reste là. Et une archive faite SANS les secrets ne les efface
 * pas : là où elle porte le marqueur de retrait, la valeur actuelle est gardée.
 *
 * What may be written is what a backup may hold (backup-contents.ts), but
 * config.json: it is the machine's, and only the groups of it the user ticks
 * in the review are taken (config-groups.ts; 2026-11-26, the owner's decision,
 * after "never restored" the day before).
 *
 * The same archive may also fill another data folder than this machine's: a
 * new profile (profiles.ts). Nothing is stopped nor set aside then.
 */
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, statfsSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import type { IncomingMessage } from "node:http";
import { ALLKIN_DIR } from "../config.js";
import { README_NAME, holdsSecrets, neverRestored, restorable } from "../backup-contents.js";
import { isConfigGroup, offeredConfigGroups, withConfigGroups, type ConfigGroupId, type ConfigGroupOffer } from "../config-groups.js";
import { currentLanguage, t } from "../i18n.js";
import { BACKUP_MARKER } from "./backup.js";
import { errorDetails, logEvent } from "../journal.js";
import { extractZipEntry, readZipEntries, readZipEntryText, ZipError, type ZipEntry } from "../zip-reader.js";

export class RestoreError extends Error {}

/** Au-delà, la restauration se fait à la main (voir la page Sauvegarde). */
export const RESTORE_MAX_BYTES = 2 * 1024 ** 3;
/** Un morceau d'envoi, au plus. */
export const RESTORE_CHUNK_MAX = 16 * 1024 * 1024;

const REDACTED = "__retiré-de-la-sauvegarde__";

/** A day of the event log (journal.ts). */
const JOURNAL_DAY = /^journal\/\d{4}-\d{2}-\d{2}\.jsonl$/;

/* Hors de ~/.allkin : l'archive reçue ne doit pas finir dans la prochaine
   sauvegarde, et les fichiers mis de côté doivent survivre à la restauration. */
export const RESTORE_DIR = join(dirname(ALLKIN_DIR), ".allkin-restauration");
const UPLOAD_PATH = join(RESTORE_DIR, "archive.zip");

/** The destination of an entry, guaranteed under the data folder being filled. */
function safeTarget(name: string, root: string = ALLKIN_DIR): string {
  if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
    throw new RestoreError(t("server.restore.pathRefused", { name }));
  }
  const target = normalize(join(root, name));
  if (!target.startsWith(root + sep)) throw new RestoreError(t("server.restore.pathRefused", { name }));
  return target;
}

/* ---- 1. Réception ------------------------------------------------------- */

export function uploadedBytes(): number {
  try {
    return statSync(UPLOAD_PATH).size;
  } catch {
    return 0;
  }
}

/**
 * Ajoute un morceau à l'archive en cours de réception. `offset` doit être la
 * taille déjà reçue : un morceau rejoué (réseau) ou manquant est refusé, et le
 * navigateur sait d'où reprendre.
 */
export async function receiveChunk(req: IncomingMessage, offset: number, total: number): Promise<number> {
  if (!Number.isFinite(total) || total <= 0) throw new RestoreError(t("server.restore.sizeUnknown"));
  if (total > RESTORE_MAX_BYTES) {
    throw new RestoreError(t("server.restore.tooBig"));
  }
  mkdirSync(RESTORE_DIR, { recursive: true, mode: 0o700 });
  if (offset === 0) {
    rmSync(UPLOAD_PATH, { force: true });
    // Il faut de quoi recevoir l'archive ET la décompresser.
    const fs = statfsSync(RESTORE_DIR);
    const free = fs.bavail * fs.bsize;
    if (free < total * 3) {
      throw new RestoreError(
        t("server.restore.diskFull", { free: Math.round(free / 1024 ** 2), needed: Math.round((total * 3) / 1024 ** 2) })
      );
    }
  }
  if (offset !== uploadedBytes()) throw new RestoreError(t("server.restore.outOfSequence", { received: offset, expected: uploadedBytes() }));

  const fd = openSync(UPLOAD_PATH, offset === 0 ? "w" : "a", 0o600);
  let received = 0;
  try {
    for await (const chunk of req) {
      const buf = chunk as Buffer;
      received += buf.length;
      if (received > RESTORE_CHUNK_MAX || offset + received > total) throw new RestoreError(t("server.restore.chunkTooBig"));
      writeSync(fd, buf);
    }
  } finally {
    closeSync(fd);
  }
  return offset + received;
}

export function discardUpload(): void {
  rmSync(UPLOAD_PATH, { force: true });
}

/* ---- 2. Examen ---------------------------------------------------------- */

export interface RestorePreview {
  bytes: number;
  files: number;
  uncompressed: number;
  createdAt: string | null;
  part: string | null;
  agents: string[];
  /** The integrations the archive brings: their code runs on this machine. */
  plugins: string[];
  /** True when the archive holds a config.json. */
  hasConfig: boolean;
  /** The groups of that config.json the user may take, each with the fact
   *  that tells it apart (config-groups.ts). None is taken unasked. */
  config: ConfigGroupOffer[];
  secrets: boolean;
  skipped: number;
}

const PART_NUMBERS: Record<string, number> = { core: 1, data: 2, uploads: 3 };

/**
 * What the read-me of the archive says about it. The read-me is written in the
 * language of the installation that made the backup: only its marker line
 * (BACKUP_MARKER) is read. Archives made before that line existed were always
 * in French, and are still recognised by their fixed French lines.
 */
function describeReadme(text: string): { isBackup: boolean; createdAt: string | null; part: string | null } {
  const marker = text.split("\n").find((line) => line.startsWith(BACKUP_MARKER));
  if (marker) {
    const created = new Date(marker.match(/\bcreated=(\S+)/)?.[1] ?? "");
    const number = PART_NUMBERS[marker.match(/\bpart=(\w+)/)?.[1] ?? ""];
    return {
      isBackup: true,
      createdAt: Number.isNaN(created.getTime()) ? null : created.toLocaleString(currentLanguage()),
      part: number ? t("server.restore.part", { number, total: 3 }) : null,
    };
  }
  const legacyPart = text.match(/^Partie (\d) sur (\d)/m);
  return {
    isBackup: text.startsWith("Sauvegarde Allkin"),
    createdAt: text.match(/^Créée le (.+)$/m)?.[1] ?? null,
    part: legacyPart ? t("server.restore.part", { number: legacyPart[1], total: legacyPart[2] }) : null,
  };
}

export async function inspectUpload(): Promise<RestorePreview> {
  if (!existsSync(UPLOAD_PATH)) throw new RestoreError(t("server.restore.noArchive"));
  let entries: ZipEntry[];
  try {
    entries = readZipEntries(UPLOAD_PATH);
  } catch (error) {
    throw new RestoreError(error instanceof ZipError ? error.message : t("server.restore.unreadable"));
  }
  const readme = entries.find((e) => e.name === README_NAME);
  const readmeText = readme ? await readZipEntryText(UPLOAD_PATH, readme).catch(() => "") : "";
  const files = entries.filter((e) => !e.isDirectory && restorable(e.name));
  const described = describeReadme(readmeText);
  if (!described.isBackup && !files.some((e) => e.name.startsWith("agents/"))) {
    throw new RestoreError(t("server.restore.notABackup"));
  }
  for (const e of files) safeTarget(e.name); // refuse tout chemin douteux dès l'examen

  const named = (pattern: RegExp): string[] => [
    ...new Set(files.map((e) => e.name.match(pattern)?.[1]).filter((x): x is string => Boolean(x))),
  ];
  const agents = named(/^agents\/([^/]+)\//);
  // Read to know whether the archive was made with its secrets, and what of
  // it may be taken; written only by the groups the user ticks.
  const config = entries.find((e) => !e.isDirectory && e.name === "config.json");
  let secrets = false;
  let offers: ConfigGroupOffer[] = [];
  if (config) {
    const text = await readZipEntryText(UPLOAD_PATH, config).catch(() => "");
    secrets = Boolean(text) && !text.includes(REDACTED);
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        // The link to an Allkin account is its token: an archive made
        // without the secrets has nothing of it to give.
        offers = offeredConfigGroups(parsed as Record<string, unknown>).filter((offer) => offer.id !== "allkinAccount" || secrets);
      }
    } catch {
      // Unreadable: nothing of it is offered.
    }
  }
  return {
    bytes: uploadedBytes(),
    files: files.length,
    uncompressed: files.reduce((n, e) => n + e.size, 0),
    createdAt: described.createdAt,
    part: described.part,
    agents,
    plugins: named(/^plugins\/([^/]+)\//),
    hasConfig: Boolean(config),
    config: offers,
    secrets,
    skipped: entries.filter((e) => !e.isDirectory && !restorable(e.name) && e.name !== README_NAME && !neverRestored(e.name)).length,
  };
}

/* ---- 3. Application ----------------------------------------------------- */

export interface RestoreProgress {
  state: "idle" | "running" | "done" | "error";
  done: number;
  total: number;
  error?: string;
  savedTo?: string;
}

let progress: RestoreProgress = { state: "idle", done: 0, total: 0 };

export function restoreProgress(): RestoreProgress {
  return progress;
}

/** Puts the machine's own secrets back where the archive carries the
 *  marker. `previous` is the file the archive replaced, when there was one:
 *  without it the markers still go — never left as values. */
function keepCurrentSecrets(target: string, previous: string): void {
  try {
    const restored: unknown = JSON.parse(readFileSync(target, "utf-8"));
    let current: unknown;
    try {
      current = existsSync(previous) ? JSON.parse(readFileSync(previous, "utf-8")) : undefined;
    } catch {
      current = undefined;
    }
    if (mergeCurrentSecrets(restored, current)) {
      const fd = openSync(target, "w", 0o600);
      try {
        writeSync(fd, JSON.stringify(restored, null, 2) + "\n");
      } finally {
        closeSync(fd);
      }
    }
  } catch {
    // Not JSON: left as the archive gives it.
  }
}

/** A removed secret takes the value in place on this machine, or goes when
 *  there is none: the marker is never left as a value — it is public, and a
 *  webhook whose key it became would open to anyone. */
function currentSecret(here: unknown): string | undefined {
  return typeof here === "string" && here !== REDACTED ? here : undefined;
}

/** What this machine holds for an entry of a restored list: the one with the
 *  same `id` when the entries carry one, else the one at the same place. */
function counterpart(item: unknown, index: number, current: unknown): unknown {
  if (!Array.isArray(current)) return undefined;
  const id = item && typeof item === "object" ? (item as { id?: unknown }).id : undefined;
  if (id === undefined) return current[index];
  return current.find((one) => one && typeof one === "object" && (one as { id?: unknown }).id === id);
}

/** At any depth, as backup.ts removes them, in objects and in lists. True if
 *  a removed secret was met. */
function mergeCurrentSecrets(restored: unknown, current: unknown): boolean {
  let changed = false;
  if (Array.isArray(restored)) {
    for (let index = restored.length - 1; index >= 0; index--) {
      const value: unknown = restored[index];
      if (value === REDACTED) {
        const kept = currentSecret(counterpart(value, index, current));
        if (kept !== undefined) restored[index] = kept;
        else restored.splice(index, 1);
        changed = true;
      } else if (mergeCurrentSecrets(value, counterpart(value, index, current))) {
        changed = true;
      }
    }
    return changed;
  }
  if (!restored || typeof restored !== "object") return false;
  const record = restored as Record<string, unknown>;
  const here = current && typeof current === "object" && !Array.isArray(current) ? (current as Record<string, unknown>) : {};
  for (const [key, value] of Object.entries(record)) {
    if (value === REDACTED) {
      const kept = currentSecret(here[key]);
      if (kept !== undefined) record[key] = kept;
      else delete record[key];
      changed = true;
    } else if (mergeCurrentSecrets(value, here[key])) {
      changed = true;
    }
  }
  return changed;
}

export interface ApplyOptions {
  /** The groups of the archive's config.json to take (config-groups.ts). */
  config?: readonly unknown[];
  /** Another data folder to fill instead of this machine's: a new profile
   *  (profiles.ts). It already holds its config.json; nothing is set aside. */
  into?: string;
  /** Called when the restore fails, with why. */
  onFailed?: (message: string) => void;
}

function readJsonObject(path: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Takes the ticked groups of the archive's config.json into the one of the
 * data folder being filled. A secret the archive was made without takes this
 * machine's own, or goes. The file in place is copied aside first.
 */
async function takeConfigGroups(root: string, groups: readonly ConfigGroupId[], savedTo: string | undefined): Promise<void> {
  if (groups.length === 0) return;
  const entry = readZipEntries(UPLOAD_PATH).find((e) => !e.isDirectory && e.name === "config.json");
  if (!entry) return;
  const archived: unknown = JSON.parse(await readZipEntryText(UPLOAD_PATH, entry));
  if (!archived || typeof archived !== "object" || Array.isArray(archived)) return;
  const target = join(root, "config.json");
  const current = readJsonObject(target);
  // The link to an Allkin account is its token: without it, nothing to take.
  const linked = (archived as { allkinAccount?: { token?: unknown } }).allkinAccount?.token;
  const taken = groups.filter((id) => id !== "allkinAccount" || (typeof linked === "string" && linked !== REDACTED));
  mergeCurrentSecrets(archived, current);
  const next = withConfigGroups(current, archived as Record<string, unknown>, taken);
  if (savedTo && existsSync(target)) {
    mkdirSync(savedTo, { recursive: true, mode: 0o700 });
    copyFileSync(target, join(savedTo, "config.json"));
  }
  const tmp = `${target}.restore`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, target);
}

/**
 * Applique l'archive reçue. `beforeWrite` arrête les agents (ils écrivent dans
 * ~/.allkin). Rend la main tout de suite : l'avancement se lit par
 * restoreProgress(), et `onDone` est appelé à la fin (pour redémarrer).
 */
export function applyUpload(beforeWrite: () => void, onDone: () => void, options: ApplyOptions = {}): void {
  if (progress.state === "running") throw new RestoreError(t("server.restore.alreadyRunning"));
  if (!existsSync(UPLOAD_PATH)) throw new RestoreError(t("server.restore.noArchive"));
  const root = options.into ?? ALLKIN_DIR;
  const groups = [...new Set((options.config ?? []).filter(isConfigGroup))];
  const entries = readZipEntries(UPLOAD_PATH).filter(
    // A day of the journal this machine already holds stays as written here:
    // the journal is never rewritten, a restore only gives back missing days.
    (e) => !e.isDirectory && restorable(e.name) && !(JOURNAL_DAY.test(e.name) && existsSync(safeTarget(e.name, root))),
  );
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  // A new profile replaces nothing: there is nothing to set aside.
  const savedTo = options.into ? undefined : join(RESTORE_DIR, `avant-${stamp}`);
  progress = { state: "running", done: 0, total: entries.length, ...(savedTo ? { savedTo } : {}) };

  void (async () => {
    try {
      beforeWrite();
      for (const entry of entries) {
        const target = safeTarget(entry.name, root);
        // What this machine holds at that place: set aside, and where a
        // removed secret is taken from.
        let previous = options.into ? join(ALLKIN_DIR, entry.name) : target;
        if (savedTo && existsSync(target)) {
          previous = join(savedTo, entry.name);
          mkdirSync(dirname(previous), { recursive: true, mode: 0o700 });
          renameSync(target, previous);
        }
        await extractZipEntry(UPLOAD_PATH, entry, target, { keepExecutable: true });
        if (holdsSecrets(entry.name)) keepCurrentSecrets(target, previous);
        progress.done++;
      }
      await takeConfigGroups(root, groups, savedTo);
      discardUpload();
      progress.state = "done";
      // Signed by whoever applied it (this runs in the request's context).
      if (!options.into) logEvent("restore.applied", { data: { files: entries.length, savedTo, config: groups.join(",") } });
      onDone();
    } catch (error) {
      progress = {
        ...progress,
        state: "error",
        error: savedTo
          ? t("server.restore.failed", { error: error instanceof Error ? error.message : String(error), folder: savedTo })
          : error instanceof Error
            ? error.message
            : String(error),
      };
      logEvent("restore.failed", { data: { ...errorDetails(error), files: progress.done, ...(savedTo ? { savedTo } : {}) } });
      options.onFailed?.(error instanceof Error ? error.message : String(error));
    }
  })();
}
