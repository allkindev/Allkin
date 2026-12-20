/**
 * Sending a mission (2026-11-05): the one way a mission leaves, whoever sends
 * it — the user from its sheet (POST /api/missions/:id/send) or an action, at
 * its time or on an event (server/actions.ts).
 *
 * What leaves is the mission as it is then: its agents, its title and text,
 * its files. A mission addressed to several agents goes to all of them at
 * once, each in a conversation of its own, its files with each one. A mission that is not permanent leaves once: it goes to the
 * history, and the actions that would send it again are deleted with it. A
 * permanent one stays — its files copied, not moved — and only notes when it
 * left; it never goes to the history.
 *
 * The actions that send a mission are found here too, for its card (the
 * clock of a mission that is scheduled) and for its deletion.
 */
import { copyFileSync, mkdirSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import { getAgent, type AgentMeta } from "../agents-store.js";
import { messageFiles, stageAttachments, type Attachment } from "../attachments.js";
import { UPLOADS_DIR } from "../config.js";
import { describeSchedule, nextRuns } from "../cron-schedule.js";
import { deleteCronJobs, listCronJobs, parseMissionCommand } from "../crontab-store.js";
import { deleteEventTriggers, listEventTriggers } from "../event-triggers-store.js";
import { t } from "../i18n.js";
import { logEvent, type JournalActor } from "../journal.js";
import { checkMissionForm, formText, MissionFormSendError } from "../mission-forms.js";
import {
  appendMissionHistory,
  deleteMission,
  missionFilePath,
  noteMissionSent,
  summarize,
  type Mission,
  type MissionHistoryEntry,
} from "../missions-store.js";
import { AgentDisabledError } from "./supervisor.js";

/** How the server tells the open pages: set by http.ts, which owns the sockets. */
interface MissionBroadcast {
  activity(payload: Record<string, unknown>): void;
  agent(agentId: string, payload: Record<string, unknown>): void;
}

let broadcast: MissionBroadcast | null = null;

export function setMissionBroadcast(value: MissionBroadcast): void {
  broadcast = value;
}

/** A mission that cannot leave: `code` for the page, never its text. */
export class MissionSendError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code?: string,
    /** The control of a form it goes under, for a mission written by one. */
    readonly field?: string
  ) {
    super(message);
  }
}

/** What a mission sends: its agents, and the message each reads (the title opens it). */
export interface PreparedMission {
  agents: AgentMeta[];
  text: string;
  title: string;
  body: string;
}

/** One agent the mission leaves for: its conversation, its copy of the files. */
export interface MissionLeg {
  agent: AgentMeta;
  sessionId: string;
  attachments: Attachment[];
}

/** Every agent must be there and switched on: a mission leaves for all of
 *  them or for none. */
export function prepareMission(mission: Mission): PreparedMission {
  if (mission.agentIds.length === 0) throw new MissionSendError(t("http.missions.chooseAgent"), 400, "agent");
  const agents: AgentMeta[] = [];
  for (const id of mission.agentIds) {
    const agent = getAgent(id);
    if (!agent) throw new MissionSendError(t("http.missions.agentGone"), 400, "agent");
    if (agent.disabled) throw new MissionSendError(new AgentDisabledError(agent.id).message, 409, "agent-disabled");
    agents.push(agent);
  }
  // Written by a form: the machine is in every agent's reach, and the text is
  // made again now — a service renamed, the language changed since.
  if (mission.form) {
    try {
      checkMissionForm(mission.form, agents);
    } catch (error) {
      if (error instanceof MissionFormSendError) throw new MissionSendError(error.message, 400, error.code, error.field);
      throw error;
    }
  }
  const title = mission.title.trim();
  const body = (mission.form ? formText(mission.form) : mission.content).trim();
  if (!body && mission.files.length === 0) throw new MissionSendError(t("http.missions.empty"), 400, "empty");
  const text = title ? (body ? `# ${title}\n\n${body}` : `# ${title}`) : body;
  return { agents, text, title, body };
}

/** The files of the mission, put with one conversation: copied when `keep`
 *  (a permanent mission keeps them, and every agent but the last of a group
 *  gets a copy), moved otherwise. */
export function stageMissionFiles(mission: Mission, agentId: string, sessionId: string, keep = mission.permanent): Attachment[] {
  return stageAttachments(
    agentId,
    mission.files.map((file) => {
      const destination = join(UPLOADS_DIR, agentId, sessionId, file.id);
      mkdirSync(destination, { recursive: true, mode: 0o700 });
      const target = join(destination, basename(file.filename));
      if (keep) copyFileSync(missionFilePath(mission.id, file), target);
      else renameSync(missionFilePath(mission.id, file), target);
      return { path: target, filename: file.filename, mimeType: file.mimeType };
    })
  );
}

/** A conversation for each agent (`sessionFor`), and the files put with it. */
export function stageMissionLegs(mission: Mission, prepared: PreparedMission, sessionFor: (agentId: string) => string): MissionLeg[] {
  return prepared.agents.map((agent, index) => {
    const sessionId = sessionFor(agent.id);
    const last = index === prepared.agents.length - 1;
    return { agent, sessionId, attachments: stageMissionFiles(mission, agent.id, sessionId, mission.permanent || !last) };
  });
}

/**
 * The message is in the conversation: what the mission becomes. A permanent
 * one notes it left; another goes to the history and its actions go. The
 * pages are told, and the journal keeps the line.
 */
export function afterMissionSent(
  mission: Mission,
  prepared: PreparedMission,
  legs: MissionLeg[],
  via: { actionId?: string; actor?: JournalActor } = {}
): { entry?: MissionHistoryEntry; mission?: Mission } {
  const group = legs.length > 1;
  for (const { agent, sessionId, attachments } of legs) {
    // Sent by HTTP or by an action, not by the conversation's socket: without
    // this a tab open on the agent would see the answer come without the question.
    const files = messageFiles(attachments);
    broadcast?.agent(agent.id, { type: "user_message", sessionId, text: prepared.text, ...(files.length ? { files } : {}) });
    // A line per agent: each one's journal says what it was given.
    logEvent("mission.sent", {
      ...(via.actor ? { actor: via.actor } : {}),
      target: { kind: "mission", id: mission.id, name: prepared.title || mission.id, agentId: agent.id },
      data: {
        session: sessionId,
        permanent: mission.permanent,
        files: mission.files.length,
        ...(mission.form ? { form: mission.form.kind } : {}),
        ...(group ? { agents: legs.length } : {}),
        ...(via.actionId ? { action: via.actionId } : {}),
      },
    });
  }
  const recipients = legs.map(({ agent, sessionId }) => ({ agentId: agent.id, agentName: agent.name, sessionId }));

  if (mission.permanent) {
    const noted = noteMissionSent(
      mission.id,
      recipients.map(({ agentId, sessionId }) => ({ agentId, sessionId }))
    );
    broadcast?.activity({ type: "mission_updated", mission: noted, summary: summarize(noted) });
    return { mission: noted };
  }
  const first = legs[0]!;
  const entry = appendMissionHistory({
    agentId: first.agent.id,
    agentName: first.agent.name,
    title: prepared.title,
    content: prepared.body,
    sessionId: first.sessionId,
    ...(mission.files.length > 0 ? { files: mission.files.map((file) => file.filename) } : {}),
    ...(via.actionId ? { actionId: via.actionId } : {}),
    ...(group ? { recipients } : {}),
  });
  deleteMission(mission.id);
  removeMissionActions(mission.id, "sent", via.actor);
  broadcast?.activity({ type: "mission_deleted", id: mission.id, sent: true });
  broadcast?.activity({ type: "mission_sent", entry });
  return { entry };
}

/* ---- The actions of a mission ---------------------------------------------- */

/** What a mission's card shows of an action that sends it. */
export interface MissionActionView {
  id: string;
  label: string;
  trigger: "schedule" | "event";
  /** The schedule in words, or the type of the journal it waits for. */
  description: string;
  nextRun?: string;
}

/** The actions that send a mission, by mission. A crontab that cannot be
 *  read leaves the events alone. */
export function missionActions(now = new Date()): Map<string, MissionActionView[]> {
  const byMission = new Map<string, MissionActionView[]>();
  const add = (missionId: string, view: MissionActionView) => {
    const list = byMission.get(missionId) ?? [];
    list.push(view);
    byMission.set(missionId, list);
  };
  try {
    for (const job of listCronJobs()) {
      const target = parseMissionCommand(job.command);
      if (!target) continue;
      let nextRun: string | undefined;
      try {
        nextRun = nextRuns(job.schedule, 1, now)[0]?.toISOString();
      } catch {
        // An expression cron takes that we cannot read: no date.
      }
      add(target.missionId, { id: job.id, label: job.label, trigger: "schedule", description: describeSchedule(job.schedule), ...(nextRun ? { nextRun } : {}) });
    }
  } catch {
    // No crontab here.
  }
  for (const trigger of listEventTriggers()) {
    if (trigger.missionId) add(trigger.missionId, { id: trigger.id, label: trigger.label, trigger: "event", description: trigger.event.type });
  }
  return byMission;
}

/** The actions of a mission that leaves for good (`sent`) or is deleted:
 *  they would send nothing any more. Each one leaves its line. */
export function removeMissionActions(missionId: string, reason: "sent" | "deleted", actor?: JournalActor): number {
  let removed = 0;
  const line = (target: { id: string; label: string; agentId?: string }, trigger: "schedule" | "event") => {
    removed += 1;
    logEvent("action.deleted", {
      ...(actor ? { actor } : {}),
      target: { kind: "task", id: target.id, name: target.label, ...(target.agentId ? { agentId: target.agentId } : {}) },
      data: { trigger, reason: reason === "sent" ? "mission-sent" : "mission-deleted", mission: missionId },
    });
  };
  try {
    const ids = listCronJobs()
      .filter((job) => parseMissionCommand(job.command)?.missionId === missionId)
      .map((job) => job.id);
    if (ids.length) for (const job of deleteCronJobs(ids)) line(job, "schedule");
  } catch (error) {
    console.error(`[missions] actions of ${missionId} not removed from the crontab: ${error instanceof Error ? error.message : error}`);
  }
  const triggers = listEventTriggers().filter((trigger) => trigger.missionId === missionId);
  if (triggers.length) for (const trigger of deleteEventTriggers(triggers.map((one) => one.id))) line(trigger, "event");
  if (removed) broadcast?.activity({ type: "actions_changed" });
  return removed;
}
