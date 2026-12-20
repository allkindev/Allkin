/**
 * Droits d'un agent : source unique de vérité, lue à la fois par le câblage des
 * outils (agent-worker.ts, runtime/agent-session.ts) et par la génération du
 * prompt système (system-prompt.ts).
 *
 * Règle de conception : ce fichier ne décide de rien tout seul. Il traduit ce
 * qui est écrit dans agent.json en deux choses qui doivent toujours dire la
 * même chose — un jeu d'outils et un texte de prompt. Tant qu'elles sortent
 * d'ici, elles ne peuvent pas diverger ; un agent ne se verra jamais promettre
 * dans son prompt un outil qu'il n'a pas, ni l'inverse.
 *
 * Le texte lui-même n'est plus ici : il vit dans prompts/agent-rules.md, que
 * l'utilisateur peut relire et corriger sans recompiler (voir
 * prompt-templates.ts). Ce fichier ne garde que le choix des sections.
 *
 * La garantie réelle vient toujours de l'outil non injecté, jamais de la
 * consigne. Le prompt sert à ce que l'agent comprenne sa limite et sache quoi
 * faire quand il la rencontre — pas à la faire respecter.
 */
import type { AgentMeta } from "./agents-store.js";
import { agentDataDir } from "./agent-data.js";
import { rule, shippedRule } from "./prompt-templates.js";
import { GRANTABLE_CAPABILITIES, modelChoice, resolveCapability, type CapabilityId, type GrantableCapability } from "./capabilities/index.js";

/** The section of prompts/agent-rules.md each capability adds to the role. */
const CAPABILITY_RULES: Record<GrantableCapability, string> = {
  "video.generate": "rights.video-gen",
  "speech.tts": "rights.speak",
  "speech.transcribe": "rights.transcribe",
  "document.read": "rights.read-document",
};
import { ensureShareDir } from "./share.js";
import { AGENT_MEMORY_CAP } from "./agent-memory.js";
import { readConfig } from "./config.js";
import { LANGUAGE_NAMES, resolveLanguage } from "./language.js";
import { resolveImageGen } from "./image-gen/index.js";
import { installedSkillIds } from "./skills-store.js";
import { skillsWithScripts } from "./skill-script-tool.js";

/** Niveau d'accès au système, exclusif : aucun / lecture seule / administrateur. */
export type SystemAccess = "none" | "read" | "admin";

export interface AgentRights {
  systemAccess: SystemAccess;
  canManageAgents: boolean;
  canTalkToAgents: boolean;
  /** Affichage seul — aucun effet sur les outils. */
  showAgentExchanges: boolean;
  /** Affichage seul, comme showAgentExchanges. */
  showServiceCalls: boolean;
  /** Peut planifier le réveil d'un agent (schedule-tool.ts). N'ajoute aucun
   *  pouvoir d'exécution : ce qui tourne à l'heure dite est un agent, avec ses
   *  propres droits — la planification ne fait que décaler dans le temps ce
   *  qu'il pouvait déjà faire. */
  canSchedule: boolean;
  /** Can generate images (image-gen-tool.ts). Since 2026-10-16 not a right
   *  of its own: the agent has it when it may use the service that serves
   *  images (enabledServiceIds). Mounted only when that service really serves. */
  canGenerateImages: boolean;
  /** The other capabilities of the AI services (media-tools.ts), on the same
   *  rule: the agent has a capability when it may use the service that serves
   *  it; each one a tool, mounted only when the service is in force. */
  capabilities: Set<GrantableCapability>;
  /** Peut chercher sur le web (WebSearch) et lire une page (WebFetch). Seul
   *  droit qui ouvre une sortie réseau libre : tout le reste passe par des
   *  services externes déclarés, dont l'utilisateur a choisi l'URL et la clé. */
  canBrowseWeb: boolean;
  /** Sub-tasks in sub-agents of the SDK (agents-store.ts): the right, how
   *  many per message of the user, and their model ("" = the agent's). */
  canUseSubagents: boolean;
  subagentsPerMessage: number;
  subagentModel: string;
  /** The user's computers (computers-tool.ts, 2026-10-28): the PCs where
   *  Allkin Client is open on this server and lets agents act. Mounts the
   *  tools of commands and files; `canUseComputerScreen` those of the screen
   *  on top (not served yet). Never for a tool's agent. */
  canUseComputers: boolean;
  canUseComputerScreen: boolean;
  /** The browser of the agent (browser-tool.ts, 2026-11-04): a Chrome of its
   *  own on this machine. `canUseBrowser` mounts navigating and reading;
   *  `canActInBrowser` adds the sequences of actions, each on a card. Never
   *  for a tool's agent. */
  canUseBrowser: boolean;
  canActInBrowser: boolean;
  /** Keeps a memory between conversations and searches its own past ones
   *  (memory-tool.ts): granted unless refused, never to a tool's agent. */
  canRemember: boolean;
  /** The review of a conversation once archived (memory-review.ts). */
  memoryReview: boolean;
  /** Restreint aux méthodes qui ne modifient rien sur les services externes.
   *  Contrairement aux autres entrées d'ici, c'est une restriction et non une
   *  permission : absente, l'agent écrit — c'est le comportement d'avant ce
   *  réglage, et le refuser d'office couperait les agents déjà en place. */
  servicesReadOnly: boolean;
  /** The agents this one may call on. Since 2026-10-28 (the owner's rule) the
   *  list is empty by default — the right to talk opens nobody by itself —,
   *  and an agent.json without the key holds none. The agents from before kept what
   *  they had (relations-migration.ts). `undefined` is every agent, those
   *  created later included: the agent's `canTalkToAllAgents`, set by a human
   *  (2026-12-04). Never read directly: go through reachableAgents(), which
   *  applies canTalkToAgents too. */
  allowedAgentIds?: string[];
}

/**
 * Droits effectifs d'un agent. Les deux accès système sont stockés en deux
 * booléens séparés (l'un peut être coché sans l'autre dans un agent.json écrit
 * à la main), mais on n'en expose qu'un niveau : `canAdminSystem` implique la
 * lecture, la question « peut-il lire ? » n'a donc jamais deux réponses.
 *
 * Un agent absent (id inconnu, fichier illisible) tombe sur les droits les plus
 * faibles possibles : c'est le seul défaut acceptable pour un garde-fou.
 */
export const SUBAGENTS_PER_MESSAGE_DEFAULT = 3;
export const SUBAGENTS_PER_MESSAGE_MAX = 10;

/** 1 to 10, the default when unset or out of shape. */
export function clampSubagents(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : SUBAGENTS_PER_MESSAGE_DEFAULT;
  return Math.min(SUBAGENTS_PER_MESSAGE_MAX, Math.max(1, n));
}

/** A capability is the agent's when the service that serves it is one the
 *  agent may use (2026-10-16): the service is the right, there is no other. */
function capabilityAllowed(meta: AgentMeta | undefined, capability: CapabilityId): boolean {
  const serviceId = modelChoice(capability)?.serviceId;
  return Boolean(serviceId) && (meta?.enabledServiceIds ?? []).includes(serviceId as string);
}

/** The competence that lets an agent create and delete actions (2026-10-22, the
 *  owner's decision): its id in the repositories, `skills/manage-actions`. */
export const ACTIONS_SKILL_ID = "manage-actions";

/**
 * Whether an agent may create and delete actions: the right "Can schedule
 * actions" and the competence "Manage actions", both given by a human. The
 * competence is a second key, never a wider right: alone it opens nothing,
 * and with the right alone an agent only reads the actions.
 */
export function canManageActions(meta: AgentMeta | undefined): boolean {
  return resolveRights(meta).canSchedule && installedSkillIds(meta?.skillIds).includes(ACTIONS_SKILL_ID);
}

/** The competence that gives an agent the tools for Word and Excel documents
 *  (2026-11-14, the owner's decision): its id in the repositories,
 *  `skills/office-documents`. */
export const OFFICE_SKILL_ID = "office-documents";

/**
 * Whether an agent has the Office tools (office-tool.ts): the competence
 * "Word and Excel documents", given by a human. The one key of these tools —
 * they were mounted for every agent until 2026-11-14, six thousand tokens of
 * schemas in each conversation — and never a wider right: they reach only
 * what the agent's file tools reach.
 */
export function canUseOffice(meta: AgentMeta | undefined): boolean {
  return installedSkillIds(meta?.skillIds).includes(OFFICE_SKILL_ID);
}

/** The competence that gives an agent a library of what it is sent (2026-12-20,
 *  library-tool.ts): its id in the repositories, `skills/file-memory`. */
export const LIBRARY_SKILL_ID = "file-memory";

/**
 * Whether an agent has a library (library-tool.ts): the competence "File
 * memory", given by a human. The one key of the library's tools, never a
 * wider right: they read only what the agent's file tools reach and write
 * only under `Library/` in its own folder.
 */
export function canUseLibrary(meta: AgentMeta | undefined): boolean {
  return installedSkillIds(meta?.skillIds).includes(LIBRARY_SKILL_ID);
}

/** The competences that give an agent a workshop (agent-workshop.ts). */
export const WORKSHOP_SKILL_IDS: readonly string[] = ["create-integration", "create-service"];

/**
 * Whether an agent has a workshop (2026-11-14, in place of Coder and the
 * Forge): one of the competences "Create integrations" / "Create services",
 * given by a human. The key of the workshop tools and of the repository its
 * `workshop/` folder is — never a wider right: the agent writes there with
 * its own file tools, and only the user installs. An integration's agent has
 * its integration's own workspace instead.
 */
export function canUseWorkshop(meta: AgentMeta | undefined): boolean {
  if (!meta || meta.plugin) return false;
  return installedSkillIds(meta.skillIds).some((id) => WORKSHOP_SKILL_IDS.includes(id));
}

export function resolveRights(meta: AgentMeta | undefined): AgentRights {
  return {
    systemAccess: meta?.canAdminSystem ? "admin" : meta?.canReadSystem ? "read" : "none",
    canManageAgents: meta?.canManageAgents ?? false,
    // Seul droit accordé par défaut : le refuser d'office couperait les agents
    // existants de toute délégation du jour au lendemain, alors que déléguer ne
    // donne accès à rien de plus que ce que la cible a déjà le droit de faire.
    canTalkToAgents: meta?.canTalkToAgents ?? true,
    showAgentExchanges: meta?.showAgentExchanges ?? false,
    showServiceCalls: meta?.showServiceCalls ?? false,
    canSchedule: meta?.canSchedule ?? false,
    canGenerateImages: capabilityAllowed(meta, "image.generate"),
    capabilities: new Set(GRANTABLE_CAPABILITIES.filter((capability) => capabilityAllowed(meta, capability))),
    canBrowseWeb: meta?.canBrowseWeb ?? false,
    // Granted when absent (2026-10-18: every agent, those from before too);
    // a tool's agent works for its tool, from its manifest's role alone.
    canUseComputers: meta?.plugin ? false : (meta?.canUseComputers ?? false),
    canUseComputerScreen: meta?.plugin ? false : (meta?.canUseComputers === true && meta?.canUseComputerScreen === true),
    canUseBrowser: meta?.plugin ? false : (meta?.canUseBrowser ?? false),
    canActInBrowser: meta?.plugin ? false : (meta?.canUseBrowser === true && meta?.canActInBrowser === true),
    canRemember: meta?.plugin ? false : (meta?.canRemember ?? true),
    memoryReview: meta?.memoryReview ?? true,
    canUseSubagents: meta?.canUseSubagents ?? false,
    subagentsPerMessage: clampSubagents(meta?.subagentsPerMessage),
    subagentModel: meta?.subagentModel?.trim() ?? "",
    servicesReadOnly: meta?.servicesReadOnly ?? false,
    // No list at all when every agent is opened: nothing to keep up to date
    // when an agent is created, the tool and the prompt read who exists.
    allowedAgentIds: meta?.canTalkToAllAgents === true && !meta.plugin ? undefined : (meta?.allowedAgentIds ?? []),
  };
}

/**
 * Les agents que celui-ci peut réellement solliciter — la seule réponse qui
 * fasse foi, et la raison d'être de ce fichier.
 *
 * Trois endroits posent la question et doivent recevoir le même compte : la
 * liste affichée dans son prompt (system-prompt.ts), le bloc d'escalade qui lui
 * dit vers qui se tourner (plus bas), et la validation de delegate_to_agent
 * (agent-worker.ts). Qu'un seul s'en écarte, et le prompt promet un
 * interlocuteur que l'outil refusera — exactement la divergence que ce fichier
 * existe pour empêcher.
 *
 * Liste vide en retour = l'agent est isolé, que ce soit parce que le droit de
 * déléguer lui est refusé ou parce qu'aucun interlocuteur n'est coché. Les deux
 * se disent pareil dans le prompt : personne à qui parler.
 */
export function reachableAgents(meta: AgentMeta | undefined, others: AgentMeta[]): AgentMeta[] {
  // An agent's list is explicit (empty by default), or absent: every agent.
  const rights = resolveRights(meta);
  if (!rights.canTalkToAgents) return [];
  if (!rights.allowedAgentIds) return others;
  const allowed = new Set(rights.allowedAgentIds);
  return others.filter((a) => allowed.has(a.id));
}

/* ---- Blocs de prompt --------------------------------------------------------
   Le texte normatif est dans prompts/agent-rules.md ; ce qui suit choisit les
   sections qui s'appliquent. Le bloc est régénéré à chaque session à partir des
   droits du moment : changer un droit dans l'interface web suffit à changer ce
   que l'agent lit, sans toucher à son CLAUDE.md — lequel reste la propriété de
   l'utilisateur, et ne doit donc jamais servir à porter une règle de sécurité
   qu'il pourrait effacer. */

/** Quelle section de prompts/agent-rules.md décrit chaque niveau d'accès. */
const SYSTEM_RULE_ID: Record<SystemAccess, string> = {
  none: "rights.system-none",
  read: "rights.system-read",
  admin: "rights.system-admin",
};

/** Où adresser une demande qu'on n'a pas le droit de traiter soi-même. */
function escalationBlock(rights: AgentRights, reachable: AgentMeta[]): string {
  const lines: string[] = [];

  /* Deux familles d'issues, à ne pas confondre.

     Celles qui passent par un AUTRE AGENT (accès système, web) n'ont de sens
     que s'il y a quelqu'un à solliciter : citer des noms injoignables ne ferait
     qu'inviter à essayer.

     Celles qui passent par l'UTILISATEUR (planifier, gérer les agents) valent
     toujours. Elles étaient pourtant enfermées dans la même condition : un
     agent sans pair joignable ne lisait donc rien sur la planification — ni
     qu'elle existe, ni qu'il ne faut pas la bricoler. C'est précisément le cas
     de l'agent isolé qui a installé `at`. */
  if (reachable.length === 0) {
    lines.push(rule("rights.escalation-no-delegation"));
  } else {
    const admins = reachable.filter((a) => a.canAdminSystem);
    const browsers = reachable.filter((a) => a.canBrowseWeb);
    if (rights.systemAccess !== "admin") {
      lines.push(
        admins.length > 0
          ? rule("rights.escalation-system-admins", {
              admins: admins.map((a) => `${a.id} (${a.name})`).join(", "),
            })
          : rule("rights.escalation-system-none")
      );
    }
    if (!rights.canBrowseWeb) {
      lines.push(
        browsers.length > 0
          ? rule("rights.escalation-web-agents", { browsers: browsers.map((a) => `${a.id} (${a.name})`).join(", ") })
          : rule("rights.escalation-web-none")
      );
    }
  }

  // Seulement pour qui n'a pas l'outil : celui qui l'a n'a personne à qui
  // renvoyer, il planifie lui-même (voir rights.schedule).
  if (!rights.canSchedule) lines.push(rule("rights.escalation-cron"));
  if (!rights.canManageAgents) lines.push(rule("rights.escalation-manage-agents"));

  if (lines.length === 0) return "";
  return [rule("rights.escalation-intro"), ...lines].join("\n");
}

/**
 * Bloc de droits, injecté dans le prompt système de chaque agent après son
 * CLAUDE.md. Formulé comme une limite posée par l'utilisateur (ce qu'elle est),
 * et non comme un trait de caractère : un agent ne doit pas pouvoir se
 * convaincre qu'un ton plus audacieux l'autorise à passer outre.
 */
/** `webSearch`: false when the agent's engine cannot search the web (searchesTheWeb). */
export function rightsBlock(meta: AgentMeta, others: AgentMeta[], options: { webSearch?: boolean } = {}): string {
  const rights = resolveRights(meta);

  const chunks = [
    rule("rights.heading"),
    // The absolute path of the folder is given to every agent: the SDK's file
    // tools name files by it (see file-tools-hook.ts). Who can run commands is
    // told, on top, that it is where a shell starts.
    rule("rights.data", { dataDir: agentDataDir(meta.id) }) +
      (rights.systemAccess === "admin" ? "\n" + rule("rights.data-admin-path") : "") +
      "\n" +
      rule("rights.data-folders"),
    // What every agent and plugin has in common (see share.ts).
    shippedRule("rights.share", { shareDir: ensureShareDir() }),
    rule("rights.forms"),
    rule("rights.system-heading") +
      "\n" +
      rule(SYSTEM_RULE_ID[rights.systemAccess]) +
      (rights.systemAccess === "admin" && meta.autoApproveCommands?.length
        ? "\n" +
          rule("rights.system-auto-approve", {
            patterns: meta.autoApproveCommands.map((p) => `\`${p}\``).join(", "),
          })
        : ""),
  ];

  chunks.push(
    rule("rights.web-heading") +
      "\n" +
      // Added on 2026-12-20: a user's copy of the rules may predate it.
      (rights.canBrowseWeb ? (options.webSearch === false ? shippedRule("rights.web-read-only") : rule("rights.web-yes")) : rule("rights.web-no"))
  );

  // PDFs (pdf-tool.ts, 2026-12-16): the tool every agent has, and its address
  // when it reaches the web. Shipped rules: a user's copy may predate them.
  chunks.push(shippedRule("rights.pdf") + (rights.canBrowseWeb || rights.canUseBrowser ? "\n" + shippedRule("rights.pdf-web") : ""));

  if (rights.canManageAgents) chunks.push(rule("rights.manage-agents"));
  // The tools of the actions: all of them with the competence, the list alone
  // without it (agent-worker.ts mounts them on the same condition).
  if (canManageActions(meta)) chunks.push(rule("rights.schedule"));
  else if (rights.canSchedule) chunks.push(shippedRule("rights.schedule-competence"));
  // Même condition que le montage de l'outil (agent-worker.ts) : sans service
  // d'images réglé, le prompt ne promet rien.
  if (rights.canGenerateImages && resolveImageGen()) chunks.push(rule("rights.image-gen"));
  // The same condition as the mounting of each tool (agent-worker.ts): a
  // granted capability with no service in force promises nothing. Shipped
  // rules: a rules file edited before these existed must not break.
  for (const [capability, section] of Object.entries(CAPABILITY_RULES) as [GrantableCapability, string][]) {
    if (rights.capabilities.has(capability) && resolveCapability(capability)) chunks.push(shippedRule(section));
  }
  if (rights.canUseSubagents) chunks.push(rule("rights.subagents", { limit: String(rights.subagentsPerMessage) }));
  // The user's computers (2026-10-28): same condition as the mounting of the
  // tools (agent-worker.ts). Shipped rule: a user's copy may predate it.
  if (rights.canUseComputers) chunks.push(shippedRule("rights.computers"));
  if (rights.canUseComputerScreen) chunks.push(shippedRule("rights.computers-screen"));
  // The browser of the agent (2026-11-04): same condition as the mounting of
  // its tools (agent-worker.ts). Shipped rules: a user's copy may predate them.
  if (rights.canUseBrowser) chunks.push(shippedRule("rights.browser"));
  if (rights.canActInBrowser) chunks.push(shippedRule("rights.browser-act"));
  // The scripts of a competence (2026-11-01): same condition as the mounting
  // of run_skill_script (agent-worker.ts). Shipped rule: a user's copy may predate it.
  if (skillsWithScripts(installedSkillIds(meta.skillIds)).length > 0) chunks.push(shippedRule("rights.skill-scripts"));
  // Word and Excel documents (2026-11-14): same condition as the mounting of
  // the Office tools (agent-worker.ts) — without the competence the prompt
  // names no tool the agent lacks. Shipped rule: a user's copy may predate it.
  if (canUseOffice(meta)) chunks.push(shippedRule("rights.office"));
  // The library of what the agent is sent (2026-12-20): same condition as the
  // mounting of its tools (agent-worker.ts). Shipped rule: a user's copy may predate it.
  if (canUseLibrary(meta)) chunks.push(shippedRule("rights.library"));
  // The memory (2026-10-18): how to use it, or where the setting is. Shipped
  // rules: a user's copy of the rules may predate them. Nothing for a tool's
  // agent, whose role is its tool's.
  if (rights.canRemember) {
    chunks.push(shippedRule("rights.memory", { language: LANGUAGE_NAMES[resolveLanguage(readConfig())], cap: String(AGENT_MEMORY_CAP) }));
  } else if (!meta.plugin) {
    chunks.push(shippedRule("rights.memory-off"));
  }

  const escalation = escalationBlock(rights, reachableAgents(meta, others));
  if (escalation) chunks.push(rule("rights.escalation-heading") + "\n" + escalation);

  return chunks.join("\n\n");
}

/**
 * Périmètre métier. Contrairement au bloc de droits, celui-ci n'a aucun
 * équivalent dur : rien n'empêche techniquement un comptable de disserter sur
 * la cuisine. Il tient au prompt seul, et c'est assumé — le métier sert surtout
 * à orienter vers le bon interlocuteur.
 */
export function scopeBlock(meta: AgentMeta): string {
  const job = meta.job;
  if (!job) return "";

  return [
    rule("scope.heading", { job: job.label }),
    ...(job.missions.length > 0 ? [rule("scope.missions-intro"), ...job.missions.map((m) => `- ${m}`)] : []),
    "",
    rule("scope.closing"),
  ].join("\n");
}
