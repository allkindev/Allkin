/**
 * "Edit as root" in the explorer of the machine (2026-10-20, the owner's
 * choice: root on demand, one file at a time).
 *
 * Allkin runs as its own user, `allkin`, which the installation lets use sudo
 * without a password: Allkin has the
 * rights of root, but only when it asks for them. The explorer works with its
 * user's rights, and asks for root's on one file only, when the user asks for
 * it: a right click, "Edit as root", opens the file in the text editor read
 * and saved as root (the routes of a file, with `root=1`). Nothing else ever
 * runs as root — no listing, no creation, no deletion.
 *
 * Each read and write as root is one run of the helper
 * (allkin-admin-helper.ts) under `sudo -n`, by its argument list, never a
 * shell; sudo writes each run in the system's own log. Allkin's safeguards
 * come first and stay (allkin-files.ts): what is refused is refused as root
 * too, asked about the place root sees (adminPlace in agent-data.ts) — root
 * sees into folders Allkin's user may not enter, and a link there could lead
 * to a secret. Saving needs the normal mode, and each save as root is a
 * warning line of the journal.
 *
 * Without passwordless sudo — Allkin under a person's account whose sudo asks
 * for a password, or no sudo at all — there is no "Edit as root".
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { detectPrivileges } from "./env-detect.js";

const HELPER = fileURLToPath(new URL("./allkin-admin-helper.js", import.meta.url));

let available: boolean | undefined;

/** "Edit as root" is possible: Allkin's user may use sudo without a
 *  password. Asked once per process (env-detect.ts): every run of sudo is a
 *  line of the system's log. Allkin running as root needs none of it. */
export function adminAvailable(): boolean {
  if (available === undefined) {
    const { isRoot, sudoWithoutPassword } = detectPrivileges();
    available = !isRoot && sudoWithoutPassword;
  }
  return available;
}

/** What the helper refused, by the code of the system (ENOENT, EISDIR…): the
 *  routes answer by the code, never by the wording. "ENOSUDO": sudo itself
 *  refused, or was not there. */
export class AdminError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

function sudoArgs(op: string, args: string[]): string[] {
  // -n: fail rather than wait for a password; -k: the rule alone answers.
  return ["-n", "-k", process.execPath, HELPER, op, ...args];
}

/** One operation as root: its result, or an AdminError. */
export function adminRun<T>(op: string, args: string[], input?: string | Buffer, timeoutMs = 60_000): Promise<T> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("sudo", sudoArgs(op, args), { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 64 * 1024) err += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new AdminError(error.message, "ENOSUDO"));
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
      else if (answer?.ok === false) reject(new AdminError(answer.message ?? "", answer.code ?? "EIO"));
      else reject(new AdminError(err.trim() || `sudo: ${signal ?? status}`, signal ? "ETIMEDOUT" : "ENOSUDO"));
    });
    // The helper may end without reading what it was given.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/** The content of a file as root, on the child's stdout. A refusal before
 *  the first byte is one line of JSON on its stderr (adminReadError). */
export function adminReadStream(path: string): ChildProcessWithoutNullStreams {
  const child = spawn("sudo", sudoArgs("read", [path]), { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end();
  return child;
}

/** The error a read as root ended with, from what it wrote on stderr. */
export function adminReadError(stderr: string, status: number | null): AdminError {
  try {
    const answer = JSON.parse(stderr.trim().split("\n").pop() ?? "") as { code?: string; message?: string };
    if (answer.code) return new AdminError(answer.message ?? "", answer.code);
  } catch {
    // sudo's own words, not the helper's
  }
  return new AdminError(stderr.trim() || `sudo: ${status}`, "ENOSUDO");
}
