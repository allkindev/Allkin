/**
 * The explorer of the machine, read only.
 *
 * A window on the disk, as the user Allkin runs as sees it — since
 * 2026-10-20 the whole file system, no longer ~/.allkin alone —: nothing is
 * written, deleted or renamed through here. It opens on ~/.allkin. Its bar
 * switches it to normal mode: the machine is then changed through the routes
 * of an agent's files, under the scope `allkin`, with the safeguards of
 * allkin-files.ts — the normal mode is not this file's.
 *
 * A path is absolute ("/etc/hosts"); "~" is the home of that user; a path
 * with neither is read from ~/.allkin, as the windows and the shortcuts made
 * before the whole file system was reachable wrote it. The answers give the
 * absolute path back, which the interface keeps.
 *
 * Out of reach (allkinLock): the content of the secrets, of the system's files
 * and of what is neither a file nor a folder — listed, never served. What the
 * system does not let that user read is listed too, marked "noRead".
 */
import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { dataErrorText } from "../agent-data.js";
import { allkinLocker, type AllkinEntryLock } from "../allkin-files.js";
import { ALLKIN_DIR } from "../config.js";
import { t } from "../i18n.js";

export class AllkinFsError extends Error {}

export interface AllkinFsEntry {
  name: string;
  type: "file" | "dir";
  size: number;
  modifiedAt: string;
  /** What keeps the item out of reach, or "noRead" when the system refuses
   *  to read it (allkin-files.ts). */
  lock?: AllkinEntryLock;
}

/** The absolute path a path of the explorer names (see the head of this file). */
export function resolveAllkinPath(path: string): string {
  const given = (path ?? "").trim();
  if (given.includes("\0")) throw new AllkinFsError(t("server.fs.invalidPath"));
  const absolute = given.startsWith("/")
    ? resolve(given)
    : given === "~" || given.startsWith("~/")
      ? resolve(homedir(), given.slice(2))
      : resolve(ALLKIN_DIR, given);
  if (!existsSync(absolute)) throw new AllkinFsError(t("server.fs.notFound"));
  return absolute;
}

export function listAllkinEntries(absolute: string): AllkinFsEntry[] {
  if (!statSync(absolute).isDirectory()) throw new AllkinFsError(t("server.fs.notAFolder"));
  let found;
  try {
    found = readdirSync(absolute, { withFileTypes: true });
  } catch (error) {
    throw new AllkinFsError(dataErrorText(error));
  }
  // The lock of each item, the places out of reach read once.
  const lockOf = allkinLocker();
  return found
    .map((entry): AllkinFsEntry | null => {
      const child = join(absolute, entry.name);
      // A link to nothing is listed as itself; an item gone meanwhile is not.
      let stat;
      try {
        stat = statSync(child);
      } catch {
        try {
          stat = lstatSync(child);
        } catch {
          return null;
        }
      }
      const lock = lockOf(child, stat.isDirectory());
      return {
        name: entry.name,
        type: stat.isDirectory() ? "dir" : "file",
        size: stat.isDirectory() ? 0 : stat.size,
        modifiedAt: stat.mtime.toISOString(),
        ...(lock ? { lock } : {}),
      };
    })
    .filter((entry): entry is AllkinFsEntry => entry !== null)
    // Folders first, then by name: the order of a file manager.
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
}
