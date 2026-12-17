/**
 * Lecture/écriture des tâches planifiées, dans la vraie crontab de
 * l'utilisateur (`crontab -l` / `crontab -`).
 *
 * Deux règles gouvernent tout ce fichier :
 *
 * 1. Allkin n'écrit qu'entre ses deux balises. Tout ce qui vit hors du bloc
 *    appartient à l'utilisateur, est recopié à l'identique, et ne peut être ni
 *    réordonné ni perdu. Une crontab est un objet dont on n'a pas de copie de
 *    sauvegarde : l'écraser serait irréparable.
 *
 * 2. Rien de ce qui vient d'un agent n'entre tel quel dans le fichier. Une
 *    ligne de crontab est délimitée par un saut de ligne : une consigne
 *    contenant un "\n" écrirait des lignes que personne n'a demandées, y
 *    compris hors du bloc géré. La validation ci-dessous est donc structurelle,
 *    pas cosmétique.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describeSchedule, nextRuns, oneShotDate } from "./cron-schedule.js";
import { t, tn } from "./i18n.js";

// Only the first words are matched when reading (see splitCrontab): blocks
// written with the former French wording are still found, and rewritten.
const BLOCK_START = "# >>> allkin (managed block, written automatically — do not edit by hand)";
const BLOCK_END = "# <<< allkin";
const META_PREFIX = "# allkin:";

export class CrontabError extends Error {
  /** `field`: the field of the Actions page at fault, shown under it. */
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message);
  }
}

export interface CronJob {
  id: string;
  /** Expression cron ("30 6 * * *") ou raccourci ("@daily"). */
  schedule: string;
  command: string;
  /** Description courte, affichée à l'utilisateur. */
  label: string;
  /** Agent pour le compte de qui la tâche a été posée. */
  requestedBy: string;
  createdAt: string;
}

/* ---- Validation ---------------------------------------------------------- */

const SHORTCUTS = new Set(["@reboot", "@yearly", "@annually", "@monthly", "@weekly", "@daily", "@midnight", "@hourly"]);

/** Un champ cron : chiffres, * , - / et listes. Volontairement permissif sur la
 *  sémantique (c'est cron qui juge), strict sur les caractères acceptés. */
const CRON_FIELD = /^[0-9*/,\-]+$/;

export function validateSchedule(schedule: string): string {
  const cleaned = schedule.trim();
  if (!cleaned) throw new CrontabError(t("stores.cron.scheduleEmpty"), "schedule");
  if (/[\n\r]/.test(cleaned)) throw new CrontabError(t("stores.cron.scheduleNewline"), "schedule");

  if (cleaned.startsWith("@")) {
    if (!SHORTCUTS.has(cleaned)) {
      throw new CrontabError(t("stores.cron.unknownShortcut", { shortcut: cleaned, expected: [...SHORTCUTS].join(", ") }), "schedule");
    }
    return cleaned;
  }

  const fields = cleaned.split(/\s+/);
  if (fields.length !== 5) {
    throw new CrontabError(tn("stores.cron.fieldCount", fields.length, { schedule: cleaned }), "schedule");
  }
  for (const field of fields) {
    if (!CRON_FIELD.test(field)) throw new CrontabError(t("stores.cron.invalidField", { field }), "schedule");
  }
  return fields.join(" ");
}

export function validateCommand(command: string): string {
  const cleaned = command.trim();
  if (!cleaned) throw new CrontabError(t("stores.cron.commandEmpty"), "command");
  if (/[\n\r]/.test(cleaned)) {
    throw new CrontabError(t("stores.cron.commandNewline"), "command");
  }
  // Dans une crontab, "%" n'est pas un caractère ordinaire : il termine la
  // commande et bascule le reste de la ligne sur son entrée standard. Une
  // commande contenant un % non échappé ne fait donc pas ce qu'elle annonce.
  if (/(^|[^\\])%/.test(cleaned)) {
    throw new CrontabError(t("stores.cron.percentUnescaped"), "command");
  }
  return cleaned;
}

function validateLabel(label: string): string {
  const cleaned = label.trim().replace(/\s+/g, " ");
  if (!cleaned) throw new CrontabError(t("stores.cron.labelRequired"), "label");
  return cleaned.slice(0, 120);
}

/* ---- Accès au binaire crontab -------------------------------------------- */

function runCrontab(args: string[], input?: string): { stdout: string; stderr: string; status: number | null } {
  const result = spawnSync("crontab", args, { input, encoding: "utf-8" });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new CrontabError(t("stores.cron.binaryMissing"));
    }
    throw new CrontabError(t("stores.cron.callFailed", { reason: result.error.message }));
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", status: result.status };
}

/** True when this machine has a `crontab` command at all: one without it
 *  has no block to carry from a profile to another (profiles.ts). */
export function hasCrontab(): boolean {
  const result = spawnSync("crontab", ["-l"], { encoding: "utf-8" });
  return !result.error;
}

/** Contenu brut de la crontab. Une crontab vide n'est pas une erreur. */
function readRawCrontab(): string {
  const { stdout, stderr, status } = runCrontab(["-l"]);
  if (status === 0) return stdout;
  // "no crontab for <user>" : cas normal d'une première installation.
  if (/no crontab for/i.test(stderr)) return "";
  throw new CrontabError(
    t("stores.cron.readFailed", { code: String(status), detail: stderr.trim() || t("stores.cron.noDetail") })
  );
}

function writeRawCrontab(content: string): void {
  const normalized = content.endsWith("\n") || content === "" ? content : content + "\n";
  const { stderr, status } = runCrontab(["-"], normalized);
  if (status !== 0) {
    throw new CrontabError(
      t("stores.cron.writeRefused", { code: String(status), detail: stderr.trim() || t("stores.cron.noDetail") })
    );
  }
}

/* ---- Bloc géré ------------------------------------------------------------ */

interface SplitCrontab {
  before: string[];
  block: string[];
  after: string[];
  hasBlock: boolean;
}

function splitCrontab(raw: string): SplitCrontab {
  const lines = raw.split("\n");
  const start = lines.findIndex((l) => l.trim() === BLOCK_START.trim() || l.startsWith("# >>> allkin"));
  if (start === -1) return { before: lines, block: [], after: [], hasBlock: false };

  const end = lines.findIndex((l, i) => i > start && l.trim() === BLOCK_END);
  if (end === -1) {
    // Balise ouvrante sans fermante : on refuse de deviner où le bloc s'arrête
    // plutôt que d'avaler la fin de la crontab de l'utilisateur.
    throw new CrontabError(t("stores.cron.unclosedBlock", { marker: BLOCK_END }));
  }

  return {
    before: lines.slice(0, start),
    block: lines.slice(start + 1, end),
    after: lines.slice(end + 1),
    hasBlock: true,
  };
}

function parseJobs(blockLines: string[]): CronJob[] {
  const jobs: CronJob[] = [];
  let pending: Partial<CronJob> | null = null;

  for (const line of blockLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith(META_PREFIX)) {
      try {
        pending = JSON.parse(trimmed.slice(META_PREFIX.length)) as Partial<CronJob>;
      } catch {
        pending = null; // métadonnée illisible : la ligne suivante sera ignorée
      }
      continue;
    }

    if (trimmed.startsWith("#")) continue;

    // Ligne de tâche : la fréquence est soit un raccourci @…, soit 5 champs.
    const parts = trimmed.split(/\s+/);
    const scheduleFieldCount = parts[0].startsWith("@") ? 1 : 5;
    if (parts.length <= scheduleFieldCount) continue;
    const schedule = parts.slice(0, scheduleFieldCount).join(" ");
    const command = parts.slice(scheduleFieldCount).join(" ");

    jobs.push({
      id: pending?.id ?? `orphan-${jobs.length}`,
      schedule,
      command,
      label: pending?.label ?? t("stores.cron.noLabel"),
      requestedBy: pending?.requestedBy ?? "inconnu",
      createdAt: pending?.createdAt ?? "",
    });
    pending = null;
  }

  return jobs;
}

/** The lines of the managed block for these jobs, without its two markers. */
function renderBlock(jobs: CronJob[]): string[] {
  const lines: string[] = [];
  for (const job of jobs) {
    const meta = { id: job.id, label: job.label, requestedBy: job.requestedBy, createdAt: job.createdAt };
    lines.push(`${META_PREFIX}${JSON.stringify(meta)}`);
    lines.push(`${job.schedule} ${job.command}`);
  }
  return lines;
}

/** Recompose la crontab complète autour du bloc géré, sans toucher au reste. */
function writeJobs(jobs: CronJob[]): void {
  writeManagedBlock(renderBlock(jobs));
}

/**
 * The managed block as it stands, without its markers: what a profile takes
 * with it when it goes to rest (profiles.ts) — the crontab lives outside the
 * data folder, and its lines wake the agents of one profile.
 */
export function readManagedBlock(): string[] {
  return splitCrontab(readRawCrontab()).block.filter((line) => line.trim() !== "");
}

/**
 * Replaces the managed block by these lines — none removes it. Whatever is
 * outside the block is the user's and is copied as it is. A line that would
 * close or open a block is dropped: the block has one pair of markers.
 */
export function writeManagedBlock(inner: readonly string[]): void {
  const raw = readRawCrontab();
  const split = splitCrontab(raw);
  const kept = inner.filter((line) => line.trim() !== "" && !/[\r\n]/.test(line) && !line.startsWith("# >>> allkin") && line.trim() !== BLOCK_END);
  if (kept.length === 0 && !split.hasBlock) return;
  const blockLines = kept.length > 0 ? [BLOCK_START, ...kept, BLOCK_END] : [];

  const lines = split.hasBlock
    ? [...split.before, ...blockLines, ...split.after]
    : // Premier ajout : le bloc va en fin de fichier, après une ligne vide de
      // séparation si la crontab existante n'est pas vide.
      [...trimTrailingBlanks(split.before), ...(split.before.some((l) => l.trim()) ? [""] : []), ...blockLines];

  writeRawCrontab(lines.join("\n").replace(/\n{3,}/g, "\n\n"));
}

function trimTrailingBlanks(lines: string[]): string[] {
  const copy = [...lines];
  while (copy.length > 0 && copy[copy.length - 1].trim() === "") copy.pop();
  return copy;
}

/* ---- API ------------------------------------------------------------------ */

export function listCronJobs(): CronJob[] {
  return parseJobs(splitCrontab(readRawCrontab()).block);
}

export interface CreateCronJobInput {
  schedule: string;
  command: string;
  label: string;
  requestedBy: string;
}

export function createCronJob(input: CreateCronJobInput): CronJob {
  const job: CronJob = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    schedule: validateSchedule(input.schedule),
    command: validateCommand(input.command),
    label: validateLabel(input.label),
    requestedBy: input.requestedBy,
    createdAt: new Date().toISOString(),
  };
  writeJobs([...listCronJobs(), job]);
  return job;
}

export interface UpdateCronJobInput {
  schedule?: string;
  command?: string;
  label?: string;
}

export function updateCronJob(id: string, patch: UpdateCronJobInput): CronJob {
  const jobs = listCronJobs();
  const index = jobs.findIndex((j) => j.id === id);
  if (index === -1) throw new CrontabError(t("stores.cron.unknownJob", { id }));

  const updated: CronJob = {
    ...jobs[index],
    ...(patch.schedule !== undefined ? { schedule: validateSchedule(patch.schedule) } : {}),
    ...(patch.command !== undefined ? { command: validateCommand(patch.command) } : {}),
    ...(patch.label !== undefined ? { label: validateLabel(patch.label) } : {}),
  };
  jobs[index] = updated;
  writeJobs(jobs);
  return updated;
}

/** Supprime plusieurs tâches en une seule réécriture de la crontab. Les
 *  identifiants inconnus sont ignorés : la liste a pu changer entre-temps. */
export function deleteCronJobs(ids: string[]): CronJob[] {
  const wanted = new Set(ids);
  const jobs = listCronJobs();
  const removed = jobs.filter((j) => wanted.has(j.id));
  if (removed.length > 0) writeJobs(jobs.filter((j) => !wanted.has(j.id)));
  return removed;
}

export function deleteCronJob(id: string): CronJob {
  const jobs = listCronJobs();
  const job = jobs.find((j) => j.id === id);
  if (!job) throw new CrontabError(t("stores.cron.unknownJob", { id }));
  writeJobs(jobs.filter((j) => j.id !== id));
  return job;
}

/** An action on a schedule in one line, for an agent's tool (schedule-tool.ts). */
export function describeCronJob(job: CronJob): string {
  return `[${job.id}] ${job.label} — “${job.schedule}” → ${job.command} (for ${job.requestedBy})`;
}

/* ---- Tâche « réveiller un agent » ----------------------------------------- */

/** Le binaire à appeler depuis cron. Résolu depuis ce fichier plutôt que
 *  supposé dans le PATH : cron n'a presque aucun environnement. */
const CLI_PATH = fileURLToPath(new URL("./cli.js", import.meta.url));

/** On the line of a task: the run may use the agent's automatic approval. */
export const AUTO_APPROVE_FLAG = "--auto-approve";
/** On the line too (2026-12-16): the run goes on until what it asks is done
 *  (server/goals.ts), instead of one answer. */
export const UNTIL_DONE_FLAG = "--until-done";

/** The settings of an action as its line carries them, before the agent or the mission. */
const FLAGS = String.raw`((?:--(?:auto-approve|until-done)\s+)*)`;
const flagsOf = (autoApprove: boolean, untilDone: boolean): string =>
  `${autoApprove ? `${AUTO_APPROVE_FLAG} ` : ""}${untilDone ? `${UNTIL_DONE_FLAG} ` : ""}`;
const readFlags = (text: string): { autoApprove: boolean; untilDone: boolean } => ({
  autoApprove: text.includes(AUTO_APPROVE_FLAG),
  untilDone: text.includes(UNTIL_DONE_FLAG),
});

// An agent's id is its folder, spaces allowed (2026-11-21): the same form as isValidId (agents-store.ts).
const AGENT_ID = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}_ -]{0,62}[\p{L}\p{M}\p{N}_-])?$/u;

/**
 * La ligne de commande qui réveille un agent avec une consigne.
 *
 * La consigne est passée en argument unique, entre apostrophes simples ; celles
 * qu'elle contient sont neutralisées à la façon du shell. Une consigne reste du
 * TEXTE : sans cette précaution, « n'oublie pas » casserait la ligne, et une
 * consigne malveillante pourrait y coller une seconde commande.
 *
 * `autoApprove` is the task's own setting, and only the owner sets it (the
 * Actions page): without it, the agent's automatic approval does not
 * apply to the run and every command it proposes is refused — nobody is there
 * to approve. An agent that schedules a task never gets it.
 */
export function buildAgentCommand(agentId: string, instruction: string, autoApprove = false, untilDone = false): string {
  if (!AGENT_ID.test(agentId)) throw new CrontabError(t("stores.cron.invalidAgentId", { id: agentId }), "agentId");
  const text = instruction.trim().replace(/\s*\n\s*/g, " ");
  if (!text) throw new CrontabError(t("stores.cron.instructionEmpty"), "instruction");
  // An id with a space is one argument between apostrophes; the form has none.
  const agent = agentId.includes(" ") ? `'${agentId}'` : agentId;
  return `${CLI_PATH} run ${flagsOf(autoApprove, untilDone)}${agent} '${text.replace(/'/g, `'\\''`)}'`;
}

/** An agent's id as a crontab line writes it, its apostrophes taken off. */
function unquoteId(id: string): string {
  return id.startsWith("'") ? id.slice(1, -1) : id;
}

const RUN_HEAD = String.raw`(?:^|\s)\S*(?:cli\.js|allkin)\s+run\s+${FLAGS}([\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*|'[\p{L}\p{N}][\p{L}\p{M}\p{N}_ -]*')\s+`;
const RUN_SINGLE = new RegExp(`${RUN_HEAD}${String.raw`'((?:[^']|'\\'')*)'\s*$`}`, "u");
const RUN_DOUBLE = new RegExp(`${RUN_HEAD}${String.raw`"((?:[^"\\]|\\.)*)"\s*$`}`, "u");

/** L'inverse : l'agent et la consigne d'une commande `… run <agent> '<consigne>'`
 *  (ou entre guillemets doubles, pour une ligne tapée à la main). */
export function parseAgentCommand(
  command: string
): { agentId: string; instruction: string; autoApprove: boolean; untilDone: boolean } | null {
  const single = command.match(RUN_SINGLE);
  if (single) {
    return { agentId: unquoteId(single[2]), instruction: single[3].replace(/'\\''/g, "'"), ...readFlags(single[1]) };
  }
  const double = command.match(RUN_DOUBLE);
  if (double) {
    return { agentId: unquoteId(double[2]), instruction: double[3].replace(/\\(.)/g, "$1"), ...readFlags(double[1]) };
  }
  return null;
}

/* ---- Tâche « envoyer une mission » (2026-11-05) ---------------------------- */

const MISSION_ID = /^[a-z0-9-]{8,64}$/;

/**
 * The line that sends a mission at its time: `… mission [--auto-approve] <id>`.
 * The mission is read when it leaves — its agent, its text and its files as
 * they are then —, so nothing of it is written in the crontab.
 */
export function buildMissionCommand(missionId: string, autoApprove = false, untilDone = false): string {
  if (!MISSION_ID.test(missionId)) throw new CrontabError(t("stores.cron.invalidMissionId"), "missionId");
  return `${CLI_PATH} mission ${flagsOf(autoApprove, untilDone)}${missionId}`;
}

const MISSION_LINE = new RegExp(String.raw`(?:^|\s)\S*(?:cli\.js|allkin)\s+mission\s+${FLAGS}([a-z0-9-]{8,64})\s*$`);

export function parseMissionCommand(command: string): { missionId: string; autoApprove: boolean; untilDone: boolean } | null {
  const match = command.match(MISSION_LINE);
  return match ? { missionId: match[2], ...readFlags(match[1]) } : null;
}

/* ---- Readable view, for the Actions page ---------------------------------- */

export interface CronJobView extends CronJob {
  /** What starts it: its time (an action on an event is event-triggers-store.ts's). */
  trigger: "schedule";
  /** Présent quand la tâche réveille un agent. */
  agent?: { id: string; instruction: string; exists: boolean; autoApprove: boolean; untilDone: boolean };
  /** Present when it sends a mission: `exists` false once the mission is gone. */
  mission?: { id: string; exists: boolean; autoApprove: boolean; untilDone: boolean };
  description: string;
  nextRun: string | null;
  /** Raison pour laquelle la tâche ne s'exécutera plus (utilement), ou absent. */
  expired?: "date-passee" | "agent-supprime" | "mission-supprimee";
}

export function viewCronJob(
  job: CronJob,
  knownAgentIds: Set<string>,
  now = new Date(),
  missionExists: (id: string) => boolean = () => true
): CronJobView {
  const target = parseAgentCommand(job.command);
  const mission = parseMissionCommand(job.command);
  const shot = oneShotDate(job.schedule, now);
  const view: CronJobView = {
    ...job,
    trigger: "schedule",
    description: describeSchedule(job.schedule),
    nextRun: null,
  };
  try {
    view.nextRun = nextRuns(job.schedule, 1, now)[0]?.toISOString() ?? null;
  } catch {
    // Expression que cron accepte mais que nous ne savons pas lire : pas de date.
  }
  if (target) {
    view.agent = {
      id: target.agentId,
      instruction: target.instruction,
      exists: knownAgentIds.has(target.agentId),
      autoApprove: target.autoApprove,
      untilDone: target.untilDone,
    };
  }
  if (mission) view.mission = { id: mission.missionId, exists: missionExists(mission.missionId), autoApprove: mission.autoApprove, untilDone: mission.untilDone };
  if (shot && shot <= now) view.expired = "date-passee";
  else if (target && !knownAgentIds.has(target.agentId)) view.expired = "agent-supprime";
  else if (view.mission && !view.mission.exists) view.expired = "mission-supprimee";
  return view;
}
