/**
 * Another program is installing software on the machine (2026-12-16) — on a
 * new one, the system's own updates, which start by themselves in its first
 * minutes. apt, zypper, pacman and apk then refuse at once; dnf and yum wait
 * by themselves. What tells it, for whoever installs a package: Tailscale
 * (tailscale.ts) and nftables (allkin-system-helper.ts).
 *
 * Node's own modules only: root's helper reads this file too.
 */
import { readFileSync, statSync } from "node:fs";

/** The files apt and dpkg lock while they work. */
const APT_LOCKS = ["/var/lib/dpkg/lock-frontend", "/var/lib/dpkg/lock", "/var/lib/apt/lists/lock", "/var/cache/apt/archives/lock"];

/** A file as /proc/locks names it: "major:minor:inode", the first two in hexadecimal. */
function lockKey(path: string): string | null {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & ~0xfffn);
    const minor = (dev & 0xffn) | ((dev >> 12n) & ~0xffn);
    const hex = (value: bigint) => value.toString(16).padStart(2, "0");
    return `${hex(major)}:${hex(minor)}:${ino}`;
  } catch {
    return null;
  }
}

/** The program that holds one of apt's locks: its short name ("apt-get",
 *  "unattended-upgr"), "" when it cannot be named, null when none is seen to
 *  be held. Reads /proc/locks, which needs no right; a machine whose file
 *  system numbers its devices otherwise (btrfs) shows nothing here, and the
 *  refusal of the command tells it instead (packagesLocked). */
export function packagesHolder(paths: string[] = APT_LOCKS): string | null {
  const keys = new Set(paths.map(lockKey).filter((key): key is string => key !== null));
  if (keys.size === 0) return null;
  let text = "";
  try {
    text = readFileSync("/proc/locks", "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n")) {
    const held = /^\d+: \S+\s+\S+\s+WRITE\s+(-?\d+)\s+(\S+)/.exec(line);
    if (!held || !keys.has(held[2])) continue;
    try {
      return readFileSync(`/proc/${held[1]}/comm`, "utf8").trim();
    } catch {
      return "";
    }
  }
  return null;
}

/** A package manager refused because another one is at work. Its exit status
 *  does not say so (apt: 100 for everything), its words do — in English, the
 *  command being run with LC_ALL=C. */
export function packagesLocked(output: string): boolean {
  return /could not get lock|unable to lock (?:directory|database|the administration)|unable to acquire the dpkg|is locked by another process|was locked by another process|system management is locked/i.test(output);
}

/** Why a command failed, in its words: the last line of its errors — but the
 *  commands a shell script echoes ("+ apt-get update") —, else of its output. */
export function failureLine(stderr: string, stdout: string): string {
  const last = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !/^\++ /.test(line))
      .at(-1);
  return last(stderr) ?? last(stdout) ?? "";
}
