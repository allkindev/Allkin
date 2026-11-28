/**
 * Terms of use: what the owner of a machine accepts before using Allkin
 * (2026-11-20, the owner's request).
 *
 * One acceptance, at the first setup: a box on the one setup page, ticked
 * before POST /api/setup/account records anything. The text itself is user
 * text, so it lives in the interface's dictionaries (`terms.html`, four
 * languages, the English one prevailing); this file only holds its version.
 *
 * A machine set up before the version in force — before the terms existed,
 * or under an older text — is asked again after sign-in (`pendingTerms`,
 * GET /api/me; POST /api/terms/accept records it): the interface opens the
 * text in a window that only Accept or Sign out leaves, before the app is
 * mounted. Agents already at work go on meanwhile: a refusal stops nobody's
 * unattended work, it keeps the interface closed.
 *
 * The version is the date of the text. Change it — and only then — when the
 * text changes in substance: a machine whose acceptance carries another
 * version has accepted an older text. A spelling fix or a translation that
 * says the same thing keeps the version.
 */

import type { AllkinConfig } from "./config.js";

/** The date of the terms in force (YYYY-MM-DD). */
export const TERMS_VERSION = "2026-11-20";

/** What config.json keeps of an acceptance: never more than this. */
export interface TermsAcceptance {
  version: string;
  /** ISO time of the acceptance. */
  at: string;
  /** The name of the account that accepted, as typed on the setup page. */
  userName: string;
}

/** True when the value sent by the setup page accepts the terms in force. */
export function acceptsCurrentTerms(value: unknown): boolean {
  return value === TERMS_VERSION;
}

/** The acceptance kept in config.json, when there is one. */
export function termsAcceptance(config: AllkinConfig | undefined): TermsAcceptance | undefined {
  const kept = config?.termsAccepted;
  if (!kept || typeof kept.version !== "string" || typeof kept.at !== "string") return undefined;
  return { version: kept.version, at: kept.at, userName: typeof kept.userName === "string" ? kept.userName : "" };
}

/** The version in force when this machine's acceptance is missing or older:
 *  what the interface asks to accept before it opens. */
export function pendingTerms(config: AllkinConfig | undefined): string | undefined {
  return termsAcceptance(config)?.version === TERMS_VERSION ? undefined : TERMS_VERSION;
}
