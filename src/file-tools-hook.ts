/**
 * The file tools of an agent are the SDK's own — Read, Write, Edit, Glob,
 * Grep — rather than tools written by Allkin: they read a range of lines,
 * search by pattern and edit in place, which is what keeps a long piece of
 * work from reading whole files again and again.
 *
 * Those tools know the whole machine. What an agent may touch is its own
 * folder, its `data/` (or the workspace of a plugin's agent), and the folder
 * every agent and plugin shares (~/.allkin/share, see share.ts): this hook is
 * the wall. It runs before EVERY call of a file tool and decides alone:
 *
 *   · a path is resolved against the agent's folder, then against the real
 *     file system (symbolic links followed): what ends up outside the folders
 *     it may touch is refused, whatever the way it was written — absolute,
 *     `..`, a link. A relative path is always the agent's own folder's;
 *   · the engine's own working directory is not the agent's folder (it cannot
 *     be: the SDK files its conversations by working directory, see
 *     AgentSession.run), and the SDK resolves a relative path against it
 *     before this hook sees the call. A path that arrives under that
 *     directory is therefore taken as the relative path it was, and brought
 *     back into the agent's folder — where it lands is checked like any other;
 *   · a search without a folder is given the agent's folder, never the
 *     process's own;
 *   · a pattern that climbs (`..`) or starts at the root is refused.
 *
 * The call that passes is rewritten with the absolute path the check was made
 * on: what was verified is exactly what runs. Nothing here depends on the
 * wording of a prompt, and no right opens it — an agent with system access
 * reaches the rest of the machine through `run_command`, which the user
 * approves, never through these tools.
 *
 * Deleting is not among them: it stays Allkin's own tool, which moves to the
 * bin instead of erasing (see agent-data-tool.ts).
 */
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";

/** The SDK tools an agent gets for its folder. */
export const SDK_FILE_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"] as const;
export const SDK_FILE_TOOLS_MATCHER = SDK_FILE_TOOLS.join("|");

/** The parameter that names a path, per tool; optional for the two searches. */
const PATH_PARAM: Record<string, { key: string; required: boolean }> = {
  Read: { key: "file_path", required: true },
  Write: { key: "file_path", required: true },
  Edit: { key: "file_path", required: true },
  Glob: { key: "path", required: false },
  Grep: { key: "path", required: false },
};

/** The real location of a path that may not exist yet: its nearest existing
 *  ancestor, links followed, plus what remains. */
function realLocation(path: string): string {
  let current = path;
  const rest: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    rest.unshift(current.slice(parent.length).replace(/^[/\\]+/, ""));
    current = parent;
  }
  return resolve(realpathSync(current), ...rest);
}

const under = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);

/**
 * The absolute path `given` designates inside `root`, or null when it leaves
 * it. `engineCwd` is the directory the SDK resolved relative paths against: a
 * path under it (and not already under `root`) is read as relative to `root`.
 */
export function confinePath(root: string, given: string, engineCwd?: string): string | null {
  if (given.includes("\0")) return null;
  let realRoot: string;
  let real: string;
  try {
    realRoot = realpathSync(root);
    let wanted = isAbsolute(given) ? resolve(given) : resolve(realRoot, given);
    if (engineCwd && !under(wanted, realRoot) && !under(wanted, resolve(root))) {
      const cwd = resolve(engineCwd);
      if (under(wanted, cwd)) wanted = resolve(realRoot, wanted.slice(cwd.length).replace(/^[/\\]+/, ""));
    }
    real = realLocation(wanted);
  } catch {
    return null;
  }
  return under(real, realRoot) ? real : null;
}

/** A glob that stays under the folder it is applied to. */
function patternStays(pattern: string): boolean {
  return !pattern.startsWith("/") && !pattern.startsWith("~") && !pattern.split(/[/\\]/).includes("..");
}

const deny = (reason: string) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason },
});

const OUTSIDE =
  "Refused by Allkin: this path is outside your folders. Your file tools only work inside your own " +
  "folder, the shared folder and the work folder of the conversation when the user chose one — give " +
  "their absolute path, as written in your rules. Do not look for another way in: tell the user what you needed.";

/**
 * The absolute path `given` designates in one of `roots`, or null. The first
 * root is the agent's own folder: a relative path is read against it; the
 * others (the shared folder) are reached by their absolute path.
 */
export function confineToRoots(roots: readonly string[], given: string, engineCwd?: string): string | null {
  const [own, ...others] = roots;
  if (!own) return null;
  for (const other of others) {
    if (!isAbsolute(given)) break;
    const safe = confinePath(other, given);
    if (safe) return safe;
  }
  return confinePath(own, given, engineCwd);
}

/**
 * The hook that confines the SDK file tools to `roots` (the agent's own
 * folder first, then the shared one). Anything it does not recognise is
 * refused: a tool added to the matcher without a rule here must not pass by
 * default.
 */
/** Folders the tools may read but never write (`readOnly`): the skills mounted
 *  for the session, whose files belong to the catalogue, not to the agent.
 *  `workFolder`: the work folder of the conversation (work-folder.ts), read
 *  at every call — it becomes the first root, where a relative path lands. */
export interface ConfineOptions {
  readOnly?: readonly string[];
  workFolder?: () => WorkFolderRoot | null;
}

/** A work folder as the hook applies it: its places out of reach are the
 *  caller's to say (work-folder.ts), the hook only asks. */
export interface WorkFolderRoot {
  path: string;
  readOnly: boolean;
  /** A path inside the folder that stays out of reach. */
  blocks: (absolute: string) => boolean;
  /** A search from there that would walk into a place out of reach. */
  searchBlocked: (absolute: string) => boolean;
}

const WRITING_TOOLS = new Set(["Write", "Edit"]);
const READ_ONLY =
  "Refused by Allkin: this folder is read-only. A skill's files belong to the catalogue; write what you need in your own folder.";
const WORK_READ_ONLY =
  "Refused by Allkin: the work folder of this conversation is read only — the user chose it so. Tell the user what you would change.";
const WORK_SEARCH_BLOCKED =
  "Refused by Allkin: a search from this folder would walk into a place out of reach (a secret, Allkin's files). " +
  "Search a sub-folder instead, or read the files you need by their path.";
const WORK_PROTECTED =
  "Refused by Allkin: this place stays out of reach, even inside the work folder (Allkin's files, the private folder, secrets, the system's files). Do not look for another way in.";

export function createConfineFilesHook(roots: string | readonly string[], engineCwd: string = process.cwd(), options: ConfineOptions = {}): HookCallback {
  const base = typeof roots === "string" ? [roots] : roots;
  const readOnly = options.readOnly ?? [];
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const work = options.workFolder?.() ?? null;
    const allowed = work ? [work.path, ...base] : base;
    const root = allowed[0]!;
    const rule = PATH_PARAM[input.tool_name];
    if (!rule) return deny("Refused by Allkin: this tool is not available.");
    const args = { ...((input.tool_input ?? {}) as Record<string, unknown>) };

    const given = args[rule.key];
    if (given === undefined || given === null || given === "") {
      if (rule.required) return deny("Refused by Allkin: the path is missing.");
      // A search without a folder would start from the process's own.
      args[rule.key] = realpathSync(root);
    } else {
      if (typeof given !== "string") return deny(OUTSIDE);
      let safe = confineToRoots(allowed, given, engineCwd);
      if (!safe && isAbsolute(given)) {
        // A read-only folder is reached by its absolute path, for reading only.
        for (const folder of readOnly) {
          safe = confinePath(folder, given);
          if (safe) break;
        }
        if (safe && WRITING_TOOLS.has(input.tool_name)) return deny(READ_ONLY);
      }
      if (!safe) return deny(OUTSIDE);
      args[rule.key] = safe;
    }

    // Inside the work folder: what stays out of reach, and its read-only mode.
    const target = args[rule.key] as string;
    if (work && confinePath(work.path, target)) {
      if (work.blocks(target)) return deny(WORK_PROTECTED);
      if (work.readOnly && WRITING_TOOLS.has(input.tool_name)) return deny(WORK_READ_ONLY);
      if ((input.tool_name === "Glob" || input.tool_name === "Grep") && work.searchBlocked(target)) return deny(WORK_SEARCH_BLOCKED);
    }

    // What a search matches must stay under the folder it starts from.
    if (input.tool_name === "Glob" && (typeof args.pattern !== "string" || !patternStays(args.pattern))) return deny(OUTSIDE);
    if (input.tool_name === "Grep" && typeof args.glob === "string" && !patternStays(args.glob)) return deny(OUTSIDE);

    return {
      hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const, updatedInput: args },
    };
  };
}

/**
 * A path of the engine's working directory is read as one of the agent's
 * folder (confinePath). When nothing is there, the engine would only say that
 * the file does not exist — of a path the agent may have been given whole, by
 * another tool. This says what happened, without a word on what is or is not
 * outside. Not a guard: a hook of its own, so that a file simply missing is
 * not written down as a refusal.
 */
export function createMissingFileHook(roots: readonly string[], engineCwd: string = process.cwd(), options: Pick<ConfineOptions, "workFolder"> = {}): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse" || (input.tool_name !== "Read" && input.tool_name !== "Edit")) return {};
    const given = (input.tool_input as { file_path?: unknown } | undefined)?.file_path;
    if (typeof given !== "string" || !isAbsolute(given)) return {};
    const work = options.workFolder?.() ?? null;
    const allowed = work ? [work.path, ...roots] : roots;
    // Already written inside one of its folders, or refused by the wall: nothing to explain.
    if (allowed.some((root) => confinePath(root, given))) return {};
    const brought = confineToRoots(allowed, given, engineCwd);
    if (!brought || existsSync(brought)) return {};
    return deny(
      `There is no file ${brought} in your folder, where a path is looked for. If you meant ${given} as an absolute path, ` +
        "it is outside your folders and your file tools do not reach it: do not look for another way in, tell the user what you needed.",
    );
  };
}
