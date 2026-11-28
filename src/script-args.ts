import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { agentDir } from "./agents-store.js";
import { resolveDataPath } from "./agent-data.js";
import { t } from "./i18n.js";

/**
 * The arguments of a script run from the file explorer, and their history.
 *
 * THE LINE IS CUT HERE, BY NO SHELL
 * ---------------------------------
 * The user types one line — `--dry-run "my file.txt"` — and the script gets
 * arguments. A shell would cut it, and would also expand `$HOME`, `*` and
 * `$(…)`: the line would then be a command, not a list of arguments. So it is
 * cut by hand, with the two rules everyone knows and nothing else: spaces
 * separate, quotes keep together (single ones take everything as it is,
 * double ones let `\"` and `\\` through), a backslash outside quotes keeps
 * the next character. Nothing is expanded; a quote left open is refused
 * rather than guessed.
 *
 * THE HISTORY
 * -----------
 * Per script, the lines already used, the last one first — kept by the
 * server so that every device shows the same list: `script-args.json` beside
 * the agent's sessions, out of `data/` (no agent reads it) and out of an
 * export. A line is kept as typed; the user removes one from the window.
 * Scripts that are gone lose their list at the next save.
 */

export class ScriptArgsError extends Error {}

/** The longest line taken, and the most arguments it may give. */
export const MAX_ARGS_LENGTH = 2000;
export const MAX_ARGS_COUNT = 64;
/** Lines kept per script. */
const MAX_HISTORY = 20;

export interface ArgsEntry {
  /** The line as typed. */
  args: string;
  /** When it was last used (ISO). */
  at: string;
}

interface ArgsFile {
  version: 1;
  scripts: Record<string, ArgsEntry[]>;
}

/** Cuts a line of arguments into the arguments a script receives. */
export function splitArguments(line: string): string[] {
  const text = (line ?? "").replace(/\0/g, "");
  if (text.length > MAX_ARGS_LENGTH) throw new ScriptArgsError(t("data.run.args.tooLong", { max: MAX_ARGS_LENGTH }));
  const args: string[] = [];
  let current = "";
  /** An argument has started — `""` is an argument, though it holds nothing. */
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) current += text[(i += 1)];
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "\\" && i + 1 < text.length) {
      current += text[(i += 1)];
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (quote) throw new ScriptArgsError(t("data.run.args.quote", { quote }));
  if (started) args.push(current);
  if (args.length > MAX_ARGS_COUNT) throw new ScriptArgsError(t("data.run.args.tooMany", { max: MAX_ARGS_COUNT }));
  return args;
}

function historyPath(agentId: string): string {
  return join(agentDir(agentId), "script-args.json");
}

/** One key per script: its path in the agent's data folder, tidied. */
function scriptKey(path: string): string {
  return posix.normalize((path ?? "").trim()).replace(/^(\.?\/)+/, "");
}

function readHistory(agentId: string): ArgsFile {
  try {
    const parsed = JSON.parse(readFileSync(historyPath(agentId), "utf-8")) as Partial<ArgsFile>;
    const scripts: Record<string, ArgsEntry[]> = {};
    for (const [key, list] of Object.entries(parsed.scripts ?? {})) {
      if (!Array.isArray(list)) continue;
      const entries = list.filter((e): e is ArgsEntry => typeof e?.args === "string" && typeof e?.at === "string");
      if (entries.length) scripts[key] = entries.slice(0, MAX_HISTORY);
    }
    return { version: 1, scripts };
  } catch {
    // No file yet, or one that cannot be read: an empty history.
    return { version: 1, scripts: {} };
  }
}

function writeHistory(agentId: string, file: ArgsFile): void {
  const path = historyPath(agentId);
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(file, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
}

/** The lines already used for this script, the last one first. */
export function argsHistory(agentId: string, path: string): ArgsEntry[] {
  return readHistory(agentId).scripts[scriptKey(path)] ?? [];
}

/** Keeps a line that was just used, at the head of its script's list. An
 *  empty line is no line. Never fails a run: the history is a comfort. */
export function rememberArgs(agentId: string, path: string, line: string): void {
  const args = (line ?? "").trim();
  if (!args) return;
  try {
    const file = readHistory(agentId);
    const key = scriptKey(path);
    const list = (file.scripts[key] ?? []).filter((e) => e.args !== args);
    list.unshift({ args, at: new Date().toISOString() });
    file.scripts[key] = list.slice(0, MAX_HISTORY);
    // A script deleted, moved or renamed takes its list with it.
    for (const other of Object.keys(file.scripts)) {
      if (other === key) continue;
      let there = false;
      try {
        there = existsSync(resolveDataPath(agentId, other));
      } catch {
        // A path that is refused today names nothing to run.
      }
      if (!there) delete file.scripts[other];
    }
    writeHistory(agentId, file);
  } catch {
    // The script runs all the same.
  }
}

/** Takes a line out of a script's list. False when it was not there. */
export function forgetArgs(agentId: string, path: string, line: string): boolean {
  const file = readHistory(agentId);
  const key = scriptKey(path);
  const list = file.scripts[key] ?? [];
  const kept = list.filter((e) => e.args !== (line ?? "").trim());
  if (kept.length === list.length) return false;
  if (kept.length) file.scripts[key] = kept;
  else delete file.scripts[key];
  writeHistory(agentId, file);
  return true;
}
