/**
 * Preferences — the settings of the installation that are a plain choice:
 * a value in a list, a switch, a short list of patterns.
 *
 * They live in one object, `preferences` in config.json, declared once here:
 * their default, and how a value sent by the interface is checked. The HTTP
 * API reads and writes them in one place (GET/PUT /api/settings, field
 * `preferences`), and the web interface binds its controls to them by name
 * (`data-pref="lockAfterMinutes"`, see web/app.js).
 *
 * Adding a preference = one entry in DEFINITIONS, its default in DEFAULTS,
 * and the code that reads it calls preferences().
 */
import { readConfig } from "./config.js";

export type UpdateCheck = "never" | "daily" | "weekly";
export type BackupFrequency = "off" | "daily" | "weekly";

export interface Preferences {
  /** Minutes of inactivity after which a remembered device asks for its
   *  unlock code again. */
  lockAfterMinutes: number;
  /** Shell commands refused to every agent, whatever its rights and its own
   *  auto-approval (same patterns as the auto-approval: `*` and `?`). */
  commandDenyPatterns: string[];
  /** Rights a new agent created from the interface starts with, when neither
   *  its template nor the creation wizard says otherwise. Administrator access
   *  and agent management are never given by default: they are chosen, agent
   *  by agent. Agents created by an orchestrator keep starting with no right. */
  newAgentRights: NewAgentRights;
  /** Which events make a notification (the bell, and the alerts of the
   *  browser that follow it). What waits for a gesture — a command to
   *  approve, a form — is always shown: it is not a notification. */
  notify: { replies: boolean; errors: boolean; updates: boolean };
  /** Backups written by Allkin itself, on this machine (see auto-backup.ts). */
  autoBackup: AutoBackup;
  /** Days an archived conversation is kept; 0 = forever. A conversation
   *  holding a flagged message is always kept. */
  keepArchivedDays: number;
  /** Days the event log keeps (journal.ts); 0 = forever. Whole days go, the
   *  oldest first. */
  journalKeepDays: number;
  /** Days a screenshot of one of the user's computers is kept (data/screens/,
   *  retention.ts): what the agent saw of the PC is not kept for long. */
  screenshotKeepDays: number;
  /** The browser of the agent (browser/engine.ts, 2026-11-04): how many
   *  minutes without a request nor a viewer before a browser closes by
   *  itself, how many may be open at once on the machine, whether it reaches
   *  the machine's own network (kept out by default: the pages of
   *  administration beside Allkin), and the sites no agent reaches. */
  browser: BrowserPreferences;
  /** Agents switched on at the same time; 0 = no limit. Past it, the one idle
   *  for the longest is put to sleep. A busy agent is never stopped. */
  maxAwakeAgents: number;
  /** Look for a new version of Allkin on its own (it goes to the network:
   *  never by default). */
  updateCheck: UpdateCheck;
  /** The explorer of ~/.allkin in normal mode: its files may be changed by
   *  hand (allkin-files.ts). Read only by default. */
  explorerWritable: boolean;
  /** How the shortcuts are laid out (2026-10-22), on their page, in the
   *  sidebar and on the home page alike: grouped by section or in one set, in
   *  the user's own order or by name; their page drawn as tiles or as cards
   *  (2026-10-28). */
  shortcutsView: ShortcutsView;
  /** The member area of the Allkin site may restart the machine, Allkin, the
   *  network and Tailscale (machine-sync.ts, 2026-10-26). Off by default since
   *  2026-11-16 (security review): a session stolen on the site must not be
   *  enough to act on the machine unless the user chose it here. Off, the site
   *  is told nothing more than that the actions are off. */
  remoteActions: boolean;
  /** On top of remoteActions, the member area may also sign in to Tailscale
   *  again (2026-11-16). Off by default: the sign-in address goes to the site,
   *  and whoever opens it may attach the machine to their own tailnet. */
  remoteTailscale: boolean;
  /** The machine may be reached at its address on the site, https://<address>.ui.allk.in,
   *  through the site's relay (relay-tunnel.ts, 2026-12-21). Off by default: it opens the
   *  machine to whoever signs in to the account on the site. */
  remoteAddress: boolean;
}

export interface ShortcutsView {
  /** "kind": by section — a site, a conversation, a file… (web/shortcuts.js). */
  group: "kind" | "none";
  sort: "custom" | "name";
}

export interface AutoBackup {
  frequency: BackupFrequency;
  /** How many archives are kept; older ones are deleted. */
  keep: number;
  /** The files of the agents, and the attachments of conversations. */
  data: boolean;
  uploads: boolean;
  /** Keys and tokens, in clear text, in each archive. */
  secrets: boolean;
}

export const BACKUP_KEEP = [3, 7, 14, 30] as const;

export interface NewAgentRights {
  systemAccess: "none" | "read";
  canTalkToAgents: boolean;
  showAgentExchanges: boolean;
  showServiceCalls: boolean;
  canBrowseWeb: boolean;
  canSchedule: boolean;
  servicesReadOnly: boolean;
  /** The memory (2026-10-18): granted to every agent unless refused here. */
  canRemember: boolean;
}

export const DEFAULTS: Preferences = {
  lockAfterMinutes: 30,
  commandDenyPatterns: [],
  // What POST /api/agents gave before this preference existed.
  newAgentRights: {
    systemAccess: "none",
    canTalkToAgents: true,
    showAgentExchanges: true,
    showServiceCalls: true,
    canBrowseWeb: false,
    canSchedule: false,
    servicesReadOnly: false,
    canRemember: true,
  },
  notify: { replies: true, errors: true, updates: true },
  autoBackup: { frequency: "off", keep: 7, data: true, uploads: false, secrets: false },
  keepArchivedDays: 0,
  // A year of who did what: a few megabytes at the pace of a household.
  journalKeepDays: 365,
  screenshotKeepDays: 7,
  browser: { idleMinutes: 10, maxOpen: 2, localNetwork: false, forbiddenSites: [] },
  maxAwakeAgents: 0,
  updateCheck: "never",
  explorerWritable: false,
  shortcutsView: { group: "kind", sort: "custom" },
  remoteActions: false,
  remoteTailscale: false,
  remoteAddress: false,
};

export const MAX_AWAKE_AGENTS = [0, 2, 3, 5, 10, 20] as const;

export const KEEP_ARCHIVED_DAYS = [0, 30, 90, 180, 365] as const;

export const JOURNAL_KEEP_DAYS = [0, 30, 90, 180, 365] as const;
export const SCREENSHOT_KEEP_DAYS = [1, 7, 30, 90] as const;
export const BROWSER_IDLE_MINUTES = [5, 10, 30, 60, 240] as const;
export const BROWSER_MAX_OPEN = [1, 2, 3, 5, 10] as const;

export interface BrowserPreferences {
  idleMinutes: number;
  maxOpen: number;
  localNetwork: boolean;
  forbiddenSites: string[];
}

/** A checker returns the value to store, or undefined when it refuses it. */
type Check<T> = (raw: unknown) => T | undefined;

const oneOf =
  <T>(values: readonly T[]): Check<T> =>
  (raw) =>
    values.includes(raw as T) ? (raw as T) : undefined;

export const LOCK_DELAYS = [5, 15, 30, 60, 240] as const;

/** A short list of short strings: patterns, names. Empty lines dropped. */
const textList =
  (maxItems: number, maxLength: number): Check<string[]> =>
  (raw) => {
    if (!Array.isArray(raw) || !raw.every((item) => typeof item === "string")) return undefined;
    const items = (raw as string[]).map((item) => item.trim()).filter(Boolean);
    return items.length <= maxItems && items.every((item) => item.length <= maxLength) ? items : undefined;
  };

/** An object of known fields, each with its own check. A partial object is
 *  completed with `defaults`: the interface may send one field at a time. */
const shape =
  <T extends object>(checks: { [K in keyof T]: Check<T[K]> }, defaults: T): Check<T> =>
  (raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const out = { ...defaults };
    for (const [key, value] of Object.entries(raw)) {
      const check = checks[key as keyof T] as Check<unknown> | undefined;
      const checked = check?.(value);
      if (checked === undefined) return undefined;
      (out as Record<string, unknown>)[key] = checked;
    }
    return out;
  };

const bool: Check<boolean> = (raw) => (typeof raw === "boolean" ? raw : undefined);

const DEFINITIONS: { [K in keyof Preferences]: Check<Preferences[K]> } = {
  lockAfterMinutes: oneOf<number>(LOCK_DELAYS),
  commandDenyPatterns: textList(100, 300),
  newAgentRights: shape<NewAgentRights>(
    {
      systemAccess: oneOf(["none", "read"] as const),
      canTalkToAgents: bool,
      showAgentExchanges: bool,
      showServiceCalls: bool,
      canBrowseWeb: bool,
      canSchedule: bool,
      servicesReadOnly: bool,
      canRemember: bool,
    },
    {
      systemAccess: "none",
      canTalkToAgents: true,
      showAgentExchanges: true,
      showServiceCalls: true,
      canBrowseWeb: false,
      canSchedule: false,
      servicesReadOnly: false,
      canRemember: true,
    },
  ),
  notify: shape<Preferences["notify"]>(
    { replies: bool, errors: bool, updates: bool },
    { replies: true, errors: true, updates: true },
  ),
  autoBackup: shape<AutoBackup>(
    {
      frequency: oneOf<BackupFrequency>(["off", "daily", "weekly"]),
      keep: oneOf<number>(BACKUP_KEEP),
      data: bool,
      uploads: bool,
      secrets: bool,
    },
    { frequency: "off", keep: 7, data: true, uploads: false, secrets: false },
  ),
  keepArchivedDays: oneOf<number>(KEEP_ARCHIVED_DAYS),
  journalKeepDays: oneOf<number>(JOURNAL_KEEP_DAYS),
  screenshotKeepDays: oneOf<number>(SCREENSHOT_KEEP_DAYS),
  browser: shape<BrowserPreferences>(
    {
      idleMinutes: oneOf<number>(BROWSER_IDLE_MINUTES),
      maxOpen: oneOf<number>(BROWSER_MAX_OPEN),
      localNetwork: bool,
      forbiddenSites: textList(200, 253),
    },
    { idleMinutes: 10, maxOpen: 2, localNetwork: false, forbiddenSites: [] },
  ),
  maxAwakeAgents: oneOf<number>(MAX_AWAKE_AGENTS),
  updateCheck: oneOf<UpdateCheck>(["never", "daily", "weekly"]),
  explorerWritable: bool,
  shortcutsView: shape<ShortcutsView>(
    {
      group: oneOf<ShortcutsView["group"]>(["kind", "none"]),
      sort: oneOf<ShortcutsView["sort"]>(["custom", "name"]),
    },
    { group: "kind", sort: "custom" },
  ),
  remoteActions: bool,
  remoteTailscale: bool,
  remoteAddress: bool,
};

/** How long the preferences read from config.json are trusted: some are read
 *  on every request. */
const CACHE_MS = 2000;
let cached: { value: Preferences; at: number } | undefined;

/** The preferences in force: what config.json holds, defaults for the rest. */
export function preferences(): Preferences {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  let stored: Partial<Preferences> = {};
  try {
    stored = readConfig().preferences ?? {};
  } catch {
    // No config.json yet: the defaults.
  }
  const value = { ...DEFAULTS };
  for (const key of Object.keys(DEFINITIONS) as (keyof Preferences)[]) {
    // A value written by hand that no longer passes the check falls back on
    // the default rather than breaking what reads it.
    const checked = DEFINITIONS[key](stored[key]);
    if (checked !== undefined) (value as Record<string, unknown>)[key] = checked;
  }
  cached = { value, at: now };
  return value;
}

/** To call once config.json has been written. */
export function forgetPreferences(): void {
  cached = undefined;
}

/**
 * Checks a partial update sent by the interface. Returns the values to store,
 * or the name of the first preference it refuses (unknown or invalid).
 */
export function checkPreferences(raw: unknown): { values: Partial<Preferences> } | { refused: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { refused: "preferences" };
  const values: Partial<Preferences> = {};
  const base = preferences();
  for (const [key, sent] of Object.entries(raw)) {
    const check = DEFINITIONS[key as keyof Preferences] as Check<unknown> | undefined;
    // A group sent in part keeps the rest of what is in force.
    const current = base[key as keyof Preferences];
    const value =
      sent && typeof sent === "object" && !Array.isArray(sent) && current && typeof current === "object" && !Array.isArray(current)
        ? { ...current, ...sent }
        : sent;
    const checked = check?.(value);
    if (checked === undefined) return { refused: key };
    (values as Record<string, unknown>)[key] = checked;
  }
  return { values };
}
