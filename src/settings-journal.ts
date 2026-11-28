/**
 * What changed in the settings, for the journal (journal.ts): called by
 * PUT /api/settings once config.json is written. Before and after, key by
 * key — only the keys listed here, none of which holds a secret (the password,
 * the code and the accounts have routes and lines of their own).
 *
 * Two changes get a line of their own: the commands refused to every agent
 * (a rule of refusal: "Approvals and refusals"), and where the web server
 * listens (who can reach the sign-in page).
 */
import { DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES, DEFAULT_WEB_HOST, DEFAULT_WEB_PORT, type AllkinConfig } from "./config.js";
import { logEvent } from "./journal.js";
import { DEFAULTS, type Preferences } from "./preferences.js";

/** The settings outside the preferences, with what an absent one means. */
const PLAIN: Partial<Record<keyof AllkinConfig, unknown>> = {
  language: null,
  userName: null,
  loginName: null,
  model: null,
  orchestratorAgentId: null,
  agentIdleTimeoutMinutes: DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES,
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function journalSettingsChange(before: AllkinConfig, after: AllkinConfig): void {
  const changes: { key: string; from: unknown; to: unknown }[] = [];
  for (const [key, fallback] of Object.entries(PLAIN) as [keyof AllkinConfig, unknown][]) {
    const from = before[key] ?? fallback;
    const to = after[key] ?? fallback;
    if (!same(from, to)) changes.push({ key, from, to });
  }
  const was: Preferences = { ...DEFAULTS, ...before.preferences };
  const now: Preferences = { ...DEFAULTS, ...after.preferences };
  for (const key of Object.keys(DEFAULTS) as (keyof Preferences)[]) {
    if (key === "commandDenyPatterns") continue;
    if (!same(was[key], now[key])) changes.push({ key: `preferences.${key}`, from: was[key], to: now[key] });
  }
  if (changes.length) logEvent("settings.changed", { data: { changes } });

  const denied = new Set(was.commandDenyPatterns);
  const denying = new Set(now.commandDenyPatterns);
  const added = [...denying].filter((pattern) => !denied.has(pattern));
  const removed = [...denied].filter((pattern) => !denying.has(pattern));
  if (added.length || removed.length) logEvent("rules.denyPatterns.changed", { data: { added, removed } });

  const hostFrom = before.webHost ?? DEFAULT_WEB_HOST;
  const hostTo = after.webHost ?? DEFAULT_WEB_HOST;
  const portFrom = before.webPort ?? DEFAULT_WEB_PORT;
  const portTo = after.webPort ?? DEFAULT_WEB_PORT;
  if (hostFrom !== hostTo || portFrom !== portTo) {
    logEvent("network.listen.changed", { data: { hostFrom, hostTo, portFrom, portTo } });
  }
}
