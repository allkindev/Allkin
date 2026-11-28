/**
 * The machine's SSH server, from Settings › Network and SSH (2026-10-21, the owner's
 * request: set up the SSH connection to the server, and make a pair of keys).
 *
 * Two halves, two sets of rights:
 *   - the server's settings — its port, passwords, root — are the machine's:
 *     read (`sshd -T`, which needs root: a cloud's own file is root's alone)
 *     and written as root by allkin-system-helper.ts, in one file of their
 *     own (sshd-settings.ts), checked by `sshd -t` before the server reads
 *     them again — sessions open stay open;
 *   - the keys allowed to sign in as Allkin's user are that user's own file
 *     (~/.ssh/authorized_keys), changed without root.
 *
 * A pair made here is Ed25519 (ssh-keys.ts): its public half goes into that
 * file, its private half to the page, once — it is neither kept nor written
 * anywhere on the machine, nor in the journal.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { interfaceKind, localAddresses } from "./network.js";
import {
  lastWayIn,
  parseSshdEffective,
  readSshDropIn,
  settingsHold,
  takesLastWayIn,
  type SshdEffective,
  type SshDropIn,
  type SshSettings,
  type WaysInFacts,
} from "./sshd-settings.js";
import { describeKey, generateEd25519, hasKey, listAuthorizedKeys, parsePublicKey, withKey, withoutKey, type AuthorizedKey } from "./ssh-keys.js";
import { systemAccess, systemHelper, SystemHelperError } from "./system-helper.js";
import { systemUserName } from "./system-password.js";

const READ_TTL_MS = 30_000;
const BIN_DIRS = ["/usr/sbin", "/usr/bin", "/sbin", "/bin", "/usr/local/sbin", "/usr/local/bin"];

export type SshErrorCode =
  /** Neither root nor sudo without a password. */
  | "needs-root"
  /** No SSH server on the machine. */
  | "not-installed"
  /** The SSH server refused the settings (`sshd -t`): `detail` says why. */
  | "refused"
  /** Not a public key. */
  | "invalid-key"
  /** That key is allowed already. */
  | "duplicate-key"
  /** No allowed key has that fingerprint. */
  | "unknown-key"
  /** The server reads the keys outside Allkin's home: not Allkin's to change. */
  | "keys-elsewhere"
  /** The change would take away the last way into the account over SSH. */
  | "last-way-in"
  /** Another program listens on the port asked for. */
  | "port-busy"
  /** The server did not answer after the change: the settings went back. */
  | "server-silent"
  /** The machine refused: `detail` says why, in its words. */
  | "failed";

export class SshError extends Error {
  constructor(
    readonly code: SshErrorCode,
    readonly detail = "",
  ) {
    super(detail || code);
  }
}

export interface SshService {
  unit: string;
  active: boolean;
  socket: string;
  socketActive: boolean;
}

export interface SshState {
  /** An SSH server is on the machine. */
  installed: boolean;
  access: "root" | "sudo" | "none";
  /** The unit that runs it; null without systemd. */
  service: SshService | null;
  /** What the server uses; null without root, or when it refused its own
   *  settings (`error` says why). */
  effective: Pick<SshdEffective, "ports" | "password" | "root" | "pubkey"> | null;
  error: string;
  /** What Allkin's file sets, and whether the server follows it. */
  managed: SshDropIn;
  holds: boolean;
  /** The server reads the folder of Allkin's file. */
  readsDropIns: boolean;
  /** The account the keys let in: Allkin's own. */
  user: string;
  keys: AuthorizedKey[];
  /** The file of the keys, and whether it is Allkin's to change. */
  keysFile: string;
  keysManaged: boolean;
  /** The home folder or ~/.ssh can be written by others: the server then
   *  refuses the keys (its StrictModes). */
  looseModes: boolean;
  /** The account has a password that opens it; null when that is not known. */
  accountPassword: boolean | null;
  /** The one way SSH leaves into the account, when there is exactly one: no
   *  change from Allkin takes it away (the server refuses, "last-way-in"). */
  lastWayIn: "keys" | "password" | null;
  /** Where to reach the machine. */
  addresses: { hostname: string; tailscale: string | null; lan: string | null };
}

interface SshdReading {
  sshd: boolean;
  effective: string | null;
  error: string;
  dropIn: string | null;
  readsDropIns: boolean;
  service: SshService | null;
  accountPassword?: boolean | null;
}

// ---- Reading ----

let reading: { value: SshdReading; at: number } | null = null;

function findSshd(): boolean {
  return BIN_DIRS.some((dir) => existsSync(join(dir, "sshd")));
}

async function readServer(fresh = false): Promise<SshdReading | null> {
  if (systemAccess() === "none") return null;
  if (!fresh && reading && Date.now() - reading.at < READ_TTL_MS) return reading.value;
  try {
    const value = await systemHelper<SshdReading>("sshd-read", { user: systemUserName() }, 30_000);
    reading = { value, at: Date.now() };
    return value;
  } catch (error) {
    console.warn(`[ssh] read: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

/** Where the server reads the keys of Allkin's user: the first file it
 *  names (%h the home, %u the user, a relative path from the home). */
function keysFileOf(effective: SshdEffective | null): string {
  const home = homedir();
  const user = systemUserName();
  const first = effective?.authorizedKeysFiles.find((entry) => entry.toLowerCase() !== "none") ?? ".ssh/authorized_keys";
  const expanded = first.replace(/%(%|h|u)/g, (_match, code: string) => (code === "%" ? "%" : code === "h" ? home : user));
  return isAbsolute(expanded) ? expanded : join(home, expanded);
}

function insideHome(path: string): boolean {
  const rel = relative(homedir(), path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function readKeysText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Group or others may write the home folder, or ~/.ssh. */
function looseModes(keysFile: string): boolean {
  for (const path of [homedir(), dirname(keysFile)]) {
    try {
      if ((statSync(path).mode & 0o022) !== 0) return true;
    } catch {
      // Not there yet: created right.
    }
  }
  return false;
}

/** The address of the machine in the Tailscale network, from its interface. */
function tailscaleAddress(): string | null {
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (interfaceKind(name) !== "tailscale") continue;
    const v4 = (list ?? []).find((entry) => entry.family === "IPv4" && !entry.internal);
    if (v4) return v4.address;
  }
  return null;
}

/** What decides the ways into Allkin's account; null while the server's
 *  settings are not known — nothing is then judged. */
function waysInFacts(server: SshdReading | null, effective: SshdEffective | null, keysFile: string, keys: number): WaysInFacts | null {
  if (!effective) return null;
  return {
    password: effective.password,
    pubkey: effective.pubkey,
    root: effective.root,
    strictModes: effective.strictModes,
    isRoot: systemUserName() === "root",
    keys,
    looseModes: looseModes(keysFile),
    accountPassword: server?.accountPassword ?? null,
  };
}

/** The facts of now, read again from the machine: what a change is judged on. */
async function currentFacts(): Promise<{ facts: WaysInFacts | null; keysFile: string }> {
  const server = await readServer(true);
  const effective = server?.effective ? parseSshdEffective(server.effective) : null;
  const keysFile = keysFileOf(effective);
  return { facts: waysInFacts(server, effective, keysFile, listAuthorizedKeys(readKeysText(keysFile)).length), keysFile };
}

export async function sshState(fresh = false): Promise<SshState> {
  const server = await readServer(fresh);
  const effective = server?.effective ? parseSshdEffective(server.effective) : null;
  const managed = server?.dropIn ? readSshDropIn(server.dropIn) : {};
  const keysFile = keysFileOf(effective);
  const lan = (await localAddresses())[0]?.address ?? null;
  const keys = listAuthorizedKeys(readKeysText(keysFile));
  const facts = waysInFacts(server, effective, keysFile, keys.length);
  return {
    installed: server ? server.sshd : findSshd(),
    access: systemAccess(),
    service: server?.service ?? null,
    effective: effective ? { ports: effective.ports, password: effective.password, root: effective.root, pubkey: effective.pubkey } : null,
    error: server?.error ?? "",
    managed,
    holds: effective ? settingsHold(managed, effective) : true,
    readsDropIns: server?.readsDropIns ?? true,
    user: systemUserName(),
    keys,
    keysFile,
    keysManaged: insideHome(keysFile),
    looseModes: looseModes(keysFile),
    accountPassword: server?.accountPassword ?? null,
    lastWayIn: facts ? lastWayIn(facts) : null,
    addresses: { hostname: hostname(), tailscale: tailscaleAddress(), lan },
  };
}

// ---- The server's settings ----

function helperError(error: unknown): SshError {
  if (error instanceof SshError) return error;
  if (error instanceof SystemHelperError) {
    if (error.code === "ENOSUDO") return new SshError("needs-root", error.message);
    if (error.code === "ENOENT") return new SshError("not-installed");
    if (error.code === "EREFUSED") return new SshError("refused", error.message);
    if (error.code === "EPORTBUSY") return new SshError("port-busy");
    if (error.code === "ESILENT") return new SshError("server-silent");
    return new SshError("failed", error.message);
  }
  return new SshError("failed", error instanceof Error ? error.message : String(error));
}

/** Changes the server's settings — only those given — and answers how the
 *  server took them: told at once, or read when it next starts. A new port
 *  is added to the old ones (`keptPorts`), which `closeOldPorts` takes away.
 *  Refused when it would take away the last way into Allkin's account. */
export async function changeSshSettings(
  patch: SshSettings,
  { closeOldPorts = false }: { closeOldPorts?: boolean } = {},
): Promise<{ reloaded: string; keptPorts: number[]; state: SshState }> {
  if (systemAccess() === "none") throw new SshError("needs-root");
  if (patch.password !== undefined || patch.root !== undefined) {
    const { facts } = await currentFacts();
    if (facts && takesLastWayIn(facts, { ...facts, password: patch.password ?? facts.password, root: patch.root ?? facts.root })) {
      throw new SshError("last-way-in");
    }
  }
  try {
    const { reloaded, keptPorts } = await systemHelper<{ reloaded: string; keptPorts?: number[] }>("sshd-apply", { settings: patch, closeOldPorts }, 90_000);
    reading = null;
    return { reloaded, keptPorts: keptPorts ?? [], state: await sshState(true) };
  } catch (error) {
    reading = null;
    throw helperError(error);
  }
}

// ---- The keys ----

/** Writes the file of the keys: ~/.ssh made for Allkin's user alone, the
 *  file replaced whole (a reader never sees half of it), neither writable
 *  by others — the server would refuse it. */
function writeKeys(path: string, text: string): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  else chmodSync(dir, statSync(dir).mode & 0o7755);
  const mode = existsSync(path) ? statSync(path).mode & 0o7755 : 0o600;
  const temporary = `${path}.allkin-${process.pid}`;
  writeFileSync(temporary, text, { mode });
  chmodSync(temporary, mode);
  renameSync(temporary, path);
}

async function managedKeysFile(): Promise<string> {
  const server = await readServer();
  const path = keysFileOf(server?.effective ? parseSshdEffective(server.effective) : null);
  if (!insideHome(path)) throw new SshError("keys-elsewhere");
  return path;
}

/** Allows one more key to sign in. */
export async function addSshKey(line: string): Promise<AuthorizedKey> {
  const key = parsePublicKey(line);
  if (!key) throw new SshError("invalid-key");
  const path = await managedKeysFile();
  const text = readKeysText(path);
  if (hasKey(text, key)) throw new SshError("duplicate-key");
  writeKeys(path, withKey(text, key));
  return describeKey(key, false);
}

/** Takes a key off the list, by its fingerprint — never the last way into
 *  the account. */
export async function removeSshKey(print: string): Promise<AuthorizedKey> {
  const path = await managedKeysFile();
  const text = readKeysText(path);
  const key = listAuthorizedKeys(text).find((entry) => entry.fingerprint === print);
  if (!key) throw new SshError("unknown-key");
  const { facts } = await currentFacts();
  if (facts && takesLastWayIn(facts, { ...facts, keys: facts.keys - 1 })) throw new SshError("last-way-in");
  writeKeys(path, withoutKey(text, print).text);
  return key;
}

/** A new pair: its public half allowed to sign in, its private half handed
 *  over — and forgotten. */
export async function generateSshKey(comment: string): Promise<{ privateKey: string; fileName: string; key: AuthorizedKey }> {
  const path = await managedKeysFile();
  const name = hostname().replace(/[^A-Za-z0-9._-]/g, "-") || "allkin";
  const day = new Date().toISOString().slice(0, 10);
  const pair = generateEd25519(comment.trim() || `${systemUserName()}@${name} (Allkin, ${day})`);
  writeKeys(path, withKey(readKeysText(path), pair.publicKey));
  return { privateKey: pair.privateKey, fileName: `${name}_ed25519`, key: describeKey(pair.publicKey, false) };
}
