/**
 * Root's hand for "Edit as root" in the explorer (allkin-admin.ts, 2026-10-20).
 *
 * One operation per run, under `sudo -n`, by its argument list — never a
 * shell. Standalone on purpose: node's own modules only, nothing of Allkin is
 * read (no settings, no log, no journal) — it runs as root, and what may be
 * done was decided by the server before it is called (allkinRefusal, asked
 * about the place this helper gives for root's view: `place`). Four
 * operations, no more: the server needs nothing else of root.
 *
 *   place <path>   where a path lands as root sees it: the folders above it
 *                  and the file itself followed through their links
 *   stat <path>    type, size, last change
 *   read <path>    the content of a file, on stdout
 *   write <path>   stdin into the file, rewritten in place (its owner and its
 *                  mode stay) or created
 *
 * Answers one line of JSON on stdout — {ok:true,result} or
 * {ok:false,code,message} — but for `read`, whose content is stdout and whose
 * error is that line on stderr.
 */
import {
  closeSync,
  createReadStream,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

type Answer = { ok: true; result: unknown } | { ok: false; code: string; message: string };

class HelperError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Every path comes absolute and already clean from the server. */
function pathArg(value: string | undefined): string {
  if (!value || value.includes("\0") || !isAbsolute(value) || resolve(value) !== value) {
    throw new HelperError("EINVAL", `not an absolute path: ${String(value)}`);
  }
  return value;
}

/** Where a path lands, links followed as root (see allkin-files.ts, landing). */
function place(target: string): string {
  let path = target;
  for (let hops = 0; hops < 40; hops++) {
    let isLink = false;
    try {
      isLink = lstatSync(path).isSymbolicLink();
    } catch {
      // Nothing there: nothing to follow.
    }
    if (!isLink) break;
    path = resolve(dirname(path), readlinkSync(path));
  }
  if (path === sep) return sep;
  const names = [basename(path)];
  let folder = dirname(path);
  while (!existsSync(folder) && folder !== dirname(folder)) {
    names.unshift(basename(folder));
    folder = dirname(folder);
  }
  return join(realpathSync(folder), ...names);
}

function kind(stat: Stats): "file" | "dir" | "special" {
  if (stat.isDirectory()) return "dir";
  if (stat.isFile()) return "file";
  return "special";
}

/** Only a file is read or written: a pipe or a device would hold the run. */
function assertFile(path: string): void {
  let stat: Stats;
  try {
    stat = statSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return; // to be created
    throw error;
  }
  if (stat.isDirectory()) throw new HelperError("EISDIR", `a folder: ${path}`);
  if (!stat.isFile()) throw new HelperError("ESPECIAL", `neither a file nor a folder: ${path}`);
}

async function stdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function run(op: string | undefined, args: string[]): Promise<unknown> {
  switch (op) {
    case "place":
      return place(pathArg(args[0]));
    case "stat": {
      const stat = statSync(pathArg(args[0]));
      return { type: kind(stat), size: stat.size, mtime: stat.mtime.toISOString() };
    }
    case "write": {
      const path = pathArg(args[0]);
      assertFile(path);
      writeFileSync(path, await stdin());
      return { mtime: statSync(path).mtime.toISOString() };
    }
    default:
      throw new HelperError("EINVAL", `unknown operation: ${String(op)}`);
  }
}

function failure(error: unknown): Answer {
  const err = error as NodeJS.ErrnoException;
  return { ok: false, code: err?.code ?? "EIO", message: err?.message ?? String(error) };
}

async function main(): Promise<void> {
  const [op, ...args] = process.argv.slice(2);
  if (op === "read") {
    // The content is the answer: an error is said on stderr, before any byte.
    let fd: number;
    try {
      const path = pathArg(args[0]);
      assertFile(path);
      fd = openSync(path, "r");
      if (!fstatSync(fd).isFile()) {
        closeSync(fd);
        throw new HelperError("ESPECIAL", `not a file: ${path}`);
      }
    } catch (error) {
      process.stderr.write(`${JSON.stringify(failure(error))}\n`);
      process.exitCode = 1;
      return;
    }
    createReadStream("", { fd }).pipe(process.stdout);
    return;
  }
  let answer: Answer;
  try {
    answer = { ok: true, result: await run(op, args) };
  } catch (error) {
    answer = failure(error);
  }
  process.stdout.write(`${JSON.stringify(answer)}\n`);
  process.exitCode = answer.ok ? 0 : 1;
}

void main();
