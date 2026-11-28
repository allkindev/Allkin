/**
 * Automatic backups: Allkin writes an archive of itself on a schedule, on this
 * machine, and keeps the latest ones (Backup window, preference `autoBackup`).
 *
 * They protect from a mistake — an agent deleted, a file overwritten, a bad
 * restore — not from the loss of the disk: they live next to what they save.
 * The page says so, and the downloaded backup remains the one that leaves the
 * machine.
 *
 * The archives are the same as the downloaded ones (see backup.ts), written
 * outside ~/.allkin so that a backup never contains the previous ones and a
 * restore never touches them.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { errorDetails, logEvent } from "../journal.js";
import { preferences } from "../preferences.js";
import { AUTO_BACKUP_DIR } from "../profiles.js";
import { writeBackupFile } from "./backup.js";

// The folder of the profile in use: it is exchanged with the profile (profiles.ts).
export { AUTO_BACKUP_DIR };

const FILE_PATTERN = /^allkin-auto-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})\.zip$/;
const PERIOD_MS = { daily: 24 * 3_600_000, weekly: 7 * 24 * 3_600_000 } as const;
/** A backup a little early is better than one skipped: the check runs every
 *  quarter of an hour, and the service may have restarted in between. */
const SLACK_MS = 45 * 60_000;
const CHECK_EVERY_MS = 15 * 60_000;
const FIRST_CHECK_MS = 3 * 60_000;

export interface AutoBackupFile {
  name: string;
  bytes: number;
  at: string;
}

let running: Promise<AutoBackupFile> | null = null;
let lastError: { at: string; message: string } | null = null;

/** The archives kept, newest first. */
export function listAutoBackups(): AutoBackupFile[] {
  if (!existsSync(AUTO_BACKUP_DIR)) return [];
  return readdirSync(AUTO_BACKUP_DIR)
    .filter((name) => FILE_PATTERN.test(name))
    .map((name) => {
      const st = statSync(join(AUTO_BACKUP_DIR, name));
      return { name, bytes: st.size, at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** The path of a kept archive, or undefined for a name that is not one. */
export function autoBackupPath(name: string): string | undefined {
  if (!FILE_PATTERN.test(name)) return undefined;
  const path = join(AUTO_BACKUP_DIR, name);
  return existsSync(path) ? path : undefined;
}

export function autoBackupStatus() {
  return { dir: AUTO_BACKUP_DIR, running: running !== null, lastError, files: listAutoBackups() };
}

function fileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `allkin-auto-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`;
}

/** Deletes the oldest archives beyond the number to keep. */
function prune(keep: number): void {
  for (const file of listAutoBackups().slice(keep)) {
    rmSync(join(AUTO_BACKUP_DIR, file.name), { force: true });
  }
}

/** Writes an archive now, whatever the schedule ("Back up now" button). */
export function runAutoBackup(): Promise<AutoBackupFile> {
  if (running) return running;
  const settings = preferences().autoBackup;
  running = (async () => {
    try {
      mkdirSync(AUTO_BACKUP_DIR, { recursive: true, mode: 0o700 });
      const name = fileName(new Date());
      const last = await writeBackupFile(join(AUTO_BACKUP_DIR, name), {
        data: settings.data,
        uploads: settings.uploads,
        secrets: settings.secrets,
      });
      lastError = null;
      prune(settings.keep);
      console.log(`[backup] automatic backup written: ${name} (${last.bytes} bytes).`);
      // Signed by the request ("Back up now"), or Allkin's own on its schedule.
      logEvent("backup.written", {
        level: last.secrets ? "warning" : "info",
        data: { file: name, bytes: last.bytes, data: last.data, uploads: last.uploads, secrets: last.secrets },
      });
      return { name, bytes: last.bytes, at: last.at };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = { at: new Date().toISOString(), message };
      console.error(`[backup] automatic backup failed: ${message}`);
      logEvent("backup.failed", { data: errorDetails(error) });
      throw error;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Runs a backup when the last one is older than the chosen frequency. */
function checkSchedule(): void {
  const { frequency } = preferences().autoBackup;
  if (frequency === "off" || running) return;
  const newest = listAutoBackups()[0];
  if (newest && Date.now() - Date.parse(newest.at) < PERIOD_MS[frequency] - SLACK_MS) return;
  runAutoBackup().catch(() => {
    // Kept in lastError, shown in the Backup window.
  });
}

let timer: NodeJS.Timeout | null = null;

/** Starts the schedule. The frequency is read at each check: a change in the
 *  interface applies without restarting. */
export function startAutoBackup(): void {
  if (timer) return;
  setTimeout(checkSchedule, FIRST_CHECK_MS).unref();
  timer = setInterval(checkSchedule, CHECK_EVERY_MS);
  timer.unref();
}
