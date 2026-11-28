/**
 * What a restore may take from the config.json of an archive (2026-11-26):
 * the user chooses what to import, each choice with its consequences.
 *
 * config.json is the machine's file: a restore leaves it alone unless the user
 * ticks a group of it in the review, where each group says what it changes.
 * A group is taken whole — its keys as the archive has them, the ones the
 * archive lacks removed — so the machine never ends with half of two
 * configurations.
 *
 * What is in no group is never restored: the installation's id and date, the
 * first sign-in code, the setup under way, the emergency stop, the migration
 * markers, and the state of the machine's own network (Tailscale's server,
 * the firewall) — a rule written in a file is not a rule in force, and one
 * applied at a restart could close the way in.
 */
import type { AllkinConfig } from "./config.js";

export const CONFIG_GROUPS = {
  /** Who signs in: the name, the login, the password, the unlock code. */
  account: ["userName", "loginName", "webPasswordHash", "webPinHash", "termsAccepted"],
  /** The AI accounts and the engine every agent runs on. */
  ai: ["authMode", "apiKey", "oauthToken", "gatewayToken", "model", "engine", "providers", "accounts", "activeAccountId", "withoutProvider"],
  /** The language and the plain choices of the installation. */
  preferences: ["language", "preferences", "agentIdleTimeoutMinutes", "orchestratorAgentId", "models"],
  /** The repositories of the user's own. */
  repos: ["repos", "repoUrls"],
  /** Where Allkin listens. */
  network: ["webPort", "webHost"],
  /** The link to an Allkin account of the site. */
  allkinAccount: ["allkinAccount"],
} as const satisfies Record<string, ReadonlyArray<keyof AllkinConfig>>;

export type ConfigGroupId = keyof typeof CONFIG_GROUPS;

export const CONFIG_GROUP_IDS = Object.keys(CONFIG_GROUPS) as ConfigGroupId[];

export function isConfigGroup(value: unknown): value is ConfigGroupId {
  return typeof value === "string" && Object.hasOwn(CONFIG_GROUPS, value);
}

/** A group the review offers, with the one fact that tells it apart. */
export interface ConfigGroupOffer {
  id: ConfigGroupId;
  /** account: the name of the archive's user. */
  name?: string;
  /** ai: how many AI accounts; repos: how many repositories. */
  count?: number;
  /** network: the port of the archive. */
  port?: number;
}

/** The groups an archive's config.json holds something of. */
export function offeredConfigGroups(archived: Record<string, unknown>): ConfigGroupOffer[] {
  const offers: ConfigGroupOffer[] = [];
  for (const id of CONFIG_GROUP_IDS) {
    if (!CONFIG_GROUPS[id].some((key) => archived[key] !== undefined)) continue;
    const offer: ConfigGroupOffer = { id };
    if (id === "account" && typeof archived.userName === "string") offer.name = archived.userName;
    if (id === "ai" && Array.isArray(archived.accounts)) offer.count = archived.accounts.length;
    if (id === "repos" && Array.isArray(archived.repos)) offer.count = archived.repos.length;
    if (id === "network" && typeof archived.webPort === "number") offer.port = archived.webPort;
    offers.push(offer);
  }
  return offers;
}

/**
 * The machine's configuration with the chosen groups taken from the
 * archive's. Returns a new object; `archived` must already be free of the
 * removal marker (restore.ts gives the machine's own secrets back first).
 */
export function withConfigGroups(
  current: Record<string, unknown>,
  archived: Record<string, unknown>,
  groups: readonly ConfigGroupId[],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  for (const id of groups) {
    for (const key of CONFIG_GROUPS[id]) {
      if (archived[key] !== undefined) next[key] = structuredClone(archived[key]);
      // A configuration cannot go without its `authMode`: an archive that
      // lacks it leaves the machine's.
      else if (key !== "authMode") delete next[key];
    }
  }
  return next;
}
