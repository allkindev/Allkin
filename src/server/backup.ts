import { createWriteStream, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ZipArchive } from "archiver";
import type { Response } from "express";
import { AGENTS_DIR, ALLKIN_DIR } from "../config.js";
import { README_NAME, holdsSecrets, secretFile, walkContents, type ContentFile, type ContentPart } from "../backup-contents.js";
import { currentLanguage, t, tn } from "../i18n.js";
import { currentActor, logEvent } from "../journal.js";

/**
 * Backup: a ZIP archive of ~/.allkin, sent to the browser as a stream.
 *
 * Nothing is written on the disk on the way — the archive is built and sent
 * at the same time, so there is no temporary file to clean when the download
 * is cut.
 *
 * The archive holds everything Allkin keeps in its data folder but what
 * backup-contents.ts leaves out, in three parts that have neither the same
 * weight nor the same worth: the essentials, the files (of the agents, of the
 * shared folder, of the integrations) and the attachments. The secrets (API
 * key, tokens, hashes of the password and of the unlock code) only leave the
 * machine when the user asks for them.
 */

export interface BackupOptions {
  data: boolean;
  uploads: boolean;
  secrets: boolean;
  /**
   * Une partie seulement, pour les grosses installations : une archive de
   * plusieurs gigaoctets qui s'interrompt au milieu se reprend depuis zéro —
   * trois archives plus petites, non.
   *   all      everything the options ask for (default);
   *   core     everything but the files and the attachments;
   *   data     the files only: agents, shared folder, integrations;
   *   uploads  the attachments only.
   */
  part?: BackupPart;
}

export type BackupPart = "all" | "core" | "data" | "uploads";

/* Ce qui est déjà compressé ne gagne rien à l'être une seconde fois — et sur
   des gigaoctets de photos ou de vidéos, la compression est ce qui coûte le
   plus de temps. Ces fichiers sont simplement rangés (méthode STORE). */
const ALREADY_COMPRESSED = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "mp3", "m4a", "aac", "ogg", "opus", "flac",
  "mp4", "m4v", "mov", "mkv", "webm", "avi", "zip", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar",
  "pdf", "docx", "xlsx", "pptx", "odt", "ods", "epub", "woff", "woff2",
]);

function isAlreadyCompressed(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && ALREADY_COMPRESSED.has(name.slice(dot + 1).toLowerCase());
}

/* ZIP ne dépasse 4 Go qu'avec l'extension ZIP64. La bibliothèque la pose
   d'elle-même quand elle en voit le besoin, mais tard ; au-delà de ce seuil
   estimé, on l'impose dès le départ — tous les décompresseurs actuels la lisent. */
const ZIP64_THRESHOLD = 3.5 * 1024 ** 3;

/* ---- Dernière sauvegarde téléchargée ----
   Notée à la fin d'un envoi complet : c'est ce que la page (et l'accueil)
   rappelle — « dernière sauvegarde il y a 12 jours ». Le serveur ne garde
   aucune archive, seulement ce souvenir. */
const BACKUP_STATE_PATH = join(ALLKIN_DIR, "backup-state.json");

export interface LastBackup {
  at: string;
  bytes: number;
  part: BackupPart;
  data: boolean;
  uploads: boolean;
  secrets: boolean;
}

export function readLastBackup(): LastBackup | null {
  try {
    return JSON.parse(readFileSync(BACKUP_STATE_PATH, "utf-8")) as LastBackup;
  } catch {
    return null;
  }
}

export interface SectionStats {
  files: number;
  bytes: number;
}

const REDACTED = "__retiré-de-la-sauvegarde__";

/**
 * What never leaves without "include the secrets", in config.json, in a
 * service and in an agent's agent.json: any text whose key ENDS with one of
 * these words, at any depth — apiKey, oauthToken, gatewayToken, engine.token,
 * providers.<id>.token, webPasswordHash, webInitialPassword, clientSecret,
 * webhookToken… A list of names forgot the ones added after it was written;
 * a field that only describes where a token is read (tokenUrl, tokenHeader)
 * does not end that way and stays. The values of a service's `extraHeaders`
 * go too (see redactExtraHeaders): that is where a key its API wants in a
 * header of its own is kept.
 */
const SECRET_KEY = /(token|secret|password|apikey|hash)$/i;

function redactSecrets(value: unknown, underSecretKey = false): unknown {
  if (typeof value === "string") return underSecretKey && value ? REDACTED : value;
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, underSecretKey));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        redactSecrets(child, underSecretKey || SECRET_KEY.test(key)),
      ])
    );
  }
  return value;
}

/** Headers that say how to talk, not who is talking: they stay in a backup. */
const PLAIN_HEADERS = new Set(["accept", "accept-language", "content-type", "user-agent"]);

function redactExtraHeaders(parsed: unknown): void {
  const headers = (parsed as { extraHeaders?: unknown } | null)?.extraHeaders;
  if (!headers || typeof headers !== "object") return;
  for (const [name, value] of Object.entries(headers)) {
    if (value && !PLAIN_HEADERS.has(name.toLowerCase())) (headers as Record<string, unknown>)[name] = REDACTED;
  }
}

/** A JSON file without its secrets. Null when it cannot be read: better a
 *  backup without that file than a key sent out by accident. */
function redactedJson(abs: string): string | null {
  try {
    const parsed = redactSecrets(JSON.parse(readFileSync(abs, "utf-8")));
    redactExtraHeaders(parsed);
    return JSON.stringify(parsed, null, 2) + "\n";
  } catch {
    return null;
  }
}

function stats(files: ContentFile[]): SectionStats {
  return { files: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0) };
}

/** What each part weighs, whether the user takes it or not: the Backup
 *  window shows the cost of an option before it is switched on. */
export function backupSummary(files: ContentFile[] = walkContents()): {
  sections: Record<ContentPart, SectionStats>;
  agents: number;
  generatedAt: string;
  lastBackup: LastBackup | null;
} {
  const of = (part: ContentPart) => stats(files.filter((file) => file.part === part));
  return {
    sections: { core: of("core"), data: of("data"), uploads: of("uploads") },
    agents: existsSync(AGENTS_DIR)
      ? readdirSync(AGENTS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).length
      : 0,
    generatedAt: new Date().toISOString(),
    lastBackup: readLastBackup(),
  };
}

/**
 * The line restore.ts reads the archive by. The rest of the read-me is written
 * for a human, in the language in force: nothing may be decided on its wording.
 */
export const BACKUP_MARKER = "allkin-backup:";

function readme(options: BackupOptions, summary: ReturnType<typeof backupSummary>, part: BackupPart = "all"): string {
  const now = new Date();
  return [
    t("server.backup.readme.title"),
    t("server.backup.readme.created", { date: now.toLocaleString(currentLanguage()) }),
    ...(part === "core" ? [t("server.backup.readme.part.core")] : []),
    ...(part === "data" ? [t("server.backup.readme.part.data")] : []),
    ...(part === "uploads" ? [t("server.backup.readme.part.uploads")] : []),
    "",
    t("server.backup.readme.contents"),
    tn("server.backup.readme.everything", summary.agents),
    options.data ? t("server.backup.readme.agentFiles.included") : t("server.backup.readme.agentFiles.excluded"),
    options.uploads ? t("server.backup.readme.uploads.included") : t("server.backup.readme.uploads.excluded"),
    t("server.backup.readme.config"),
    "",
    t("server.backup.readme.leftOut"),
    "",
    options.secrets
      ? t("server.backup.readme.secretsWarning")
      : t("server.backup.readme.secretsRemoved", { marker: REDACTED }),
    "",
    t("server.backup.readme.restore"),
    "",
    `${BACKUP_MARKER} part=${part} created=${now.toISOString()}`,
    "",
  ].join("\n");
}

const PART_SUFFIX: Record<BackupPart, string> = { all: "", core: "-1-essentiel", data: "-2-fichiers", uploads: "-3-pieces-jointes" };

export function backupFilename(part: BackupPart = "all"): string {
  const now = new Date();
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
  return `allkin-sauvegarde-${stamp}${PART_SUFFIX[part]}.zip`;
}

/** Where an archive goes, and what to do once it is complete. */
interface ArchiveTarget {
  output: NodeJS.WritableStream;
  /** Called with an error when the archive fails half-way. */
  fail(error: Error): void;
}

/** Remembers a complete backup: the page and the home screen recall it. */
function rememberBackup(last: LastBackup): void {
  try {
    writeFileSync(BACKUP_STATE_PATH, JSON.stringify(last, null, 2) + "\n", { mode: 0o600 });
  } catch {
    // Le souvenir est accessoire : l'archive, elle, est faite.
  }
}

/**
 * Construit l'archive et la pousse dans la réponse. Les en-têtes sont posés
 * ici : en cas d'erreur en cours de flux, la réponse est détruite plutôt que
 * complétée — un ZIP tronqué mais annoncé comme complet serait pire.
 */
export function streamBackup(res: Response, options: BackupOptions): void {
  const part = options.part ?? "all";
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${backupFilename(part)}"`);
  // Une archive assemblée à la volée n'a pas de longueur connue d'avance, et
  // rien ici ne gagne à être mis en cache.
  res.setHeader("Cache-Control", "no-store");
  const built = buildArchive({ output: res, fail: (err) => res.destroy(err) }, options);
  // Who asked, read now: the end of the stream comes later.
  const actor = currentActor();
  // Envoi complet : on s'en souvient. Une coupure en route ne compte pas.
  res.on("finish", () => {
    if (!built.complete()) return;
    const last = built.last();
    rememberBackup(last);
    // A copy of the secrets left the machine: said louder.
    logEvent("backup.downloaded", {
      actor,
      level: last.secrets ? "warning" : "info",
      data: { part: last.part, data: last.data, uploads: last.uploads, secrets: last.secrets, bytes: last.bytes },
    });
  });
}

/**
 * Writes a complete backup (every part the options ask for) to `path`.
 * Resolves with its size once the file is closed; a failure removes the
 * partial file, so that nothing half-written looks like a backup.
 */
export function writeBackupFile(path: string, options: BackupOptions): Promise<LastBackup> {
  return new Promise((resolve, reject) => {
    const partial = `${path}.partial`;
    const output = createWriteStream(partial, { mode: 0o600 });
    let failed = false;
    const fail = (error: Error) => {
      if (failed) return;
      failed = true;
      output.destroy();
      rmSync(partial, { force: true });
      reject(error);
    };
    output.on("error", fail);
    const built = buildArchive({ output, fail }, options);
    output.on("close", () => {
      if (failed) return;
      if (!built.complete()) return fail(new Error("archive incomplete"));
      renameSync(partial, path);
      const last = built.last();
      rememberBackup(last);
      resolve(last);
    });
  });
}

/** Builds the archive into `target`. */
function buildArchive(target: ArchiveTarget, options: BackupOptions): { complete(): boolean; last(): LastBackup } {
  const files = walkContents();
  const summary = backupSummary(files);
  const part = options.part ?? "all";
  const withCore = part === "all" || part === "core";
  const withData = part === "data" || (part === "all" && options.data);
  const withUploads = part === "uploads" || (part === "all" && options.uploads);
  const taken = (file: ContentFile): boolean =>
    file.part === "core" ? withCore : file.part === "data" ? withData : withUploads;

  const estimate =
    (withCore ? summary.sections.core.bytes : 0) +
    (withData ? summary.sections.data.bytes : 0) +
    (withUploads ? summary.sections.uploads.bytes : 0);

  // zlib's default level: the .jsonl of the conversations already compress
  // very well, and pushing it would cost CPU at each download for a few
  // per cent.
  const archive = new ZipArchive({ forceZip64: estimate > ZIP64_THRESHOLD });
  archive.on("warning", () => {
    // A file gone on the way: the archive stays valid without it.
  });
  archive.on("error", (err: Error) => target.fail(err));
  archive.pipe(target.output);

  let complete = false;
  archive.on("end", () => (complete = true));
  const result = {
    complete: () => complete,
    last: (): LastBackup => ({
      at: new Date().toISOString(),
      bytes: archive.pointer(),
      part,
      data: withData,
      uploads: withUploads,
      secrets: withCore && options.secrets,
    }),
  };

  archive.append(readme({ ...options, data: withData, uploads: withUploads }, summary, part), { name: README_NAME });

  for (const file of files) {
    if (!taken(file)) continue;
    if (!options.secrets) {
      // A key kept as a file of its own stays on the machine.
      if (secretFile(file.rel)) continue;
      if (holdsSecrets(file.rel)) {
        const redacted = redactedJson(file.abs);
        if (redacted !== null) archive.append(redacted, { name: file.rel });
        continue;
      }
    }
    // `store` per entry is read by the zip module; only archiver's types
    // leave it out for file().
    archive.file(file.abs, { name: file.rel, store: isAlreadyCompressed(file.rel) } as Parameters<typeof archive.file>[1]);
  }

  void archive.finalize();
  return result;
}
