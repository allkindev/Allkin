/**
 * What a backup holds: everything Allkin keeps in its data folder, but what
 * is listed here (2026-11-25, the owner's decision).
 *
 * One list, read by the backup (server/backup.ts) and by the restore
 * (server/restore.ts). Until that day the archive followed a list of what to
 * take, kept by hand in two places, and every file added since missed it:
 * the shortcuts, the home layout, the actions on an event, the integrations.
 * The rule is turned over: a new file is saved by default, and only what has
 * a reason to stay out is named — here, with its reason.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { SCREENSHOTS_DIR_NAME } from "./computers-protocol.js";
import { GOALS_FILE } from "./goals-store.js";

/** The three weights of an archive: the essentials, the files, the attachments. */
export type ContentPart = "core" | "data" | "uploads";

/** The read-me of an archive, at its root: written by the backup, never restored. */
export const README_NAME = "LISEZMOI.txt";

/** At the root of the data folder: never in an archive, and why. */
const ROOT_LEFT_OUT = new Map<string, string>([
  ["allkin.sock", "the server's socket"],
  ["serve.log", "a log of the server"],
  ["sessions.json", "the devices signed in: one signs in again, and it is a secret"],
  ["cache", "downloaded again when needed"],
  ["Trash", "what the user deleted"],
  ["work-file-undo", "the way back of a turn under way"],
  ["update-check.json", "the last look for an update"],
  ["backup-state.json", "the date of the last backup of this machine"],
  ["account-status.json", "what the AI providers said last: asked again"],
  ["system-history.json", "a week of this machine's curves"],
  ["firewall-trial.json", "a firewall rule being tried on this machine"],
  ["remote-actions.json", "the commands the site sent this machine"],
  ["mail-watch.json", "where the watch of each mailbox stands: taken again, or old mail would be news"],
  ["automations", "retired on 2026-10-16"],
  ["profile.json", "the name of this profile on this machine (profiles.ts)"],
]);

/** Inside an integration's data: what it builds again at its first start
 *  (the standard: "a plugin with npm dependencies installs them itself"). */
const REBUILT = new Set(["runtime", "node_modules", ".venv", "venv", "__pycache__"]);

/**
 * The part of an archive a file belongs to, or null when it never leaves.
 * `rel` is relative to the data folder, with `/` separators.
 */
export function contentPart(rel: string): ContentPart | null {
  const parts = rel.split("/");
  const [root, second, third] = parts;
  // A hidden name at the root is not Allkin's: it writes none.
  if (!root || root.startsWith(".") || ROOT_LEFT_OUT.has(root)) return null;
  if (root === "uploads") return "uploads";
  if (root === "share") return "data";
  if (root === "agents") {
    // The agent's own Chrome: the sessions it holds on the sites (2026-11-04:
    // "out of a backup in clear").
    if (third === "browser") return null;
    // A goal under way is this machine's: given back by a restore, it would
    // start the agent by itself.
    if (third === GOALS_FILE) return null;
    // The search index of a library (library/search.ts): built again from its files.
    if (third === "library-index.sqlite" || third === "library-index.sqlite-wal" || third === "library-index.sqlite-shm") return null;
    if (third === "data") {
      // The screenshots of the user's computers: kept a few days on the
      // machine, never in an archive (2026-10-28).
      return parts[3] === SCREENSHOTS_DIR_NAME ? null : "data";
    }
    return "core";
  }
  if (root === "plugin-data") {
    if (second === "updates.json") return null; // the last look for updates
    if (third === "trash" || third === "service.log") return null; // old versions, a log
    if (third === "data") return parts.slice(3).some((part) => REBUILT.has(part)) ? null : "data";
    return "core";
  }
  return "core";
}

/** config.json is the machine's: saved for the record, never restored
 *  (2026-11-25). */
export function neverRestored(rel: string): boolean {
  return rel === "config.json";
}

/** True for what a restore may write: what a backup may hold, but the
 *  read-me and what is never restored. */
export function restorable(rel: string): boolean {
  return rel !== README_NAME && contentPart(rel) !== null && !neverRestored(rel);
}

/** The JSON files whose secrets are taken out of an archive made without
 *  them, and given back from the machine's own at a restore. */
export function holdsSecrets(rel: string): boolean {
  return (
    rel === "config.json" ||
    rel === "event-triggers.json" ||
    /^services\/.+\.json$/.test(rel) ||
    /^agents\/[^/]+\/agent\.json$/.test(rel) ||
    /^plugin-data\/.+\.json$/.test(rel)
  );
}

/** A key an integration keeps as a file of its own: out of an archive made
 *  without the secrets. */
export function secretFile(rel: string): boolean {
  return /^plugin-data\/.+\.(key|pem)$/i.test(rel);
}

export interface ContentFile {
  abs: string;
  /** Relative to the data folder, with `/` separators: its name in the archive. */
  rel: string;
  size: number;
  part: ContentPart;
}

/**
 * Every ordinary file a backup may hold. Symbolic links are ignored
 * (isFile() is false for them): a backup neither follows a link out of the
 * data folder nor loops on itself. A folder that is left out is not entered.
 */
export function walkContents(): ContentFile[] {
  if (!existsSync(ALLKIN_DIR)) return [];
  const out: ContentFile[] = [];
  const stack: string[] = [""];
  while (stack.length > 0) {
    const rel = stack.pop() as string;
    const abs = rel ? join(ALLKIN_DIR, rel) : ALLKIN_DIR;
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      continue; // gone or unreadable: it does not stop the backup
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        // Left out whole when a file inside it would be.
        if (contentPart(`${childRel}/_`) !== null) stack.push(childRel);
      } else if (entry.isFile()) {
        const part = contentPart(childRel);
        if (part === null) continue;
        try {
          out.push({ abs: join(ALLKIN_DIR, childRel), rel: childRel, size: statSync(join(ALLKIN_DIR, childRel)).size, part });
        } catch {
          // Gone between the listing and the stat: simply absent.
        }
      }
    }
  }
  return out;
}
