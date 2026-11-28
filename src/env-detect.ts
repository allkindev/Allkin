import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

export interface DistroInfo {
  id: string;
  prettyName: string;
}

export function detectDistro(): DistroInfo {
  const raw = readFileSync("/etc/os-release", "utf-8");
  const fields: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (!match) continue;
    fields[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return {
    id: fields.ID ?? "unknown",
    prettyName: fields.PRETTY_NAME ?? "Linux inconnu",
  };
}

const KNOWN_PACKAGE_MANAGERS = ["apt", "dnf", "pacman", "zypper"] as const;
export type PackageManager = (typeof KNOWN_PACKAGE_MANAGERS)[number];

function binaryExistsInPath(binary: string): boolean {
  const pathDirs = (process.env.PATH ?? "").split(delimiter);
  return pathDirs.some((dir) => dir && existsSync(join(dir, binary)));
}

export function detectPackageManager(): PackageManager | null {
  for (const manager of KNOWN_PACKAGE_MANAGERS) {
    if (binaryExistsInPath(manager)) return manager;
  }
  return null;
}

export interface PrivilegeInfo {
  isRoot: boolean;
  sudoAvailable: boolean;
  /** sudo runs a command without asking for a password: the case of the
   *  `allkin` user, which the installation gives a NOPASSWD rule
   *  (/etc/sudoers.d/allkin). */
  sudoWithoutPassword: boolean;
}

let sudoWithoutPassword: boolean | undefined;

/**
 * Whether the sudo policy lets this account run a command without a password.
 * `-n` fails rather than wait for one; `-k` sets aside a password typed a
 * moment ago in the same terminal (a server started by hand), without
 * forgetting it, so that only the rule answers. Asked once per process: every
 * call of sudo goes to the system's log.
 */
function sudoAsksNoPassword(): boolean {
  sudoWithoutPassword ??= spawnSync("sudo", ["-n", "-k", "true"], { stdio: "ignore", timeout: 5000 }).status === 0;
  return sudoWithoutPassword;
}

export function detectPrivileges(): PrivilegeInfo {
  const isRoot = process.getuid?.() === 0;
  const sudoAvailable = binaryExistsInPath("sudo");
  return {
    isRoot,
    sudoAvailable,
    // Root needs no sudo, and a sudo that is not there is not worth a try.
    sudoWithoutPassword: !isRoot && sudoAvailable && sudoAsksNoPassword(),
  };
}
