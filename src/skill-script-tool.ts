/**
 * The scripts of a competence, run in a closed frame (2026-11-01).
 *
 * A skill may ship a `scripts/` folder (SKILL-STANDARD.md, § 1). Until now
 * those scripts ran only through `run_command` — the administrator's shell,
 * one card per run —, which was too much right and too many cards for
 * "count the characters of this post". This tool runs ONE script of ONE skill
 * the agent was given, and nothing else:
 *
 *   - the program is `node`, the file is under `<skill>/scripts/`, chosen by
 *     name — never a path, never another program;
 *   - Node's permission model confines it: it reads the skill's folder and the
 *     agent's folder, writes the agent's folder, spawns nothing
 *     (`--permission`, no `--allow-child-process`);
 *   - no network: the run is wrapped in `unshare -rn` when the machine allows
 *     user namespaces (checked once); otherwise the model is told so in the
 *     tool's description, and the permission model still forbids a child
 *     process (no curl);
 *   - an empty environment, sixty seconds, a bounded output.
 *
 * Approved like a command of the machine: a card before the run — unless the
 * session was approved for that skill ("for this session"), or the agent's
 * list holds a pattern for it, saved as `skill:<id> <pattern>` ("Always
 * allow…", which the card saves as `skill:<id> *`: the whole competence,
 * that is what the user approves). A competence alone opens nothing: the card
 * stays, and only a human answers it. Every run leaves its line in the journal
 * (`skill.script.run`).
 */
import { tool, createSdkMcpServer, type HookCallback, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { appendHistoryEvent, type RiskLevel } from "./history.js";
import { createCommandMatcher } from "./command-whitelist.js";
import { preferences } from "./preferences.js";
import { logEvent } from "./journal.js";
import { loadSkill, SKILLS_PLUGIN_ROOT } from "./skills-store.js";
import type { CommandExecutedRecord } from "./run-command-tool.js";

export const SKILL_SCRIPT_SERVER_NAME = "allkin-skill-scripts";
export const RUN_SKILL_SCRIPT_TOOL_NAME = `mcp__${SKILL_SCRIPT_SERVER_NAME}__run_skill_script`;

/** The prefix of a pattern of the agent's list that approves the scripts of
 *  one skill: `skill:<skill id> <pattern>`. The machine's own hook skips them. */
export const SKILL_PATTERN_PREFIX = "skill:";

const SCRIPTS_FOLDER = "scripts";
const SCRIPT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*(\.mjs|\.js|\.cjs)?$/;
const TIMEOUT_MS = 60_000;
/** What the model reads of an output; the thread keeps all of it (bounded too). */
const OUTPUT_FOR_MODEL_CHARS = 12_000;
const OUTPUT_KEPT_CHARS = 60_000;
const MAX_BUFFER = 4 * 1024 * 1024;

/** The folder of an installed skill's scripts, if it has one. */
export function skillScriptsDir(skillId: string): string | null {
  const dir = join(SKILLS_PLUGIN_ROOT, "skills", skillId, SCRIPTS_FOLDER);
  try {
    return statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/** Among the skills given to an agent, those that ship scripts. */
export function skillsWithScripts(skillIds: readonly string[]): string[] {
  return skillIds.filter((id) => skillScriptsDir(id) !== null);
}

/** The patterns of an agent's list that approve the scripts of that skill, without their prefix. */
export function skillPatternsFor(patterns: string[], skillId: string): string[] {
  const prefix = `${SKILL_PATTERN_PREFIX}${skillId} `;
  return patterns.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
}

/** A pattern of the list is a skill's when it starts with `skill:`. */
export function isSkillPattern(pattern: string): boolean {
  return pattern.startsWith(SKILL_PATTERN_PREFIX);
}

/** The scripts a skill offers, by name (the `.mjs` files at the root of scripts/). */
export function listSkillScripts(skillId: string): string[] {
  const dir = skillScriptsDir(skillId);
  if (!dir) return [];
  return readdirSync(dir)
    .filter((name) => SCRIPT_NAME.test(name) && /\.(mjs|js|cjs)$/.test(name) && statSync(join(dir, name)).isFile())
    .sort();
}

/* ------------------------------------------------------------------------ */
/* The network wall                                                          */
/* ------------------------------------------------------------------------ */

let unshareAvailable: boolean | null = null;

/** Can this machine cut a process from the network without root (`unshare -rn`)? Checked once. */
export function canUnshareNetwork(): boolean {
  if (unshareAvailable === null) {
    try {
      execFileSync("unshare", ["-rn", "true"], { stdio: "ignore", timeout: 5_000 });
      unshareAvailable = true;
    } catch {
      unshareAvailable = false;
    }
  }
  return unshareAvailable;
}

/* ------------------------------------------------------------------------ */
/* The card                                                                  */
/* ------------------------------------------------------------------------ */

export interface SkillScriptValidationState {
  /** "Approve for this session" given on a skill's card: per skill. */
  approvedSkills: Set<string>;
}

export interface SkillScriptProposal {
  command: string;
  explanation: string;
  riskLevel: RiskLevel;
  tool: string;
  skill: { id: string; name: string };
  forSession: true;
}

export type SkillScriptApprovalRequester = (proposal: SkillScriptProposal) => Promise<boolean>;

interface RunSkillScriptInput {
  skill?: unknown;
  script?: unknown;
  args?: unknown;
  explanation?: unknown;
}

function deny(reason: string) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } };
}

/** How the card, the thread and a pattern name a run: the script and its arguments. */
export function skillScriptLabel(script: string, args: string[]): string {
  return [script, ...args].join(" ");
}

function skillName(skillId: string): string {
  return loadSkill(skillId)?.manifest.locales?.en?.name ?? skillId;
}

/**
 * Before a run: the skill is one the agent was given with scripts, the
 * script exists, then — unless this session was approved for that skill or a
 * pattern of the agent covers the run — the user's card.
 */
export function createValidateSkillScriptHook(
  skillIds: () => string[],
  sessionPath: string,
  state: SkillScriptValidationState,
  requestApproval: SkillScriptApprovalRequester,
  /** The agent's list (empty in a supervised session). */
  autoApproveCommands: () => string[] = () => []
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const pre = input as PreToolUseHookInput;
    if (pre.tool_name !== RUN_SKILL_SCRIPT_TOOL_NAME) return {};
    const raw = (pre.tool_input ?? {}) as RunSkillScriptInput;
    const skillId = typeof raw.skill === "string" ? raw.skill : "";
    const script = typeof raw.script === "string" ? raw.script : "";
    const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === "string") : [];
    const explanation = typeof raw.explanation === "string" ? raw.explanation : "";
    // Unknown skill or script: the tool says so in its own words, no card.
    if (!skillIds().includes(skillId) || !skillScriptsDir(skillId) || !SCRIPT_NAME.test(script)) return {};

    const command = skillScriptLabel(script, args);
    const where = { id: `${SKILL_PATTERN_PREFIX}${skillId}`, name: skillName(skillId) };
    const riskLevel: RiskLevel = "faible";
    const refused = () =>
      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp: new Date().toISOString(),
        command,
        explanation,
        risk_level: riskLevel,
        status: "refused",
        computer: where,
      });

    // Refused to every agent (Settings › Agents): an argument may carry what a pattern forbids.
    if (createCommandMatcher(preferences().commandDenyPatterns)(command)) {
      refused();
      return deny(
        "Refused by Allkin: this run matches a pattern the user forbids to every agent (Settings, Security, " +
          "Forbidden commands). Do not try another way to the same result: tell the user what you wanted to do and why."
      );
    }

    const approved =
      state.approvedSkills.has(skillId) ||
      createCommandMatcher(skillPatternsFor(autoApproveCommands(), skillId), "contained")(command) ||
      (await requestApproval({ command, explanation, riskLevel, tool: pre.tool_name, skill: where, forSession: true }));
    if (!approved) {
      refused();
      return deny("Refused by the user. Do not run the same script again: ask them what they prefer.");
    }
    return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const } };
  };
}

/* ------------------------------------------------------------------------ */
/* The tool                                                                  */
/* ------------------------------------------------------------------------ */

export interface SkillScriptRunnerOptions {
  /** The skills given to the agent that ship scripts, read at each call. */
  skillIds: () => string[];
  sessionPath: string;
  agentId: string;
  /** The agent's own folder: the script's working directory, the one place it writes. */
  dataDir: string;
  /** Shown in the thread at once, like a command of the machine. */
  onExecuted?: (record: CommandExecutedRecord & { computer: { id: string; name: string } }) => void;
}

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n… (${text.length - max} more characters cut)`;
}

/** Runs one script in the closed frame described at the top of the file. */
export function runSkillScript(skillDir: string, scriptPath: string, args: string[], dataDir: string): Promise<RunResult> {
  const nodeArgs = [
    "--permission",
    `--allow-fs-read=${skillDir}`,
    `--allow-fs-read=${dataDir}`,
    `--allow-fs-write=${dataDir}`,
    scriptPath,
    ...args,
  ];
  const [file, fileArgs] = canUnshareNetwork() ? ["unshare", ["-rn", "--", process.execPath, ...nodeArgs]] : [process.execPath, nodeArgs];
  return new Promise((resolvePromise) => {
    execFile(
      file,
      fileArgs,
      {
        cwd: dataDir,
        // Nothing of Allkin's environment reaches the script: its own folder for home.
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dataDir, LANG: process.env.LANG ?? "C.UTF-8", TZ: process.env.TZ ?? "UTC", NODE_OPTIONS: "" },
        timeout: TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const e = error as (NodeJS.ErrnoException & { code?: number | string; signal?: string; killed?: boolean }) | null;
        resolvePromise({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          exitCode: e ? (typeof e.code === "number" ? e.code : null) : 0,
          signal: e?.signal ?? null,
          timedOut: Boolean(e?.killed && e.signal === "SIGKILL"),
        });
      }
    );
  });
}

export function createSkillScriptMcpServer(options: SkillScriptRunnerOptions) {
  const { sessionPath, agentId, dataDir } = options;
  const where = (skillId: string) => ({ id: `${SKILL_PATTERN_PREFIX}${skillId}`, name: skillName(skillId) });

  const record = (skillId: string, command: string, explanation: string, output: string, exitCode: number | null) => {
    const timestamp = new Date().toISOString();
    const risk: RiskLevel = "faible";
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp,
      command,
      explanation,
      risk_level: risk,
      status: "validated",
      output,
      exitCode,
      computer: where(skillId),
    });
    options.onExecuted?.({ timestamp, command, explanation, riskLevel: risk, output, exitCode, computer: where(skillId) });
  };

  const networkNote = canUnshareNetwork()
    ? "The script has no network access."
    : "This machine cannot cut the script from the network; the script still cannot start another program.";

  const run = tool(
    "run_skill_script",
    "Runs one script of a competence (skill) you were given, in a closed frame: the script reads the competence's folder and " +
      `your own folder, writes your own folder only, cannot start another program, and stops after ${TIMEOUT_MS / 1000} seconds. ${networkNote} ` +
      "Calling this tool is how you ask: the user sees a card (the script, your explanation) unless they approved this competence's scripts " +
      "already; do not ask in prose first. The run starts in your own folder; give paths relative to it. " +
      "Read the competence's SKILL.md for the scripts, their commands and their output.",
    {
      skill: z.string().describe("The id of the competence (its folder name, the part after 'allkin:' in its name)"),
      script: z.string().describe("The script's file name in the competence's scripts/ folder, e.g. check_post.mjs"),
      args: z.array(z.string()).optional().describe("The arguments, one per entry: command, positional values, --flags and their values"),
      explanation: z.string().describe("Plain-language explanation of what the run does, for the user's card"),
    },
    async (input) => {
      const skillId = input.skill.trim();
      const script = input.script.trim();
      const args = input.args ?? [];
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

      if (!options.skillIds().includes(skillId)) {
        return fail(`Competence "${skillId}" is not one of yours with scripts. Yours: ${options.skillIds().join(", ") || "none"}.`);
      }
      const scriptsDir = skillScriptsDir(skillId);
      if (!scriptsDir) return fail(`Competence "${skillId}" ships no scripts.`);
      if (!SCRIPT_NAME.test(script)) return fail(`"${script}" is not a script name: a file name of the scripts/ folder, without a path.`);
      const scriptPath = resolve(scriptsDir, script.includes(".") ? script : `${script}.mjs`);
      if (!scriptPath.startsWith(scriptsDir + sep) || !existsSync(scriptPath)) {
        return fail(`No script "${script}" in competence "${skillId}". Available: ${listSkillScripts(skillId).join(", ") || "none"}.`);
      }
      if (args.some((a) => a.includes("\0"))) return fail("An argument holds a NUL character.");

      const skillDir = resolve(scriptsDir, "..");
      const command = skillScriptLabel(script, args);
      const result = await runSkillScript(skillDir, scriptPath, args, dataDir);
      const output = cut(result.stdout + (result.stderr ? `\n${result.stderr}` : ""), OUTPUT_KEPT_CHARS);
      record(skillId, command, input.explanation, output, result.exitCode);
      logEvent("skill.script.run", {
        target: { kind: "skill", id: skillId, name: skillName(skillId) },
        data: {
          agentId,
          script,
          command,
          exitCode: result.exitCode,
          ...(result.timedOut ? { timedOut: true } : {}),
        },
      });
      const text =
        `Competence: ${skillId} — script: ${script}\nExit code: ${result.exitCode ?? "none"}${result.timedOut ? " (stopped: out of time)" : ""}${result.signal && !result.timedOut ? ` (signal ${result.signal})` : ""}\n` +
        `--- stdout ---\n${cut(result.stdout, OUTPUT_FOR_MODEL_CHARS)}\n--- stderr ---\n${cut(result.stderr, OUTPUT_FOR_MODEL_CHARS / 2)}`;
      return { content: [{ type: "text" as const, text }], ...(result.exitCode === 2 || result.timedOut ? { isError: true } : {}) };
    }
  );

  return createSdkMcpServer({ name: SKILL_SCRIPT_SERVER_NAME, version: "1.0.0", tools: [run] });
}
