import { readFileSync } from "node:fs";
import {
  agentClaudeMdPath,
  AGENT_DESCRIPTION_MAX,
  getAgent,
  listAgents,
  listSessions,
  resolveSessionFilePath,
} from "./agents-store.js";
import type { AgentMeta } from "./agents-store.js";
import { reachableAgents, resolveRights, rightsBlock, scopeBlock } from "./agent-rights.js";
import type { AgentRights } from "./agent-rights.js";
import { readMemory, USER_MEMORY_SCOPE } from "./agent-memory.js";
import { getService, PROVIDER_PRESETS } from "./services-store.js";
import { detectDistro, detectPackageManager, detectPrivileges } from "./env-detect.js";
import { readHistory } from "./history.js";
import { optionalRule, rule, shippedRule } from "./prompt-templates.js";
import { readConfig } from "./config.js";
import { accountSearchesTheWeb } from "./ai-accounts.js";
import { DEFAULT_LANGUAGE, LANGUAGE_NAMES, resolveLanguage } from "./language.js";
import { t, type MessageKey } from "./i18n.js";
import type { HistoryEvent } from "./history.js";

const MAX_HISTORY_EVENTS = 20;
const MAX_SESSIONS_SCANNED = 5;

function formatHistoryLine(event: HistoryEvent): string {
  if (event.type === "session_start") {
    return `- [${event.timestamp}] session started: ${event.context ?? ""}`;
  }
  if (event.type === "command") {
    return `- [${event.timestamp}] command "${event.command}" (risk ${event.risk_level}) → ${event.status}`;
  }
  return "";
}

/**
 * Rassemble les derniers événements notables des autres sessions de l'agent,
 * pour donner de la continuité entre sessions sans mélanger les transcripts complets.
 */
function recentAgentHistory(agentId: string, excludeSessionId?: string): HistoryEvent[] {
  const sessions = listSessions(agentId)
    .filter((s) => s.id !== excludeSessionId)
    .slice(0, MAX_SESSIONS_SCANNED);

  const events: HistoryEvent[] = [];
  for (const session of sessions) {
    events.push(
      ...readHistory(resolveSessionFilePath(agentId, session.id)).filter((e) => e.type !== "assistant_message")
    );
  }
  return events.slice(-MAX_HISTORY_EVENTS);
}

/** The summary a compacted session carries (its last one, should there be several). */
function compactSummaryOf(agentId: string, sessionId: string): string {
  let path: string;
  try {
    path = resolveSessionFilePath(agentId, sessionId);
  } catch {
    return "";
  }
  const summaries = readHistory(path).filter((e) => e.type === "compact_summary" && e.text);
  return summaries.length ? summaries[summaries.length - 1].text!.trim() : "";
}

/** Aligné sur AGENT_DESCRIPTION_MAX : une description conforme n'est donc
 *  jamais coupée. Ne sert plus que de filet — agents créés avant le plafond,
 *  ou importés depuis une archive plus ancienne. */
const ROSTER_DESCRIPTION_MAX = AGENT_DESCRIPTION_MAX;

function rosterDescription(description: string): string {
  const flat = description.replace(/\s+/g, " ").trim();
  if (flat.length <= ROSTER_DESCRIPTION_MAX) return flat;
  // Coupe au dernier mot entier plutôt qu'au milieu d'un mot.
  const cut = flat.slice(0, ROSTER_DESCRIPTION_MAX);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Liste les autres agents Allkin existants, pour qu'un agent sache qui
 * contacter via delegate_to_agent — sans ce bloc, cette liste n'était révélée
 * qu'en cas d'erreur (agent_id invalide).
 *
 * Ne liste que les agents réellement joignables (reachableAgents) : lui
 * présenter des interlocuteurs qu'il ne peut pas joindre ne ferait que
 * l'inciter à chercher un détour.
 *
 * La description est tronquée : cette ligne sert à savoir *à qui parler*, pas à
 * lire la fiche de poste de chacun. Sans cette coupe, l'annuaire grossit avec
 * le nombre d'agents *et* avec la prolixité de leurs descriptions, dans le
 * prompt de tout le monde.
 *
 * Les droits de chacun sont annoncés avec lui : c'est ce qui permet à un agent
 * sans accès système de trouver tout seul vers qui se tourner, plutôt que de
 * tenter sa chance auprès du premier de la liste.
 */
function otherAgentsBlock(selfAgentId: string, others: AgentMeta[]): string {
  if (others.length === 0) return rule("agents.none");

  const lines = others.map((a) => {
    const badges: string[] = [];
    if (a.canAdminSystem) badges.push(rule("agents.badge-admin"));
    if (a.canManageAgents) badges.push(rule("agents.badge-manage"));
    if (a.canBrowseWeb) badges.push(rule("agents.badge-web"));
    const suffix = badges.length > 0 ? ` [${badges.join(", ")}]` : "";
    const description = a.description ? rosterDescription(a.description) : "";
    return `- ${a.id} (${a.name})${suffix}${description ? `: ${description}` : ""}`;
  });

  /* Le rappel « cette liste n'est pas celle des agents qui existent » n'a de
     sens que si elle peut effectivement être incomplète — c'est-à-dire quand
     l'utilisateur a restreint la liste des agents joignables. Sans restriction,
     l'agent les voit tous et l'avertissement serait du bruit. */
  const restreint = Boolean(resolveRights(getAgent(selfAgentId)).allowedAgentIds);
  const fin = restreint ? ["", rule("agents.partial")] : [];
  return [rule("agents.intro"), ...lines, ...fin].join("\n");
}

/**
 * Liste les services externes (services-store.ts) accordés à cet agent, pour
 * qu'il sache quels service_id passer à call_external_service et à quoi ils
 * servent. Omis entièrement si aucun service n'est accordé — pas pertinent
 * pour un agent sans accès, contrairement au roster d'agents toujours utile.
 */
function enabledServicesBlock(agentId: string): string {
  const ids = getAgent(agentId)?.enabledServiceIds ?? [];
  // A paused service cannot be called: it is not announced either.
  const services = ids.map((id) => getService(id)).filter((s): s is NonNullable<typeof s> => s !== undefined && !s.paused);
  if (services.length === 0) return "";
  const rights = resolveRights(getAgent(agentId));

  /* Each service is followed by its guide: without it the agent guesses the
     API from the provider's name, gropes through the 404s, or asks. A few
     hundred tokens, against several thousand for a whole documentation of
     which it will use one endpoint.

     Two sources, in this order: what is true of the API (agentGuide, written
     once in the service's definition, `services/<id>/service.json` of its
     repository), then what is only true of this installation (agentNotes,
     typed by the user). The second wins in practice — it is closer to the
     ground. */
  const lines = services.flatMap((s) => {
    const scopes = s.scopes?.length ? ` (scopes: ${s.scopes.join(", ")})` : "";
    const preset = PROVIDER_PRESETS[s.provider];
    const bloc = [`- ${s.id} — ${s.label} [${s.provider}]${scopes}`];
    // A Gmail mailbox has its own tools (gmail-tool.ts): their rule below
    // says how it is worked in, in place of the guide of the API's paths.
    if (preset?.agentGuide && !preset.gmail) bloc.push(`    ${preset.agentGuide}`);
    // Le lien n'est utile qu'à un agent qui peut aller le lire.
    if (preset?.docUrl && rights.canBrowseWeb) {
      bloc.push(`    Complete documentation, if the note is not enough: ${preset.docUrl}`);
    }
    if (s.agentNotes?.trim()) {
      bloc.push(`    Instructions of the user for this service: ${s.agentNotes.trim()}`);
    }
    return bloc;
  });
  // La restriction est annoncée avec les services eux-mêmes : un agent qui lit
  // la liste doit savoir dans la foulée ce qu'il a le droit d'en faire.
  const fin = rights.servicesReadOnly ? ["", rule("services.read-only")] : [];

  /* Vaut pour tout service, lecture seule comprise : c'est en lecture que les
     réponses sont les plus grosses. Le coût d'un contexte qui enfle n'est pas
     une subtilité d'expert — mesuré sur une session réelle, il fait passer un
     tour de 0,12 $ à 1,96 $ sans que rien ne l'annonce. */
  fin.push("", rule("services.extract"));
  // Machines over SSH: their own tools, never call_external_service (ssh-tool.ts).
  if (services.some((s) => PROVIDER_PRESETS[s.provider]?.ssh)) {
    fin.push("", rule("services.ssh"));
    if (rights.servicesReadOnly) fin.push("", rule("services.ssh-read-only"));
  }
  // Home Assistant: the tools of its WebSocket API beside call_external_service (ha-tool.ts).
  if (services.some((s) => PROVIDER_PRESETS[s.provider]?.homeAssistant)) fin.push("", rule("services.home-assistant"));

  // Gmail: the tools of a mailbox, in place of call_external_service (gmail-tool.ts).
  if (services.some((s) => PROVIDER_PRESETS[s.provider]?.gmail)) {
    fin.push("", rule("services.gmail"));
    if (rights.servicesReadOnly) fin.push("", rule("services.gmail-read-only"));
  }

  /* Le mot sur les appels validés ne s'ajoute que si l'un des services accordés
     en déclare — sinon c'est du bruit, et une promesse fausse : un agent averti
     d'un garde-fou inexistant croirait pouvoir tout tenter puisqu'« on
     l'arrêtera ». Inutile aussi en lecture seule, où rien de sensible ne peut
     partir de toute façon. Le texte reste descriptif : il évite un détour après
     un refus, il ne protège rien — c'est validate-service-call-hook.ts qui
     protège. */
  const aDesAppelsValides =
    !rights.servicesReadOnly &&
    // Une connexion en « Agir sans validation » ne soumet rien : l'annoncer
    // serait la fausse promesse que ce commentaire décrit.
    services.some((s) => !s.autoApprove && PROVIDER_PRESETS[s.provider]?.sensitivePaths?.some((r) => r.action === "confirm"));
  if (aDesAppelsValides) fin.push("", rule("services.sensitive"));
  return [rule("services.intro"), ...lines, ...fin].join("\n");
}

/**
 * The agent's memory (agent-memory.ts, 2026-10-18), read once when the
 * session starts: its own lines with their ids — its tools name them so —,
 * then what the user told every agent about themselves. Before the rights:
 * they keep the last word over anything a memory could say.
 */
function memoryBlock(agentId: string, rights: AgentRights): string {
  if (!rights.canRemember) return "";
  const own = readMemory(agentId).entries;
  const parts = [shippedRule("memory.heading"), ...(own.length > 0 ? own.map((e) => `- [${e.id}] ${e.text}`) : [shippedRule("memory.empty")])];
  const shared = readMemory(USER_MEMORY_SCOPE).entries;
  if (shared.length > 0) parts.push("", shippedRule("memory.user-heading"), ...shared.map((e) => `- ${e.text}`));
  return parts.join("\n");
}

/**
 * Contexte machine : distribution, gestionnaire de paquets, privilèges. Utile à
 * qui peut agir ou consulter, hors sujet pour un agent sans aucun accès — et
 * pire que hors sujet, suggestif : détailler le gestionnaire de paquets à un
 * agent qui n'a pas le droit d'installer l'invite à chercher comment faire.
 */
function machineBlock(): string {
  const distro = detectDistro();
  const packageManager = detectPackageManager();
  const privileges = detectPrivileges();

  return rule("machine.heading", {
    distro: distro.prettyName,
    packageManager: packageManager ?? rule("machine.package-manager-unknown"),
    privileges: privileges.isRoot
      ? rule("machine.privileges-root")
      : privileges.sudoWithoutPassword
        ? // Added on 2026-10-18: a user's copy of the rules may predate it.
          shippedRule("machine.privileges-sudo-nopasswd")
        : privileges.sudoAvailable
          ? rule("machine.privileges-sudo")
          : rule("machine.privileges-none"),
  });
}

/**
 * Built-in text of the `language.reply` section, used when the rules file in
 * force does not carry it (see optionalRule). Kept identical to the section
 * shipped in prompts/agent-rules.md.
 */
const LANGUAGE_RULE_FALLBACK = [
  "# Language",
  "The user reads and writes {{language}}. Always answer in {{language}}: replies, explanations of the commands you propose, form labels, and the documents you write for them. This holds whatever language your instructions, your role or other agents use.",
  "If the user explicitly asks for another language for a given text (a translation, a letter to a foreign contact), write that text in the language they ask for — and keep talking to them in {{language}}.",
].join("\n");

/** Built-in text of `language.interface-names`, same rule as above. */
const INTERFACE_NAMES_FALLBACK =
  "These rules name pages and settings of Allkin in English. The user sees them in {{language}}: when you point them to one, use the name shown on their screen — {{names}}.";

/** The pages and settings the rules quote by name. */
const INTERFACE_NAMES: MessageKey[] = [
  "templates.ui.agentPage",
  "templates.ui.rights",
  "templates.ui.scheduleRight",
  "templates.ui.cronPage",
  "templates.ui.actionsCompetence",
  "templates.ui.services",
  "templates.ui.settings",
  "templates.ui.memory",
];

function languageBlock(): string {
  // The language of the installation, never the one of a request: an agent
  // answers the same way whoever wakes it.
  const language = resolveLanguage(readConfig());
  const name = LANGUAGE_NAMES[language];
  const reply = optionalRule("language.reply", LANGUAGE_RULE_FALLBACK, { language: name });
  if (language === DEFAULT_LANGUAGE) return reply;
  // The rules are written in English: an agent that sends the user to
  // "Actions" must name the page as the user reads it.
  const names = INTERFACE_NAMES.map(
    (key) => `"${t(key, undefined, DEFAULT_LANGUAGE)}" is "${t(key, undefined, language)}"`,
  ).join("; ");
  return [reply, optionalRule("language.interface-names", INTERFACE_NAMES_FALLBACK, { language: name, names })].join("\n");
}

export function buildSystemPrompt(agentId: string, sessionId?: string): string {
  const claudeMd = readFileSync(agentClaudeMdPath(agentId), "utf-8");
  const meta = getAgent(agentId);
  // Un agent dont le meta est illisible tombe sur les droits minimaux
  // (resolveRights) ; on lui fabrique ici l'identité minimale correspondante
  // plutôt que d'échouer, pour qu'il puisse au moins dire ce qui ne va pas.
  const self: AgentMeta = meta ?? { id: agentId, name: agentId, description: "", createdAt: "" };
  const rights = resolveRights(meta);
  // Les agents de plugin travaillent pour leur plugin, pas pour les autres
  // agents : ils n'apparaissent pas dans l'annuaire.
  const others = listAgents().filter((a) => a.id !== agentId && !a.plugin && !a.disabled);

  const recentHistory = recentAgentHistory(agentId, sessionId)
    .map(formatHistoryLine)
    .filter(Boolean);
  const historyBlock = recentHistory.length ? [rule("history.heading"), ...recentHistory].join("\n") : "";
  // A compacted session: the summary of what came before, in place of the
  // messages themselves (see session-compact.ts).
  const summary = sessionId ? compactSummaryOf(agentId, sessionId) : "";
  const compactBlock = summary ? [rule("history.compact"), summary].join("\n") : "";

  // Les droits passent après le CLAUDE.md : celui-ci décrit qui est l'agent, le
  // bloc de droits décrit ce qu'il peut faire, et il doit avoir le dernier mot
  // sur un CLAUDE.md qui promettrait davantage.
  return [
    claudeMd,
    scopeBlock(self),
    /* Sans condition, et c'est le point : un agent qui ignore où vivent ses
       propres limites répond « je ne peux pas » là où il devrait dire « ce
       réglage est à cet endroit ». Constaté en vrai — un agent a proposé de
       « s'accorder les droits », ce qu'aucun agent ne peut faire ; l'utilisateur
       est reparti chercher une option qui n'existe pas. Coûte ~180 tokens par
       session, mis en cache dès le premier tour. */
    rule("allkin.appartenance"),
    compactBlock,
    /* Sans condition elle aussi, et pour la même raison : c'est quand un agent
       IGNORE qu'un chemin existe qu'il en invente un. Un agent sans le droit
       de planifier doit savoir vers quoi renvoyer ; un agent qui l'a doit
       savoir que c'est le seul chemin. ~230 tokens, mis en cache dès le premier
       tour — le prix d'un `at` installé à la main est plus élevé. */
    // Added on 2026-12-16: a user's copy of the rules may predate it.
    shippedRule("allkin.turn"),
    rule("allkin.planification"),
    rights.systemAccess === "none" ? "" : machineBlock(),
    /* Ne concerne que les agents qui exécutent vraiment quelque chose. C'est
       une consigne d'efficacité, pas une protection : le code arrête de toute
       façon une commande restée muette (voir IDLE_TIMEOUT_MS,
       run-command-tool.ts). Elle évite seulement d'attendre trois minutes
       pour apprendre ce qu'on pouvait savoir d'avance. */
    rights.systemAccess === "admin" ? rule("system.noninteractive") : "",
    otherAgentsBlock(agentId, reachableAgents(meta, others)),
    enabledServicesBlock(agentId),
    memoryBlock(agentId, rights),
    rightsBlock(self, others, { webSearch: accountSearchesTheWeb(meta?.accountId) }),
    historyBlock,
    /* Last, so that it has the final word over a role or a rule written in
       another language: the rules file is in French, the user may not be. */
    languageBlock(),
  ]
    .filter(Boolean)
    .join("\n\n");
}
