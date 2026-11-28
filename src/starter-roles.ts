/**
 * The two built-in roles of Allkin: the Administrator (it runs the machine)
 * and the Orchestrator (it directs and creates the others). They are the only
 * ready-made agents Allkin offers — in the first launch and in the creation
 * assistant — and their role is written by Allkin itself, in the user's
 * language (locales/<lang>/templates.ts): it belongs to Allkin, not to a job
 * one would do elsewhere.
 *
 * A definition is a starting point COPIED at creation: the agent then owns
 * its role, and editing it never touches these texts.
 */
import type { CreateAgentInput } from "./agents-store.js";
import { t, type MessageKey } from "./i18n.js";
import { LANGUAGES } from "./language.js";

export type StarterRole = "administrator" | "orchestrator";
export const STARTER_ROLES: StarterRole[] = ["administrator", "orchestrator"];

export interface StarterDefinition {
  role: StarterRole;
  /** The id imposed in the first launch, in the language in force. */
  id: string;
  /** The ids this agent carries in the other languages: whichever exists, the
   *  agent is already there. */
  knownIds: string[];
  name: string;
  description: string;
  /** The CLAUDE.md, with the name already filled in. */
  claudeMd: string;
  /** The rights the role calls for — proposed, the user decides last. */
  rights: Pick<CreateAgentInput, "canAdminSystem" | "canReadSystem" | "canManageAgents" | "canTalkToAgents">;
}

/** Every value `key` takes across the shipped languages. */
function inEveryLanguage(key: MessageKey): string[] {
  return [...new Set(LANGUAGES.map((language) => t(key, undefined, language)))];
}

export function isStarterRole(value: unknown): value is StarterRole {
  return typeof value === "string" && (STARTER_ROLES as string[]).includes(value);
}

export function starterDefinition(role: StarterRole): StarterDefinition {
  if (role === "administrator") {
    const name = t("templates.starter.administrator.name");
    return {
      role,
      id: t("templates.starter.administrator.id"),
      knownIds: inEveryLanguage("templates.starter.administrator.id"),
      name,
      description: t("templates.starter.administrator.description"),
      claudeMd: t("templates.starter.administrator.role", { name }),
      rights: { canAdminSystem: true, canReadSystem: true, canTalkToAgents: true, canManageAgents: false },
    };
  }
  const name = t("templates.starter.orchestrator.name");
  return {
    role,
    id: t("templates.starter.orchestrator.id"),
    knownIds: inEveryLanguage("templates.starter.orchestrator.id"),
    name,
    description: t("templates.starter.orchestrator.description"),
    claudeMd: t("templates.starter.orchestrator.role", { name }),
    rights: { canAdminSystem: false, canReadSystem: false, canTalkToAgents: true, canManageAgents: true },
  };
}

export function listStarterDefinitions(): StarterDefinition[] {
  return STARTER_ROLES.map(starterDefinition);
}
