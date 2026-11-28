/**
 * Retention of archived conversations (preference `keepArchivedDays`).
 *
 * Off by default: nothing Allkin keeps disappears unless the user asked for
 * it. When a duration is chosen, an archived conversation untouched for
 * longer is deleted for good — with its attachments — unless it holds a
 * message the user flagged: a flag says "keep this".
 *
 * The same sweep prunes the event log (`journalKeepDays`, a year by default:
 * see journal.ts).
 */
import { readdirSync, rmSync, rmdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { UPLOADS_DIR } from "../config.js";
import { deleteSessionPermanently, listAgents, listSessions, readFlags } from "../agents-store.js";
import { agentDataDir } from "../agent-data.js";
import { SCREENSHOTS_DIR_NAME } from "../computers-protocol.js";
import { pruneJournal } from "../journal.js";
import { preferences } from "../preferences.js";

const CHECK_EVERY_MS = 6 * 3_600_000;
const FIRST_CHECK_MS = 5 * 60_000;

/** Deletes what is past the retention; returns how many conversations went. */
export function applyRetention(): number {
  const days = preferences().keepArchivedDays;
  if (!days) return 0;
  const cutoff = Date.now() - days * 24 * 3_600_000;
  let deleted = 0;
  for (const agent of listAgents()) {
    const flagged = new Set(readFlags(agent.id).map((flag) => flag.sessionId));
    for (const session of listSessions(agent.id)) {
      if (session.status !== "closed" || flagged.has(session.id)) continue;
      if (Date.parse(session.updatedAt) >= cutoff) continue;
      deleteSessionPermanently(agent.id, session.id);
      rmSync(join(UPLOADS_DIR, agent.id, session.id), { recursive: true, force: true });
      deleted++;
    }
  }
  if (deleted) console.log(`[retention] ${deleted} archived conversation(s) older than ${days} days deleted.`);
  return deleted;
}

/** Deletes the screenshots of the user's computers older than the retention
 *  (`screenshotKeepDays`): one file per capture, in day folders. Returns how many went. */
export function pruneScreenshots(): number {
  const days = preferences().screenshotKeepDays;
  if (!days) return 0;
  const cutoff = Date.now() - days * 24 * 3_600_000;
  let deleted = 0;
  for (const agent of listAgents()) {
    const root = join(agentDataDir(agent.id), SCREENSHOTS_DIR_NAME);
    let dayFolders: string[];
    try {
      dayFolders = readdirSync(root);
    } catch {
      continue;
    }
    for (const day of dayFolders) {
      const folder = join(root, day);
      let files: string[];
      try {
        files = readdirSync(folder);
      } catch {
        continue;
      }
      for (const file of files) {
        const path = join(folder, file);
        try {
          if (statSync(path).mtimeMs < cutoff) {
            rmSync(path, { force: true });
            deleted++;
          }
        } catch {
          // Gone meanwhile.
        }
      }
      try {
        rmdirSync(folder);
      } catch {
        // Not empty, or gone: fine either way.
      }
    }
  }
  if (deleted) console.log(`[retention] ${deleted} screenshot(s) older than ${days} days deleted.`);
  return deleted;
}

let timer: NodeJS.Timeout | null = null;

export function startRetention(): void {
  if (timer) return;
  const run = () => {
    try {
      applyRetention();
    } catch (error) {
      console.error("[retention] failed:", error);
    }
    try {
      pruneJournal(preferences().journalKeepDays);
    } catch (error) {
      console.error("[retention] journal not pruned:", error);
    }
    try {
      pruneScreenshots();
    } catch (error) {
      console.error("[retention] screenshots not pruned:", error);
    }
  };
  setTimeout(run, FIRST_CHECK_MS).unref();
  timer = setInterval(run, CHECK_EVERY_MS);
  timer.unref();
}
