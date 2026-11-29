/**
 * Everything Allkin keeps for one installation, inside and outside its data
 * folder — the one list read by every guard that keeps an agent out of
 * Allkin's own files (read-system-tool.ts, work-folder.ts).
 *
 * A place Allkin starts keeping outside ~/.allkin joins this list in the same
 * change: until 2026-11-29 the profiles at rest, the files a restore sets
 * aside and the private folder were named by one guard and not by another,
 * and a read-only tool reached copies of every secret through them.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { PRIVATE_DIR } from "./private-dir.js";

/** The profiles at rest: whole data folders, each with its private folder (profiles.ts). */
export const PROFILES_DIR = join(homedir(), ".allkin-profiles");
/** The automatic backups: copies of ~/.allkin (server/auto-backup.ts). */
export const AUTO_BACKUP_DIR = join(homedir(), ".allkin-backups");
/** What a restore replaced, set aside, and the archive it was given (server/restore.ts). */
export const RESTORE_DIR = join(homedir(), ".allkin-restauration");
/** The key that signs the catalogues, on the machine that publishes them. */
export const SIGNING_DIR = join(homedir(), ".allkin-signing");

/** The places themselves; whatever is under one is out of reach with it. */
export function allkinPlaces(): string[] {
  return [ALLKIN_DIR, PROFILES_DIR, AUTO_BACKUP_DIR, RESTORE_DIR, PRIVATE_DIR, SIGNING_DIR];
}
