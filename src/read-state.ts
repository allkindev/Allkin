/**
 * Suivi de lecture par agent, pour la pastille « non lu » de la sidebar.
 *
 * One read-state.json per agent, `{ lastReadAt, sessions }`: a mark for the
 * whole agent and one per session (agents-store.ts holds flags.json the same way). Le compteur ne porte que sur ce que
 * l'utilisateur n'a pas encore vu : réponses d'agent et échanges entre agents,
 * jamais ses propres messages.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentDir, resolveSessionFilePath, type SessionMeta } from "./agents-store.js";
import { readHistory } from "./history.js";

interface ReadState {
  /** The agent read up to there, whatever the session: the agent's own dot. */
  lastReadAt?: string;
  /** Per session (2026-11-09): several sessions of one agent run side by side,
   *  and the row of each says whether a reply waits in it. */
  sessions?: Record<string, string>;
  /** What a session never visited since is measured from: the agent's mark as
   *  it was when the sessions got their own. Set once, never moved. */
  baseline?: string;
}

function readStatePath(agentId: string): string {
  return join(agentDir(agentId), "read-state.json");
}

function readState(agentId: string): ReadState {
  try {
    const parsed = JSON.parse(readFileSync(readStatePath(agentId), "utf-8")) as ReadState;
    const sessions: Record<string, string> = {};
    if (parsed.sessions && typeof parsed.sessions === "object") {
      for (const [id, at] of Object.entries(parsed.sessions)) if (typeof at === "string") sessions[id] = at;
    }
    return {
      ...(typeof parsed.lastReadAt === "string" ? { lastReadAt: parsed.lastReadAt } : {}),
      ...(typeof parsed.baseline === "string" ? { baseline: parsed.baseline } : {}),
      sessions,
    };
  } catch {
    return {};
  }
}

/**
 * Marks the agent as read up to `timestamp`, and with it the session the
 * page names: the agent's other sessions keep their own mark.
 */
export function markRead(agentId: string, timestamp: string, sessionId?: string): void {
  const state = readState(agentId);
  const next: ReadState = {
    lastReadAt: timestamp,
    // Decided at the first write and kept: "" for an agent never read before,
    // whose unvisited sessions count whole.
    baseline: state.baseline ?? state.lastReadAt ?? "",
    sessions: sessionId ? { ...state.sessions, [sessionId]: timestamp } : (state.sessions ?? {}),
  };
  mkdirSync(agentDir(agentId), { recursive: true, mode: 0o700 });
  writeFileSync(readStatePath(agentId), JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
}

const NOTABLE_TYPES = new Set(["assistant_message", "agent_exchange"]);

/** The notable events (an agent's replies, exchanges between agents) of a
 *  session after `since`; all of them when it was never read — or an agent
 *  older than this feature would always show 0. */
function unreadSince(agentId: string, session: SessionMeta, since: string | undefined): number {
  // A file that has not moved since holds nothing new: it is not opened.
  if (since && session.updatedAt <= since) return 0;
  const events = readHistory(resolveSessionFilePath(agentId, session.id));
  return events.filter((e) => NOTABLE_TYPES.has(e.type) && (!since || e.timestamp > since)).length;
}

/** What the user has not seen of an agent, over the sessions given, since
 *  their last visit to any of its conversations. */
export function unreadCount(agentId: string, sessions: SessionMeta[]): number {
  const { lastReadAt } = readState(agentId);
  return sessions.reduce((total, session) => total + unreadSince(agentId, session, lastReadAt), 0);
}

/** The same count session by session, each from its own mark: `id -> unread`,
 *  the read ones left out. A reply in a session is unread until THAT session
 *  is shown, whatever else of the agent was read meanwhile. */
export function unreadBySession(agentId: string, sessions: SessionMeta[]): Map<string, number> {
  const state = readState(agentId);
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const unread = unreadSince(agentId, session, state.sessions?.[session.id] ?? (state.baseline || undefined));
    if (unread > 0) counts.set(session.id, unread);
  }
  return counts;
}
