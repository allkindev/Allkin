/**
 * Lecture seule du système, pour les agents à qui l'utilisateur a coché ce
 * droit sans leur ouvrir le shell. Sans validation : l'outil ne peut rien
 * modifier, demander une approbation pour un `df -h` n'apprendrait rien à
 * personne.
 *
 * Ce que ce fichier ne fait pas, volontairement : filtrer une chaîne de
 * commande. L'agent fournit un programme et une liste d'arguments séparés, et
 * le programme est lancé **sans shell**. Il n'y a donc ni pipe, ni `;`, ni
 * `$(…)`, ni redirection à neutraliser : ces caractères arrivent au programme
 * comme des arguments littéraux et n'ont aucun pouvoir. C'est cette absence de
 * shell qui rend l'allowlist ci-dessous tenable — un filtrage de chaîne, lui,
 * se contourne indéfiniment.
 *
 * Reste ce qu'une lecture peut trahir : la liste noire de chemins protège les
 * secrets d'Allkin (clé API) et le `data/` des autres agents, qu'un agent
 * cantonné au sien n'a pas à lire par la bande.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import { realpathSync } from "node:fs";
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { allkinPlaces } from "./allkin-places.js";

export const READ_SYSTEM_TOOL_NAME = "mcp__allkin-read__read_system";

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_CHARS = 20_000;

interface ProgramSpec {
  /** Si présent, le premier argument doit être l'une de ces sous-commandes. */
  subcommands?: string[];
  /**
   * The options this program accepts: an argument that starts with a dash and
   * matches none of them is refused. A list of what is allowed, and not of
   * what is forbidden: these tools have more options than anyone remembers,
   * and each list of forbidden ones written here ended up missing one that
   * writes a file (`find -fprint0`), follows a folder (`grep -d recurse`) or
   * runs a command (`rpm --pipe`).
   */
  options: RegExp[];
  /** Options whose value is the next argument: that one is not read as an option. */
  valued?: string[];
  /** A check of its own, when patterns cannot say it. Throws to refuse. */
  check?: (args: string[]) => void;
}

/* `ps e` (BSD form: letters without a dash) prints the environment of every
   process of the account — the provider key of the engine among them. And a
   dash protects nothing: when ps cannot read its line the UNIX way (an unknown
   letter, a user that does not exist), it reads the WHOLE line again the BSD
   way, dashes ignored — `ps -xeww -o args -q <pid>` printed the environment
   (procps-ng 4), and so could a value: `-u ew`. So the letter is refused
   wherever ps could take it for that option: in every argument but a long
   option (`--…`, read the same in both ways) and the value of an option that
   takes one in both ways (a format, a sort key, a list of numbers). `-A`
   selects every process, as `-e` did. */
const PS_VALUED = ["-C", "-u", "-U", "-g", "-G", "-p", "-q", "-s", "-t", "-o", "-O", "-k", "--pid", "--ppid", "--user", "--User", "--group", "--Group", "--sid", "--tty", "--format", "--sort", "--cols", "--columns", "--width", "--lines", "--rows"];
/** Options whose next argument is a value whichever way ps reads the line. */
const PS_VALUE_BOTH_WAYS = ["-o", "-O", "-k", "--format", "--sort"];

function checkPs(args: string[]): void {
  args.forEach((arg, index) => {
    if (arg.startsWith("--")) return;
    const previous = args[index - 1] ?? "";
    if (PS_VALUE_BOTH_WAYS.includes(previous)) return;
    // A list of numbers (process ids, sessions) has no letter to misread.
    if (PS_VALUED.includes(previous) && /^[\d,\s]+$/.test(arg)) return;
    if (arg.includes("e")) {
      throw new Error(
        `Argument refused for "ps": "${arg}". The letter "e" is the option that prints the environment of processes, ` +
          'and ps may read it there. Use -A for every process (not -e), e.g. ["-A", "-o", "pid,user,etime,args"]; ' +
          "to find a program by a name that holds an e, list them all and read the list."
      );
    }
  });
}

/* `ip` shortens its words: `ip addr a` is `add`. Only the objects that are
   read, and only the verbs that read, written in full. */
const IP_OBJECTS = ["a", "addr", "address", "l", "link", "r", "route", "n", "neigh", "neighbor", "rule"];
const IP_VERBS = ["show", "list", "ls", "get"];

function checkIp(args: string[]): void {
  const words = args.filter((arg) => !arg.startsWith("-"));
  if (!IP_OBJECTS.includes(words[0] ?? "") || (words[1] !== undefined && !IP_VERBS.includes(words[1]))) {
    throw new Error(`"ip" is only allowed to show: ip [-4|-6|-br|-j] <${IP_OBJECTS.join("|")}> [${IP_VERBS.join("|")} …].`);
  }
}

/** Short options grouped behind one dash, each a letter of the list: `-lah`. */
const letters = (allowed: string): RegExp => new RegExp(`^-[${allowed}]+$`);
/** Long options, with or without a value: `--sort`, `--sort=size`. */
const long = (...names: string[]): RegExp => new RegExp(`^--(${names.join("|")})(=.*)?$`);
/** A count glued to its option or given alone: `-n20`, `-20`. */
const count = (allowed: string): RegExp => new RegExp(`^-[${allowed}]?\\d+$`);

/**
 * Programmes autorisés. Chacun doit être incapable d'écrire, de supprimer ou
 * de lancer autre chose — c'est le seul critère d'entrée dans cette liste, et
 * the options of each are an allow-list for the same reason (see ProgramSpec).
 * `grep` has no recursion (it would go down into the forbidden folders),
 * `tail` no follow (it never gives the hand back), `top` is not in the list
 * (interactive by default).
 */
const ALLOWED: Record<string, ProgramSpec> = {
  ls: {
    options: [
      letters("aAlhFtrSRd1iskpgoLnHcuUXv"),
      long("all", "almost-all", "human-readable", "recursive", "reverse", "sort", "time", "time-style", "color", "directory", "inode", "size", "full-time", "group-directories-first", "classify", "numeric-uid-gid"),
    ],
  },
  cat: { options: [letters("AbeEnstTuv"), long("number", "show-all", "show-ends", "show-tabs", "squeeze-blank")] },
  head: { options: [letters("qv"), count("nc"), /^-[nc]$/, long("lines", "bytes", "quiet", "verbose")], valued: ["-n", "-c"] },
  tail: { options: [letters("qv"), count("nc"), /^-[nc]$/, /^-[nc]\+\d+$/, long("lines", "bytes", "quiet", "verbose")], valued: ["-n", "-c"] },
  wc: { options: [letters("clmwL"), long("lines", "words", "bytes", "chars", "max-line-length")] },
  stat: { options: [letters("fLt"), /^-c$/, long("format", "printf", "dereference", "file-system", "terse")], valued: ["-c"] },
  file: { options: [letters("biLzkNnps"), long("brief", "mime", "mime-type", "mime-encoding", "dereference", "uncompress", "keep-going")] },
  du: {
    options: [letters("abchHkmsSxL"), /^-d\d*$/, long("max-depth", "apparent-size", "total", "summarize", "human-readable", "all", "time", "one-file-system", "si", "block-size")],
    valued: ["-d"],
  },
  df: { options: [letters("ahHiklPT"), /^-[tx]$/, long("all", "human-readable", "si", "inodes", "local", "portability", "print-type", "type", "exclude-type", "output", "total")], valued: ["-t", "-x"] },
  free: { options: [letters("bkmghwtl"), long("bytes", "kibi", "mebi", "gibi", "kilo", "mega", "giga", "human", "wide", "total", "si", "lohi")] },
  uptime: { options: [letters("ps"), long("pretty", "since")] },
  uname: { options: [letters("asnrvmpio"), long("all", "kernel-name", "nodename", "kernel-release", "kernel-version", "machine", "processor", "hardware-platform", "operating-system")] },
  hostnamectl: { subcommands: ["status"], options: [long("no-pager", "json")] },
  lsblk: { options: [letters("abdfiJlmnOpPrStTz"), /^-[ox]$/, long("all", "bytes", "nodeps", "fs", "json", "list", "perms", "noheadings", "output", "output-all", "paths", "pairs", "raw", "scsi", "topology", "tree", "sort", "zoned")], valued: ["-o", "-x"] },
  lscpu: { options: [letters("aceJpxyB"), long("all", "online", "offline", "extended", "parse", "json", "hex", "physical", "bytes", "caches")] },
  // Its options are a language of their own, in three dialects: left open,
  // except for the one thing it can betray (see checkPs).
  ps: { options: [/^-/], check: checkPs },
  ip: { options: [/^-(4|6|br|brief|c|color|j|json|p|pretty|s|stats|statistics|d|details|o|oneline|h|human|human-readable|r|resolve|n|numeric)$/], check: checkIp },
  ss: { options: [letters("tulnpaeHmioxw46sr"), long("tcp", "udp", "listening", "numeric", "processes", "all", "extended", "memory", "info", "options", "unix", "raw", "ipv4", "ipv6", "summary", "resolve", "no-header", "oneline")] },
  date: { options: [letters("uR"), /^-I(date|hours|minutes|seconds|ns)?$/, /^-[dr]$/, long("utc", "universal", "iso-8601", "rfc-email", "rfc-3339", "date", "reference")], valued: ["-d", "-r"] },
  whoami: { options: [] },
  id: { options: [letters("ugGnrz"), long("user", "group", "groups", "name", "real", "zero")] },
  groups: { options: [] },
  which: { options: [letters("a")] },
  dpkg: { subcommands: ["-l", "--list", "-s", "--status", "-L", "--listfiles"], options: [/^(-l|--list|-s|--status|-L|--listfiles)$/] },
  rpm: { subcommands: ["-qa", "-q", "-qi", "-ql"], options: [/^-q[ail]?$/, long("last")] },
  systemctl: {
    subcommands: ["status", "is-active", "is-enabled", "is-failed", "list-units", "list-timers", "show", "cat"],
    options: [letters("alq"), /^-[ntpo]$/, long("no-pager", "full", "all", "lines", "type", "state", "user", "system", "failed", "property", "value", "output", "plain", "no-legend", "quiet")],
    valued: ["-n", "-t", "-p", "-o"],
  },
  journalctl: {
    options: [
      letters("rkxeqam"),
      /^-[unbpSUogt]$/,
      count("n"),
      long("unit", "user-unit", "lines", "boot", "priority", "since", "until", "no-pager", "reverse", "dmesg", "catalog", "pager-end", "output", "grep", "case-sensitive", "identifier", "user", "system", "list-boots", "disk-usage", "quiet", "all", "utc", "no-hostname", "no-full", "merge"),
    ],
    valued: ["-u", "-n", "-p", "-S", "-U", "-o", "-g", "-t"],
  },
  // Tests and actions that read. Nothing that runs (-exec, -ok), deletes
  // (-delete) or writes a file (-fprint, -fprintf, -fprint0, -fls).
  find: {
    options: [
      /^-(name|iname|path|ipath|wholename|iwholename|regex|iregex|regextype|lname|ilname|type|xtype|size|mtime|mmin|ctime|cmin|atime|amin|newer|anewer|cnewer|user|group|uid|gid|nouser|nogroup|perm|links|inum|samefile|maxdepth|mindepth|empty|readable|writable|executable|xdev|mount|depth|daystart|follow|true|false|print|print0|printf|ls|prune|quit|o|or|a|and|not|L|H|P)$/,
      /^-\d+[a-zA-Z]?$/, // a value: -mtime -5, -size -10M
    ],
  },
  grep: {
    options: [
      letters("EFGPiwxvclLnHhoqsabIzZ"),
      /^-[efmABC]$/,
      count("ABCm"),
      long("extended-regexp", "fixed-strings", "basic-regexp", "perl-regexp", "regexp", "file", "ignore-case", "no-ignore-case", "word-regexp", "line-regexp", "invert-match", "count", "color", "colour", "files-with-matches", "files-without-match", "max-count", "only-matching", "quiet", "silent", "no-messages", "byte-offset", "with-filename", "no-filename", "line-number", "null", "null-data", "text", "binary-files", "after-context", "before-context", "context", "include", "exclude"),
    ],
    valued: ["-e", "-f", "-m", "-A", "-B", "-C"],
  },
  sha256sum: { options: [letters("btcz"), long("binary", "text", "tag", "check", "zero")] },
  md5sum: { options: [letters("btcz"), long("binary", "text", "tag", "check", "zero")] },
};

/**
 * What a read-only agent has no business reading. Allkin's own places come
 * whole (allkin-places.ts): the data folder holds the provider key, and the
 * `data/` and the conversations of every other agent; the profiles at rest,
 * the backups and what a restore set aside are copies of it; the private
 * folder is the user's alone.
 */
function deniedPaths(): string[] {
  const home = homedir();
  return [
    ...allkinPlaces(),
    resolve(home, ".ssh"),
    resolve(home, ".aws"),
    resolve(home, ".gnupg"),
    resolve(home, ".config", "gcloud"),
    resolve(home, ".config", "gh"),
    // The Claude CLI: account token, and the transcript of every agent's conversations.
    resolve(home, ".claude"),
    resolve(home, ".netrc"),
    resolve(home, ".git-credentials"),
    resolve(home, ".pgpass"),
    resolve(home, ".npmrc"),
    resolve(home, ".docker"),
    resolve(home, ".kube"),
    // What was typed in a shell or a database client: passwords among it.
    resolve(home, ".bash_history"),
    resolve(home, ".zsh_history"),
    resolve(home, ".psql_history"),
    resolve(home, ".mysql_history"),
    "/etc/shadow",
    "/etc/gshadow",
    "/etc/sudoers",
    "/etc/sudoers.d",
    "/root",
  ];
}

/** A place as written and as the disk names it (a home behind a link): a
 *  path is compared once resolved, so the list must be too. */
function bothForms(place: string): string[] {
  try {
    const real = realpathSync(place);
    return real === place ? [place] : [place, real];
  } catch {
    return [place];
  }
}

const under = (path: string, place: string): boolean => path === place || path.startsWith(place.endsWith(sep) ? place : place + sep);

/** The Claude CLI's settings and the copies it keeps of them (`.claude.json`,
 *  `.claude.json.backup…`): the account's token is in each. */
function claudeSettingsFile(path: string): boolean {
  return bothForms(homedir()).some((home) => path.startsWith(resolve(home, ".claude.json")));
}

/** Programs whose words are never files: units, packages, users, objects. */
const NO_FILE_OPERANDS = new Set(["ps", "ip", "ss", "systemctl", "journalctl", "hostnamectl", "dpkg", "rpm", "id", "groups", "which", "whoami", "uname", "uptime", "free", "lscpu", "date"]);

/** The tests of find whose value is a file it reads the dates or the identity of. */
const FIND_FILE_TESTS = new Set(["-newer", "-anewer", "-cnewer", "-samefile"]);

/** Ressemble à un chemin ? Une option (-l) et un motif grep n'en sont pas. */
function looksLikePath(arg: string): boolean {
  if (arg.startsWith("-")) return false;
  return arg.startsWith("/") || arg.startsWith("~") || arg.startsWith(".") || arg.includes(sep);
}

/**
 * The path an option carries glued to itself, if any: `--file=/x`, `-f/x`.
 * Without this, `file -f~/.allkin/config.json` named a forbidden file in an
 * argument that was never looked at.
 */
function gluedPath(arg: string): string | null {
  if (!arg.startsWith("-")) return null;
  const equals = arg.indexOf("=");
  const value = arg.startsWith("--") ? (equals > 0 ? arg.slice(equals + 1) : "") : arg.slice(2);
  return value && looksLikePath(value) ? value : null;
}

/** The environment and the memory of processes, where their secrets are. */
const DENIED_PROC = /^\/proc\/.+\/(environ|mem)$/;

function expandHome(arg: string): string {
  if (arg === "~") return homedir();
  if (arg.startsWith("~/")) return resolve(homedir(), arg.slice(2));
  return arg;
}

/**
 * Vérifie qu'un argument-chemin ne vise pas une zone interdite. Le chemin est
 * résolu (et déréférencé s'il existe) avant comparaison : un lien symbolique
 * posé vers ~/.allkin ne doit pas suffire à contourner la liste.
 */
function resolvePath(arg: string, cwd: string): string {
  const expanded = expandHome(arg);
  const target = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
  try {
    return realpathSync(target);
  } catch {
    // Chemin inexistant : la forme résolue suffit pour juger.
    return target;
  }
}

function checkPath(arg: string, cwd: string): void {
  const target = resolvePath(arg, cwd);

  if (DENIED_PROC.test(target)) {
    throw new Error(`Access refused to "${arg}": the environment and the memory of a process are out of reach of agents.`);
  }

  if (claudeSettingsFile(target) || deniedPaths().some((denied) => bothForms(denied).some((place) => under(target, place)))) {
    throw new Error(
      `Accès refusé à "${arg}" : ce chemin est hors de portée des agents (secrets d'Allkin, données des ` +
        "autres agents, ou fichiers système sensibles)."
    );
  }
}

/* A program that goes down a tree lists what is under its starting point: from
   the home it would name every file of ~/.allkin, of the private folder, of
   ~/.ssh — their names, sizes and dates, never asked for one by one. So a
   starting point that holds a place out of reach is refused to such a
   program: `find` always, `ls` when it recurses, `du` unless it only sums up
   or stops at the first level. */
function walksTree(program: string, args: string[]): boolean {
  if (program === "find") return true;
  if (program === "ls") return args.some((arg) => arg === "--recursive" || /^-[^-]*R/.test(arg));
  if (program === "du") {
    const sums = args.some((arg) => arg === "--summarize" || /^-[^-]*s/.test(arg));
    const depth = args.map((arg, index) => {
      const glued = /^(?:-d|--max-depth=)(\d+)$/.exec(arg);
      if (glued) return Number(glued[1]);
      return (arg === "-d" || arg === "--max-depth") && /^\d+$/.test(args[index + 1] ?? "") ? Number(args[index + 1]) : null;
    }).find((value) => value !== null);
    return !sums && !(depth !== undefined && depth !== null && depth <= 1);
  }
  return false;
}

/** The folders a walk starts from: the operands (for find, those before its
 *  first test), the current folder when there is none. */
function startingPoints(program: string, args: string[], spec: ProgramSpec): string[] {
  const points: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--") continue;
    if (arg.startsWith("-") && arg.length > 1) {
      if (program === "find" && !/^-[HLP]$/.test(arg)) break;
      continue;
    }
    if (program === "find" && (arg === "(" || arg === "!")) break;
    if ((spec.valued ?? []).includes(args[index - 1] ?? "")) continue;
    points.push(arg);
  }
  return points.length > 0 ? points : ["."];
}

function checkWalk(program: string, args: string[], spec: ProgramSpec, cwd: string): void {
  if (!walksTree(program, args)) return;
  for (const point of startingPoints(program, args, spec)) {
    const start = resolvePath(point, cwd);
    // The files of /etc are known by their names to everyone: only what is
    // read in them is kept, and going down /etc stays allowed.
    const holds = deniedPaths()
      .filter((denied) => !denied.startsWith("/etc/"))
      .some((denied) => bothForms(denied).some((place) => place !== start && under(place, start)));
    if (holds) {
      throw new Error(
        `"${program}" refused from "${point}": going down from there would list places out of reach of agents ` +
          "(Allkin's own folders, the private folder, keys). Start from a more precise folder" +
          (program === "du" ? ', or ask for the total only (["-sh", …])' : program === "ls" ? ", or list without -R" : "") +
          "."
      );
    }
  }
}

/** Throws, with the reason, when a call is refused. Exported for the checks run on it. */
export function validateReadCall(program: string, args: string[], cwd: string): void {
  const spec = ALLOWED[program];
  if (!spec) {
    throw new Error(`Program not allowed: "${program}". Programs available for reading: ${Object.keys(ALLOWED).join(", ")}.`);
  }

  // grep's first operand is its pattern, unless -e or -f gave one.
  const patternGiven = args.some((arg) => arg === "-e" || arg === "-f" || /^--(regexp|file)(=|$)/.test(arg));
  const patternIndex = program === "grep" && !patternGiven ? args.findIndex((arg, index) => !(arg.startsWith("-") && arg.length > 1) && !(spec.valued ?? []).includes(args[index - 1] ?? "")) : -1;

  let operandsOnly = false; // after "--", nothing is an option any more
  let findTests = false; // find: its starting points are read, its tests have begun
  args.forEach((arg, index) => {
    if (/[\n\r\0]/.test(arg)) throw new Error("An argument holds a forbidden control character.");
    const isValue = !operandsOnly && (spec.valued ?? []).includes(args[index - 1] ?? "");
    if (!operandsOnly && !isValue && arg.startsWith("-") && arg.length > 1) {
      if (arg === "--") {
        operandsOnly = true;
        return;
      }
      if (!spec.options.some((pattern) => pattern.test(arg))) {
        throw new Error(
          `Option refused for "${program}": "${arg}". This tool only reads, and only accepts the options known to do nothing else.`
        );
      }
    }
    // An operand names a file even when it does not look like a path: from
    // the home, `ls private` is the private folder. Options and their values
    // aside, every word is judged where it would land — but what is never a
    // file: grep's pattern, and the words of the programs that take none.
    const operand = operandsOnly || !arg.startsWith("-") || arg.length === 1;
    if (program === "find" && !operandsOnly && arg.startsWith("-") && arg.length > 1 && !/^-[HLP]$/.test(arg)) findTests = true;
    // find: once its tests begin, a word is the value of a test — a file only
    // after the tests that compare with one.
    const findFile = program === "find" && FIND_FILE_TESTS.has(args[index - 1] ?? "");
    const word =
      operand && !isValue && !NO_FILE_OPERANDS.has(program) && !(program === "grep" && index === patternIndex) && (program !== "find" || !findTests || findFile);
    if (looksLikePath(arg) || word) checkPath(arg, cwd);
    const glued = gluedPath(arg);
    if (glued) checkPath(glued, cwd);
  });

  spec.check?.(args);
  checkWalk(program, args, spec, cwd);

  if (spec.subcommands && !spec.subcommands.includes(args[0] ?? "")) {
    throw new Error(`"${program}" is only allowed with: ${spec.subcommands.join(", ")}. Received: "${args[0] ?? "(nothing)"}".`);
  }
}

interface ReadResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

function runRead(program: string, args: string[], cwd: string): Promise<ReadResult> {
  return new Promise((resolvePromise, reject) => {
    // Sans `shell:` — c'est toute la garantie de cet outil.
    // Its own environment too: the worker's carries the provider key, and no
    // program of the list needs more than this to answer.
    const env = Object.fromEntries(
      ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]
        .filter((name) => process.env[name] !== undefined)
        .map((name) => [name, process.env[name] as string])
    );
    const child = spawn(program, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, TIMEOUT_MS);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_CHARS * 2) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk.toString();
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, exitCode, timedOut });
    });
  });
}

function truncate(text: string): string {
  return text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[... tronqué, ${text.length} caractères au total ...]`
    : text;
}

export function createReadSystemTool() {
  return tool(
    "read_system",
    "Consulte l'état de la machine en lecture seule, sans validation de l'utilisateur. Le programme est " +
      "lancé sans shell : donne le programme et ses arguments séparément (pas de pipe, pas de redirection, " +
      "pas de `&&` — ils seraient pris pour du texte). Pour croiser deux informations, appelle l'outil " +
      "deux fois.\n" +
      `Programmes autorisés : ${Object.keys(ALLOWED).join(", ")}.`,
    {
      program: z.string().describe("Programme à lancer, ex : df, systemctl, journalctl"),
      args: z
        .array(z.string())
        .optional()
        .describe('Arguments, un par entrée : ["-h"], ["status", "nginx"], ["-u", "nginx", "-n", "50"]'),
    },
    async (input) => {
      const args = input.args ?? [];
      const cwd = homedir();

      try {
        validateReadCall(input.program, args, cwd);
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        };
      }

      let result: ReadResult;
      try {
        result = await runRead(input.program, args, cwd);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const text =
          code === "ENOENT"
            ? `Le programme "${input.program}" n'est pas installé sur cette machine.`
            : `Échec de l'exécution : ${error instanceof Error ? error.message : String(error)}`;
        return { content: [{ type: "text" as const, text }], isError: true };
      }

      if (result.timedOut) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Commande interrompue après ${TIMEOUT_MS / 1000} s. Restreins la portée (moins de lignes, chemin plus précis).`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Code de sortie : ${result.exitCode}\n--- stdout ---\n${truncate(result.stdout)}\n--- stderr ---\n${truncate(result.stderr)}`,
          },
        ],
      };
    }
  );
}

export function createReadSystemMcpServer() {
  return createSdkMcpServer({
    name: "allkin-read",
    version: "0.1.0",
    tools: [createReadSystemTool()],
  });
}
