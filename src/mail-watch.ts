/**
 * Mail that arrives, as an event of the journal (2026-11-30).
 *
 * An action may wait for a mail: "when a mail arrives, wake this agent". The
 * journal is the only source of events an action knows (server/actions.ts),
 * so the arrival becomes a line there — `mail.received`, about the service —
 * and the action starts through the one runner, with every guard of an
 * action on an event.
 *
 * WHAT IS WATCHED. Only the mailboxes an action waits on: the services whose
 * definition is a mailbox (IMAP) or Gmail, named by such an action — or all
 * of them when one waits for any mailbox. No action, no look: nothing is
 * polled for nobody.
 *
 * HOW. Every two minutes the inbox is asked what came since a mark kept in
 * ~/.allkin/mail-watch.json — an IMAP folder's next uid, Gmail's history
 * mark. A first look takes the mark and reports nothing: the mail already
 * there is not news. The line carries how many messages came and their ids
 * in the mailbox; never a sender, a subject nor a word of them — the agent
 * reads them through the service, with its own rights.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR, ensureAllkinDir } from "./config.js";
import { listEventTriggers } from "./event-triggers-store.js";
import { gmailNewMail } from "./gmail-api.js";
import { logEvent } from "./journal.js";
import { MAIL_EVENT } from "./journal-events.js";
import { imapNewMail } from "./mail-transport.js";
import { getService, listServices, PROVIDER_PRESETS, type ServiceConnection } from "./services-store.js";

export const MAIL_WATCH_PATH = join(ALLKIN_DIR, "mail-watch.json");

const INTERVAL_MS = 120_000;
const FIRST_LOOK_MS = 20_000;
/** The ids a line names; `count` says how many came. */
const IDS_MAX = 20;

/** By service: its mark, and when it was taken. */
type Marks = Record<string, { mark: string; at: string }>;

function readMarks(): Marks {
  try {
    const raw = JSON.parse(readFileSync(MAIL_WATCH_PATH, "utf-8")) as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Marks) : {};
  } catch {
    return {};
  }
}

function writeMarks(marks: Marks): void {
  ensureAllkinDir();
  const aside = `${MAIL_WATCH_PATH}.${process.pid}.tmp`;
  writeFileSync(aside, JSON.stringify(marks, null, 2) + "\n", { mode: 0o600 });
  renameSync(aside, MAIL_WATCH_PATH);
}

/** Whether a service is a mailbox the watch knows how to read. */
export function isMailbox(provider: string): boolean {
  const preset = PROVIDER_PRESETS[provider];
  return Boolean(preset?.mail || preset?.gmail);
}

/** The mailboxes some action waits on. */
function watched(): ServiceConnection[] {
  const waiting = listEventTriggers().filter((trigger) => trigger.event.type === MAIL_EVENT);
  if (waiting.length === 0) return [];
  const any = waiting.some((trigger) => trigger.event.target?.kind !== "service");
  const named = new Set(waiting.map((trigger) => trigger.event.target?.id).filter(Boolean));
  return listServices()
    .filter((service) => isMailbox(service.provider) && !service.paused && service.status !== "pending" && (any || named.has(service.id)))
    .map((service) => getService(service.id))
    .filter((service): service is ServiceConnection => service !== undefined);
}

const failing = new Set<string>();
let looking = false;

/** One look at the mailboxes some action waits on. */
export async function lookForMail(): Promise<void> {
  if (looking) return;
  looking = true;
  try {
    const services = watched();
    const marks = readMarks();
    let changed = false;
    // A mailbox nobody waits on any more loses its mark: watched again later,
    // it starts from then, not from the day it was left.
    for (const id of Object.keys(marks)) {
      if (!services.some((service) => service.id === id)) {
        delete marks[id];
        failing.delete(id);
        changed = true;
      }
    }
    for (const service of services) {
      const preset = PROVIDER_PRESETS[service.provider];
      try {
        const known = marks[service.id]?.mark;
        const found = preset?.mail ? await imapNewMail(service, preset.mail, known) : await gmailNewMail(service, known);
        if (failing.delete(service.id)) console.log(`[mail-watch] "${service.label}" answers again.`);
        if (found.mark !== known) {
          marks[service.id] = { mark: found.mark, at: new Date().toISOString() };
          changed = true;
        }
        if (found.ids.length > 0) {
          logEvent(MAIL_EVENT, {
            target: { kind: "service", id: service.id, name: service.label },
            data: { count: found.ids.length, ids: found.ids.slice(0, IDS_MAX).join(","), mailbox: "INBOX" },
          });
        }
      } catch (error) {
        // Said once per failure, not every two minutes.
        if (!failing.has(service.id)) {
          failing.add(service.id);
          console.error(`[mail-watch] "${service.label}" not read: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    if (changed) writeMarks(marks);
  } catch (error) {
    console.error(`[mail-watch] ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    looking = false;
  }
}

let timer: NodeJS.Timeout | null = null;

/** Starts the watch: to call once the server answers. */
export function startMailWatch(): void {
  if (timer) return;
  setTimeout(() => void lookForMail(), FIRST_LOOK_MS).unref();
  timer = setInterval(() => void lookForMail(), INTERVAL_MS);
  timer.unref();
}
