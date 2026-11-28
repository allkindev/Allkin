/**
 * Chiffres clés de la page d'accueil : messages échangés et tâches planifiées
 * restantes. Tout est compté par lecture de fichiers et arithmétique de dates
 * — aucun appel au modèle n'entre ici, ce sont des compteurs, pas une analyse.
 *
 * L'accueil se resonde toutes les 4 secondes : le coût de ce module compte
 * donc autant que sa justesse. Les historiques de session sont relus seulement
 * quand leur date de modification a changé (voir le cache plus bas), et jamais
 * ceux qui n'ont pas bougé depuis le début de la fenêtre observée.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { agentSessionsDir, agentSessionsHistoryDir, listAgents } from "../agents-store.js";
import { listCronJobs, parseAgentCommand, type CronJob } from "../crontab-store.js";
import { listEventTriggers } from "../event-triggers-store.js";
import { readHistory, type HistoryEvent } from "../history.js";

export interface MessageCounts {
  /** Messages (utilisateur + agents) échangés depuis minuit. */
  today: number;
  /** Sur les 7 derniers jours, jour courant compris. */
  week: number;
}

export interface TaskCounts {
  /** Occurrences planifiées entre maintenant et minuit. */
  remaining: number;
  /** The actions: those of Allkin's block of the crontab, whatever their
   *  frequency, and those that wait for an event (they have no time). */
  total: number;
  /** Heure de la prochaine occurrence du jour ("18:00"), ou null s'il n'y en a plus. */
  nextAt: string | null;
  /** What that task is called, as the user wrote it (its label). */
  nextLabel: string | null;
}

/* ---- Messages -------------------------------------------------------------
   Un fichier de session est un .jsonl append-only : sa date de modification
   suffit à savoir s'il a pu recevoir un message depuis le dernier comptage.
   On mémorise donc, par fichier, le couple (mtime, jour du comptage) avec le
   résultat obtenu ; tout le reste est relu tel quel. Le jour fait partie de la
   clé parce qu'un même fichier inchangé ne compte plus la même chose une fois
   minuit passé. */

interface CachedCount {
  mtimeMs: number;
  dayKey: string;
  today: number;
  week: number;
}

const countCache = new Map<string, CachedCount>();

function dayKeyOf(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function startOfDay(date: Date): number {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

function sessionFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => join(dir, name));
}

function countFile(path: string, todayStart: number, weekStart: number, dayKey: string): CachedCount {
  const mtimeMs = statSync(path).mtimeMs;
  const cached = countCache.get(path);
  if (cached && cached.mtimeMs === mtimeMs && cached.dayKey === dayKey) return cached;

  let today = 0;
  let week = 0;
  for (const event of readHistory(path)) {
    if (event.type !== "user_message" && event.type !== "assistant_message") continue;
    const at = Date.parse(event.timestamp);
    if (Number.isNaN(at) || at < weekStart) continue;
    week++;
    if (at >= todayStart) today++;
  }

  const fresh: CachedCount = { mtimeMs, dayKey, today, week };
  countCache.set(path, fresh);
  return fresh;
}

export function countMessages(now = new Date()): MessageCounts {
  const todayStart = startOfDay(now);
  // Fenêtre de 7 jours alignée sur les jours entiers (et non sur l'heure
  // qu'il est) : sans ça, le cache par fichier deviendrait faux à chaque
  // minute qui passe.
  const weekStart = todayStart - 6 * 24 * 60 * 60 * 1000;
  const dayKey = dayKeyOf(now);

  let today = 0;
  let week = 0;
  const seen = new Set<string>();
  for (const agent of listAgents()) {
    for (const dir of [agentSessionsDir(agent.id), agentSessionsHistoryDir(agent.id)]) {
      for (const path of sessionFiles(dir)) {
        seen.add(path);
        // Fichier non touché depuis le début de la fenêtre : il ne peut rien
        // contenir de récent, on ne l'ouvre même pas.
        let mtimeMs: number;
        try {
          mtimeMs = statSync(path).mtimeMs;
        } catch {
          continue; // session supprimée entre le listing et la lecture
        }
        if (mtimeMs < weekStart) continue;
        const counts = countFile(path, todayStart, weekStart, dayKey);
        today += counts.today;
        week += counts.week;
      }
    }
  }

  // Sessions supprimées (ou archivées ailleurs) : leur entrée de cache ne
  // servira plus jamais.
  for (const path of countCache.keys()) {
    if (!seen.has(path)) countCache.delete(path);
  }

  return { today, week };
}

/* ---- Tâches planifiées ----------------------------------------------------
   « Restantes » = ce qui doit encore se déclencher avant minuit. Plutôt que
   d'écrire un moteur cron complet, on teste chaque minute qui reste dans la
   journée contre l'expression : 1 440 comparaisons au maximum et par tâche,
   soit un coût négligeable, et aucune dépendance à installer. */

const SHORTCUT_EXPRESSIONS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
  // @reboot n'a pas d'heure : il ne peut pas être « restant » dans la journée.
};

// Un champ cron face à une valeur : étoile, nombre seul, intervalle "1-4",
// liste "1,3,5" et pas périodique (barre oblique).
function fieldMatches(field: string, value: number): boolean {
  for (const part of field.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText ? Number(stepText) : 1;
    if (!Number.isInteger(step) || step < 1) continue;

    let from: number;
    let to: number;
    if (range === "*") {
      // Sans bornes explicites, seul le pas compte : on le teste sur la valeur
      // elle-même (minute 15 avec un pas de 15 → reste nul).
      if (value % step === 0) return true;
      continue;
    } else if (range.includes("-")) {
      const [a, b] = range.split("-").map(Number);
      from = a;
      to = b;
    } else {
      from = Number(range);
      to = from;
    }
    if (!Number.isInteger(from) || !Number.isInteger(to)) continue;
    if (value < from || value > to) continue;
    if ((value - from) % step === 0) return true;
  }
  return false;
}

function matchesAt(schedule: string, date: Date): boolean {
  const expression = schedule.startsWith("@") ? SHORTCUT_EXPRESSIONS[schedule] : schedule;
  if (!expression) return false;
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;

  // Règle cron : quand jour-du-mois ET jour-de-semaine sont tous deux
  // restreints, l'un OU l'autre suffit (et non les deux à la fois).
  const dom = fieldMatches(dayOfMonth, date.getDate());
  // Dimanche s'écrit 0 ou 7 dans une crontab.
  const dow = fieldMatches(dayOfWeek, date.getDay()) || (date.getDay() === 0 && fieldMatches(dayOfWeek, 7));
  const dayOk = dayOfMonth === "*" || dayOfWeek === "*" ? dom && dow : dom || dow;

  return (
    fieldMatches(minute, date.getMinutes()) &&
    fieldMatches(hour, date.getHours()) &&
    dayOk &&
    fieldMatches(month, date.getMonth() + 1)
  );
}

export function countRemainingTasks(now = new Date(), jobs?: CronJob[]): TaskCounts {
  let onEvents = 0;
  try {
    onEvents = jobs ? 0 : listEventTriggers().length;
  } catch {
    // Unreadable: none.
  }
  let list: CronJob[];
  try {
    list = jobs ?? listCronJobs();
  } catch {
    // Pas de crontab lisible (machine sans cron, droits) : le widget dira
    // simplement « aucune tâche » plutôt que de faire échouer l'accueil.
    return { remaining: 0, total: onEvents, nextAt: null, nextLabel: null };
  }

  let remaining = 0;
  let nextAt: string | null = null;
  let nextLabel: string | null = null;
  const cursor = new Date(now);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1); // la minute en cours est passée
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 0, 0);

  while (cursor <= endOfDay) {
    for (const job of list) {
      if (!matchesAt(job.schedule, cursor)) continue;
      remaining++;
      if (!nextAt) {
        nextAt = clock(cursor);
        nextLabel = job.label || null;
      }
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }

  return { remaining, total: list.length + onEvents, nextAt, nextLabel };
}

const clock = (date: Date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

/* ---- Today's tasks (the System page, 2026-10-20) ---------------------------
   Every occurrence of the day, past and to come, in the order of the clock. A
   task that comes back more than a dozen times a day (every five minutes…)
   shows once, with how many times. cron tells nobody how a run went: the past
   ones are only "passed". */

export interface TaskOccurrence {
  /** "07:30"; for a frequent task, its first time of the day. */
  at: string;
  jobId: string;
  label: string;
  /** The agent the task wakes up, when it does. */
  agentId: string | null;
  past: boolean;
  /** A frequent task: how many times today, shown once. */
  times?: number;
}

const FREQUENT_TASK = 12;

export function todayTasks(now = new Date(), jobs?: CronJob[]): TaskOccurrence[] {
  let list: CronJob[];
  try {
    list = jobs ?? listCronJobs();
  } catch {
    return [];
  }
  const occurrences: TaskOccurrence[] = [];
  for (const job of list) {
    const times: Date[] = [];
    const cursor = new Date(now);
    cursor.setHours(0, 0, 0, 0);
    const day = cursor.getDate();
    while (cursor.getDate() === day) {
      if (matchesAt(job.schedule, cursor)) times.push(new Date(cursor));
      cursor.setMinutes(cursor.getMinutes() + 1);
    }
    if (!times.length) continue;
    const base = { jobId: job.id, label: job.label || job.command, agentId: parseAgentCommand(job.command)?.agentId ?? null };
    if (times.length > FREQUENT_TASK) {
      occurrences.push({ ...base, at: clock(times[0]), past: false, times: times.length });
      continue;
    }
    for (const time of times) occurrences.push({ ...base, at: clock(time), past: time <= now });
  }
  return occurrences.sort((a, b) => a.at.localeCompare(b.at));
}

/* ---- The conversations to resume (the home page, 2026-10-20) ---------------
   The most recent active conversations, all agents together: the files are
   only stat'ed to sort them, and only the few kept are read — each once per
   change of its date (cache). An empty session (just opened) is skipped. */

export interface RecentConversation {
  agentId: string;
  sessionId: string;
  /** The first words of the user, as the history names a session. */
  title: string;
  updatedAt: string;
  last: { role: "user" | "agent"; text: string; at: string } | null;
}

const EXCERPT_CHARS = 280;
const conversationCache = new Map<string, { mtimeMs: number; summary: Omit<RecentConversation, "agentId" | "sessionId" | "updatedAt"> | null }>();

function summarize(events: HistoryEvent[]): Omit<RecentConversation, "agentId" | "sessionId" | "updatedAt"> | null {
  const messages = events.filter((e) => (e.type === "user_message" || e.type === "assistant_message") && (e.text ?? "").trim());
  if (!messages.length) return null;
  const first = events.find((e) => e.type === "user_message" && (e.text ?? "").trim()) ?? messages[0];
  const last = messages[messages.length - 1];
  const oneLine = (text: string, max: number) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max).trimEnd()}…` : flat;
  };
  return {
    title: oneLine(first.context ?? first.text ?? "", 80),
    last: { role: last.type === "user_message" ? "user" : "agent", text: oneLine(last.text ?? "", EXCERPT_CHARS), at: last.timestamp },
  };
}

export function recentConversations(limit = 6): RecentConversation[] {
  const files: Array<{ agentId: string; sessionId: string; path: string; mtimeMs: number }> = [];
  for (const agent of listAgents()) {
    if ("plugin" in agent && agent.plugin) continue;
    for (const path of sessionFiles(agentSessionsDir(agent.id))) {
      try {
        files.push({ agentId: agent.id, sessionId: path.slice(path.lastIndexOf("/") + 1, -".jsonl".length), path, mtimeMs: statSync(path).mtimeMs });
      } catch {
        // Gone between the listing and the stat.
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const found: RecentConversation[] = [];
  for (const file of files) {
    if (found.length >= limit) break;
    let cached = conversationCache.get(file.path);
    if (!cached || cached.mtimeMs !== file.mtimeMs) {
      cached = { mtimeMs: file.mtimeMs, summary: summarize(readHistory(file.path)) };
      conversationCache.set(file.path, cached);
    }
    if (!cached.summary) continue;
    found.push({ agentId: file.agentId, sessionId: file.sessionId, updatedAt: new Date(file.mtimeMs).toISOString(), ...cached.summary });
  }
  if (conversationCache.size > 200) conversationCache.clear();
  return found;
}
