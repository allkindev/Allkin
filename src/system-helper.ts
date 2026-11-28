/**
 * Runs root's hand for the firewall and the SSH server
 * (allkin-system-helper.ts, 2026-10-21): one operation per run, under
 * `sudo -n -k` — the NOPASSWD rule the installation gives Allkin's user, and
 * that rule alone (env-detect.ts) — or directly when Allkin runs as root.
 * sudo writes each run in the system's own log: the callers read as little
 * as they can, and keep what they read a moment.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { detectPrivileges } from "./env-detect.js";

const HELPER = fileURLToPath(new URL("./allkin-system-helper.js", import.meta.url));

/** How Allkin may act as root: it is root, sudo lets it without a password,
 *  or neither. Asked once per process. */
let accessCache: "root" | "sudo" | "none" | undefined;

export function systemAccess(): "root" | "sudo" | "none" {
  if (accessCache === undefined) {
    const { isRoot, sudoWithoutPassword } = detectPrivileges();
    accessCache = isRoot ? "root" : sudoWithoutPassword ? "sudo" : "none";
  }
  return accessCache;
}

/** What the helper refused, by its code (ENOENT, EFAILED, EREFUSED…), with
 *  the words of the command that refused; "ENOSUDO": sudo itself refused. */
export class SystemHelperError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** One operation as root, its input as JSON on stdin: its result, or a
 *  SystemHelperError. */
export function systemHelper<T>(op: string, input?: unknown, timeoutMs = 60_000): Promise<T> {
  return new Promise((resolvePromise, reject) => {
    const access = systemAccess();
    if (access === "none") {
      reject(new SystemHelperError("no root access", "ENOSUDO"));
      return;
    }
    // -n: fail rather than wait for a password; -k: the rule alone answers.
    const child =
      access === "root"
        ? spawn(process.execPath, [HELPER, op], { stdio: ["pipe", "pipe", "pipe"] })
        : spawn("sudo", ["-n", "-k", process.execPath, HELPER, op], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 64 * 1024) err += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new SystemHelperError(error.message, "ENOSUDO"));
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      let answer: { ok: boolean; result?: T; code?: string; message?: string } | null = null;
      try {
        answer = JSON.parse(Buffer.concat(out).toString("utf8"));
      } catch {
        // No answer of the helper: sudo refused, or the run was stopped.
      }
      if (answer?.ok === true) resolvePromise(answer.result as T);
      else if (answer?.ok === false) reject(new SystemHelperError(answer.message ?? "", answer.code ?? "EIO"));
      else reject(new SystemHelperError(err.trim() || `sudo: ${signal ?? status}`, signal ? "ETIMEDOUT" : "ENOSUDO"));
    });
    // The helper may end without reading what it was given.
    child.stdin.on("error", () => {});
    child.stdin.end(input === undefined ? "" : JSON.stringify(input));
  });
}
