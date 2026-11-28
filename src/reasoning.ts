/**
 * The reasoning depth of an agent: `effort` and `thinking`, two settings of
 * the SDK taken as they are rather than renamed — the SDK's words are the
 * ones that count, and a vocabulary of our own would age badly.
 *
 * Reasoning is the first item of tokens in an agent's conversation: measured
 * on the real sessions of this installation, 264,000 tokens out of 608,000,
 * 43 % of everything written and read back. It is billed twice — at the
 * output price when produced, then in the context at every following turn.
 *
 * Both travel as strings (the agent's file, the protocol) and only become
 * options of the SDK in the worker (reasoningOptions). The store keeps only
 * what the worker takes (cleanEffort, cleanThinking): an agent's file never
 * holds a value the worker would drop.
 */
import type { EffortLevel, ThinkingConfig } from "@anthropic-ai/claude-agent-sdk";

const EFFORTS: ReadonlySet<string> = new Set<EffortLevel>(["low", "medium", "high", "xhigh", "max"]);

/** A fixed budget of thinking tokens, for the models that know no adaptive thinking. */
const THINKING_BUDGET = /^\d+$/;

/**
 * An effort to store: a level of the SDK, or "" for the SDK's default.
 * Anything else gives undefined — the caller leaves the setting as it was.
 */
export function cleanEffort(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value === "" || EFFORTS.has(value) ? value : undefined;
}

/**
 * A thinking to store: "adaptive", "disabled", a budget of tokens, or "" for
 * the SDK's default. Anything else gives undefined, like cleanEffort.
 */
export function cleanThinking(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value === "" || value === "adaptive" || value === "disabled" || THINKING_BUDGET.test(value) ? value : undefined;
}

/**
 * What is stored, as options of the SDK, everything else refused. An unknown
 * value gives undefined, which hands over to the SDK's default: the safe
 * behaviour when an agent's file was written by an earlier version, or by hand.
 */
export function reasoningOptions(
  effort: string | undefined,
  thinking: string | undefined
): { effort?: EffortLevel; thinking?: ThinkingConfig } {
  const e = cleanEffort(effort) ? (effort as EffortLevel) : undefined;
  const kept = cleanThinking(thinking);
  let t: ThinkingConfig | undefined;
  if (kept === "adaptive") t = { type: "adaptive" };
  else if (kept === "disabled") t = { type: "disabled" };
  else if (kept) t = { type: "enabled", budgetTokens: Number(kept) };
  return { ...(e ? { effort: e } : {}), ...(t ? { thinking: t } : {}) };
}
