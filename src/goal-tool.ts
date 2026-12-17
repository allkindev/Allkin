/**
 * The goal an agent sets because its user asked for it in plain words
 * (2026-12-16) — the same goal as /goal in the send box, held by the server
 * (server/goals.ts). Mounted in the conversations of a human only: never for
 * an integration's agent, a delegation or a task run by program.
 *
 * The agent starts one and nothing else: it neither pauses, replaces, ends
 * nor declares met a goal — whether it is met is the server's to check.
 */
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { GOAL_MAX_CHARS, PROOF_MAX_CHARS } from "./goals-store.js";

export const GOAL_SERVER_NAME = "allkin-goal";
export const START_GOAL_TOOL_NAME = `mcp__${GOAL_SERVER_NAME}__start_goal`;

/** Why the server refused a goal: a code, worded here for the model. */
export type GoalRefusal = "running" | "unavailable" | "empty";
export type StartGoal = (goal: string, proof?: string) => Promise<{ ok: true } | { ok: false; code: GoalRefusal }>;

const REFUSALS: Record<GoalRefusal, string> = {
  running: "A goal is already set in this conversation: only the user replaces or ends it (/goal in the send box). Go on with the work it asks for.",
  unavailable: "A goal cannot be set in this conversation. Carry the work as far as you can in this answer, and say plainly what is left.",
  empty: "Say what is to be reached.",
};

export function createGoalMcpServer(start: StartGoal) {
  return createSdkMcpServer({
    name: GOAL_SERVER_NAME,
    version: "1.0.0",
    tools: [
      tool(
        "start_goal",
        "Sets the goal of this conversation, so that the work goes on by itself until it is reached: after each of your answers Allkin checks what was really done and wakes you again while something is left. " +
          "Use it when the user asks for a work to be carried to its end without them — \"do it all by yourself\", \"don't stop until…\", \"work autonomously\" — and it will not fit in one answer. " +
          "Never on your own initiative, never for a question or a short task. Set it, then start working in this same answer.",
        {
          goal: z.string().max(GOAL_MAX_CHARS).describe("What is to be reached, in the user's terms and language, with its scope and its limits: precise enough to tell whether it is done."),
          proof: z.string().max(PROOF_MAX_CHARS).optional().describe("What will show that it is done: a count at zero, a file, a test that passes."),
        },
        async (args) => {
          const reply = args.goal.trim() ? await start(args.goal.trim(), args.proof?.trim() || undefined) : { ok: false as const, code: "empty" as const };
          return reply.ok
            ? { content: [{ type: "text" as const, text: "Goal set. Start working towards it now, in this answer." }] }
            : { content: [{ type: "text" as const, text: REFUSALS[reply.code] }], isError: true };
        },
      ),
    ],
  });
}
