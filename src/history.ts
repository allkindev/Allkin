import { appendFileSync, readFileSync } from "node:fs";
import type { FormSpec, FormValues } from "./form-tool.js";

export type RiskLevel = "faible" | "moyen" | "élevé";

/** Un aller-retour complet avec un autre agent, tel qu'il sera affiché dans le
 *  fil de la conversation qui l'a déclenché (bloc « conversation entre agents »). */
/** Un appel sortant vers un service externe, tel qu'il sera relu dans le fil.
 *  Volontairement sans le corps de la requête ni la réponse : l'un peut porter
 *  des données personnelles, l'autre pèse des kilo-octets. Ce qu'on veut savoir
 *  après coup, c'est qui a appelé quoi, comment, et si ça a réussi. */
export interface ServiceCallRecord {
  serviceId: string;
  serviceLabel: string;
  method: string;
  path: string;
  /** Statut HTTP, ou null quand l'appel n'est jamais parti (réseau, jeton). */
  status: number | null;
  ok: boolean;
  /** Message d'échec, court, quand il y en a un. */
  error?: string;
}

/** Une image générée par generate_image (image-gen-tool.ts). Le fichier est
 *  dans data/ de l'agent ; l'événement ne garde que de quoi l'afficher et le
 *  relire — jamais les octets. */
export interface ImageRecord {
  /** Relatif à data/ : « images/2026-09-26-143012-un-chat.png ». */
  path: string;
  /** A screenshot of one of the user's computers (computers-tool.ts): the
   *  file is in data/screens/, kept a few days (retention.ts); `prompt`,
   *  `model` and `serviceLabel` are empty, the page draws the caption from
   *  this. `scale`: screen pixels per image pixel. */
  screenshot?: { computer?: { id: string; name: string }; browser?: { url: string; title: string; computer?: { id: string; name: string } }; action: string; display: number; width: number; height: number; scale: number };
  prompt: string;
  model: string;
  serviceLabel: string;
  shape: string;
  bytes: number;
  durationMs: number;
}

/** A video or an audio made by a tool of media-tools.ts (generate_video,
 *  speak): the file is in data/ of the agent, the event keeps what shows it. */
export interface MediaRecord {
  kind: "video" | "audio";
  /** Relative to data/: "videos/2026-10-14-143012-a-fox.mp4". */
  path: string;
  /** The description, or the text spoken. */
  prompt: string;
  model: string;
  serviceLabel: string;
  bytes: number;
  durationMs: number;
}

/** A change of a memory, by an agent's memory tools (memory-tool.ts): what
 *  it kept, rewrote or forgot, shown as a line in the thread (2026-10-18). */
export interface MemoryRecord {
  op: "add" | "update" | "forget";
  /** "agent": its own memory; "user": what every agent knows about the user. */
  scope: "agent" | "user";
  id: string;
  text: string;
}

export interface AgentExchangeRecord {
  originAgentId: string;
  originAgentName: string;
  targetAgentId: string;
  targetAgentName: string;
  request: string;
  response: string;
  ok: boolean;
}

/** A file sent with a message of the user: its copy in the agent's data/. */
export interface MessageFile {
  /** The name it was sent under. */
  name: string;
  /** Its path in the agent's data/ folder (`Upload/<name>`). */
  path: string;
  mimeType: string;
  size: number;
}

/** A compaction by the engine: what started it — the engine itself, its
 *  context full ("auto"), or the user's Compact button ("manual") —, the size
 *  of its context, in tokens, before and after (the engine does not always
 *  give the second), and the summary the agent goes on from. */
export interface ContextCompactRecord {
  trigger: "auto" | "manual";
  before: number;
  after?: number;
  /** The summary as the model wrote it. In the session's file and on the
   *  thread, never in the journal. */
  summary?: string;
}

/** A step of the goal of the conversation (server/goals.ts): its line in the
 *  thread. Codes and what the check said, never a sentence of Allkin's. */
export interface GoalRecord {
  event: "set" | "relaunch" | "retry" | "restart" | "waiting" | "paused" | "resumed" | "changed" | "met" | "cleared";
  /** Who set it. */
  by?: "user" | "agent";
  goal?: string;
  /** Which relaunch this is. */
  n?: number;
  /** Why it is paused (GoalPause, goals-store.ts). */
  reason?: string;
  /** What the check said: what is left, or what shows it is met. */
  remark?: string;
  /** When the work goes on, the provider's limit lifted. */
  until?: string;
}

export interface HistoryEvent {
  type:
    | "session_start"
    | "user_message"
    | "assistant_message"
    | "command"
    | "service_call"
    | "agent_exchange"
    | "image"
    | "media"
    // Files a tool saved in the agent's folder for the user to open — the
    // attachments of a mail (gmail-tool.ts): `files`.
    | "files"
    | "form"
    | "compact_summary"
    | "memory"
    | "work_folder"
    // The work file of the conversation (server/work-file.ts): `workFile`.
    | "work_file"
    // The engine summarised the beginning of the conversation, in place, to
    // free its context (agent-session.ts, contextCompacted): `compact`.
    | "context_compacted"
    // A step of the goal of the conversation (server/goals.ts): `goal`.
    | "goal"
    // The name the user gave the session (2026-11-09): `text`, the latest one
    // winning; empty, the session is named after its first message again.
    | "session_title";
  timestamp: string;
  goal?: GoalRecord;
  /** "compact_summary" only: the session this one continues, summarised. */
  from?: string;
  context?: string;
  text?: string;
  command?: string;
  explanation?: string;
  risk_level?: RiskLevel;
  status?: "validated" | "refused" | "submitted" | "cancelled";
  output?: string;
  exitCode?: number | null;
  /** A "command" run on one of the user's computers (computers-tool.ts),
   *  not on the machine: the thread names it. */
  computer?: { id: string; name: string };
  /** A "command" played in the browser of the agent (browser-tool.ts,
   *  2026-11-04): the page it was on. */
  browser?: { url: string; title: string; computer?: { id: string; name: string } };
  /** Renseigné pour les seuls événements "service_call" : ce qu'un agent est
   *  allé chercher, ou changer, sur un service externe. Une commande shell
   *  laissait une trace, un appel à Gmail ou à un agenda n'en laissait aucune —
   *  alors que le second touche des données qui ne sont pas sur la machine. */
  service?: ServiceCallRecord;
  /** "user_message" events: the files sent with the message, as their
   *  copies in the agent's Upload/ (attachments.ts) — the thread shows them.
   *  "files" events: the files a tool saved in the agent's folder. */
  files?: MessageFile[];
  /** Renseigné pour les seuls événements "image". */
  image?: ImageRecord;
  /** "media" events only. */
  media?: MediaRecord;
  /** "memory" events only. */
  memory?: MemoryRecord;
  /** "work_folder" events only: the folder the user chose for the
   *  conversation (work-folder.ts), null when removed. */
  workFolder?: { path: string; mode: "read" | "write"; computer?: string } | null;
  /** "work_file" events only: the file the user chose for the conversation
   *  (server/work-file.ts), null when removed. */
  workFile?: { scope: string; path: string; name: string } | null;
  /** "context_compacted" events only. */
  compact?: ContextCompactRecord;
  /** Renseigné pour les seuls événements "agent_exchange". */
  exchange?: AgentExchangeRecord;
  /** Renseignés pour les seuls événements "form" : le formulaire affiché et,
   *  s'il a été validé, ce que l'utilisateur a saisi. Écrits une fois la
   *  réponse donnée, pour que le fil puisse les redessiner au rechargement. */
  form?: FormSpec;
  values?: FormValues;
}

export function appendHistoryEvent(sessionPath: string, event: HistoryEvent): void {
  appendFileSync(sessionPath, JSON.stringify(event) + "\n");
}

export function readHistory(sessionPath: string, limit?: number): HistoryEvent[] {
  let raw: string;
  try {
    raw = readFileSync(sessionPath, "utf-8");
  } catch {
    return [];
  }

  const events: HistoryEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as HistoryEvent);
    } catch {
      // ligne corrompue, ignorée
    }
  }
  return limit ? events.slice(-limit) : events;
}
