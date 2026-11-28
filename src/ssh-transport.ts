/**
 * The SSH transport of the services (2026-10-29): what runs when an agent
 * acts on a machine through an SSH service (services/ssh, ssh-tool.ts), and
 * the probe of the service's page.
 *
 * The credentials never leave the server: they are read from the connection
 * here, handed to the protocol, and nothing of them goes back — not to the
 * agent, not to the thread, not to the journal.
 *
 * THE HOST'S KEY
 * --------------
 * Pinned at the first successful test of the service's page
 * (`ServiceConnection.hostKey`, its SHA-256 fingerprint, as `ssh-keygen -l`
 * prints it), and checked before anything is sent afterwards. A call on a
 * service whose key was never pinned is refused, and so is a host that shows
 * another key: a machine reinstalled, or another one answering at its
 * address. Only the user trusts a new key, from the service's page. Nothing
 * ever connects with the check off.
 *
 * One connection per call: an agent's calls are minutes apart, and a
 * connection kept open would outlive the approval that opened it.
 */
// A CommonJS package: its names come from the default export under ESM.
import ssh2, { type ClientChannel, type ConnectConfig, type SFTPWrapper } from "ssh2";
import { fingerprint } from "./ssh-keys.js";
import { t } from "./i18n.js";
import type { ServiceConnection } from "./services-store.js";
import type { SshTransport } from "./services/types.js";

const { Client, utils } = ssh2;
type Client = InstanceType<typeof Client>;

/** What goes wrong, as a code: the tools and the page test it, never a text. */
export type SshFailureCode =
  | "config" // the address, the account or the key cannot be used
  | "hostkey-unknown" // never tested: no key pinned yet
  | "hostkey-changed" // the host shows another key than the one pinned
  | "auth" // the account refused
  | "unreachable" // no host, no answer, nothing listening
  | "timeout" // the command ran longer than allowed
  | "failed"; // anything else, its message in `detail`

export class SshError extends Error {
  constructor(
    readonly code: SshFailureCode,
    readonly detail = "",
    /** The key the host showed, for `hostkey-changed` and a first probe. */
    readonly seen?: string
  ) {
    super(detail || code);
  }
}

export const SSH_LIMITS = {
  /** A command's default wait, and the longest one may ask for. */
  runTimeoutMs: 120_000,
  runTimeoutMaxMs: 1_800_000,
  /** What is kept of each of stdout and stderr; the rest is dropped and said so. */
  outputMaxBytes: 1_000_000,
  /** The largest file read or written in one call. */
  fileMaxBytes: 10_000_000,
  /** Connecting and signing in. */
  readyTimeoutMs: 15_000,
} as const;

interface SshTarget {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
}

/** `ssh://user@host:2222`, `host:2222`, `[::1]:22` or `host` → host and port.
 *  A user in the address is the account when the form left it empty. */
export function parseSshAddress(address: string | undefined, defaultPort: number): { host: string; port: number; user?: string } | null {
  const raw = (address ?? "").trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `ssh://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "ssh:" || !url.hostname || (url.pathname && url.pathname !== "/") || url.search || url.hash) return null;
  const port = url.port ? Number(url.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  return { host, port, ...(url.username ? { user: decodeURIComponent(url.username) } : {}) };
}

function targetOf(service: ServiceConnection, transport: SshTransport): SshTarget {
  const address = parseSshAddress(service.apiBaseUrl, transport.port);
  if (!address) throw new SshError("config", "address");
  const username = (service.clientId ?? "").trim() || address.user || "";
  if (!username) throw new SshError("config", "account");
  const password = service.clientSecret || undefined;
  const privateKey = service.apiKey?.trim() ? `${service.apiKey.trim()}\n` : undefined;
  if (!password && !privateKey) throw new SshError("config", "credentials");
  return { host: address.host, port: address.port, username, password, privateKey };
}

/**
 * A signed-in client. `pinned`: the fingerprint the host must show — null for
 * the page's probe, which learns it; any other caller passes the service's.
 * Resolves with the client and the fingerprint the host showed.
 */
function connect(target: SshTarget, pinned: string | null): Promise<{ client: Client; hostKey: string }> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let seen = "";
    let settled = false;
    const fail = (error: SshError) => {
      if (settled) return;
      settled = true;
      client.end();
      reject(error);
    };
    const config: ConnectConfig = {
      host: target.host,
      port: target.port,
      username: target.username,
      readyTimeout: SSH_LIMITS.readyTimeoutMs,
      // A server that only asks its password through keyboard-interactive
      // (PAM): the same password, to every prompt.
      tryKeyboard: Boolean(target.password),
      ...(target.password ? { password: target.password } : {}),
      // An encrypted key: the password field is its passphrase.
      ...(target.privateKey ? { privateKey: target.privateKey, ...(target.password ? { passphrase: target.password } : {}) } : {}),
      hostVerifier: (key: Buffer) => {
        seen = fingerprint(key);
        return pinned === null || seen === pinned;
      },
    };
    client.on("keyboard-interactive", (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map(() => target.password ?? ""));
    });
    client.on("ready", () => {
      if (settled) return;
      settled = true;
      resolve({ client, hostKey: seen });
    });
    client.on("error", (error: Error & { level?: string; code?: string }) => {
      if (pinned !== null && seen && seen !== pinned) return fail(new SshError("hostkey-changed", "", seen));
      if (error.level === "client-authentication") return fail(new SshError("auth"));
      if (error.level === "client-timeout") return fail(new SshError("unreachable", "timeout"));
      if (error.code === "ENOTFOUND" || error.code === "EAI_AGAIN") return fail(new SshError("unreachable", "host"));
      if (error.code === "ECONNREFUSED") return fail(new SshError("unreachable", "refused"));
      if (error.code === "EHOSTUNREACH" || error.code === "ENETUNREACH" || error.code === "ETIMEDOUT") return fail(new SshError("unreachable", "network"));
      fail(new SshError("failed", error.message));
    });
    client.on("close", () => fail(new SshError("failed", "closed")));
    try {
      client.connect(config);
    } catch (error) {
      // A key ssh2 cannot read (a public key pasted, a passphrase missing).
      fail(new SshError("config", `key: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
}

/** Signs in on a service the agent calls: its key must be pinned and shown. */
async function open(service: ServiceConnection, transport: SshTransport): Promise<Client> {
  const target = targetOf(service, transport);
  if (!service.hostKey) throw new SshError("hostkey-unknown");
  return (await connect(target, service.hostKey)).client;
}

export interface SshRunResult {
  stdout: string;
  stderr: string;
  /** null when the command was stopped (timeout) or killed by a signal. */
  exitCode: number | null;
  signal?: string;
  truncated: boolean;
  timedOut: boolean;
}

/** Collects a stream up to `max` bytes; past it, counts and drops. */
function collector(max: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  let cut = false;
  return {
    push(chunk: Buffer) {
      if (size >= max) {
        cut = true;
        return;
      }
      const room = max - size;
      if (chunk.length > room) cut = true;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      chunks.push(part);
      size += part.length;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
    bytes: () => Buffer.concat(chunks),
    get cut() {
      return cut;
    },
  };
}

function execOn(client: Client, command: string, timeoutMs: number, stdin?: Buffer): Promise<SshRunResult> {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, channel: ClientChannel) => {
      if (error) return reject(new SshError("failed", error.message));
      const out = collector(SSH_LIMITS.outputMaxBytes);
      const err = collector(SSH_LIMITS.outputMaxBytes);
      let exitCode: number | null = null;
      let signal: string | undefined;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // Asks the far side to stop it, then closes: what ran stays in the output.
        try {
          channel.signal("KILL");
        } catch {
          // An old server may not take signals: closing is enough.
        }
        channel.close();
      }, timeoutMs);
      channel.on("data", (chunk: Buffer) => out.push(chunk));
      channel.stderr.on("data", (chunk: Buffer) => err.push(chunk));
      channel.on("exit", (code: number | null, sig?: string) => {
        exitCode = typeof code === "number" ? code : null;
        if (sig) signal = sig;
      });
      channel.on("close", () => {
        clearTimeout(timer);
        resolve({ stdout: out.text(), stderr: err.text(), exitCode: timedOut ? null : exitCode, ...(signal && !timedOut ? { signal } : {}), truncated: out.cut || err.cut, timedOut });
      });
      if (stdin) channel.end(stdin);
      else channel.end();
    });
  });
}

/** A shell command, in the account's shell on that machine. */
export async function sshRun(service: ServiceConnection, transport: SshTransport, command: string, timeoutMs: number = SSH_LIMITS.runTimeoutMs): Promise<SshRunResult> {
  const client = await open(service, transport);
  try {
    return await execOn(client, command, Math.min(Math.max(timeoutMs, 1000), SSH_LIMITS.runTimeoutMaxMs));
  } finally {
    client.end();
  }
}

/** A path for a POSIX shell, quoted whole. */
function shellQuote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

function sftpOf(client: Client): Promise<SFTPWrapper | null> {
  // A machine without the SFTP subsystem (a router's dropbear): null, and
  // the caller goes through the shell instead.
  return new Promise((resolve) => client.sftp((error, sftp) => resolve(error ? null : sftp)));
}

export interface SshFileRead {
  data: Buffer;
  /** The size of the whole file, when known. */
  size: number | null;
  truncated: boolean;
}

/** Reads up to `max` bytes of a file (SFTP, else `head -c`). */
export async function sshReadFile(service: ServiceConnection, transport: SshTransport, path: string, max: number = SSH_LIMITS.fileMaxBytes): Promise<SshFileRead> {
  const client = await open(service, transport);
  try {
    const sftp = await sftpOf(client);
    if (!sftp) {
      const run = await execOn(client, `head -c ${max + 1} -- ${shellQuote(path)}`, SSH_LIMITS.runTimeoutMs);
      if (run.exitCode !== 0) throw new SshError("failed", run.stderr.trim() || `exit ${run.exitCode}`);
      const data = Buffer.from(run.stdout, "utf8");
      return { data: data.subarray(0, max), size: null, truncated: data.length > max };
    }
    const size = await new Promise<number>((resolve, reject) =>
      sftp.stat(path, (error, stats) => {
        if (error) return reject(new SshError("failed", error.message));
        if (stats.isDirectory()) return reject(new SshError("failed", "is a directory"));
        resolve(stats.size);
      })
    );
    const data = await new Promise<Buffer>((resolve, reject) => {
      const parts = collector(max);
      const stream = sftp.createReadStream(path, { start: 0, end: Math.max(0, Math.min(size, max) - 1) });
      stream.on("data", (chunk: Buffer) => parts.push(chunk));
      stream.on("error", (error: Error) => reject(new SshError("failed", error.message)));
      stream.on("end", () => resolve(parts.bytes()));
      stream.on("close", () => resolve(parts.bytes()));
    });
    return { data, size, truncated: size > max };
  } finally {
    client.end();
  }
}

/** Writes a whole file, replacing it (SFTP, else `cat >`). */
export async function sshWriteFile(service: ServiceConnection, transport: SshTransport, path: string, data: Buffer): Promise<{ bytes: number }> {
  if (data.length > SSH_LIMITS.fileMaxBytes) throw new SshError("failed", "too large");
  const client = await open(service, transport);
  try {
    const sftp = await sftpOf(client);
    if (!sftp) {
      const run = await execOn(client, `cat > ${shellQuote(path)}`, SSH_LIMITS.runTimeoutMs, data);
      if (run.exitCode !== 0) throw new SshError("failed", run.stderr.trim() || `exit ${run.exitCode}`);
      return { bytes: data.length };
    }
    await new Promise<void>((resolve, reject) => sftp.writeFile(path, data, (error) => (error ? reject(new SshError("failed", error.message)) : resolve())));
    return { bytes: data.length };
  } finally {
    client.end();
  }
}

/**
 * The page's test: signs in, runs nothing. Learns the host's key when none is
 * pinned (`hostKey` in the answer, saved with the service); with one pinned,
 * a different key fails `hostkey-changed` and says which one was shown, for
 * the page to offer trusting it.
 */
export async function probeSsh(service: ServiceConnection, transport: SshTransport): Promise<{ ok: boolean; message: string; hostKey?: string; code?: SshFailureCode }> {
  try {
    const { client, hostKey } = await connect(targetOf(service, transport), service.hostKey ?? null);
    client.end();
    return { ok: true, hostKey, message: t(service.hostKey ? "stores.services.ssh.verified" : "stores.services.ssh.verifiedNewKey", { fingerprint: hostKey }) };
  } catch (error) {
    const e = error instanceof SshError ? error : new SshError("failed", error instanceof Error ? error.message : String(error));
    return { ok: false, code: e.code, ...(e.seen ? { hostKey: e.seen } : {}), message: sshFailureMessage(e) };
  }
}

/** The public half of a private key, as a line of authorized_keys; null when
 *  the text is not a key ssh2 reads (or an encrypted one). */
export function sshPublicKeyOf(privateKey: string, comment: string): { line: string; fingerprint: string } | null {
  const parsed = utils.parseKey(`${privateKey.trim()}\n`);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key || key instanceof Error) return null;
  const blob = key.getPublicSSH();
  return { line: `${key.type} ${blob.toString("base64")} ${comment}`.trim(), fingerprint: fingerprint(blob) };
}

/** What the page tells the user about a failure: a sentence of the dictionaries. */
export function sshFailureMessage(error: SshError): string {
  switch (error.code) {
    case "config":
      return error.detail.startsWith("key")
        ? t("stores.services.ssh.config.key")
        : error.detail === "account"
          ? t("stores.services.ssh.config.account")
          : error.detail === "credentials"
            ? t("stores.services.ssh.config.credentials")
            : t("stores.services.ssh.config.address");
    case "hostkey-unknown":
      return t("stores.services.ssh.hostKeyUnknown");
    case "hostkey-changed":
      return t("stores.services.ssh.hostKeyChanged", { fingerprint: error.seen ?? "?" });
    case "auth":
      return t("stores.services.ssh.auth");
    case "unreachable":
      return error.detail === "host"
        ? t("stores.services.ssh.unreachable.host")
        : error.detail === "refused"
          ? t("stores.services.ssh.unreachable.refused")
          : error.detail === "timeout"
            ? t("stores.services.ssh.unreachable.timeout")
            : t("stores.services.ssh.unreachable.network");
    default:
      return t("stores.services.ssh.failed", { reason: error.detail || error.code });
  }
}
