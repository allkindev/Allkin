/**
 * Signing in with a Claude account, from the interface.
 *
 * The code a user copies from the Claude sign-in page is not a token: it is a
 * one-time code that only the program which opened the page can exchange,
 * because only it holds the secret of that exchange (PKCE). Pasted as such in
 * Allkin, Anthropic refuses it. So Allkin runs that program itself — Claude
 * Code's own `claude setup-token`, nothing reinvented:
 *
 *   start  → the command runs in a pseudo-terminal (it is interactive); the
 *            address of the sign-in page is read from its output and given to
 *            the interface, which opens it;
 *   code   → the code the page shows is typed into the command, which prints
 *            the long-lived (one year) account token (`sk-ant-oat01-…` today).
 *            No prefix is relied on: the token is the long unbroken line the
 *            command prints after the code.
 *
 * The token never goes back to the browser: it is kept here under the id of
 * the sign-in, and the saving of the provider asks for it by that id (see
 * `loginId` in POST /api/settings/provider). A sign-in left open dies after
 * ten minutes.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { renderScreen } from "./virtual-screen.js";

const LIFETIME_MS = 10 * 60_000;
const URL_TIMEOUT_MS = 30_000;
const TOKEN_TIMEOUT_MS = 60_000;

interface Login {
  id: string;
  child: ChildProcessWithoutNullStreams;
  output: string;
  token: string | null;
  timer: NodeJS.Timeout;
}

const logins = new Map<string, Login>();

export class ClaudeLoginError extends Error {
  constructor(
    public code: "noCli" | "noUrl" | "unknown" | "refused" | "timeout",
    message: string = code,
  ) {
    super(message);
  }
}

/** The Claude Code program the agent SDK ships for this platform — the one
 *  Allkin's agents run on —, in the package of the processor and of the C
 *  library (the SDK's own order: the machine's library first). */
function bundledClaudeCommand(): string | null {
  if (process.platform !== "linux" && process.platform !== "darwin") return null;
  const base = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
  const packages =
    process.platform !== "linux" ? [base] : header?.glibcVersionRuntime ? [base, `${base}-musl`] : [`${base}-musl`, base];
  const require = createRequire(import.meta.url);
  for (const name of packages) {
    try {
      const path = require.resolve(`${name}/claude`);
      if (existsSync(path)) return path;
    } catch {
      // Not installed for this platform: the next one.
    }
  }
  return null;
}

/** The Claude Code command to sign in with: the machine's own — where its
 *  installer puts it, else the PATH —, else the one that comes with Allkin
 *  (since 2026-11-29: a machine without Claude Code needs nothing installed). */
function claudeCommand(): string | null {
  for (const candidate of [join(homedir(), ".local", "bin", "claude"), "/usr/local/bin/claude", "/usr/bin/claude"]) {
    if (existsSync(candidate)) return candidate;
  }
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (dir && existsSync(join(dir, "claude"))) return join(dir, "claude");
  }
  return bundledClaudeCommand();
}

/** The output as text: escape sequences out, lines kept. */
function plain(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "");
}

/** Every process under `pid`, read from /proc (all its threads: a child of
 *  a multi-threaded program hangs from the thread that started it). */
function descendants(pid: number): number[] {
  const found: number[] = [];
  const walk = (parent: number) => {
    let tasks: string[] = [];
    try {
      tasks = readdirSync(`/proc/${parent}/task`);
    } catch {
      return;
    }
    for (const task of tasks) {
      let children: string[] = [];
      try {
        children = readFileSync(`/proc/${parent}/task/${task}/children`, "utf-8").trim().split(/\s+/).filter(Boolean);
      } catch {
        continue;
      }
      for (const child of children.map(Number)) {
        if (found.includes(child)) continue;
        found.push(child);
        walk(child);
      }
    }
  };
  walk(pid);
  return found;
}

/** Stops a sign-in's command and everything it started: `script` runs
 *  `claude` in a session of its own, which neither a signal to `script` nor
 *  one to its group reaches — an orphan `claude setup-token` was left after
 *  each attempt. */
function stop(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  for (const pid of descendants(child.pid).reverse()) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

function end(login: Login): void {
  clearTimeout(login.timer);
  stop(login.child);
  logins.delete(login.id);
}

// Allkin stopping (a restart after a change of engine): no sign-in survives it.
process.on("exit", () => {
  for (const login of logins.values()) stop(login.child);
});

/** Waits until `test` finds something in the output, or the time is up. */
function waitFor<T>(login: Login, test: (raw: string) => T | null, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const check = () => {
      const found = test(login.output);
      if (found !== null) {
        cleanup();
        resolve(found);
      }
    };
    const onExit = () => {
      cleanup();
      resolve(test(login.output));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      login.child.stdout.off("data", check);
      login.child.off("exit", onExit);
    };
    login.child.stdout.on("data", check);
    login.child.on("exit", onExit);
    check();
  });
}

/** Starts a sign-in: the address of the page to open. */
export async function startClaudeLogin(): Promise<{ id: string; url: string }> {
  const command = claudeCommand();
  if (!command) throw new ClaudeLoginError("noCli");
  // One sign-in at a time: a new one replaces the one left open.
  for (const login of logins.values()) end(login);

  // A wide terminal: the address and the token stay on one line each.
  const child = spawn("script", ["-q", "-c", `stty cols 4000 rows 40; '${command.replace(/'/g, "'\\''")}' setup-token`, "/dev/null"], {
    env: { ...process.env, TERM: "xterm-256color", BROWSER: "/bin/true", NO_COLOR: "1" },
    // A process group of its own, stopped as a whole (see stop()).
    detached: true,
  });
  const login: Login = { id: randomUUID(), child, output: "", token: null, timer: setTimeout(() => end(login), LIFETIME_MS) };
  child.stdout.on("data", (chunk: Buffer) => {
    login.output += chunk.toString("utf-8");
    if (login.output.length > 200_000) login.output = login.output.slice(-100_000);
  });
  child.stderr.on("data", (chunk: Buffer) => (login.output += chunk.toString("utf-8")));
  child.on("exit", () => clearTimeout(login.timer));
  logins.set(login.id, login);

  // The address sits in a terminal hyperlink (OSC 8) and in the text: the
  // first complete one is taken.
  const url = await waitFor(
    login,
    (raw) => {
      const link = /\x1b\]8;[^;]*;(https:\/\/[^\x07\x1b\s]+)/.exec(raw)?.[1];
      if (link) return link;
      return /(https:\/\/\S*oauth\/authorize\?\S+)/.exec(plain(raw))?.[1] ?? null;
    },
    URL_TIMEOUT_MS,
  );
  if (!url) {
    end(login);
    throw new ClaudeLoginError("noUrl");
  }
  return { id: login.id, url };
}

/**
 * The token on the command's screen: a line made of one long word, which is
 * neither the code typed nor an address. The screen is the one a terminal
 * would display (virtual-screen.ts): the command redraws by moving the cursor,
 * and its raw output glued the token to the words after it. No prefix is
 * relied on: what matters is that the command printed it on its own line.
 */
function printedToken(screen: string[], typed: string): string | null {
  for (const line of screen) {
    const word = line.trim();
    if (word.length < 40 || word.length > 4096 || /\s/.test(word)) continue;
    if (word === typed || word.includes(typed) || typed.includes(word)) continue;
    if (/^https?:/i.test(word) || !/^[A-Za-z0-9][A-Za-z0-9_\-.~+/=]+$/.test(word)) continue;
    return word;
  }
  return null;
}

/** Types the code of the page into the command; resolves with the token it
 *  prints. The sign-in is over then: the token lives on in the page's field
 *  until saved. */
export async function submitClaudeLoginCode(id: string, code: string): Promise<string> {
  const login = logins.get(id);
  if (!login || login.child.exitCode !== null) throw new ClaudeLoginError("unknown");
  const before = login.output.length;
  const typed = code.trim();
  // The code, then Enter a moment later: a long chunk that ends with a
  // newline is taken by the command for a paste and is not submitted.
  login.child.stdin.write(typed);
  setTimeout(() => {
    if (login.child.exitCode === null) login.child.stdin.write("\r");
  }, 400);
  const token = await waitFor(
    login,
    (raw) => {
      // Nothing new since the code: nothing to read yet.
      if (raw.length === before) return null;
      const screen = renderScreen(raw);
      const found = printedToken(screen, typed);
      if (found) return found;
      const text = screen.join("\n");
      if (/invalid|error|failed|expired/i.test(text) && /code|token|auth/i.test(text)) return "";
      return null;
    },
    TOKEN_TIMEOUT_MS,
  );
  if (!token) {
    // The screen, for the log — never a secret: any long unbroken word
    // (a token, the code) is masked before it is written.
    const shown = renderScreen(login.output)
      .map((l) => l.trim().replace(/\S{40,}/g, "<masked>"))
      .filter(Boolean)
      .slice(-3)
      .join(" | ");
    console.error(`[claude-login] no token found after the code (${token === null ? "timeout" : "refused"}): ${shown.slice(0, 800)}`);
    end(login);
    throw new ClaudeLoginError(token === null ? "timeout" : "refused");
  }
  end(login);
  return token;
}

/** The token of a finished sign-in, taken once. */
export function takeClaudeLoginToken(id: string): string | null {
  const login = logins.get(id);
  if (!login?.token) return null;
  const token = login.token;
  end(login);
  return token;
}

/** The token of a finished sign-in, left in place (to test it before saving). */
export function peekClaudeLoginToken(id: string): string | null {
  return logins.get(id)?.token ?? null;
}
