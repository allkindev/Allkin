/**
 * Les missions : des fiches de rédaction, écrites à tête reposée puis confiées
 * à un agent.
 *
 * Une fiche = un dossier sous ~/.allkin/missions/<id>/ :
 *   mission.json         titre, texte, agent visé, options, fichiers joints
 *   files/<fileId>/<nom> les pièces jointes en attente d'envoi
 *
 * Pourquoi côté serveur : la même fiche sur le téléphone et au bureau. Une
 * mission commencée dans le canapé doit se retrouver sur le poste fixe — d'où
 * l'enregistrement pendant la frappe et la diffusion en direct (voir http.ts).
 *
 * Concurrence assumée : dernier écrivain gagne, fiche par fiche. L'interface
 * signale une version arrivée d'ailleurs plutôt que de fusionner.
 *
 * Une fois envoyée, la fiche disparaît : ce qui reste, c'est une ligne datée
 * dans missions-history.jsonl (un fait qui ne bouge plus), d'où l'on peut la
 * reprendre dans une nouvelle fiche. A permanent mission (2026-11-05) stays
 * instead: it can leave again, by hand or from an action, and only notes
 * when it last left (`lastSentAt`, `sentCount`, `lastSessionId`).
 *
 * Remplace l'ancien bloc-notes (une ardoise unique) : migrateNotepad() en fait
 * une première fiche au démarrage.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { ALLKIN_DIR, ensureAllkinDir } from "./config.js";
import { t } from "./i18n.js";
import { formText, normalizeForm, type MissionForm } from "./mission-forms.js";

export const MISSIONS_DIR = join(ALLKIN_DIR, "missions");
export const MISSIONS_HISTORY_PATH = join(ALLKIN_DIR, "missions-history.jsonl");

/** Une fiche de rédaction, pas un traitement de texte : au-delà, c'est un
 *  fichier à joindre. */
export const MISSION_MAX_BYTES = 256 * 1024;
export const MISSION_TITLE_MAX = 120;

/** Au-delà, les plus anciennes tombent : personne ne remonte à la 500e. */
const HISTORY_MAX_ENTRIES = 500;

export interface MissionFile {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  addedAt: string;
}

export interface Mission {
  id: string;
  title: string;
  content: string;
  /** The agents it goes to (2026-11-05: one or several, sent to all at
   *  once, each in its own conversation); empty while none is chosen. */
  agentIds: string[];
  /** The first of `agentIds`, "" without one: what reads a single agent. */
  agentId: string;
  /** Envoyer dans une conversation neuve plutôt que dans la session active. */
  newConversation: boolean;
  /** Stays after it is sent, its files copied rather than moved: it never
   *  goes to the history. */
  permanent: boolean;
  files: MissionFile[];
  /** A mission written by a form (mission-forms.ts, 2026-12-20): its kind
   *  and its values; `content` is then made from it at every write. */
  form?: MissionForm;
  /** A permanent mission: when it last left, how many times, and the
   *  conversation it last opened. */
  lastSentAt?: string;
  sentCount?: number;
  lastSessionId?: string;
  /** Sent to several agents: the conversation each one got last. */
  lastSessions?: MissionRecipient[];
  createdAt: string;
  updatedAt: string;
  /** Incrémentée à chaque écriture : le client y reconnaît son propre écho et
   *  repère qu'il travaille sur une version dépassée. */
  revision: number;
}

/** Ce que montre la liste : pas le texte entier, un extrait. */
export interface MissionSummary {
  id: string;
  title: string;
  excerpt: string;
  agentIds: string[];
  agentId: string;
  fileCount: number;
  permanent: boolean;
  /** The kind of its form, for a mission written by one. */
  form?: MissionForm["kind"];
  lastSentAt?: string;
  sentCount?: number;
  lastSessionId?: string;
  lastSessions?: MissionRecipient[];
  createdAt: string;
  updatedAt: string;
}

/** One agent a mission went to, and the conversation it opened. */
export interface MissionRecipient {
  agentId: string;
  /** Copied when it left: the agent can be renamed or deleted since. */
  agentName?: string;
  sessionId: string;
}

export interface MissionHistoryEntry {
  id: string;
  sentAt: string;
  agentId: string;
  /** Recopié à l'envoi : l'agent peut être renommé ou supprimé ensuite. */
  agentName: string;
  title: string;
  content: string;
  /** Noms des fichiers partis avec la mission (ils ont suivi l'agent). */
  files?: string[];
  sessionId?: string;
  /** Sent by an action rather than by hand (its id). */
  actionId?: string;
  /** Sent to several agents at once: each one, the first being `agentId`. */
  recipients?: MissionRecipient[];
}

export class MissionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const ID_PATTERN = /^[a-z0-9-]{8,64}$/;

/** The most agents one mission goes to at once. */
export const MISSION_MAX_AGENTS = 20;

/** The agents of a mission, from what was written: `agentIds`, or the one
 *  `agentId` of a mission written before 2026-11-05. No repeat, no blank. */
function agentIdsOf(raw: { agentIds?: unknown; agentId?: unknown }): string[] {
  const list = Array.isArray(raw.agentIds) ? raw.agentIds : typeof raw.agentId === "string" ? [raw.agentId] : [];
  return [...new Set(list.filter((id): id is string => typeof id === "string" && id.trim() !== "").map((id) => id.trim()))].slice(0, MISSION_MAX_AGENTS);
}

function recipientsOf(raw: unknown): MissionRecipient[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.filter(
    (r): r is MissionRecipient => Boolean(r) && typeof r.agentId === "string" && typeof r.sessionId === "string"
  );
  return list.length ? list : undefined;
}

export function isMissionId(id: string): boolean {
  return ID_PATTERN.test(id);
}

function missionDir(id: string): string {
  if (!isMissionId(id)) throw new MissionError(t("stores.missions.invalidId"));
  return join(MISSIONS_DIR, id);
}

function missionPath(id: string): string {
  return join(missionDir(id), "mission.json");
}

export function missionFileDir(missionId: string, fileId: string): string {
  if (!isMissionId(fileId)) throw new MissionError(t("stores.missions.invalidFileId"));
  return join(missionDir(missionId), "files", fileId);
}

export function missionFilePath(missionId: string, file: MissionFile): string {
  return join(missionFileDir(missionId, file.id), basename(file.filename));
}

function normalize(raw: Partial<Mission>, id: string): Mission {
  const epoch = new Date(0).toISOString();
  const agentIds = agentIdsOf(raw);
  const lastSessions = recipientsOf(raw.lastSessions);
  const files = Array.isArray(raw.files) ? raw.files : [];
  return {
    id,
    title: typeof raw.title === "string" ? raw.title : "",
    content: typeof raw.content === "string" ? raw.content : "",
    agentIds,
    agentId: agentIds[0] ?? "",
    newConversation: raw.newConversation === true,
    permanent: raw.permanent === true,
    ...withForm(raw.form),
    // Un manifeste peut survivre au fichier qu'il décrit (dossier effacé à la
    // main) : on ne garde que ce qui est réellement là.
    files: files.filter(
      (f) => f && typeof f.id === "string" && isMissionId(f.id) && typeof f.filename === "string" && existsSync(missionFilePath(id, f))
    ),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : epoch,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : epoch,
    revision: Number.isInteger(raw.revision) ? (raw.revision as number) : 0,
    ...(typeof raw.lastSentAt === "string" ? { lastSentAt: raw.lastSentAt } : {}),
    ...(Number.isInteger(raw.sentCount) ? { sentCount: raw.sentCount } : {}),
    ...(typeof raw.lastSessionId === "string" ? { lastSessionId: raw.lastSessionId } : {}),
    ...(lastSessions ? { lastSessions } : {}),
  };
}

/** The form of a mission, kept whole, or nothing. */
function withForm(raw: unknown): { form?: MissionForm } {
  const form = normalizeForm(raw);
  return form ? { form } : {};
}

/** A mission written by a form: its text is the form's, whatever was sent. */
function formContent(mission: Mission): Mission {
  return mission.form ? { ...mission, content: formText(mission.form) } : mission;
}

export function readMission(id: string): Mission | null {
  const path = missionPath(id);
  if (!existsSync(path)) return null;
  try {
    return normalize(JSON.parse(readFileSync(path, "utf-8")) as Partial<Mission>, id);
  } catch {
    // Illisible : une fiche vide plutôt qu'une page qui ne s'ouvre plus.
    return normalize({}, id);
  }
}

/** Écriture atomique (fichier voisin puis renommage) : une frappe enregistrée
 *  toutes les demi-secondes finirait sinon par laisser un JSON tronqué. */
function writeMissionFile(mission: Mission): void {
  mkdirSync(missionDir(mission.id), { recursive: true, mode: 0o700 });
  const path = missionPath(mission.id);
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(mission, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, path);
}

function excerptOf(content: string): string {
  return content
    .replace(/[#>*_`~[\]()!|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

export function summarize(mission: Mission): MissionSummary {
  return {
    id: mission.id,
    title: mission.title,
    excerpt: excerptOf(mission.content),
    agentIds: mission.agentIds,
    agentId: mission.agentId,
    fileCount: mission.files.length,
    permanent: mission.permanent,
    ...(mission.form ? { form: mission.form.kind } : {}),
    ...(mission.lastSentAt ? { lastSentAt: mission.lastSentAt } : {}),
    ...(mission.sentCount ? { sentCount: mission.sentCount } : {}),
    ...(mission.lastSessionId ? { lastSessionId: mission.lastSessionId } : {}),
    ...(mission.lastSessions ? { lastSessions: mission.lastSessions } : {}),
    createdAt: mission.createdAt,
    updatedAt: mission.updatedAt,
  };
}

/** Les fiches, la plus récemment modifiée en tête. */
export function listMissions(): MissionSummary[] {
  if (!existsSync(MISSIONS_DIR)) return [];
  const out: MissionSummary[] = [];
  for (const name of readdirSync(MISSIONS_DIR)) {
    if (!isMissionId(name)) continue;
    const mission = readMission(name);
    if (mission) out.push(summarize(mission));
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export interface MissionPatch {
  title?: string;
  content?: string;
  /** The agents it goes to; `agentId` alone stands for one (or none, ""). */
  agentIds?: string[];
  agentId?: string;
  newConversation?: boolean;
  permanent?: boolean;
  /** The form of the mission, checked (mission-forms.ts, normalizeForm
   *  strict); `null` makes it a mission of free text again. */
  form?: MissionForm | null;
}

/** The agents a patch sets, if it sets them. */
function patchAgents(patch: MissionPatch): string[] | undefined {
  if (patch.agentIds !== undefined) return agentIdsOf({ agentIds: patch.agentIds });
  if (patch.agentId !== undefined) return agentIdsOf({ agentId: patch.agentId });
  return undefined;
}

function checkPatch(patch: MissionPatch): void {
  if (patch.content !== undefined && Buffer.byteLength(patch.content, "utf-8") > MISSION_MAX_BYTES) {
    throw new MissionError(t("stores.missions.tooLarge", { max: Math.round(MISSION_MAX_BYTES / 1024) }), 413);
  }
  if (patch.title !== undefined && patch.title.length > MISSION_TITLE_MAX) {
    throw new MissionError(t("stores.missions.titleTooLong", { max: MISSION_TITLE_MAX }));
  }
  if (patch.agentIds !== undefined && patch.agentIds.length > MISSION_MAX_AGENTS) {
    throw new MissionError(t("stores.missions.tooManyAgents", { max: MISSION_MAX_AGENTS }));
  }
}

export function createMission(patch: MissionPatch = {}): Mission {
  checkPatch(patch);
  ensureAllkinDir();
  const now = new Date().toISOString();
  const agentIds = patchAgents(patch) ?? [];
  const mission: Mission = formContent({
    id: randomUUID(),
    title: (patch.title ?? "").trim(),
    content: patch.content ?? "",
    agentIds,
    agentId: agentIds[0] ?? "",
    newConversation: patch.newConversation === true,
    permanent: patch.permanent === true,
    ...(patch.form ? { form: patch.form } : {}),
    files: [],
    createdAt: now,
    updatedAt: now,
    revision: 1,
  });
  writeMissionFile(mission);
  return mission;
}

export function updateMission(id: string, patch: MissionPatch): Mission {
  checkPatch(patch);
  const current = readMission(id);
  if (!current) throw new MissionError(t("stores.missions.gone"), 404);
  const agentIds = patchAgents(patch);
  const merged: Mission = {
    ...current,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.content !== undefined ? { content: patch.content } : {}),
    ...(agentIds !== undefined ? { agentIds, agentId: agentIds[0] ?? "" } : {}),
    ...(patch.newConversation !== undefined ? { newConversation: patch.newConversation } : {}),
    ...(patch.permanent !== undefined ? { permanent: patch.permanent } : {}),
    ...(patch.form ? { form: patch.form } : {}),
    updatedAt: new Date().toISOString(),
    revision: current.revision + 1,
  };
  if (patch.form === null) delete merged.form;
  const next = formContent(merged);
  writeMissionFile(next);
  return next;
}

export function deleteMission(id: string): boolean {
  const dir = missionDir(id);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/** A permanent mission left again: noted on it, the rest untouched. */
export function noteMissionSent(id: string, sessions: MissionRecipient[]): Mission {
  const current = readMission(id);
  if (!current) throw new MissionError(t("stores.missions.gone"), 404);
  const { lastSessions: _previous, ...rest } = current;
  const next: Mission = {
    ...rest,
    lastSentAt: new Date().toISOString(),
    sentCount: (current.sentCount ?? 0) + 1,
    ...(sessions[0] ? { lastSessionId: sessions[0].sessionId } : {}),
    ...(sessions.length > 1 ? { lastSessions: sessions } : {}),
    revision: current.revision + 1,
  };
  writeMissionFile(next);
  return next;
}

/* ---- Fichiers joints ------------------------------------------------------ */

/** Dossier où multer écrit un fichier entrant. */
export function ensureMissionFileDir(missionId: string, fileId: string): string {
  const dir = missionFileDir(missionId, fileId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Enregistre un fichier déjà écrit sous missionFileDir(). */
export function addMissionFile(missionId: string, file: Omit<MissionFile, "addedAt">): Mission {
  const current = readMission(missionId);
  if (!current) {
    rmSync(missionFileDir(missionId, file.id), { recursive: true, force: true });
    throw new MissionError(t("stores.missions.gone"), 404);
  }
  const next: Mission = {
    ...current,
    files: [...current.files, { ...file, addedAt: new Date().toISOString() }],
    updatedAt: new Date().toISOString(),
    revision: current.revision + 1,
  };
  writeMissionFile(next);
  return next;
}

export function removeMissionFile(missionId: string, fileId: string): Mission {
  const current = readMission(missionId);
  if (!current) throw new MissionError(t("stores.missions.gone"), 404);
  if (!current.files.some((f) => f.id === fileId)) throw new MissionError(t("stores.missions.fileNotFound"), 404);
  rmSync(missionFileDir(missionId, fileId), { recursive: true, force: true });
  const next: Mission = {
    ...current,
    files: current.files.filter((f) => f.id !== fileId),
    updatedAt: new Date().toISOString(),
    revision: current.revision + 1,
  };
  writeMissionFile(next);
  return next;
}

/* ---- Historique des envois ------------------------------------------------ */

export function listMissionHistory(limit = 100): MissionHistoryEntry[] {
  if (!existsSync(MISSIONS_HISTORY_PATH)) return [];
  let raw: string;
  try {
    raw = readFileSync(MISSIONS_HISTORY_PATH, "utf-8");
  } catch {
    return [];
  }
  const entries: MissionHistoryEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as MissionHistoryEntry;
      if (typeof entry?.id === "string" && typeof entry.content === "string") {
        entries.push({ ...entry, title: typeof entry.title === "string" ? entry.title : "" });
      }
    } catch {
      // Ligne corrompue : ignorée, comme partout ailleurs dans les journaux.
    }
  }
  // La plus récente en tête.
  return entries.slice(-limit).reverse();
}

export function appendMissionHistory(input: Omit<MissionHistoryEntry, "id" | "sentAt">): MissionHistoryEntry {
  ensureAllkinDir();
  const entry: MissionHistoryEntry = { id: randomUUID(), sentAt: new Date().toISOString(), ...input };
  appendFileSync(MISSIONS_HISTORY_PATH, JSON.stringify(entry) + "\n", { mode: 0o600 });
  const all = listMissionHistory(Number.MAX_SAFE_INTEGER);
  if (all.length > HISTORY_MAX_ENTRIES) rewriteHistory(all.slice(0, HISTORY_MAX_ENTRIES).reverse());
  return entry;
}

export function removeMissionHistoryEntry(id: string): boolean {
  const all = listMissionHistory(Number.MAX_SAFE_INTEGER);
  const kept = all.filter((entry) => entry.id !== id);
  if (kept.length === all.length) return false;
  rewriteHistory(kept.reverse());
  return true;
}

/** Empties the history of what was sent (2026-12-21): the sheets, the
 *  permanent missions and the conversations stay. Returns how many left. */
export function clearMissionHistory(): number {
  const count = listMissionHistory(Number.MAX_SAFE_INTEGER).length;
  if (count) rewriteHistory([]);
  return count;
}

function rewriteHistory(entriesOldestFirst: MissionHistoryEntry[]): void {
  const temporary = `${MISSIONS_HISTORY_PATH}.tmp`;
  writeFileSync(temporary, entriesOldestFirst.map((e) => JSON.stringify(e)).join("\n") + (entriesOldestFirst.length ? "\n" : ""), {
    mode: 0o600,
  });
  renameSync(temporary, MISSIONS_HISTORY_PATH);
}

/* ---- Reprise de l'ancien bloc-notes ---------------------------------------
   notepad.json (le texte), notepad-files.json + notepad-files/ (les pièces
   en attente) et notepad-history.jsonl (les envois). Le texte et ses pièces
   deviennent une fiche « Bloc-notes » ; l'historique rejoint celui des
   missions. Rejoué à chaque démarrage : une vieille sauvegarde restaurée
   repasse donc par ici. */

export function migrateNotepad(): void {
  const notepadPath = join(ALLKIN_DIR, "notepad.json");
  const filesManifest = join(ALLKIN_DIR, "notepad-files.json");
  const filesDir = join(ALLKIN_DIR, "notepad-files");
  const historyPath = join(ALLKIN_DIR, "notepad-history.jsonl");
  try {
    let content = "";
    if (existsSync(notepadPath)) {
      try {
        const parsed = JSON.parse(readFileSync(notepadPath, "utf-8")) as { content?: unknown };
        if (typeof parsed.content === "string") content = parsed.content;
      } catch {
        // Illisible : rien à reprendre.
      }
    }
    let oldFiles: MissionFile[] = [];
    if (existsSync(filesManifest)) {
      try {
        const parsed = JSON.parse(readFileSync(filesManifest, "utf-8"));
        if (Array.isArray(parsed)) oldFiles = parsed.filter((f) => f && typeof f.id === "string" && typeof f.filename === "string");
      } catch {
        // idem
      }
    }
    const presentFiles = oldFiles.filter((f) => existsSync(join(filesDir, f.id, basename(f.filename))));

    if (content.trim() || presentFiles.length > 0) {
      const mission = createMission({ title: t("stores.missions.notepadTitle"), content });
      const moved: MissionFile[] = [];
      for (const f of presentFiles) {
        const fileId = isMissionId(f.id) ? f.id : randomUUID();
        const target = join(ensureMissionFileDir(mission.id, fileId), basename(f.filename));
        renameSync(join(filesDir, f.id, basename(f.filename)), target);
        moved.push({ ...f, id: fileId });
      }
      if (moved.length) writeMissionFile({ ...mission, files: moved });
    }

    if (existsSync(historyPath)) {
      const lines = readFileSync(historyPath, "utf-8")
        .split("\n")
        .filter((l) => l.trim());
      if (lines.length) {
        ensureAllkinDir();
        const converted = lines
          .map((line) => {
            try {
              const e = JSON.parse(line) as MissionHistoryEntry;
              return JSON.stringify({ ...e, title: typeof e.title === "string" ? e.title : "" });
            } catch {
              return null;
            }
          })
          .filter((l): l is string => Boolean(l));
        // Les anciennes notes passent AVANT les envois de missions déjà faits.
        const existing = existsSync(MISSIONS_HISTORY_PATH) ? readFileSync(MISSIONS_HISTORY_PATH, "utf-8") : "";
        writeFileSync(MISSIONS_HISTORY_PATH, converted.join("\n") + "\n" + existing, { mode: 0o600 });
      }
    }

    for (const path of [notepadPath, filesManifest, historyPath]) rmSync(path, { force: true });
    rmSync(filesDir, { recursive: true, force: true });
  } catch (error) {
    console.error("[missions] could not take over the former notepad:", error);
  }
}

/** An agent renamed (agent-rename.ts): the missions and the history of what
 *  was sent follow it. The history keeps the name the agent had then. */
export function renameAgentInMissions(oldId: string, newId: string): void {
  if (existsSync(MISSIONS_DIR)) {
    for (const name of readdirSync(MISSIONS_DIR)) {
      if (!isMissionId(name)) continue;
      const mission = readMission(name);
      if (mission?.agentIds.includes(oldId)) {
        const agentIds = mission.agentIds.map((id) => (id === oldId ? newId : id));
        const lastSessions = mission.lastSessions?.map((r) => (r.agentId === oldId ? { ...r, agentId: newId } : r));
        writeMissionFile({ ...mission, agentIds, agentId: agentIds[0] ?? "", ...(lastSessions ? { lastSessions } : {}) });
      }
    }
  }
  const history = listMissionHistory(Number.MAX_SAFE_INTEGER);
  const concerns = (entry: MissionHistoryEntry) => entry.agentId === oldId || Boolean(entry.recipients?.some((r) => r.agentId === oldId));
  if (history.some(concerns)) {
    rewriteHistory(
      history
        .map((entry) =>
          concerns(entry)
            ? {
                ...entry,
                agentId: entry.agentId === oldId ? newId : entry.agentId,
                ...(entry.recipients ? { recipients: entry.recipients.map((r) => (r.agentId === oldId ? { ...r, agentId: newId } : r)) } : {}),
              }
            : entry
        )
        .reverse()
    );
  }
}
