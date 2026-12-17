/**
 * Root's hand for the firewall and the SSH server (2026-10-21, Settings ›
 * Network › Firewall and Settings › Network and SSH), run by system-helper.ts under
 * `sudo -n -k`, one operation per run, by its argument list — never a shell.
 *
 * Standalone on purpose, like allkin-admin-helper.ts: node's own modules and
 * three pure modules (firewall-rules.ts, sshd-settings.ts, packages-busy.ts) only —
 * nothing of Allkin's settings, log or journal is read. What crosses over is
 * a plan, checked again here, never a text to load: the helper writes the
 * rules and the SSH settings itself, from that plan.
 *
 *   firewall-read      the table of rules in force (and what it refused), the
 *                      file the machine loads at its start, its unit
 *   firewall-apply     stdin {plan} or {off: true}: the rules in force now
 *   firewall-persist   stdin {plan} or {off: true}: the same at every start
 *                      of the machine (FIREWALL_FILE and FIREWALL_UNIT)
 *   firewall-install   nftables, from the distribution's packages
 *   sshd-read          stdin {user}: what the SSH server uses (`sshd -T`),
 *                      Allkin's file, the service that runs it, and whether
 *                      that account has a password (yes or no, nothing else)
 *   sshd-apply         stdin {settings, closeOldPorts}: Allkin's file of SSH
 *                      settings — a new port added to the old ones, kept until
 *                      closed —, checked by `sshd -t`, then the server told and
 *                      heard on its port; put back as it was when any refuses
 *
 * And the actions on the machine (2026-10-26, machine.ts):
 *
 *   machine-reboot             the machine restarts (`systemctl reboot`)
 *   machine-network-restart    stdin {unit}: the service of the machine's network,
 *                              one of NETWORK_UNITS and running, restarted
 *   machine-tailscaled-restart Tailscale's service restarted
 *   machine-guests             the containers and virtual machines running,
 *                              counted: what a restart of the machine stops
 *
 * Answers one line of JSON on stdout: {ok:true,result} or {ok:false,code,message}.
 */
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { checkPlan, FIREWALL_FILE, FIREWALL_TABLE, FIREWALL_UNIT, renderFirewall, type FirewallPlan } from "./firewall-rules.js";
import { failureLine, packagesLocked } from "./packages-busy.js";
import {
  checkSshSettings,
  listenHosts,
  MAX_KEPT_PORTS,
  parseSshdEffective,
  readSshDropIn,
  renderSshDropIn,
  SSHD_DROP_IN,
  SSHD_DROP_IN_DIR,
  type SshDropIn,
  type SshSettings,
} from "./sshd-settings.js";

type Answer = { ok: true; result: unknown } | { ok: false; code: string; message: string };

class HelperError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// /snap/bin last: LXD's `lxc` comes from a snap on Ubuntu.
const BIN_DIRS = ["/usr/sbin", "/usr/bin", "/sbin", "/bin", "/usr/local/sbin", "/usr/local/bin", "/snap/bin"];
const UNIT_PATH = `/etc/systemd/system/${FIREWALL_UNIT}`;

function findBinary(name: string): string | null {
  for (const dir of BIN_DIRS) {
    const path = join(dir, name);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not here.
    }
  }
  return null;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(command: string, args: string[], { input, timeoutMs = 30_000, env }: { input?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Run {
  const result = spawnSync(command, args, { input, timeout: timeoutMs, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: env ?? process.env });
  return { status: result.status, stdout: result.stdout ?? "", stderr: `${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}` };
}

/** The last line of an output that says something. */
function lastLine(text: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  );
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** systemd runs the machine (not a container's shell, not WSL without it). */
function hasSystemd(): boolean {
  return existsSync("/run/systemd/system") && findBinary("systemctl") !== null;
}

function systemctl(args: string[], timeoutMs = 60_000): Run {
  return run(findBinary("systemctl") ?? "systemctl", args, { timeoutMs });
}

function unitProperty(unit: string, property: string): string {
  return systemctl(["show", "-p", property, "--value", unit], 10_000).stdout.trim();
}

async function stdinJson(): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HelperError("EINVAL", "stdin is not JSON");
  }
}

// ---- The firewall ----

function nftBinary(): string {
  const nft = findBinary("nft");
  if (!nft) throw new HelperError("ENOENT", "nft not found");
  return nft;
}

/** {plan} or {off: true}: nothing else is taken. */
function firewallTarget(input: unknown): FirewallPlan | null {
  const value = input as { off?: unknown; plan?: unknown } | null;
  if (value?.off === true) return null;
  try {
    return checkPlan(value?.plan);
  } catch {
    throw new HelperError("EINVAL", "invalid firewall plan");
  }
}

/** What the rules refused since they were loaded: the sum of the counters
 *  of the table's refusals, from nft's JSON. */
function droppedPackets(json: string): number | null {
  try {
    const items = (JSON.parse(json) as { nftables?: Array<{ rule?: { expr?: Array<Record<string, unknown>> } }> }).nftables ?? [];
    let total = 0;
    for (const item of items) {
      const expr = item.rule?.expr ?? [];
      if (!expr.some((part) => "drop" in part)) continue;
      for (const part of expr) {
        const counter = part.counter as { packets?: unknown } | undefined;
        if (typeof counter?.packets === "number") total += counter.packets;
      }
    }
    return total;
  } catch {
    return null;
  }
}

function firewallRead(): unknown {
  const nft = findBinary("nft");
  const systemd = hasSystemd();
  let table = false;
  let dropped: number | null = null;
  if (nft) {
    const json = run(nft, ["-j", "list", "table", "inet", FIREWALL_TABLE], { timeoutMs: 10_000 });
    if (json.status === 0) {
      table = true;
      dropped = droppedPackets(json.stdout);
    } else {
      // An nft without JSON: whether the table is there is enough.
      table = run(nft, ["list", "table", "inet", FIREWALL_TABLE], { timeoutMs: 10_000 }).status === 0;
    }
  }
  const unit = systemd && existsSync(UNIT_PATH) ? { enabled: unitProperty(FIREWALL_UNIT, "UnitFileState") === "enabled", active: unitProperty(FIREWALL_UNIT, "ActiveState") === "active" } : null;
  return { nft: Boolean(nft), table, dropped, file: readText(FIREWALL_FILE), systemd, unit };
}

/** The rules in force now: the table replaced whole (one transaction), or
 *  taken away. */
function firewallApply(target: FirewallPlan | null): unknown {
  const nft = nftBinary();
  if (!target) {
    if (run(nft, ["list", "table", "inet", FIREWALL_TABLE], { timeoutMs: 10_000 }).status === 0) {
      const result = run(nft, ["delete", "table", "inet", FIREWALL_TABLE], { timeoutMs: 15_000 });
      if (result.status !== 0) throw new HelperError("EFAILED", lastLine(result.stderr) || "nft delete failed");
    }
    return { table: false };
  }
  const result = run(nft, ["-f", "-"], { input: renderFirewall(target), timeoutMs: 15_000 });
  if (result.status !== 0) throw new HelperError("EFAILED", lastLine(result.stderr) || "nft refused the rules");
  return { table: true };
}

function unitText(nft: string): string {
  return [
    "# Written by Allkin (Settings › Network and SSH › Firewall): loads Allkin's firewall at",
    "# the start of the machine, before its network. Removed with the rules.",
    "[Unit]",
    "Description=Allkin firewall: what comes from the Internet",
    "DefaultDependencies=no",
    "Wants=network-pre.target",
    "Before=network-pre.target",
    // After the firewalls that flush every table as they start.
    "After=local-fs.target nftables.service firewalld.service ufw.service",
    "",
    "[Service]",
    "Type=oneshot",
    "RemainAfterExit=yes",
    `ExecStart=${nft} -f ${FIREWALL_FILE}`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

/** Every start of the machine loads the same rules: the file, and the unit
 *  that loads it before the network comes up. Without systemd only the file
 *  stays, and Allkin loads it again as it starts. */
function firewallPersist(target: FirewallPlan | null): unknown {
  const systemd = hasSystemd();
  if (!target) {
    if (systemd && existsSync(UNIT_PATH)) {
      systemctl(["disable", FIREWALL_UNIT]);
      rmSync(UNIT_PATH, { force: true });
      systemctl(["daemon-reload"]);
      // A unit gone leaves its "active" state behind until reset.
      systemctl(["reset-failed", FIREWALL_UNIT]);
    }
    rmSync(FIREWALL_FILE, { force: true });
    return { persisted: "none" };
  }
  const nft = nftBinary();
  mkdirSync(join(FIREWALL_FILE, ".."), { recursive: true, mode: 0o755 });
  writeFileSync(FIREWALL_FILE, renderFirewall(target), { mode: 0o644 });
  if (!systemd) return { persisted: "allkin" };
  const unit = unitText(nft);
  if (readText(UNIT_PATH) !== unit) {
    writeFileSync(UNIT_PATH, unit, { mode: 0o644 });
    systemctl(["daemon-reload"]);
  }
  // Enabled for the next start; started now (the rules are in force already:
  // loading them again changes nothing) so that the unit says "active".
  const enable = systemctl(["enable", "--now", FIREWALL_UNIT]);
  if (enable.status !== 0) throw new HelperError("EFAILED", lastLine(enable.stderr) || "systemctl enable failed");
  return { persisted: "boot" };
}

/** nftables from the distribution's packages: the first manager found.
 *  EPKGBUSY: another program is installing software on the machine. */
function firewallInstall(): unknown {
  if (findBinary("nft")) return { installed: true, manager: "" };
  const env = { ...process.env, DEBIAN_FRONTEND: "noninteractive", LC_ALL: "C" };
  const managers: Array<[string, string[][]]> = [
    ["apt-get", [["install", "-y", "nftables"], ["update"], ["install", "-y", "nftables"]]],
    ["dnf", [["install", "-y", "nftables"]]],
    ["yum", [["install", "-y", "nftables"]]],
    ["pacman", [["-S", "--noconfirm", "--needed", "nftables"]]],
    ["zypper", [["--non-interactive", "install", "nftables"]]],
    ["apk", [["add", "nftables"]]],
  ];
  for (const [name, steps] of managers) {
    const bin = findBinary(name);
    if (!bin) continue;
    let last: Run | null = null;
    for (const args of steps) {
      last = run(bin, args, { timeoutMs: 5 * 60_000, env });
      // apt: an install that worked ends the steps; a failed one is tried
      // again after reading the lists of packages (a fresh machine has none).
      if (name === "apt-get" && args[0] === "install" && last.status === 0) break;
    }
    if (findBinary("nft")) return { installed: true, manager: name };
    if (last && packagesLocked(last.stderr)) throw new HelperError("EPKGBUSY", failureLine(last.stderr, ""));
    throw new HelperError("EFAILED", failureLine(last?.stderr ?? "", last?.stdout ?? "") || `${name} failed`);
  }
  throw new HelperError("ENOMANAGER", "no package manager known");
}

// ---- The SSH server ----

/** The unit that runs the SSH server — ssh on Debian and Ubuntu, sshd
 *  elsewhere — and the socket that starts it, when there is one (Ubuntu
 *  since 22.10). */
function sshService(): { unit: string; active: boolean; socket: string; socketActive: boolean } | null {
  if (!hasSystemd()) return null;
  for (const name of ["ssh", "sshd"]) {
    if (unitProperty(`${name}.service`, "LoadState") !== "loaded") continue;
    // On Debian, sshd.service is another name of ssh.service.
    const unit = unitProperty(`${name}.service`, "Id") || `${name}.service`;
    const base = unit.replace(/\.service$/, "");
    const socket = unitProperty(`${base}.socket`, "LoadState") === "loaded" ? `${base}.socket` : "";
    return {
      unit,
      active: unitProperty(unit, "ActiveState") === "active",
      socket,
      socketActive: socket ? unitProperty(socket, "ActiveState") === "active" : false,
    };
  }
  return null;
}

function sshdBinary(): string {
  const sshd = findBinary("sshd");
  if (!sshd) throw new HelperError("ENOENT", "sshd not found");
  return sshd;
}

/** `sshd -T`: every setting the server uses, one per line. */
function sshdEffective(sshd: string): { text: string | null; error: string } {
  const result = run(sshd, ["-T"], { timeoutMs: 15_000 });
  return result.status === 0 ? { text: result.stdout, error: "" } : { text: null, error: lastLine(result.stderr) };
}

/** The main file reads the folder Allkin writes in. */
function readsDropIns(): boolean {
  const main = readText("/etc/ssh/sshd_config") ?? "";
  return main.split("\n").some((line) => /^\s*Include\s+.*sshd_config\.d\//i.test(line));
}

/** Does the account have a password that opens it? Read in the machine's
 *  own file, of which nothing else leaves: null for an account that is not
 *  in it (a directory's), false for one without a password or locked (the
 *  SSH server takes no empty password). */
function accountHasPassword(user: unknown): boolean | null {
  if (typeof user !== "string" || !/^[a-z_][a-z0-9_.-]{0,31}\$?$/i.test(user)) return null;
  const shadow = readText("/etc/shadow");
  if (shadow === null) return null;
  for (const line of shadow.split("\n")) {
    const [name, hash] = line.split(":");
    if (name !== user) continue;
    if (hash === undefined) return null;
    return hash !== "" && !hash.startsWith("!") && !hash.startsWith("*");
  }
  return null;
}

function sshdRead(input: unknown): unknown {
  const sshd = findBinary("sshd");
  const service = sshService();
  const accountPassword = accountHasPassword((input as { user?: unknown } | null)?.user);
  if (!sshd) return { sshd: false, effective: null, error: "", dropIn: null, readsDropIns: false, service, accountPassword };
  const { text, error } = sshdEffective(sshd);
  return { sshd: true, effective: text, error, dropIn: readText(SSHD_DROP_IN), readsDropIns: readsDropIns(), service, accountPassword };
}

type SshReloaded = "socket" | "service" | "none" | "manual";

/** Tells the server its settings changed: through its socket when systemd
 *  listens for it and the ports moved (the socket's ports come from the SSH
 *  settings, read again by systemd; restarting the socket restarts the
 *  server that needs it), else a reload — the server reads its settings
 *  again, sessions stay. Not running: it reads them when it starts. */
function tellSshServer(portsChanged: boolean): SshReloaded {
  const service = sshService();
  if (!service) return "manual";
  if (portsChanged && service.socketActive) {
    systemctl(["daemon-reload"]);
    const restart = systemctl(["restart", service.socket]);
    if (restart.status !== 0) throw new HelperError("EFAILED", lastLine(restart.stderr) || "socket restart failed");
    return "socket";
  }
  if (service.active) {
    const reload = systemctl(["reload-or-restart", service.unit]);
    if (reload.status !== 0) throw new HelperError("EFAILED", lastLine(reload.stderr) || "reload failed");
    return "service";
  }
  return "none";
}

/** Nothing listens on the port, on any address of the machine. */
async function portFree(port: number): Promise<boolean> {
  const bind = (host: string) =>
    new Promise<boolean>((resolve) => {
      const server = createServer();
      // Only "in use" says the port is taken: a machine without IPv6 refuses "::" otherwise.
      server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code !== "EADDRINUSE"));
      server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
    });
  return (await bind("0.0.0.0")) && (await bind("::"));
}

/** An SSH server greets on that address: its first words are "SSH-". */
function sshGreets(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    let done = false;
    const end = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1_500, () => end(false));
    socket.once("error", () => end(false));
    socket.once("close", () => end(false));
    socket.once("data", (chunk: Buffer) => end(chunk.toString("latin1").startsWith("SSH-")));
  });
}

/** The server answers on one of the addresses, within a few seconds: it may
 *  still be starting, and a server under attack drops some connections. */
async function sshAnswers(hosts: string[], port: number): Promise<boolean> {
  const until = Date.now() + 8_000;
  for (;;) {
    for (const host of hosts) if (await sshGreets(host, port)) return true;
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

function sameNumbers(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

/** Writes Allkin's settings over what its file held, and never leaves the
 *  machine with an SSH server that answers less than before (2026-11-12):
 *
 *   - a new port must be free, and is ADDED: the ports the server listened
 *     on stay open, written as kept, until `closeOldPorts` takes them away —
 *     a firewall Allkin does not see may close the new one;
 *   - `sshd -t` checks the file;
 *   - the server is told (tellSshServer), then asked for its greeting on its
 *     port, from the machine itself.
 *
 *  A file refused, a server that would not take it or that does not answer
 *  afterwards: the file goes back as it was and the server is told again. */
async function sshdApply(input: unknown): Promise<unknown> {
  const sshd = sshdBinary();
  const request = (input ?? {}) as { settings?: unknown; closeOldPorts?: unknown };
  let patch: SshSettings;
  try {
    patch = checkSshSettings(request.settings);
  } catch {
    throw new HelperError("EINVAL", "invalid SSH settings");
  }
  const closeOld = request.closeOldPorts === true;
  const before = readText(SSHD_DROP_IN);
  const current = before ? readSshDropIn(before) : {};
  const was = sshdEffective(sshd);
  // What the server listened on; its own file's ports when it could not say.
  const listened = was.text ? parseSshdEffective(was.text).ports : [current.port, ...(current.keepPorts ?? [])].filter((port) => port !== undefined);

  const write = (settings: SshDropIn) => {
    mkdirSync(SSHD_DROP_IN_DIR, { recursive: true, mode: 0o755 });
    writeFileSync(SSHD_DROP_IN, renderSshDropIn(settings), { mode: 0o644 });
  };
  const restore = () => {
    if (before === null) rmSync(SSHD_DROP_IN, { force: true });
    else writeFileSync(SSHD_DROP_IN, before, { mode: 0o644 });
  };
  /** The file back as it was, and the server told so — as well as it can be. */
  const undo = () => {
    restore();
    try {
      tellSshServer(true);
    } catch {
      // The first refusal is the one reported.
    }
  };

  const next: SshDropIn = { ...current, ...patch };
  if (closeOld) next.keepPorts = [];
  if (patch.port !== undefined) {
    if (!listened.includes(patch.port) && !(await portFree(patch.port))) {
      throw new HelperError("EPORTBUSY", `port ${patch.port} is in use`);
    }
    if (!closeOld) {
      // What would close with the new port alone in Allkin's file: the ports
      // to keep. A port the main file sets itself stays open anyway — and is
      // not written twice.
      write({ ...next, keepPorts: [] });
      const alone = sshdEffective(sshd);
      if (!alone.text) {
        restore();
        throw new HelperError("EREFUSED", alone.error || "sshd -T refused the settings");
      }
      const open = parseSshdEffective(alone.text).ports;
      next.keepPorts = listened.filter((port) => port !== patch.port && !open.includes(port)).slice(0, MAX_KEPT_PORTS);
    }
  }
  write(next);
  const check = run(sshd, ["-t"], { timeoutMs: 15_000 });
  if (check.status !== 0) {
    restore();
    throw new HelperError("EREFUSED", lastLine(check.stderr) || "sshd -t refused the settings");
  }
  const { text, error } = sshdEffective(sshd);
  const effective = text ? parseSshdEffective(text) : null;
  let reloaded: SshReloaded;
  try {
    reloaded = tellSshServer(!effective || !sameNumbers(effective.ports, listened));
  } catch (failure) {
    undo();
    throw failure;
  }
  if (effective && (reloaded === "socket" || reloaded === "service")) {
    const port = next.port ?? effective.ports[0];
    if (port !== undefined && !(await sshAnswers(listenHosts(effective, port), port))) {
      undo();
      throw new HelperError("ESILENT", `no SSH greeting on port ${port}`);
    }
  }
  return { reloaded, effective: text, error, dropIn: readText(SSHD_DROP_IN), keptPorts: next.keepPorts ?? [] };
}

// ---- The machine ----

/** The services that may run the machine's network; the first one running is
 *  the one machine.ts names. */
const NETWORK_UNITS = ["NetworkManager", "systemd-networkd", "networking"] as const;

function unitActive(unit: string): boolean {
  return systemctl(["is-active", "--quiet", unit], 10_000).status === 0;
}

/** The machine restarts. `systemctl reboot` only queues the job: it answers
 *  before the processes are stopped. */
function machineReboot(): unknown {
  if (hasSystemd()) {
    const result = systemctl(["reboot"], 30_000);
    if (result.status !== 0) throw new HelperError("EFAILED", lastLine(result.stderr) || "reboot refused");
    return { how: "systemd" };
  }
  const reboot = findBinary("reboot");
  if (!reboot) throw new HelperError("ENOENT", "no way to restart the machine");
  const result = run(reboot, [], { timeoutMs: 30_000 });
  if (result.status !== 0) throw new HelperError("EFAILED", lastLine(result.stderr) || "reboot refused");
  return { how: "reboot" };
}

/** {unit}: one of NETWORK_UNITS, running — nothing else is restarted here. */
function networkRestart(input: unknown): unknown {
  if (!hasSystemd()) throw new HelperError("ENOSYS", "systemd is not running");
  const asked = (input as { unit?: unknown } | null)?.unit;
  const unit = NETWORK_UNITS.find((name) => name === asked);
  if (!unit) throw new HelperError("EINVAL", "unknown network service");
  if (!unitActive(unit)) throw new HelperError("ENOENT", `${unit} is not running`);
  const result = systemctl(["restart", unit], 90_000);
  if (result.status !== 0) throw new HelperError("EFAILED", lastLine(result.stderr) || "restart failed");
  return { unit };
}

function tailscaledRestart(): unknown {
  if (!hasSystemd()) throw new HelperError("ENOSYS", "systemd is not running");
  if (systemctl(["cat", "tailscaled"], 10_000).status !== 0) throw new HelperError("ENOENT", "tailscaled is not a service here");
  const result = systemctl(["restart", "tailscaled"], 60_000);
  if (result.status !== 0) throw new HelperError("EFAILED", lastLine(result.stderr) || "restart failed");
  return {};
}

/** The containers and virtual machines running, by kind; null for a kind
 *  this machine does not have (or that did not answer). In an LXD or Incus
 *  cluster, only the members of this machine count. */
function machineGuests(): unknown {
  const here = hostname();
  const count = (name: string, args: string[], keep: (line: string) => boolean = () => true): number | null => {
    const bin = findBinary(name);
    if (!bin) return null;
    const result = run(bin, args, { timeoutMs: 10_000 });
    if (result.status !== 0) return null;
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .filter(keep).length;
  };
  const runningHere = (line: string): boolean => {
    const [state, location = ""] = line.split(",");
    return state === "RUNNING" && (location === "" || location === here);
  };
  return {
    docker: count("docker", ["ps", "-q"]),
    podman: count("podman", ["ps", "-q"]),
    lxd: count("lxc", ["list", "--format", "csv", "-c", "sL"], runningHere),
    incus: count("incus", ["list", "--format", "csv", "-c", "sL"], runningHere),
    libvirt: count("virsh", ["list", "--name"]),
  };
}

// ---- The run ----

async function run_(op: string | undefined): Promise<unknown> {
  switch (op) {
    case "firewall-read":
      return firewallRead();
    case "firewall-apply":
      return firewallApply(firewallTarget(await stdinJson()));
    case "firewall-persist":
      return firewallPersist(firewallTarget(await stdinJson()));
    case "firewall-install":
      return firewallInstall();
    case "sshd-read":
      return sshdRead(await stdinJson());
    case "sshd-apply":
      return sshdApply(await stdinJson());
    case "machine-reboot":
      return machineReboot();
    case "machine-network-restart":
      return networkRestart(await stdinJson());
    case "machine-tailscaled-restart":
      return tailscaledRestart();
    case "machine-guests":
      return machineGuests();
    default:
      throw new HelperError("EINVAL", `unknown operation: ${String(op)}`);
  }
}

function failure(error: unknown): Answer {
  const err = error as NodeJS.ErrnoException;
  return { ok: false, code: err?.code ?? "EIO", message: err?.message ?? String(error) };
}

async function main(): Promise<void> {
  const [op] = process.argv.slice(2);
  let answer: Answer;
  try {
    answer = { ok: true, result: await run_(op) };
  } catch (error) {
    answer = failure(error);
  }
  process.stdout.write(`${JSON.stringify(answer)}\n`);
  process.exitCode = answer.ok ? 0 : 1;
}

void main();
