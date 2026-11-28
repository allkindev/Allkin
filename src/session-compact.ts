/**
 * The plain transcript of a session, from Allkin's own log — what the review
 * of an agent's memory reads (memory-review.ts).
 *
 * Until 2026-11-18 this file also held Allkin's own compaction: the model
 * summarised this transcript, the session was archived and a new one started
 * with the summary. The Compact button now compacts in place, through the
 * engine (AgentSession.engineCommand). What that compaction left stays read: a
 * session it opened begins with a "compact_summary" event, which the thread
 * shows as a card and buildSystemPrompt puts in that session's system prompt
 * (see @history.compact in prompts/agent-rules.md).
 */
import type { HistoryEvent } from "./history.js";

/** The transcript handed to the model is bounded: beyond that, the oldest
 *  exchanges are dropped — they are the least useful to what comes next. */
const TRANSCRIPT_MAX_CHARS = 120_000;

/** The exchanges of a session as a plain transcript. */
export function sessionTranscript(events: HistoryEvent[]): string {
  const lines: string[] = [];
  for (const event of events) {
    if (event.type === "user_message" && event.text) lines.push(`USER: ${event.text.trim()}`);
    else if (event.type === "assistant_message" && event.text) lines.push(`ASSISTANT: ${event.text.trim()}`);
    else if (event.type === "command" && event.command) {
      lines.push(`COMMAND (${event.status ?? ""}): ${event.command}` + (event.output ? `\n${event.output.slice(0, 2000)}` : ""));
    } else if (event.type === "compact_summary" && event.text) lines.push(`SUMMARY OF EARLIER CONVERSATION:\n${event.text.trim()}`);
  }
  let transcript = lines.join("\n\n");
  if (transcript.length > TRANSCRIPT_MAX_CHARS) transcript = "[…]\n" + transcript.slice(-TRANSCRIPT_MAX_CHARS);
  return transcript;
}
