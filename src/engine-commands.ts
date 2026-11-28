/**
 * The commands of the engine that Allkin sends it — a closed list.
 *
 * The engine of the SDK is Claude Code: a user message beginning with "/" is
 * run by it as one of its own commands. Since 2026-11-16 nothing typed
 * reaches it that way (AgentSession.sendMessage delivers every such text as
 * written). The commands here are the ones the owner chose to keep, as they
 * are in Claude Code (2026-11-18): the server recognises them in what a human
 * typed in the send box of a conversation — and only there —, then writes the
 * engine's command itself (AgentSession.engineCommand). A delegation, an
 * action, a mission, an integration or a bridge never sends one: their text
 * stays text, whatever it holds.
 *
 *   /compact [instruction]  the conversation is summarised in place; the
 *                           instruction steers the summary. Also the Compact
 *                           button of the Sessions menu.
 *   /context                what fills the model's context, by category —
 *                           no model call.
 *
 * What the engine answers is shown as it comes, in its English (the owner's
 * choice for now).
 */
export type EngineCommand = "compact" | "context";

const ENGINE_COMMANDS: readonly EngineCommand[] = ["compact", "context"];

/** An instruction longer than this is cut: it steers a summary, it is not a text to keep. */
const ARGS_MAX_CHARS = 2000;

export interface TypedCommand {
  command: EngineCommand;
  /** What follows the name, trimmed; "" when nothing does. */
  args: string;
}

/**
 * What was typed, read as a command: `/name`, then the end of the message or
 * a space and its arguments, the name one of the list. Anything else is not a
 * command and stays a message — an unknown name, a path ("/etc/hosts holds
 * what?"), a "/" further in the text.
 */
export function parseTypedCommand(text: string): TypedCommand | null {
  const match = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const command = ENGINE_COMMANDS.find((name) => name === match[1].toLowerCase());
  if (!command) return null;
  return { command, args: (match[2] ?? "").trim().slice(0, ARGS_MAX_CHARS) };
}

/** The text the engine receives. `/context` takes no argument. */
export function engineCommandText(command: EngineCommand, args = ""): string {
  return command === "compact" && args ? `/compact ${args}` : `/${command}`;
}
