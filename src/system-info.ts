/**
 * Everything worth knowing about the machine, for the window "System
 * information" of the System page (2026-10-20) — what msinfo32 gives on
 * Windows: the system, the processor, the memory, the disks, the network and
 * Allkin itself.
 *
 * Read from node:os, /proc, /sys and /etc only: no command is run, no package
 * is added, nothing leaves the machine. Linux first: on another system a
 * value that cannot be read is null (a list, empty), never guessed.
 */
import { existsSync, readdirSync, readFileSync, statfsSync } from "node:fs";
import { arch, cpus, freemem, hostname, loadavg, networkInterfaces, release as kernelRelease, totalmem, type as osType, uptime, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLKIN_DIR } from "./config.js";
import { interfaceKind, type AddressKind } from "./network.js";

export interface SystemDetails {
  system: {
    hostname: string;
    /** The distribution's own name ("Ubuntu 26.04 LTS"), else the kernel's. */
    os: string;
    kernel: string;
    arch: string;
    /** The maker and the model, as the firmware names them. */
    model: string | null;
    /** The processor runs under a hypervisor: a virtual machine. */
    virtual: boolean;
    bootedAt: string;
    timezone: string;
    locale: string | null;
  };
  cpu: {
    model: string;
    /** Threads the system schedules on. */
    logical: number;
    physical: number | null;
    sockets: number | null;
    /** The average speed of the cores now, and the highest they reach (MHz). */
    mhz: number | null;
    maxMhz: number | null;
    load: [number, number, number];
    /** °C, from the processor's own sensor when there is one. */
    temperature: number | null;
  };
  memory: {
    total: number;
    used: number;
    /** What programs can still take without swapping (MemAvailable). */
    available: number;
    /** The cache and buffers of the kernel, given back on demand. */
    cache: number | null;
    swapTotal: number;
    swapUsed: number;
  };
  disks: Array<{
    mount: string;
    device: string;
    type: string;
    total: number;
    used: number;
    free: number;
    percent: number;
    /** It holds ~/.allkin. */
    allkin: boolean;
  }>;
  network: {
    interfaces: Array<{ name: string; kind: AddressKind; mac: string | null; ipv4: string[]; ipv6: string[] }>;
    gateway: string | null;
    dns: string[];
  };
  allkin: {
    version: string;
    node: string;
    pid: number;
    user: string;
    startedAt: string;
    installDir: string;
    dataDir: string;
    listen: { host: string; port: number };
    /** Started by systemd (a service), or by hand. */
    service: boolean;
  };
}

const INSTALL_DIR = fileURLToPath(new URL("..", import.meta.url));

/** The file systems that are disks: what a person calls a volume. */
const DISK_TYPES = new Set(["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "vfat", "exfat", "ntfs", "ntfs3", "fuseblk", "hfsplus", "apfs", "jfs", "reiserfs", "bcachefs"]);

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

export function osName(): string {
  const release = read("/etc/os-release");
  return release?.match(/^PRETTY_NAME="?([^"\n]+)"?/m)?.[1] ?? `${osType()} ${kernelRelease()}`;
}

/** The maker and the model, from the firmware: "LENOVO ThinkCentre M720q". */
function machineModel(): string | null {
  const field = (name: string) => read(`/sys/class/dmi/id/${name}`)?.trim() ?? "";
  // Placeholders firmwares leave in empty fields.
  const blank = /^(to be filled|default string|system product name|system manufacturer|not specified|none|o\.e\.m\.|\s*$)/i;
  const parts = [field("sys_vendor"), field("product_name")].filter((part) => !blank.test(part));
  return parts.length ? [...new Set(parts)].join(" ") : null;
}

/** Physical cores and sockets, from the pairs (socket, core) of /proc/cpuinfo;
 *  null where the processor does not tell (most ARM boards). */
function cpuTopology(): { physical: number | null; sockets: number | null; hypervisor: boolean } {
  const info = read("/proc/cpuinfo");
  if (!info) return { physical: null, sockets: null, hypervisor: false };
  const cores = new Set<string>();
  const sockets = new Set<string>();
  let hypervisor = false;
  for (const block of info.split(/\n\s*\n/)) {
    const socket = block.match(/^physical id\s*:\s*(\d+)/m)?.[1];
    const core = block.match(/^core id\s*:\s*(\d+)/m)?.[1];
    if (socket !== undefined && core !== undefined) {
      sockets.add(socket);
      cores.add(`${socket}:${core}`);
    }
    if (/^flags\s*:.*\bhypervisor\b/m.test(block)) hypervisor = true;
  }
  return { physical: cores.size || null, sockets: sockets.size || null, hypervisor };
}

function maxCpuMhz(): number | null {
  const khz = Number(read("/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq")?.trim());
  return Number.isFinite(khz) && khz > 0 ? Math.round(khz / 1000) : null;
}

/** The processor's temperature: its hardware monitor (coretemp, k10temp…),
 *  else the thermal zone of the package. */
function cpuTemperature(): number | null {
  const celsius = (path: string) => {
    const milli = Number(read(path)?.trim());
    return Number.isFinite(milli) && milli > 0 ? Math.round(milli / 100) / 10 : null;
  };
  const hwmon = "/sys/class/hwmon";
  if (existsSync(hwmon)) {
    for (const entry of readdirSync(hwmon)) {
      const name = read(join(hwmon, entry, "name"))?.trim() ?? "";
      if (!/^(coretemp|k10temp|zenpower|cpu_thermal|soc_thermal)$/.test(name)) continue;
      const value = celsius(join(hwmon, entry, "temp1_input"));
      if (value !== null) return value;
    }
  }
  const thermal = "/sys/class/thermal";
  if (existsSync(thermal)) {
    for (const entry of readdirSync(thermal)) {
      if (!entry.startsWith("thermal_zone")) continue;
      const kind = read(join(thermal, entry, "type"))?.trim() ?? "";
      if (!/^(x86_pkg_temp|cpu|soc|cpu-thermal|cpu_thermal)/.test(kind)) continue;
      const value = celsius(join(thermal, entry, "temp"));
      if (value !== null) return value;
    }
  }
  return null;
}

/** /proc/meminfo in bytes, by field name. */
function meminfo(): Record<string, number> {
  const fields: Record<string, number> = {};
  for (const line of (read("/proc/meminfo") ?? "").split("\n")) {
    const match = line.match(/^(\w+(?:\(\w+\))?):\s+(\d+)\s*kB/);
    if (match) fields[match[1]] = Number(match[2]) * 1024;
  }
  return fields;
}

function memory(): SystemDetails["memory"] {
  const fields = meminfo();
  const total = fields.MemTotal ?? totalmem();
  const available = fields.MemAvailable ?? freemem();
  const cache = fields.Cached !== undefined ? (fields.Cached ?? 0) + (fields.Buffers ?? 0) + (fields.SReclaimable ?? 0) : null;
  const swapTotal = fields.SwapTotal ?? 0;
  return {
    total,
    used: Math.max(0, total - available),
    available,
    cache,
    swapTotal,
    swapUsed: Math.max(0, swapTotal - (fields.SwapFree ?? swapTotal)),
  };
}

/** /proc/mounts writes a space of a path as \040. */
const unescapeMount = (path: string) => path.replace(/\\([0-7]{3})/g, (_m, octal: string) => String.fromCharCode(parseInt(octal, 8)));

/** The mounted volumes; a device mounted several times (btrfs subvolumes)
 *  shows once, at its shortest path. */
function disks(): SystemDetails["disks"] {
  const byDevice = new Map<string, { mount: string; device: string; type: string }>();
  for (const line of (read("/proc/mounts") ?? "").split("\n")) {
    const [device, rawMount, type] = line.split(" ");
    if (!device || !rawMount || !DISK_TYPES.has(type)) continue;
    const mount = unescapeMount(rawMount);
    if (mount.startsWith("/snap/") || mount.startsWith("/var/snap/")) continue;
    const known = byDevice.get(device);
    if (!known || mount.length < known.mount.length) byDevice.set(device, { mount, device, type });
  }
  const list: SystemDetails["disks"] = [];
  for (const { mount, device, type } of byDevice.values()) {
    try {
      const stats = statfsSync(mount);
      const total = stats.bsize * stats.blocks;
      if (total <= 0) continue;
      const free = stats.bsize * stats.bavail;
      const used = total - free;
      list.push({ mount, device, type, total, used, free, percent: (used / total) * 100, allkin: false });
    } catch {
      // A volume this user may not look into: left out.
    }
  }
  // The volume that holds ~/.allkin: the longest mount that contains it.
  const holder = list.filter((disk) => ALLKIN_DIR === disk.mount || ALLKIN_DIR.startsWith(disk.mount.endsWith("/") ? disk.mount : `${disk.mount}/`)).sort((a, b) => b.mount.length - a.mount.length)[0];
  if (holder) holder.allkin = true;
  return list.sort((a, b) => a.mount.localeCompare(b.mount));
}

/** The default route's gateway, from /proc/net/route (little-endian hex). */
function gateway(): string | null {
  for (const line of (read("/proc/net/route") ?? "").split("\n").slice(1)) {
    const [, destination, hex, flags] = line.trim().split(/\s+/);
    if (destination !== "00000000" || !hex || (Number.parseInt(flags ?? "0", 16) & 2) === 0) continue;
    const value = Number.parseInt(hex, 16);
    if (!Number.isFinite(value)) continue;
    return [value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >>> 24) & 255].join(".");
  }
  return null;
}

/** The DNS servers; behind systemd-resolved's stub (127.0.0.53), the ones it asks. */
function dnsServers(): string[] {
  const servers = (path: string) => [...(read(path) ?? "").matchAll(/^nameserver\s+(\S+)/gm)].map((m) => m[1]);
  const own = servers("/etc/resolv.conf");
  if (own.length && own.every((server) => server.startsWith("127."))) {
    const upstream = servers("/run/systemd/resolve/resolv.conf");
    if (upstream.length) return upstream;
  }
  return own;
}

function network(): SystemDetails["network"] {
  const interfaces = Object.entries(networkInterfaces())
    .map(([name, list]) => {
      const entries = (list ?? []).filter((entry) => !entry.internal);
      const mac = entries.find((entry) => entry.mac && entry.mac !== "00:00:00:00:00:00")?.mac ?? null;
      return {
        name,
        kind: interfaceKind(name),
        mac,
        ipv4: entries.filter((entry) => entry.family === "IPv4").map((entry) => entry.address),
        ipv6: entries.filter((entry) => entry.family === "IPv6").map((entry) => entry.address),
      };
    })
    .filter((entry) => entry.ipv4.length || entry.ipv6.length);
  return { interfaces, gateway: gateway(), dns: dnsServers() };
}

export function systemDetails(options: { version: string; listen: { host: string; port: number } }): SystemDetails {
  const list = cpus();
  const topology = cpuTopology();
  const speeds = list.map((cpu) => cpu.speed).filter((speed) => speed > 0);
  const [one, five, fifteen] = loadavg();
  return {
    system: {
      hostname: hostname(),
      os: osName(),
      kernel: kernelRelease(),
      arch: arch(),
      model: machineModel(),
      virtual: topology.hypervisor,
      bootedAt: new Date(Date.now() - uptime() * 1000).toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: process.env.LANG || process.env.LC_ALL || null,
    },
    cpu: {
      model: list[0]?.model?.replace(/\s+/g, " ").trim() ?? "",
      logical: list.length,
      physical: topology.physical,
      sockets: topology.sockets,
      mhz: speeds.length ? Math.round(speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length) : null,
      maxMhz: maxCpuMhz(),
      load: [one, five, fifteen],
      temperature: cpuTemperature(),
    },
    memory: memory(),
    disks: disks(),
    network: network(),
    allkin: {
      version: options.version,
      node: process.version,
      pid: process.pid,
      user: userInfo().username,
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      installDir: INSTALL_DIR.replace(/\/$/, ""),
      dataDir: ALLKIN_DIR,
      listen: options.listen,
      service: Boolean(process.env.INVOCATION_ID),
    },
  };
}
