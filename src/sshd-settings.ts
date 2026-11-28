/**
 * The settings of the machine's SSH server that Allkin changes (2026-10-21,
 * Settings › Network and SSH): its port, signing in with a password, signing in as root.
 * Pure: the text of Allkin's file of settings and the reading of what the
 * server says it uses — the server (ssh-server.ts) and root's helper
 * (allkin-system-helper.ts) both build on it.
 *
 * Allkin writes one file, SSHD_DROP_IN, in the folder the server reads
 * before its main file (`Include /etc/ssh/sshd_config.d/*.conf` at its head
 * on Debian, Ubuntu, Fedora, RHEL, Arch). For the SSH server the first value
 * read wins, and the files of the folder are read in the order of their
 * names: "00-" puts Allkin's first, before a cloud's own ("50-cloud-init.conf"
 * turns passwords on). Only what the user changed from Allkin is written.
 *
 * A change of port is made in two steps (2026-11-12): the new port is added
 * to the ones the server listened on (`keepPorts`), which stay open until the
 * user closes them from Allkin, once a connection on the new port worked — a
 * firewall Allkin does not see (ufw, a host's own) may close the new one.
 *
 * And what is left of the ways into an account (`waysIn`): the rule that no
 * change from Allkin takes the last one away.
 */

export type RootLogin = "no" | "prohibit-password" | "yes";

export const ROOT_LOGINS: readonly RootLogin[] = ["no", "prohibit-password", "yes"];

/** What Allkin sets; a setting absent is left to the machine. */
export interface SshSettings {
  port?: number;
  password?: boolean;
  root?: RootLogin;
}

/** What Allkin's file holds: the settings, and the ports of before a change
 *  of port, kept open until the user closes them. Never taken from a
 *  request: root's helper works them out. */
export interface SshDropIn extends SshSettings {
  keepPorts?: number[];
}

/** The most ports kept open beside the chosen one. */
export const MAX_KEPT_PORTS = 8;

/** What the SSH server says it uses (`sshd -T`). */
export interface SshdEffective {
  ports: number[];
  listenAddresses: string[];
  /** Passwords are taken: by the password method, or by PAM's questions
   *  (keyboard-interactive), which ask for the same password. */
  password: boolean;
  /** "without-password" is the old name of "prohibit-password". */
  root: RootLogin | "forced-commands-only";
  pubkey: boolean;
  /** The server refuses the keys of a home folder others may write. */
  strictModes: boolean;
  /** Where the keys allowed to sign in are read, relative to the home folder
   *  unless absolute; %h, %u, %% to expand. */
  authorizedKeysFiles: string[];
}

export const SSHD_DROP_IN_DIR = "/etc/ssh/sshd_config.d";
export const SSHD_DROP_IN = `${SSHD_DROP_IN_DIR}/00-allkin.conf`;

export function isRootLogin(value: unknown): value is RootLogin {
  return typeof value === "string" && (ROOT_LOGINS as readonly string[]).includes(value);
}

/** The settings, checked: what reaches root's helper is never taken on trust. */
export function checkSshSettings(value: unknown): SshSettings {
  const input = (value ?? {}) as Record<string, unknown>;
  const settings: SshSettings = {};
  if (input.port !== undefined) {
    if (typeof input.port !== "number" || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error("invalid port");
    settings.port = input.port;
  }
  if (input.password !== undefined) {
    if (typeof input.password !== "boolean") throw new Error("invalid password setting");
    settings.password = input.password;
  }
  if (input.root !== undefined) {
    if (!isRootLogin(input.root)) throw new Error("invalid root setting");
    settings.root = input.root;
  }
  return settings;
}

function isPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** The ports kept open, checked: ports, each once, never the chosen one —
 *  and none without a chosen port. */
function checkKeptPorts(value: unknown, port: number | undefined): number[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_KEPT_PORTS || !value.every(isPort)) throw new Error("invalid kept ports");
  const kept = [...new Set(value as number[])].filter((entry) => entry !== port);
  if (kept.length && port === undefined) throw new Error("kept ports without a port");
  return kept;
}

/** Allkin's file of settings. */
export function renderSshDropIn(value: SshDropIn): string {
  const settings = checkSshSettings(value);
  const kept = checkKeptPorts(value.keepPorts, settings.port);
  const lines = [
    "# Written by Allkin (Settings › Network and SSH), which writes it again at each change:",
    "# change these settings from Allkin, not here. Read before the other files",
    "# of this folder: what is set here wins.",
  ];
  if (settings.port !== undefined) lines.push(`Port ${settings.port}`);
  if (kept.length) {
    lines.push("# The ports of before the change, open until closed from Allkin:", ...kept.map((port) => `Port ${port}`));
  }
  if (settings.password !== undefined) {
    const value = settings.password ? "yes" : "no";
    // PAM asks for the same password through keyboard-interactive: both, or
    // "no passwords" would still take one.
    lines.push(`PasswordAuthentication ${value}`, `KbdInteractiveAuthentication ${value}`);
  }
  if (settings.root !== undefined) lines.push(`PermitRootLogin ${settings.root}`);
  return `${lines.join("\n")}\n`;
}

/** What Allkin's file sets, read back: the first port is the chosen one,
 *  the others are the ports kept open. */
export function readSshDropIn(text: string): SshDropIn {
  const settings: SshDropIn = {};
  const kept: number[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [keyword, value = ""] = line.split(/\s+/, 2);
    const key = keyword.toLowerCase();
    if (key === "port") {
      const port = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!isPort(port)) continue;
      if (settings.port === undefined) settings.port = port;
      else if (port !== settings.port && !kept.includes(port) && kept.length < MAX_KEPT_PORTS) kept.push(port);
    } else if (key === "passwordauthentication" && settings.password === undefined) settings.password = value.toLowerCase() === "yes";
    else if (key === "permitrootlogin" && settings.root === undefined) {
      const root = value.toLowerCase() === "without-password" ? "prohibit-password" : value.toLowerCase();
      if (isRootLogin(root)) settings.root = root;
    }
  }
  if (kept.length) settings.keepPorts = kept;
  return settings;
}

/** The answer of `sshd -T`: one "keyword value" per line, keywords in lower case. */
export function parseSshdEffective(text: string): SshdEffective {
  const values = new Map<string, string[]>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.indexOf(" ");
    const key = (at > 0 ? line.slice(0, at) : line).toLowerCase();
    const value = at > 0 ? line.slice(at + 1).trim() : "";
    values.set(key, [...(values.get(key) ?? []), value]);
  }
  const first = (key: string, fallback: string) => values.get(key)?.[0] ?? fallback;
  const yes = (key: string, fallback: string) => first(key, fallback).toLowerCase() === "yes";
  const rootRaw = first("permitrootlogin", "prohibit-password").toLowerCase();
  const root = rootRaw === "without-password" ? "prohibit-password" : rootRaw;
  return {
    ports: (values.get("port") ?? ["22"]).map(Number).filter((port) => Number.isInteger(port) && port > 0),
    listenAddresses: values.get("listenaddress") ?? [],
    password: yes("passwordauthentication", "yes") || (yes("kbdinteractiveauthentication", "yes") && yes("usepam", "no")),
    root: isRootLogin(root) || root === "forced-commands-only" ? root : "prohibit-password",
    pubkey: yes("pubkeyauthentication", "yes"),
    strictModes: yes("strictmodes", "yes"),
    authorizedKeysFiles: first("authorizedkeysfile", ".ssh/authorized_keys .ssh/authorized_keys2").split(/\s+/).filter(Boolean),
  };
}

/** Where to knock to hear the server on one of its ports, from the machine
 *  itself: the loopback for an address that means "every interface", else
 *  the address it listens on (`listenaddress 0.0.0.0:22`, `[::]:22`). */
export function listenHosts(effective: SshdEffective, port: number): string[] {
  const hosts = new Set<string>();
  for (const entry of effective.listenAddresses) {
    const match = /^\[(.+)\]:(\d+)$/.exec(entry) ?? /^([^:]+):(\d+)$/.exec(entry);
    if (!match || Number(match[2]) !== port) continue;
    hosts.add(match[1] === "0.0.0.0" ? "127.0.0.1" : match[1] === "::" ? "::1" : match[1]);
  }
  return hosts.size ? [...hosts] : ["127.0.0.1"];
}

/** Do the settings Allkin wrote hold, in what the server says it uses? A
 *  server that does not read the folder, or a main file that sets them
 *  before reading it, makes Allkin's file count for nothing. */
export function settingsHold(settings: SshDropIn, effective: SshdEffective): boolean {
  if (settings.port !== undefined && !effective.ports.includes(settings.port)) return false;
  if ((settings.keepPorts ?? []).some((port) => !effective.ports.includes(port))) return false;
  if (settings.password !== undefined && effective.password !== settings.password) return false;
  if (settings.root !== undefined && effective.root !== settings.root) return false;
  return true;
}

// ---- The ways into an account ----

/** What decides whether SSH lets an account in. */
export interface WaysInFacts {
  /** The server takes passwords, and keys. */
  password: boolean;
  pubkey: boolean;
  root: SshdEffective["root"];
  strictModes: boolean;
  /** The account is root: PermitRootLogin decides for it too. */
  isRoot: boolean;
  /** Keys allowed for the account, and whether its folders are loose (the
   *  server's StrictModes then refuses the keys). */
  keys: number;
  looseModes: boolean;
  /** The account has a password that opens it; null when that could not be
   *  read: a password is then taken as a way in. */
  accountPassword: boolean | null;
}

export interface WaysIn {
  keys: boolean;
  password: boolean;
}

/** The ways SSH leaves into an account: its keys, its password. */
export function waysIn(facts: WaysInFacts): WaysIn {
  const keysAllowed = !facts.isRoot || facts.root === "yes" || facts.root === "prohibit-password";
  const passwordAllowed = !facts.isRoot || facts.root === "yes";
  return {
    keys: facts.pubkey && facts.keys > 0 && !(facts.strictModes && facts.looseModes) && keysAllowed,
    password: facts.password && facts.accountPassword !== false && passwordAllowed,
  };
}

/** A change that takes the last way in away: there was one, none is left.
 *  An account nothing opened already loses nothing. */
export function takesLastWayIn(before: WaysInFacts, after: WaysInFacts): boolean {
  const had = waysIn(before);
  const has = waysIn(after);
  return (had.keys || had.password) && !has.keys && !has.password;
}

/** The one way in left, when there is exactly one: what must not be taken
 *  away. */
export function lastWayIn(facts: WaysInFacts): "keys" | "password" | null {
  const ways = waysIn(facts);
  if (ways.keys === ways.password) return null;
  return ways.keys ? "keys" : "password";
}
