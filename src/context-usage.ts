/**
 * How full the model's context is, as the engine says it (2026-12-18).
 *
 * The engine of the SDK answers `getContextUsage` without a model call:
 *  - "summary" reads the usage of the last response and local estimates —
 *    what the server asks at the end of every turn, for the gauge of the
 *    conversation's band (ContextFill, kept on the turn's usage record);
 *  - "full" counts each category with the provider's token-count API — what
 *    the gauge's window asks on a click. A provider that has no such API
 *    makes it fail: the summary is then what the window shows.
 *
 * Nothing here is computed by Allkin: the figures are the engine's, and a
 * reading that fails is no reading, never a guess.
 */

/** Tokens in the window, and the window they are measured against. */
export interface ContextFill {
  tokens: number;
  max: number;
}

export interface ContextCategory {
  /** The engine's own name of the row, in its English. */
  name: string;
  /** used: in the window; free: what is left; buffer: the reserve kept for a
   *  compaction; deferred: tool schemas out of the window, not counted. */
  kind: "used" | "free" | "buffer" | "deferred";
  tokens: number;
}

export interface ContextReport extends ContextFill {
  /** How the figures were obtained: counted by the provider, or estimated. */
  detail: "full" | "summary";
  model: string;
  categories: ContextCategory[];
  /** The engine summarises by itself when the window fills. */
  autoCompact: boolean;
}

/** Why a report could not be read — a code, never a sentence. */
export type ContextRefusal = "paused" | "disabled" | "unavailable";

const KINDS: readonly ContextCategory["kind"][] = ["used", "free", "buffer", "deferred"];

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

/** The two figures of an answer of the engine, or undefined when it holds none. */
export function readContextFill(answer: unknown): ContextFill | undefined {
  if (!answer || typeof answer !== "object") return undefined;
  const raw = answer as Record<string, unknown>;
  const max = count(raw.rawMaxTokens) || count(raw.maxTokens);
  if (max === 0) return undefined;
  return { tokens: count(raw.totalTokens), max };
}

/** An answer of the engine, reduced to what the page draws. */
export function readContextReport(answer: unknown, detail: ContextReport["detail"]): ContextReport | undefined {
  const fill = readContextFill(answer);
  if (!fill) return undefined;
  const raw = answer as Record<string, unknown>;
  const categories: ContextCategory[] = [];
  for (const row of Array.isArray(raw.categories) ? raw.categories : []) {
    if (!row || typeof row !== "object") continue;
    const { name, kind, tokens, isDeferred } = row as Record<string, unknown>;
    if (typeof name !== "string" || !name) continue;
    const known = KINDS.find((k) => k === kind) ?? (isDeferred === true ? "deferred" : "used");
    if (count(tokens) === 0) continue;
    categories.push({ name: name.slice(0, 80), kind: known, tokens: count(tokens) });
  }
  return {
    ...fill,
    detail,
    model: typeof raw.model === "string" ? raw.model : "",
    categories,
    autoCompact: raw.isAutoCompactEnabled === true,
  };
}

/** `promise`, or a rejection after `ms`: the engine never holds a turn's end. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}
