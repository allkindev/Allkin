/**
 * The files of the machine, as the explorer of Allkin shows them (2026-10-20).
 *
 * The explorer opens on ~/.allkin and reaches the whole file system: what the
 * user Allkin runs as may read. It goes through sudo for one file only, when
 * the user asks for it: "Edit as root" (allkin-admin.ts). It is read only
 * by default (server/allkin-fs.ts serves that view); its bar switches it to
 * normal mode, one setting for the whole installation (the preference
 * explorerWritable). The machine is then handled as the data/ of a reserved
 * scope, ALLKIN_SCOPE, in place of an agent id, like the shared folder
 * (share.ts): agentDataDir("allkin") is "/", so the routes
 * /api/agents/allkin/data/*, the file explorer, the editors and archives work
 * on it unchanged; its bin is ~/.allkin/Trash/. No agent may take the id
 * (RESERVED_AGENT_NAMES, agents-store.ts).
 *
 * resolveDataPath (agent-data.ts) asks allkinRefusal() about every path of the
 * scope, and the read-only view asks allkinLock(). Whatever the mode, out of
 * reach:
 *   · the secrets — Allkin's own (config.json, sessions.json and services/ of
 *     ~/.allkin), the key that signs the catalogues (~/.allkin-signing/), the
 *     session of Claude Code (~/.claude/.credentials.json), and the folders of
 *     SSH and GPG keys (.ssh, .gnupg) —, by their place and by their names in
 *     any home; the machine's own, which root reads — the passwords
 *     (/etc/shadow), its private keys (SSH, TLS, WireGuard, Tailscale), the
 *     keys of its networks —; and the usual places of credentials in a home
 *     (.netrc, .git-credentials, .aws, .docker, .kube…): their names are
 *     listed, their content is never read, and they are never changed;
 *   · the files of the system — /proc, /sys, /dev — and what is neither a file
 *     nor a folder (a socket such as allkin.sock, a pipe, a device): listed,
 *     never opened nor changed;
 *   · a folder that holds any of them, taken as a whole: never copied,
 *     archived nor downloaded — what it holds would leave with it —, never
 *     moved nor deleted.
 * Beyond them, the system decides: what the user Allkin runs as may not read
 * is listed with "noRead" (allkinLocker) and refused by the disk; a file it
 * may not write opens read only in its editor (allkinReadOnly) — but where
 * the user asks to edit it as root, which reads and writes that file through
 * sudo, the safeguards above still asked first.
 * And a change needs the normal mode, and never touches the event log,
 * ~/.allkin/journal/: it is read, its lines are never rewritten nor deleted
 * (journal.ts) — nor the rules of sudo (/etc/sudoers, /etc/sudoers.d/): a
 * mistake there would cut Allkin off root's rights; they are changed with
 * visudo, which checks them.
 *
 * Each change leaves a line in the journal (explorer.changed), each refused
 * change too (explorer.refused). Nothing runs from here (script-run.ts), no
 * HTML page is shown as a page — its scripts would read what sits beside it
 * (server/html-preview.ts) —, and no agent reaches the scope: an agent's
 * tools work in its own folder and in the shared one.
 */
import { accessSync, constants, existsSync, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { ALLKIN_DIR, JOURNAL_DIR } from "./config.js";
import { t, type MessageKey } from "./i18n.js";
import { logEvent, type JournalTarget } from "./journal.js";
import { preferences } from "./preferences.js";
import { adminAvailable } from "./allkin-admin.js";

/** The id that designates the files of the machine where an agent id is expected. */
export const ALLKIN_SCOPE = "allkin";

/** The root of the scope: the whole file system. */
export const ALLKIN_ROOT = sep;

/** The bin of the explorer: what it deletes goes there, from any folder. */
export const ALLKIN_BIN = join(ALLKIN_DIR, "Trash");

/** What keeps an item out of reach, whatever the mode: "journal" and
 *  "sudoers" are read, never changed. */
export type AllkinLock = "secret" | "system" | "special" | "journal" | "sudoers";

/** A change, as the journal names a refused one. */
export type AllkinChange = "write" | "mkdir" | "upload" | "delete" | "move" | "copy" | "archive" | "extract" | "empty";

/** A change done, as the journal names it: a deletion is "bin" (moved to the
 *  bin) or "erase" (deleted from the bin, for good). */
export type AllkinAction = Exclude<AllkinChange, "delete"> | "bin" | "erase";

/** The machine's secrets, which root reads ("Edit as root"): its users'
 *  passwords, its private keys, the keys of its networks. */
const SYSTEM_SECRETS = [
  "/etc/shadow",
  "/etc/shadow-",
  "/etc/gshadow",
  "/etc/gshadow-",
  "/etc/security/opasswd",
  "/etc/ssl/private",
  "/etc/wireguard",
  "/etc/NetworkManager/system-connections",
  "/etc/letsencrypt/archive",
  "/etc/letsencrypt/keys",
  "/var/lib/tailscale",
];

/** The rules of sudo: read, never changed from here (see the head). */
const SUDOERS_PLACES = ["/etc/sudoers", "/etc/sudoers.d"];

/** The secrets, by where they are: each the item itself and all under it. */
function secretPlaces(): string[] {
  const home = homedir();
  return [
    join(ALLKIN_DIR, "config.json"),
    join(ALLKIN_DIR, "sessions.json"),
    join(ALLKIN_DIR, "services"),
    join(home, ".allkin-signing"),
    join(home, ".claude", ".credentials.json"),
    ...SYSTEM_SECRETS,
  ];
}

/** Folders of keys, wherever they are: known by their name. */
const KEY_FOLDERS = [".ssh", ".gnupg", ".allkin-signing"];

/** The same secrets known by their names, in whichever home they are (an
 *  account of the machine whose files Allkin's user may read). */
const SECRET_NAMES = [
  /\/\.allkin\/(config\.json|sessions\.json|services)(\/|$)/,
  /\/\.claude\/\.credentials\.json$/,
  // The host keys of SSH (the .pub beside them are public).
  /^\/etc\/ssh\/ssh_host_[^/]*_key$/,
  // Where tools keep credentials in a home.
  /\/\.(netrc|git-credentials|pgpass)$/,
  /\/\.aws\/credentials$/,
  /\/\.docker\/config\.json$/,
  /\/\.kube\/config$/,
  /\/\.config\/gh\/hosts\.yml$/,
];

/** The files of the system: pseudo-files of the kernel and devices. */
const SYSTEM_PLACES = ["/proc", "/sys", "/dev"];

/**
 * Where an absolute path lands on the disk: the folders above it followed
 * through their links, and the item itself too unless `entry` — a move or a
 * deletion acts on a link, not on what it points to. A link to nothing yet is
 * followed all the same: writing through it would create what it points to.
 * What does not exist yet is kept as it is named.
 */
function landing(absolute: string, entry: boolean): string {
  let target = resolve(absolute);
  if (!entry) {
    for (let hops = 0; hops < 40; hops++) {
      let isLink = false;
      try {
        isLink = lstatSync(target).isSymbolicLink();
      } catch {
        // Nothing there: nothing to follow.
      }
      if (!isLink) break;
      target = resolve(dirname(target), readlinkSync(target));
    }
  }
  if (target === sep) return sep;
  // The nearest folder above it that exists, its links followed; the names under it as they are.
  const names = [basename(target)];
  let folder = dirname(target);
  while (!existsSync(folder) && folder !== dirname(folder)) {
    names.unshift(basename(folder));
    folder = dirname(folder);
  }
  return join(realpathSync(folder), ...names);
}

/** `place` is `base` or under it. */
function within(place: string, base: string): boolean {
  return place === base || place.startsWith(base.endsWith(sep) ? base : base + sep);
}

/** Neither a file nor a folder: a socket, a pipe, a device. `entry`: the item
 *  itself, not what a link points to. */
function isSpecial(absolute: string, entry: boolean): boolean {
  let stat;
  try {
    stat = entry ? lstatSync(absolute) : statSync(absolute);
  } catch {
    return false; // nothing there, or a link to nothing
  }
  return stat.isSocket() || stat.isFIFO() || stat.isBlockDevice() || stat.isCharacterDevice();
}

/** The places out of reach, where they land: computed once for a listing. */
interface Places {
  secrets: string[];
  journal: string;
  sudoers: string[];
}

function placesNow(): Places {
  return {
    secrets: secretPlaces().map((place) => landing(place, false)),
    journal: landing(JOURNAL_DIR, false),
    sudoers: SUDOERS_PLACES.map((place) => landing(place, false)),
  };
}

/** What keeps an item out of reach — or null. `entry`: see landing(). */
export function allkinLock(absolute: string, { entry = false }: { entry?: boolean } = {}, places: Places = placesNow()): AllkinLock | null {
  const place = landing(absolute, entry);
  if (
    places.secrets.some((secret) => within(place, secret)) ||
    place.split(sep).some((name) => KEY_FOLDERS.includes(name)) ||
    SECRET_NAMES.some((pattern) => pattern.test(place))
  ) {
    return "secret";
  }
  if (SYSTEM_PLACES.some((system) => within(place, system))) return "system";
  if (isSpecial(absolute, entry)) return "special";
  if (within(place, places.journal)) return "journal";
  if (places.sudoers.some((sudoers) => within(place, sudoers))) return "sudoers";
  return null;
}

/** What a listing says of an item: a lock of Allkin's, or "noRead" — the
 *  system does not let the user Allkin runs as read it (a folder: list it).
 *  Not a protection of Allkin's: it may be renamed, moved or deleted where
 *  its folder may be written. */
export type AllkinEntryLock = AllkinLock | "noRead";

/** The system refuses the user Allkin runs as this access — EACCES, EPERM;
 *  an item gone meanwhile, a link to nothing or a read-only disk is not a
 *  refusal of its rights. */
function accessRefused(absolute: string, mode: number): boolean {
  try {
    accessSync(absolute, mode);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EPERM";
  }
}

/** The system does not let the user Allkin runs as read this — a folder:
 *  list it. */
export function systemRefusesReading(absolute: string, folder = false): boolean {
  return accessRefused(absolute, folder ? constants.R_OK | constants.X_OK : constants.R_OK);
}

/** The system does not let the user Allkin runs as write this file. */
export function systemRefusesWriting(absolute: string): boolean {
  return accessRefused(absolute, constants.W_OK);
}

/** The lock of each item of a folder, the places out of reach read once. */
export function allkinLocker(): (absolute: string, folder: boolean) => AllkinEntryLock | null {
  const places = placesNow();
  return (absolute, folder) => allkinLock(absolute, {}, places) ?? (systemRefusesReading(absolute, folder) ? "noRead" : null);
}

/** Why a file of the machine opens read only in its editor — or null: the
 *  explorer is in read-only mode, the file is the event log's or a rule of
 *  sudo, or the system does not let the user Allkin runs as write it (a file
 *  of /etc, of /var) — "rootOnly" when "Edit as root" would open it for
 *  writing, "noWrite" when nothing would. `root`: the file is open as root,
 *  which the system's rights no longer stop. */
export type AllkinReadOnly = "readOnly" | "journal" | "sudoers" | "rootOnly" | "noWrite";

export function allkinReadOnly(absolute: string, { root = false }: { root?: boolean } = {}): AllkinReadOnly | null {
  if (!preferences().explorerWritable) return "readOnly";
  const lock = allkinLock(absolute);
  if (lock === "journal" || lock === "sudoers") return lock;
  if (root || !systemRefusesWriting(absolute)) {
    // A read-only disk refuses root too.
    try {
      accessSync(absolute, constants.W_OK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EROFS") return "noWrite";
    }
    return null;
  }
  return adminAvailable() ? "rootOnly" : "noWrite";
}

/** The first place out of reach under a folder — a secret (Allkin's, or the
 *  keys of this account), the system's files, the event log —, or null. */
export function allkinHolds(absolute: string, { entry = false }: { entry?: boolean } = {}): { lock: AllkinLock; place: string } | null {
  const base = landing(absolute, entry);
  const places = placesNow();
  const candidates: [AllkinLock, string][] = [
    ...places.secrets.map((place): [AllkinLock, string] => ["secret", place]),
    ...KEY_FOLDERS.map((name): [AllkinLock, string] => ["secret", landing(join(homedir(), name), false)]),
    ...SYSTEM_PLACES.map((place): [AllkinLock, string] => ["system", place]),
    ["journal", places.journal],
    ...places.sudoers.map((place): [AllkinLock, string] => ["sudoers", place]),
  ];
  for (const [lock, place] of candidates) {
    if (!within(place, base)) continue;
    try {
      lstatSync(place);
    } catch {
      continue; // not on this machine
    }
    return { lock, place };
  }
  return null;
}

const REFUSALS = {
  readOnly: "data.allkin.readOnly",
  secret: "data.allkin.secret",
  system: "data.allkin.system",
  special: "data.allkin.special",
  journal: "data.allkin.journal",
  sudoers: "data.allkin.sudoers",
  holds: "data.allkin.holds",
} as const satisfies Record<AllkinLock | "readOnly" | "holds", MessageKey>;

type Refusal = { reason: keyof typeof REFUSALS; place?: string };

/** Read, never changed: the event log and the rules of sudo. */
const readOnlyLock = (lock: AllkinLock | null): boolean => lock === "journal" || lock === "sudoers";

function refusalOf(absolute: string, change: AllkinChange | undefined, names: boolean, entry: boolean, whole: boolean): Refusal | null {
  if (change && !preferences().explorerWritable) return { reason: "readOnly" };
  const lock = allkinLock(absolute, { entry });
  if ((lock === "secret" || lock === "system" || lock === "special") && (change || !names)) return { reason: lock };
  if (lock && readOnlyLock(lock) && change) return { reason: lock };
  if (whole) {
    // Reading a folder that holds the event log or the rules of sudo is fine: they are read.
    const held = allkinHolds(absolute, { entry });
    if (held && (change || !readOnlyLock(held.lock))) return { reason: "holds", place: held.place };
  }
  return null;
}

/**
 * Why a path of the machine may not be used as asked — the message, or null.
 * `change`: the caller changes something there, which needs the normal mode
 * and leaves the event log alone; a refused change gets a line in the
 * journal. `names`: only names and sizes are read (a listing, the weight of a
 * folder), which a folder of secrets or of the system allows. `whole`: the
 * item is taken with all it holds (copied, archived, downloaded, moved,
 * deleted). `entry`: see landing().
 */
export function allkinRefusal(
  absolute: string,
  { change, names = false, entry = false, whole = false }: { change?: AllkinChange; names?: boolean; entry?: boolean; whole?: boolean } = {},
): string | null {
  const refusal = refusalOf(absolute, change, names, entry, whole);
  if (!refusal) return null;
  if (change) {
    logEvent("explorer.refused", {
      target: allkinTarget(absolute),
      data: { action: change, reason: refusal.reason, ...(refusal.place ? { holds: refusal.place } : {}) },
    });
  }
  return t(REFUSALS[refusal.reason], { path: refusal.place ?? "" });
}

/** An item of the machine as the target of a line of the journal: its path. */
export function allkinTarget(absolute: string): JournalTarget {
  return { kind: "file", id: resolve(absolute), agentId: ALLKIN_SCOPE };
}

/** A change done: its line in the journal. Erasing for good is a warning, and
 *  so is a change made as root (`data.root`). */
export function logAllkinChange(action: AllkinAction, absolute: string, data: Record<string, unknown> = {}): void {
  logEvent("explorer.changed", {
    target: allkinTarget(absolute),
    data: { action, ...data },
    ...(action === "erase" || action === "empty" || data.root ? { level: "warning" as const } : {}),
  });
}
