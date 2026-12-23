import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { AGENTS_DIR, LEGACY_CLAUDE_MD_PATH, LEGACY_HISTORY_PATH, ensureAllkinDir, readConfig } from "./config.js";
import { appendHistoryEvent, readHistory, type HistoryEvent } from "./history.js";
import { t } from "./i18n.js";
import { cleanEffort, cleanThinking } from "./reasoning.js";
import { journalAgentChanges } from "./agent-journal.js";
import { logEvent } from "./journal.js";
import { removeAgentRepo } from "./repos.js";

// Id de l'agent issu de la migration de l'ancien layout mono-agent (avant la
// restructuration multi-agents). N'a aucun statut spécial une fois créé.
const MIGRATED_LEGACY_AGENT_ID = "dennis";

/** Métier de l'agent, figé à la création depuis le modèle choisi (agent-models.ts).
 *  Sert à générer son bloc « Périmètre » — voir agent-rights.ts. */
export interface AgentJob {
  templateId: string;
  label: string;
  missions: string[];
}

export interface AgentMeta {
  id: string;
  name: string;
  description: string;
  model?: string;
  /** The AI account (ai-accounts.ts) this agent runs with. Written at the
   *  creation with the account then in use — the default of new agents —
   *  and changed from the agent's page. Absent: an agent from before the
   *  setting, which follows the account in use, as it always did. An id
   *  that names no account any more falls back to the same. */
  accountId?: string;
  createdAt: string;
  /* ---- Droits ------------------------------------------------------------
     Tous optionnels et absents par défaut : un agent.json qui ne dit rien
     n'accorde rien. Aucun de ces champs ne peut être écrit par un agent —
     seul l'utilisateur les modifie, depuis l'interface web. La lecture qui
     fait foi passe par resolveRights() (agent-rights.ts), jamais par un test
     direct sur ces booléens. */

  /** Peut exécuter des commandes sur la machine via run_command (avec validation
   *  humaine à chaque commande). Implique la lecture système. */
  canAdminSystem?: boolean;
  /** Peut consulter l'état de la machine via read_system (lecture seule, sans
   *  validation). Sans effet si canAdminSystem est vrai. */
  canReadSystem?: boolean;
  /** Peut créer/reprompter/supprimer d'autres agents via l'outil allkin-agent-admin.
   *  Jamais accordé automatiquement — seul un humain le coche dans les réglages web. */
  canManageAgents?: boolean;
  /** Peut poser des tâches planifiées (schedule-tool.ts) : réveiller un agent
   *  à intervalle régulier. Sans ce droit, l'outil n'est pas monté — et l'agent
   *  n'a alors aucun moyen de planifier quoi que ce soit. */
  canSchedule?: boolean;
  /** Until 2026-10-16 the right to generate images, and the list of the
   *  other capabilities granted; since then a capability comes with the
   *  service that serves it (enabledServiceIds). Read once by
   *  capability-migration.ts, never written again. */
  canGenerateImages?: boolean;
  capabilities?: string[];
  /** Restreint cet agent aux méthodes qui ne modifient rien (GET, HEAD) sur les
   *  services externes. Les portées OAuth ne savent pas dire « lecture seule sur
   *  ce compte » : c'est le seul garde-fou qui distingue consulter de changer.
   *  Absent = écriture autorisée, le comportement d'avant ce réglage. */
  servicesReadOnly?: boolean;
  /** Peut chercher sur le web et lire une page via les outils natifs WebSearch /
   *  WebFetch. Sans ce droit, les deux outils ne sont pas montés du tout : la
   *  session n'a aucun accès sortant, hormis les services externes accordés. */
  canBrowseWeb?: boolean;
  /** May run sub-tasks in throwaway sub-agents of the SDK (see "subagents"
   *  in agent-session.ts): a fresh context, the agent's own tools and rights,
   *  only the result comes back. Absent = no. */
  canUseSubagents?: boolean;
  /** How many sub-tasks one message of the user may start, 1 to 10; absent = 3
   *  (SUBAGENTS_PER_MESSAGE_DEFAULT in agent-rights.ts). Counts the parallel ones too. */
  subagentsPerMessage?: number;
  /** The model of the sub-tasks, among those of the agent's account; absent =
   *  the agent's own model. */
  subagentModel?: string;
  /** May act on the user's computers — the PCs where Allkin Client is open
   *  on this server and lets agents act (computers-tool.ts, 2026-10-28):
   *  commands and files, each approved on a card. Absent = no. Only a human
   *  ticks it. `canUseComputerScreen` adds the screen (not served yet). */
  canUseComputers?: boolean;
  canUseComputerScreen?: boolean;
  /** The browser of the agent (browser-tool.ts, 2026-11-04): navigates and
   *  reads the web with a Chrome of its own on this machine; `canActInBrowser`
   *  adds the sequences of actions, each approved on a card. Absent = no. */
  canUseBrowser?: boolean;
  canActInBrowser?: boolean;
  /** Keeps a memory from one conversation to the next (agent-memory.ts, the
   *  memory tools, the list in its prompt) and searches its own past
   *  conversations. Absent = yes, for every agent, those from before the
   *  setting too (2026-10-18); a tool's agent never (resolveRights). */
  canRemember?: boolean;
  /** The review of a conversation once archived or compacted
   *  (memory-review.ts). Absent = yes; no effect without canRemember. */
  memoryReview?: boolean;
  /** Peut déléguer une tâche à un autre agent. Défaut (absent) = autorisé. */
  canTalkToAgents?: boolean;
  /** Restreint la délégation à ces agents précis. Absent = tous (le
   *  comportement d'origine, et celui de tout agent créé avant ce réglage) ;
   *  présent = exactement cette liste, vide comprise — une liste vide isole
   *  l'agent aussi sûrement que canTalkToAgents à faux. Sans effet si
   *  canTalkToAgents est faux : l'outil n'est alors pas monté du tout. */
  allowedAgentIds?: string[];
  /** May call on every agent, those created later included (2026-12-04): the
   *  list above is then not read — it is kept, and counts again once this is
   *  off. Only a human sets it; never brought by an import. No effect without
   *  canTalkToAgents. */
  canTalkToAllAgents?: boolean;
  /** Shows the exchanges with the other agents, and the commands that ran, in
   *  the thread. Display only: the server records and broadcasts them in every
   *  case. Shown when absent (2026-12-21), `false` hides them. */
  showAgentExchanges?: boolean;
  /** Shows the calls to the external services in the thread. Like
   *  showAgentExchanges: display only, no effect on the rights, shown when absent. */
  showServiceCalls?: boolean;
  /**
   * Auto-approbation des commandes, retenue d'une session à l'autre.
   *
   * C'est un affaiblissement réel et durable de la validation humaine : tant
   * qu'il est actif, aucune commande n'est soumise à l'utilisateur. Il ne se
   * décide donc que par un geste explicite, et l'interface l'annonce par un
   * bandeau d'alerte à chaque conversation — sans quoi on l'oublierait, et il
   * a été conçu pour être oublié le moins possible.
   */
  autoApproveAll?: boolean;
  /** The agents whose requests carry this agent's automatic approval
   *  (2026-12-18): a delegation from one of them, asked from a conversation
   *  where the user is (never an action, a task or another delegation), runs
   *  with `autoApproveAll` and `autoApproveCommands` as the agent's own
   *  conversations do. Absent = none: a delegation waits for the user on
   *  every command. Only a human sets it; never copied, exported nor imported. */
  autoApproveFrom?: string[];
  /** Profondeur de raisonnement du SDK — voir AgentSession. Deux champs plats
   *  plutôt qu'un objet : ils se règlent séparément et se lisent tels quels. */
  effort?: string;
  thinking?: string;
  /** Ids des connexions de services externes (services-store.ts) accordées à cet
   *  agent via l'outil call_external_service. */
  enabledServiceIds?: string[];
  /** Motifs de commandes (jokers `*`/`?`) que run_command exécute sans demander
   *  de validation humaine. Sans effet si canAdminSystem est faux — voir
   *  command-whitelist.ts pour la comparaison. */
  autoApproveCommands?: string[];
  /** The skills (competences, see skills-store.ts) this agent may load:
   *  installed ids, ticked by the user on its page. An id no longer installed
   *  is simply not mounted. */
  skillIds?: string[];

  /** Jeton du webhook d'upload de cet agent (voir server/webhook.ts) : quiconque
   *  le détient peut déposer un fichier dans son dossier Upload/, sans session
   *  web. Absent tant que l'utilisateur n'a pas ouvert le webhook depuis les
   *  réglages ; jamais modifiable par un agent. */
  webhookToken?: string;

  /** An agent switched off: it answers nobody — no conversation, no
   *  delegation, no action, no mission (the supervisor refuses,
   *  AgentDisabledError). The switch was the system agents' (2026-11-01);
   *  since they left (2026-11-14) nothing sets it any more — still honoured
   *  where an agent.json carries it. */
  disabled?: boolean;
  /** Agent dédié à un plugin (valeur = identifiant du plugin) : créé et tenu à
   *  jour par Allkin (plugin-agents.ts). Ni supprimable ni renommable à la
   *  main, sans aucun droit, et hors de portée des autres agents. */
  plugin?: string;
  /** Working folder of a plugin's agent, in place of <agent>/data: set by
   *  Allkin alone (plugin-agents.ts, manifest field `agent.workspace`). It
   *  lives outside the agent's folder and is not deleted with it. */
  dataDir?: string;
  job?: AgentJob;
  /** Id d'une catégorie (categories-store.ts). Absent = pas de catégorie. */
  categoryId?: string;
  /** What its archive used that this machine could not give when it was
   *  imported (server/agent-export.ts): see AgentAwaited. */
  awaited?: AgentAwaited;
}

/**
 * What an imported agent waits for (2026-10-22): the competences of its
 * archive that are not installed here, and the services it was allowed on
 * the machine it comes from — an import grants none. Its profile shows them
 * greyed, with what to do, until each one is there: a competence installed
 * and given to it, a service of the same provider granted to it. A display
 * aid, never a right: nothing is granted from this list.
 */
export interface AgentAwaited {
  skills?: { id: string; name: string }[];
  /** `id`: the connection's id on the machine it comes from. */
  services?: { id: string; provider: string; label: string }[];
}

const AWAITED_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** The list as it may be written: ids that are ids, names of a sane length. */
function cleanAwaited(raw: AgentAwaited | undefined): AgentAwaited | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const text = (value: unknown, fallback: string): string => (typeof value === "string" && value.trim() ? value.trim().slice(0, 100) : fallback);
  const skills = (Array.isArray(raw.skills) ? raw.skills : [])
    .filter((s) => s && typeof s.id === "string" && AWAITED_ID.test(s.id))
    .slice(0, 64)
    .map((s) => ({ id: s.id, name: text(s.name, s.id) }));
  const services = (Array.isArray(raw.services) ? raw.services : [])
    .filter((s) => s && typeof s.id === "string" && AWAITED_ID.test(s.id) && typeof s.provider === "string" && AWAITED_ID.test(s.provider))
    .slice(0, 64)
    .map((s) => ({ id: s.id, provider: s.provider, label: text(s.label, s.id) }));
  if (!skills.length && !services.length) return undefined;
  return { ...(skills.length ? { skills } : {}), ...(services.length ? { services } : {}) };
}

export interface SessionMeta {
  id: string;
  createdAt: string;
  updatedAt: string;
  title: string;
  /** "active" : session vivante, éligible au resume() du SDK. "closed" :
   *  session terminée, déplacée dans l'historique — un pur enregistrement,
   *  jamais reprise même si son id revient (voir archiveSession). */
  status: "active" | "closed";
  /** Nothing was ever written in it. Its title is then "": the interface
   *  names it in its own language. */
  empty: boolean;
}

// Utilisé pour valider tout identifiant (agentId/sessionId) reçu depuis une
// source non fiable (HTTP, WebSocket) avant de l'utiliser dans un chemin de
// fichier — évite toute traversée de répertoire (ex: agentId="../../etc").
// An agent's id is its folder since 2026-11-21: its name in small letters
// without accents, spaces kept (agentFolderName). Letters, digits, "-", "_"
// and single inner spaces are allowed; no dot, no slash — never a path.
const SAFE_ID_PATTERN = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}_ -]{0,62}[\p{L}\p{M}\p{N}_-])?$/u;

export function isValidId(id: string): boolean {
  return SAFE_ID_PATTERN.test(id);
}

export function agentDir(agentId: string): string {
  return join(AGENTS_DIR, agentId);
}

export function agentMetaPath(agentId: string): string {
  return join(agentDir(agentId), "agent.json");
}

export function agentClaudeMdPath(agentId: string): string {
  return join(agentDir(agentId), "CLAUDE.md");
}

export function agentSessionsDir(agentId: string): string {
  return join(agentDir(agentId), "sessions");
}

export function sessionFilePath(agentId: string, sessionId: string): string {
  return join(agentSessionsDir(agentId), `${sessionId}.jsonl`);
}

/** Sous-dossier de agentSessionsDir (et non un dossier voisin) : l'export/backup
 *  d'agent parcourt déjà sessions/ récursivement (agent-export.ts), les
 *  sessions archivées s'y retrouvent donc inclus sans rien changer là-bas. */
export function agentSessionsHistoryDir(agentId: string): string {
  return join(agentSessionsDir(agentId), "history");
}

export function sessionHistoryFilePath(agentId: string, sessionId: string): string {
  return join(agentSessionsHistoryDir(agentId), `${sessionId}.jsonl`);
}

/** Chemin réel d'une session, qu'elle soit encore active ou déjà archivée —
 *  à utiliser pour toute lecture par id (une session dont on ne connaît pas
 *  le statut a pu être refermée entre-temps). Retombe sur le chemin actif si
 *  la session n'existe nulle part : c'est celui qu'on veut au moment d'y
 *  écrire pour la toute première fois. */
export function resolveSessionFilePath(agentId: string, sessionId: string): string {
  const active = sessionFilePath(agentId, sessionId);
  if (existsSync(active)) return active;
  const archived = sessionHistoryFilePath(agentId, sessionId);
  return existsSync(archived) ? archived : active;
}

export function agentExists(agentId: string): boolean {
  return existsSync(agentMetaPath(agentId));
}

export function slugify(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "agent"
  );
}

/** Names no agent may take, whatever their case: an agent's name is its id,
 *  and these name something else where an agent id is expected — SHARE_SCOPE,
 *  the shared folder (see share.ts), and `allkin`, which is ~/.allkin in the
 *  routes of files (ALLKIN_SCOPE, see allkin-files.ts). */
const RESERVED_AGENT_NAMES = new Set(["share", "allkin"]);

/** The longest name of an agent (2026-11-21, the owner's rule). */
export const AGENT_NAME_MAX = 50;

/**
 * What an agent's name may hold (2026-11-21, the owner's rule): letters, small
 * or capital, accented ones included, digits, "-", "_" and spaces, 50
 * characters at most, a letter or a digit first and last but "-" or "_" —
 * the name is also an argument of the command (`allkin <name>`,
 * `allkin run <name>`), where a leading "-" would read as an option. Runs of spaces are kept as one, and none at either end.
 *
 * **The agent's folder is its name in small letters without accents**, the
 * spaces kept as they are (agentFolderName): "Générateur Image" lives in
 * `agents/generateur image/`, and that folder is the agent's id — the command
 * line (`allkin <id>`), its crontab lines and every reference carry it. Two agents never share a
 * folder, so two names that give the same one are one name: "Dev", "dev" and
 * "Dév" cannot live side by side. A name is kept composed (NFC).
 */
const AGENT_NAME_PATTERN = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}_ -]*[\p{L}\p{M}\p{N}_-])?$/u;

/** A typed name as it is kept: composed (NFC), every run of blanks one space,
 *  none at either end. */
function normalName(raw: string): string {
  return raw.normalize("NFC").replace(/\s+/gu, " ").trim();
}

/** Letters that carry no separable accent, written as their plain Latin form. */
const PLAIN_LETTERS: Record<string, string> = {
  "ß": "ss", "ẞ": "ss", "æ": "ae", "Æ": "ae", "œ": "oe", "Œ": "oe", "ø": "o", "Ø": "o",
  "ł": "l", "Ł": "l", "đ": "d", "Đ": "d", "ð": "d", "Ð": "d", "þ": "th", "Þ": "th", "ı": "i",
};

/**
 * The folder of an agent called `name` — its id: the name in small letters,
 * its accents taken off ("é" → "e", "ß" → "ss"), the spaces kept as they are
 * (the owner, 2026-11-21). Scripts without a small letter or an accent to
 * drop (Greek's accents aside) keep their letters.
 */
export function agentFolderName(name: string): string {
  return normalName(name)
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[ßẞæÆœŒøØłŁđĐðÐþÞı]/gu, (letter) => PLAIN_LETTERS[letter] ?? letter)
    .toLowerCase()
    .normalize("NFC");
}

/** Two names compared as the rule compares them: by the folder they give. */
export function nameKey(name: string): string {
  return agentFolderName(name);
}

/** The agent other than `selfId` whose folder `name` would take — or a
 *  folder of that name left without an agent: it would block the move. */
function nameTakenBy(name: string, selfId?: string): boolean {
  const key = nameKey(name);
  if (RESERVED_AGENT_NAMES.has(key)) return true;
  const self = selfId === undefined ? undefined : nameKey(selfId);
  ensureAgentsDir();
  return readdirSync(AGENTS_DIR, { withFileTypes: true }).some((entry) => {
    const id = nameKey(entry.name);
    if (id === self) return false;
    if (id === key) return true;
    const meta = entry.isDirectory() ? getAgent(entry.name) : undefined;
    return meta !== undefined && nameKey(meta.name) === key;
  });
}

/** A name no agent may take ("share", "allkin"), whatever its case. */
export function isReservedAgentName(name: string): boolean {
  return RESERVED_AGENT_NAMES.has(nameKey(name));
}

/** True when an agent other than `selfId` could not take `name`. */
export function agentNameTaken(name: string, selfId?: string): boolean {
  return nameTakenBy(normalName(name), selfId);
}

/**
 * The name typed for an agent, tidied (see normalName) — or an error saying
 * what is wrong: missing, too long, a character outside the rule, or giving
 * the folder of another agent (`selfId`: the agent being renamed, free to keep
 * its own folder — a change of case or of accents only). Every way a name is
 * typed comes through: the web interface, the CLI, the agents' create_agent
 * tool, an import's card.
 */
export function checkAgentName(raw: string, selfId?: string): string {
  const name = normalName(raw);
  if (!name) throw new Error(t("stores.agents.nameRequired"));
  if ([...name].length > AGENT_NAME_MAX) throw new Error(t("stores.agents.nameTooLong", { max: AGENT_NAME_MAX }));
  if (!AGENT_NAME_PATTERN.test(name) || !agentFolderName(name)) throw new Error(t("stores.agents.nameCharacters"));
  if (RESERVED_AGENT_NAMES.has(nameKey(name))) throw new Error(t("stores.agents.nameReserved", { name }));
  if (nameTakenBy(name, selfId)) throw new Error(t("stores.agents.nameTaken", { name }));
  return name;
}

/** True when `name` follows the rule (characters and length), taken or not. */
export function isAgentNameShape(name: string): boolean {
  return name === normalName(name) && [...name].length <= AGENT_NAME_MAX && AGENT_NAME_PATTERN.test(name);
}

/**
 * A name Allkin did not type itself (an archive, a model, an integration, an
 * agent of before the rule) made acceptable: composed, blanks one space,
 * every run of other characters (an apostrophe, a dot) a "-", what cannot
 * lead or end taken off, cut at the limit. Not checked against the other
 * agents: see uniqueAgentName.
 */
export function cleanAgentName(raw: string): string {
  const name = normalName(raw.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}_\s-]+/gu, "-"))
    .replace(/ ?-( ?-)* ?/g, "-")
    .replace(/^[^\p{L}\p{N}]+/u, "");
  return trimNameEnd([...name].slice(0, AGENT_NAME_MAX).join(""));
}

/** A name cut somewhere, its end made acceptable again. */
function trimNameEnd(name: string): string {
  return name.replace(/[\s_-]+$/u, "");
}

/** `base` (cleaned) if no other agent than `selfId` has its folder, else
 *  `base-2`, `base-3`… within the limit; "agent" when nothing is left of it. */
export function uniqueAgentName(raw: string, selfId?: string): string {
  const base = cleanAgentName(raw) || "agent";
  if (!nameTakenBy(base, selfId)) return base;
  for (let n = 2; ; n++) {
    const name = numberedAgentName(base, n);
    if (!nameTakenBy(name, selfId)) return name;
  }
}

/** `base-n`, cut so it stays within the limit. */
export function numberedAgentName(base: string, n: number): string {
  const suffix = `-${n}`;
  return `${trimNameEnd([...base].slice(0, AGENT_NAME_MAX - suffix.length).join(""))}${suffix}`;
}

/** The id an agent called `name` takes: its folder (agentFolderName). */
export function agentIdForName(name: string, _currentId?: string): string {
  return agentFolderName(name);
}

/* Ce gabarit ne dit volontairement rien des droits ni des validations : ces
   règles sont générées à chaque session à partir des droits réels de l'agent
   (agent-rights.ts) et injectées avant ce CLAUDE.md. Les écrire ici les rendrait
   fausses dès qu'un droit change, et effaçables par l'utilisateur. */
/**
 * Longueur maximale de la description d'un agent.
 *
 * C'est une **étiquette**, pas un rôle : elle sert à savoir à qui parler, dans
 * la liste des agents et dans l'annuaire injecté au prompt de chacun. Sans
 * plafond, elle finissait recopiée en entier dans le prompt de tous les autres
 * agents — un cas réel a coûté 3 750 caractères à chaque session de chaque
 * agent de l'installation. Le rôle, lui, s'écrit dans le CLAUDE.md, que
 * personne d'autre ne lit.
 *
 * Appliqué en deux temps, exprès : ici on tronque (jamais d'échec sur une
 * étiquette, y compris pour un agent créé par un autre agent ou restauré depuis
 * une archive), et les routes web refusent avec un message clair — l'humain qui
 * tape doit savoir pourquoi son texte ne passe pas, plutôt que de le retrouver
 * coupé sans explication.
 */
export const AGENT_DESCRIPTION_MAX = 300;

function agentDescription(raw: string | undefined): string {
  return (raw ?? "").trim().slice(0, AGENT_DESCRIPTION_MAX);
}

/** The role a new agent starts with: read and edited by the user, hence
 *  written in the language in force when the agent is created. */
function personaTemplate(name: string, description: string): string {
  return description
    ? t("stores.agents.persona", { name, description })
    : t("stores.agents.personaNoDescription", { name });
}

export function ensureAgentsDir(): void {
  ensureAllkinDir();
  if (!existsSync(AGENTS_DIR)) {
    mkdirSync(AGENTS_DIR, { mode: 0o700 });
  }
}

function writeAgentFiles(meta: AgentMeta, claudeMd: string): void {
  mkdirSync(agentDir(meta.id), { recursive: true, mode: 0o700 });
  mkdirSync(agentSessionsDir(meta.id), { recursive: true, mode: 0o700 });
  // Espace de travail libre de l'agent (voir agent-data.ts) — créé dès la
  // création de l'agent ; les agents déjà existants l'obtiennent au premier
  // accès via ensureAgentDataDir(), appelé par chaque opération data/.
  mkdirSync(join(agentDir(meta.id), "data"), { recursive: true, mode: 0o700 });
  writeFileSync(agentMetaPath(meta.id), JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });
  if (!existsSync(agentClaudeMdPath(meta.id))) {
    writeFileSync(agentClaudeMdPath(meta.id), claudeMd, { mode: 0o600 });
  }
}

/**
 * Ancien layout mono-agent : ~/.allkin/CLAUDE.md + history.jsonl à la racine
 * (d'avant la restructuration multi-agents). Déplacés vers agents/dennis/ la
 * première fois que le nouveau layout démarre. L'agent résultant n'a aucun
 * statut spécial — c'est un agent normal, comme les autres.
 */
export function migrateLegacyLayoutIfNeeded(): void {
  ensureAgentsDir();
  if (agentExists(MIGRATED_LEGACY_AGENT_ID)) return;
  if (!existsSync(LEGACY_CLAUDE_MD_PATH)) return;

  const meta: AgentMeta = {
    id: MIGRATED_LEGACY_AGENT_ID,
    name: "Dennis",
    description: "",
    createdAt: new Date().toISOString(),
  };
  mkdirSync(agentDir(meta.id), { recursive: true, mode: 0o700 });
  mkdirSync(agentSessionsDir(meta.id), { recursive: true, mode: 0o700 });
  // Comme pour tout agent créé normalement : le dossier data/ existe dès la
  // première seconde, pas au premier accès.
  mkdirSync(join(agentDir(meta.id), "data"), { recursive: true, mode: 0o700 });
  writeFileSync(agentMetaPath(meta.id), JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });
  renameSync(LEGACY_CLAUDE_MD_PATH, agentClaudeMdPath(meta.id));

  if (existsSync(LEGACY_HISTORY_PATH)) {
    const sessionId = createSessionId();
    renameSync(LEGACY_HISTORY_PATH, sessionFilePath(meta.id, sessionId));
  }
}

export function listAgents(): AgentMeta[] {
  ensureAgentsDir();
  return readdirSync(AGENTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => getAgent(entry.name))
    .filter((meta): meta is AgentMeta => meta !== undefined)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function getAgent(agentId: string): AgentMeta | undefined {
  try {
    return JSON.parse(readFileSync(agentMetaPath(agentId), "utf-8")) as AgentMeta;
  } catch {
    return undefined;
  }
}

export interface CreateAgentInput {
  name: string;
  description?: string;
  model?: string;
  /** The AI account; absent = the one in use, pinned (see AgentMeta.accountId). */
  accountId?: string;
  canAdminSystem?: boolean;
  canReadSystem?: boolean;
  canManageAgents?: boolean;
  canTalkToAgents?: boolean;
  allowedAgentIds?: string[];
  /** Every agent, whatever the list (a copy keeps it; see AgentMeta). */
  canTalkToAllAgents?: boolean;
  showAgentExchanges?: boolean;
  /** Shows the calls to the external services in the thread. Like
   *  showAgentExchanges: display only, no effect on the rights, shown when absent. */
  showServiceCalls?: boolean;
  autoApproveAll?: boolean;
  /** Profondeur de raisonnement du SDK — voir AgentSession. Deux champs plats
   *  plutôt qu'un objet : ils se règlent séparément et se lisent tels quels. */
  effort?: string;
  thinking?: string;
  /** Peut poser des tâches planifiées (schedule-tool.ts) : réveiller un agent
   *  à intervalle régulier. Sans ce droit, l'outil n'est pas monté — et l'agent
   *  n'a alors aucun moyen de planifier quoi que ce soit. */
  canSchedule?: boolean;
  canBrowseWeb?: boolean;
  /** Absent = the default, yes; false is written. */
  canRemember?: boolean;
  servicesReadOnly?: boolean;
  enabledServiceIds?: string[];
  autoApproveCommands?: string[];
  skillIds?: string[];
  job?: AgentJob;
  categoryId?: string;
  /** Réservé aux agents de plugin (plugin-agents.ts). */
  plugin?: string;
  /** An id set by the caller (an integration's agent, whose id is its integration's). */
  id?: string;
  /** CLAUDE.md initial. À défaut, le gabarit générique ci-dessus. */
  claudeMd?: string;
}

/** The account a new agent is pinned to: the one asked, else the one in use. */
function defaultAccountId(input: CreateAgentInput): string | undefined {
  return input.accountId || readConfig().activeAccountId || undefined;
}

/** `origin`: how the agent came, for the journal — a copy of another (a
 *  tool's agent says so by itself; an import goes through restoreAgent). */
export function createAgent(input: CreateAgentInput, origin: { via?: "duplicate" | "starter"; copyOf?: string } = {}): AgentMeta {
  ensureAgentsDir();
  // A plugin's agent takes the name its plugin gives: made acceptable and
  // free, not refused. Its id is its integration's (others refer to it by
  // it): the one agent whose folder does not carry its name.
  const name = input.plugin ? uniqueAgentName(input.name) : checkAgentName(input.name);
  if (input.id && (!isValidId(input.id) || RESERVED_AGENT_NAMES.has(input.id.toLowerCase()))) throw new Error(t("stores.agents.invalidId", { id: input.id }));
  if (input.id && agentExists(input.id)) throw new Error(t("stores.agents.exists", { id: input.id }));

  // Les droits ne sont écrits que lorsqu'ils portent quelque chose : un
  // agent.json d'agent ordinaire reste aussi court qu'avant, et l'absence de
  // clé se lit sans ambiguïté comme « rien accordé ». Seule exception,
  // canTalkToAgents : son défaut implicite étant « autorisé », il faut l'écrire
  // pour pouvoir le refuser.
  const accountId = defaultAccountId(input);
  const meta: AgentMeta = {
    // Every other agent's folder is its name (2026-11-21).
    id: input.id ?? agentFolderName(name),
    name,
    description: agentDescription(input.description),
    model: input.model,
    ...(accountId ? { accountId } : {}),
    createdAt: new Date().toISOString(),
    ...(input.canAdminSystem ? { canAdminSystem: true } : {}),
    ...(input.canReadSystem ? { canReadSystem: true } : {}),
    ...(input.canManageAgents ? { canManageAgents: true } : {}),
    ...(input.canTalkToAgents === false ? { canTalkToAgents: false } : {}),
    // Like canTalkToAgents: allowed when absent, so only a refusal is written.
    ...(input.canRemember === false ? { canRemember: false } : {}),
    ...(input.allowedAgentIds ? { allowedAgentIds: input.allowedAgentIds } : {}),
    ...(input.canTalkToAllAgents ? { canTalkToAllAgents: true } : {}),
    // Shown when absent (2026-12-21): only a refusal is written.
    ...(input.showAgentExchanges === false ? { showAgentExchanges: false } : {}),
    ...(input.showServiceCalls === false ? { showServiceCalls: false } : {}),
    ...(input.autoApproveAll ? { autoApproveAll: true } : {}),
    // Only what the worker takes (reasoning.ts): a tool's manifest may say anything.
    ...(cleanEffort(input.effort) ? { effort: input.effort } : {}),
    ...(cleanThinking(input.thinking) ? { thinking: input.thinking } : {}),
    ...(input.canSchedule ? { canSchedule: true } : {}),
    ...(input.canBrowseWeb ? { canBrowseWeb: true } : {}),
    ...(input.servicesReadOnly ? { servicesReadOnly: true } : {}),
    ...(input.enabledServiceIds?.length ? { enabledServiceIds: input.enabledServiceIds } : {}),
    ...(input.skillIds?.length ? { skillIds: input.skillIds } : {}),
    ...(input.autoApproveCommands?.length ? { autoApproveCommands: input.autoApproveCommands } : {}),
    ...(input.job ? { job: input.job } : {}),
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
    ...(input.plugin ? { plugin: input.plugin } : {}),
  };

  writeAgentFiles(meta, input.claudeMd?.trim() ? input.claudeMd : personaTemplate(meta.name, meta.description));
  logEvent("agent.created", {
    target: { kind: "agent", id: meta.id, name: meta.name },
    data: {
      ...(input.plugin ? { via: "tool", plugin: input.plugin } : origin.via ? { via: origin.via } : {}),
      ...(origin.copyOf ? { copyOf: origin.copyOf } : {}),
    },
  });
  return meta;
}

/**
 * What a plugin decides for its agent, and nobody else: its working folder
 * and whether it reads the web. Written as it is — updateAgent() would refuse
 * both, a plugin's agent having no right anyone can change.
 */
export function setPluginAgentSetup(agentId: string, setup: { dataDir?: string; canBrowseWeb: boolean }): void {
  const current = getAgent(agentId);
  if (!current?.plugin) return;
  if (current.dataDir === setup.dataDir && Boolean(current.canBrowseWeb) === setup.canBrowseWeb) return;
  const { dataDir: _old, canBrowseWeb: _web, ...rest } = current;
  const updated: AgentMeta = {
    ...rest,
    ...(setup.dataDir ? { dataDir: setup.dataDir } : {}),
    ...(setup.canBrowseWeb ? { canBrowseWeb: true } : {}),
  };
  writeFileSync(agentMetaPath(agentId), JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
}

/**
 * The name a plugin gives its agent, and its description when asked: written
 * as they are, since updateAgent() keeps the name of a protected agent. The
 * name follows the manifest at every sync (a tool renamed renames its agent,
 * 2026-10-12); the description only when the plugin is installed or updated,
 * the user being free to change it on the Agent page in between.
 */
export function setPluginAgentIdentity(agentId: string, identity: { name: string; description?: string }): void {
  const current = getAgent(agentId);
  if (!current?.plugin) return;
  const name = identity.name.trim() ? uniqueAgentName(identity.name, agentId) : current.name;
  const description = identity.description !== undefined ? agentDescription(identity.description) : current.description;
  if (current.name === name && current.description === description) return;
  const updated: AgentMeta = { ...current, name, description };
  writeFileSync(agentMetaPath(agentId), JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
}

export interface RestoreAgentInput {
  meta: Partial<AgentMeta> & { name: string };
  claudeMd: string;
  /** Added to the journal's line of its creation: codes and figures only. */
  journal?: Record<string, string | number>;
}

/**
 * Reconstruit un agent depuis des métadonnées importées (export d'un autre
 * agent, ou d'une installation antérieure). L'id du fichier importé n'est
 * jamais repris : un id est régénéré à partir du nom (même règle qu'à la
 * création), and the `builtin` marker of an older Allkin's system agent is
 * never carried over (retired.ts removes the agents that still hold it).
 */
export function restoreAgent(input: RestoreAgentInput): AgentMeta {
  ensureAgentsDir();
  // An archive or a backup may come from before the rule on names, or bring
  // the name of an agent of this machine: made acceptable, then free.
  if (!(input.meta.name ?? "").trim()) throw new Error(t("stores.agents.nameRequired"));
  const name = uniqueAgentName(input.meta.name);

  const meta: AgentMeta = {
    // The folder is the name in small letters without accents (2026-11-21).
    id: agentFolderName(name),
    name,
    description: agentDescription(input.meta.description),
    model: input.meta.model,
    // Settled by the import (agent-export.ts): a known account, else the one in use.
    ...(input.meta.accountId ? { accountId: input.meta.accountId } : {}),
    createdAt: input.meta.createdAt ?? new Date().toISOString(),
    ...(input.meta.canAdminSystem ? { canAdminSystem: true } : {}),
    ...(input.meta.canReadSystem ? { canReadSystem: true } : {}),
    ...(input.meta.canManageAgents ? { canManageAgents: true } : {}),
    ...(input.meta.canTalkToAgents === false ? { canTalkToAgents: false } : {}),
    ...(input.meta.allowedAgentIds ? { allowedAgentIds: input.meta.allowedAgentIds } : {}),
    ...(input.meta.showAgentExchanges === false ? { showAgentExchanges: false } : {}),
    ...(input.meta.showServiceCalls === false ? { showServiceCalls: false } : {}),
    ...(input.meta.autoApproveAll ? { autoApproveAll: true } : {}),
    // Only what the worker takes (reasoning.ts): an archive may come from another version.
    ...(cleanEffort(input.meta.effort) ? { effort: input.meta.effort } : {}),
    ...(cleanThinking(input.meta.thinking) ? { thinking: input.meta.thinking } : {}),
    ...(input.meta.canSchedule ? { canSchedule: true } : {}),
    ...(input.meta.canBrowseWeb ? { canBrowseWeb: true } : {}),
    ...(input.meta.canUseSubagents ? { canUseSubagents: true } : {}),
    ...(input.meta.canUseComputers ? { canUseComputers: true } : {}),
    ...(input.meta.canUseComputers && input.meta.canUseComputerScreen ? { canUseComputerScreen: true } : {}),
    ...(input.meta.canUseBrowser ? { canUseBrowser: true } : {}),
    ...(input.meta.canUseBrowser && input.meta.canActInBrowser ? { canActInBrowser: true } : {}),
    ...(input.meta.servicesReadOnly ? { servicesReadOnly: true } : {}),
    ...(input.meta.enabledServiceIds?.length ? { enabledServiceIds: input.meta.enabledServiceIds } : {}),
    ...(input.meta.skillIds?.length ? { skillIds: input.meta.skillIds } : {}),
    ...(input.meta.autoApproveCommands?.length ? { autoApproveCommands: input.meta.autoApproveCommands } : {}),
    ...(input.meta.job ? { job: input.meta.job } : {}),
    // What it refused itself stays refused: a restriction widens nothing.
    ...(input.meta.canRemember === false ? { canRemember: false } : {}),
    ...(input.meta.memoryReview === false ? { memoryReview: false } : {}),
  };
  const awaited = cleanAwaited(input.meta.awaited);
  if (awaited) meta.awaited = awaited;

  writeAgentFiles(meta, input.claudeMd.trim() ? input.claudeMd : personaTemplate(meta.name, meta.description));
  logEvent("agent.created", { target: { kind: "agent", id: meta.id, name: meta.name }, data: { via: "import", ...input.journal } });
  return meta;
}

/** Drops one entry of what an imported agent waits for (AgentAwaited), when
 *  the user no longer wants it: the competence or the service of that id. */
export function forgetAwaited(agentId: string, kind: "skill" | "service", id: string): AgentMeta {
  const current = getAgent(agentId);
  if (!current) throw new Error(t("stores.agents.unknown", { id: agentId }));
  const awaited = cleanAwaited({
    skills: (current.awaited?.skills ?? []).filter((s) => kind !== "skill" || s.id !== id),
    services: (current.awaited?.services ?? []).filter((s) => kind !== "service" || s.id !== id),
  });
  const updated: AgentMeta = { ...current };
  if (awaited) updated.awaited = awaited;
  else delete updated.awaited;
  writeFileSync(agentMetaPath(agentId), JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
  return updated;
}

/** Champs de droits, isolés du reste : ce sont les seuls qu'un appelant non
 *  humain (outil d'agent) n'a jamais le droit de toucher — voir updateAgent. */
export interface AgentRightsPatch {
  canAdminSystem?: boolean;
  canUseComputers?: boolean;
  canUseComputerScreen?: boolean;
  canUseBrowser?: boolean;
  canActInBrowser?: boolean;
  canUseSubagents?: boolean;
  subagentsPerMessage?: number;
  /** "" = the agent's own model. */
  subagentModel?: string;
  canReadSystem?: boolean;
  canManageAgents?: boolean;
  canTalkToAgents?: boolean;
  canRemember?: boolean;
  memoryReview?: boolean;
  /** Liste = restreindre à ces agents ; `null` = retirer la restriction (tous),
   *  comme categoryId ; absent = ne pas toucher au réglage existant. */
  allowedAgentIds?: string[] | null;
  canTalkToAllAgents?: boolean;
  showAgentExchanges?: boolean;
  /** Shows the calls to the external services in the thread. Like
   *  showAgentExchanges: display only, no effect on the rights, shown when absent. */
  showServiceCalls?: boolean;
  autoApproveAll?: boolean;
  /** See AgentMeta.autoApproveFrom. */
  autoApproveFrom?: string[];
  /** Profondeur de raisonnement du SDK — voir AgentSession. Deux champs plats
   *  plutôt qu'un objet : ils se règlent séparément et se lisent tels quels. */
  effort?: string;
  thinking?: string;
  /** Peut poser des tâches planifiées (schedule-tool.ts) : réveiller un agent
   *  à intervalle régulier. Sans ce droit, l'outil n'est pas monté — et l'agent
   *  n'a alors aucun moyen de planifier quoi que ce soit. */
  canSchedule?: boolean;
  canBrowseWeb?: boolean;
  servicesReadOnly?: boolean;
  enabledServiceIds?: string[];
  autoApproveCommands?: string[];
  /** The skills (competences) the agent may load — see skills-store.ts. A
   *  right like the others: only a human ticks one, never an agent's tool. */
  skillIds?: string[];
}

export interface UpdateAgentInput extends AgentRightsPatch {
  name?: string;
  description?: string;
  model?: string;
  /** The AI account; "" or null = back to the account in use. */
  accountId?: string | null;
  /** Id d'une catégorie, "" ou null pour retirer l'agent de sa catégorie. */
  categoryId?: string | null;
}

export interface UpdateAgentOptions {
  /** Vrai seulement pour les appels venant de l'interface web ou de la CLI,
   *  c'est-à-dire d'un humain. Les outils exposés aux agents appellent sans, et
   *  leurs modifications de droits sont alors ignorées silencieusement — un
   *  agent ne peut ni se promouvoir, ni promouvoir un autre agent. */
  allowRightsChange?: boolean;
}

export function updateAgent(agentId: string, patch: UpdateAgentInput, options: UpdateAgentOptions = {}): AgentMeta {
  const current = getAgent(agentId);
  if (!current) throw new Error(t("stores.agents.unknown", { id: agentId }));

  // The reasoning depth as the worker takes it (reasoning.ts): "" is the SDK's
  // default, written as nothing; a value the worker would drop changes nothing.
  const effort = cleanEffort(patch.effort);
  const thinking = cleanThinking(patch.thinking);
  const reasoning = {
    effort: effort === undefined ? current.effort : effort || undefined,
    thinking: thinking === undefined ? current.thinking : thinking || undefined,
  };

  // Les droits tels qu'ils seront écrits : le `null` accepté en entrée (effacer
  // la restriction) a déjà été traduit en « clé absente » ci-dessous.
  // Un agent de plugin n'a aucun droit, et personne ne peut lui en donner :
  // seuls son modèle et sa profondeur de raisonnement se règlent.
  const rights: Omit<AgentRightsPatch, "allowedAgentIds"> & { allowedAgentIds?: string[] } =
    options.allowRightsChange && current.plugin
      ? {
          canAdminSystem: current.canAdminSystem,
          canReadSystem: current.canReadSystem,
          canManageAgents: current.canManageAgents,
          canTalkToAgents: current.canTalkToAgents,
          canRemember: current.canRemember,
          memoryReview: current.memoryReview,
          allowedAgentIds: current.allowedAgentIds,
          canTalkToAllAgents: current.canTalkToAllAgents,
          // Display only, not a right: set from its conversation like any agent's.
          showAgentExchanges: patch.showAgentExchanges ?? current.showAgentExchanges,
          showServiceCalls: patch.showServiceCalls ?? current.showServiceCalls,
          canSchedule: current.canSchedule,
          canBrowseWeb: current.canBrowseWeb,
          canUseSubagents: current.canUseSubagents,
          subagentsPerMessage: current.subagentsPerMessage,
          subagentModel: current.subagentModel,
          canUseComputers: current.canUseComputers,
          canUseComputerScreen: current.canUseComputerScreen,
          canUseBrowser: current.canUseBrowser,
          canActInBrowser: current.canActInBrowser,
          servicesReadOnly: current.servicesReadOnly,
          enabledServiceIds: current.enabledServiceIds,
          autoApproveCommands: current.autoApproveCommands,
          autoApproveFrom: current.autoApproveFrom,
          skillIds: current.skillIds,
          ...reasoning,
        }
      : options.allowRightsChange
    ? {
        canAdminSystem: patch.canAdminSystem ?? current.canAdminSystem,
        canReadSystem: patch.canReadSystem ?? current.canReadSystem,
        canManageAgents: patch.canManageAgents ?? current.canManageAgents,
        canTalkToAgents: patch.canTalkToAgents ?? current.canTalkToAgents,
        canRemember: patch.canRemember ?? current.canRemember,
        memoryReview: patch.memoryReview ?? current.memoryReview,
        // null efface la restriction (retour à « tous »), absent la laisse en
        // place : sans cette distinction, on ne pourrait plus jamais rouvrir un
        // agent qu'on a restreint une fois.
        allowedAgentIds:
          patch.allowedAgentIds !== undefined ? (patch.allowedAgentIds ?? undefined) : current.allowedAgentIds,
        canTalkToAllAgents: patch.canTalkToAllAgents ?? current.canTalkToAllAgents,
        showAgentExchanges: patch.showAgentExchanges ?? current.showAgentExchanges,
        showServiceCalls: patch.showServiceCalls ?? current.showServiceCalls,
        autoApproveAll: patch.autoApproveAll ?? current.autoApproveAll,
        ...reasoning,
        canSchedule: patch.canSchedule ?? current.canSchedule,
        canBrowseWeb: patch.canBrowseWeb ?? current.canBrowseWeb,
        canUseSubagents: patch.canUseSubagents ?? current.canUseSubagents,
        subagentsPerMessage: patch.subagentsPerMessage ?? current.subagentsPerMessage,
        subagentModel: patch.subagentModel !== undefined ? patch.subagentModel.trim() || undefined : current.subagentModel,
        canUseComputers: patch.canUseComputers ?? current.canUseComputers,
        canUseComputerScreen: patch.canUseComputerScreen ?? current.canUseComputerScreen,
        canUseBrowser: patch.canUseBrowser ?? current.canUseBrowser,
        canActInBrowser: patch.canActInBrowser ?? current.canActInBrowser,
        servicesReadOnly: patch.servicesReadOnly ?? current.servicesReadOnly,
        enabledServiceIds: patch.enabledServiceIds ?? current.enabledServiceIds,
        autoApproveCommands: patch.autoApproveCommands ?? current.autoApproveCommands,
        // An empty list is written as nothing: no agent carries the approval.
        autoApproveFrom:
          patch.autoApproveFrom !== undefined
            ? patch.autoApproveFrom.filter((id) => id !== agentId).length
              ? [...new Set(patch.autoApproveFrom.filter((id) => id !== agentId))]
              : undefined
            : current.autoApproveFrom,
        skillIds: patch.skillIds ?? current.skillIds,
      }
    : {
        canAdminSystem: current.canAdminSystem,
        canReadSystem: current.canReadSystem,
        canManageAgents: current.canManageAgents,
        canTalkToAgents: current.canTalkToAgents,
        canRemember: current.canRemember,
        memoryReview: current.memoryReview,
        allowedAgentIds: current.allowedAgentIds,
        canTalkToAllAgents: current.canTalkToAllAgents,
        showAgentExchanges: current.showAgentExchanges,
        canSchedule: current.canSchedule,
        canBrowseWeb: current.canBrowseWeb,
        canUseSubagents: current.canUseSubagents,
        subagentsPerMessage: current.subagentsPerMessage,
        subagentModel: current.subagentModel,
        canUseComputers: current.canUseComputers,
        canUseComputerScreen: current.canUseComputerScreen,
        canUseBrowser: current.canUseBrowser,
        canActInBrowser: current.canActInBrowser,
        servicesReadOnly: current.servicesReadOnly,
        enabledServiceIds: current.enabledServiceIds,
        autoApproveCommands: current.autoApproveCommands,
        autoApproveFrom: current.autoApproveFrom,
        skillIds: current.skillIds,
      };

  const updated: AgentMeta = {
    ...current,
    // An integration's agent keeps its name: it follows its integration's manifest.
    // Its own name stays free for it: "Dev" may become "dev" (agent-rename.ts moves the folder).
    name: patch.name !== undefined && !isProtectedAgent(current) && patch.name.trim() ? checkAgentName(patch.name, agentId) : current.name,
    description: patch.description !== undefined ? agentDescription(patch.description) : current.description,
    model: patch.model !== undefined ? (patch.model.trim() || undefined) : current.model,
    accountId: patch.accountId !== undefined ? patch.accountId || undefined : current.accountId,
    categoryId: patch.categoryId !== undefined ? patch.categoryId || undefined : current.categoryId,
    // Nothing switches an agent off any more: the switch was the system
    // agents' (2026-11-01), gone with them on 2026-11-14 — an agent the user
    // does not want is deleted.
    disabled: current.disabled,
    ...rights,
  };
  writeFileSync(agentMetaPath(agentId), JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
  // Every path that changes what an agent may do comes through here: the journal says so.
  journalAgentChanges(current, updated);
  return updated;
}

/**
 * Écrit (ou efface) le jeton de webhook d'un agent. Séparé de updateAgent, qui
 * est l'API offerte à l'interface de configuration : ce jeton est un secret,
 * il ne se règle pas dans le même formulaire que le reste et ne doit pas
 * pouvoir être posé par un patch générique venu du réseau.
 */
export function setAgentWebhookToken(agentId: string, token: string | undefined): AgentMeta {
  const current = getAgent(agentId);
  if (!current) throw new Error(t("stores.agents.unknown", { id: agentId }));
  const updated: AgentMeta = { ...current };
  if (token) updated.webhookToken = token;
  else delete updated.webhookToken;
  writeFileSync(agentMetaPath(agentId), JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
  return updated;
}

/**
 * A new agent made from an existing one: its role (CLAUDE.md), description,
 * model, rights, services and category — not its conversations, its files nor
 * its history, which belong to the work it did. Named "<name> copy", with a
 * number when that name is taken. A built-in agent's copy is an ordinary agent; a plugin's agent is
 * not copied (it belongs to its plugin).
 */
export function duplicateAgent(sourceId: string): AgentMeta {
  const source = getAgent(sourceId);
  if (!source) throw new Error(t("stores.agents.unknown", { id: sourceId }));
  if (source.plugin) throw new Error(t("stores.agents.duplicatePlugin"));
  // The words of the copy come from the language; the result follows the rule.
  let name = cleanAgentName(t("stores.agents.copyName", { name: source.name }));
  for (let n = 2; agentNameTaken(name) || !name; n++) name = cleanAgentName(t("stores.agents.copyNameN", { name: source.name, n }));
  const { id: _id, createdAt: _createdAt, plugin: _plugin, name: _name, ...rest } = source as AgentMeta & Record<string, unknown>;
  const copyable = rest as Partial<CreateAgentInput>;
  return createAgent(
    {
      ...(copyable as Omit<CreateAgentInput, "name">),
      name,
      description: source.description,
      claudeMd: readAgentClaudeMd(sourceId),
    },
    { via: "duplicate", copyOf: source.name },
  );
}

export function readAgentClaudeMd(agentId: string): string {
  return readFileSync(agentClaudeMdPath(agentId), "utf-8");
}

export function writeAgentClaudeMd(agentId: string, content: string): void {
  writeFileSync(agentClaudeMdPath(agentId), content, { mode: 0o600 });
}

/**
 * Deletion, for good. The refusal to delete an integration's agent is set
 * here, not in the callers: every way of deleting comes through (the web
 * interface, the CLI, the remove_agent tool of an administrator agent).
 */
/** Neither removed nor renamed by hand: the agent of an integration. */
export function isProtectedAgent(meta: AgentMeta | undefined): boolean {
  return Boolean(meta?.plugin);
}

/** `retired`: a system agent of an older Allkin, taken away at the start of
 *  the server (retired.ts) — the journal's line says so. */
export function removeAgent(agentId: string, options: { byPlugin?: boolean; retired?: boolean } = {}): void {
  const meta = getAgent(agentId);
  if (!meta) {
    throw new Error(t("stores.agents.unknown", { id: agentId }));
  }
  // L'agent d'un plugin part avec lui (désinstallation, plugin-agents.ts), et
  // seulement ainsi.
  if (meta.plugin && !options.byPlugin) {
    throw new Error(t("stores.agents.pluginOwned", { name: meta.name, plugin: meta.plugin }));
  }
  // Its line stays when everything else of it goes: the name it had.
  logEvent("agent.deleted", {
    target: { kind: "agent", id: agentId, name: meta.name },
    data: options.byPlugin ? { via: "tool", plugin: meta.plugin ?? null } : options.retired ? { via: "system" } : {},
  });
  // Its workshop's repository (agent-workshop.ts) leaves the list with it.
  removeAgentRepo(agentId);
  rmSync(agentDir(agentId), { recursive: true, force: true });
  /* The agents whose approval its requests carried forget it: an agent
     created later under the same name (the same folder) must not find it. */
  for (const other of listAgents()) {
    if (other.autoApproveFrom?.includes(agentId)) {
      updateAgent(other.id, { autoApproveFrom: other.autoApproveFrom.filter((id) => id !== agentId) }, { allowRightsChange: true });
    }
  }
}

/** Un vrai UUID, pas juste un id opaque : c'est ce que exige `sessionId`/
 *  `resume` côté SDK (voir runtime/agent-session.ts) pour épingler puis
 *  reprendre la mémoire d'une session après un redémarrage du worker. */
export function createSessionId(): string {
  return randomUUID();
}

/** The longest name a session carries, given or taken from its first message. */
export const SESSION_TITLE_MAX = 80;

function sessionTitle(events: HistoryEvent[]): string {
  // The name the user gave it, when there is one: the latest wins.
  const given = events.filter((e) => e.type === "session_title").at(-1)?.text;
  if (given) return given.slice(0, SESSION_TITLE_MAX);
  const first = events.find((e) => e.type === "session_start" || e.type === "user_message");
  const text = first?.context ?? first?.text ?? "";
  return text.slice(0, SESSION_TITLE_MAX);
}

function listSessionFiles(dir: string, status: SessionMeta["status"]): SessionMeta[] {
  if (!existsSync(dir)) return [];

  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => {
      const id = f.slice(0, -".jsonl".length);
      const path = join(dir, f);
      const stat = statSync(path);
      const events = readHistory(path);
      return {
        id,
        createdAt: stat.birthtime.toISOString(),
        updatedAt: stat.mtime.toISOString(),
        title: sessionTitle(events),
        status,
        empty: events.length === 0,
      };
    });
}

/** Sessions actives et archivées confondues, triées de la plus récente à la
 *  plus ancienne — c'est ce qui alimente le fil unifié et la page Historique.
 *  Le statut de chaque session dit si elle peut encore recevoir un message
 *  (active) ou si elle n'est plus qu'un enregistrement (closed). */
export function listSessions(agentId: string): SessionMeta[] {
  return [
    ...listSessionFiles(agentSessionsDir(agentId), "active"),
    ...listSessionFiles(agentSessionsHistoryDir(agentId), "closed"),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export interface AgentLastMessage {
  sessionId: string;
  role: "user" | "agent";
  text: string;
  timestamp: string;
}

/** Garde-fou de transport : inutile d'envoyer des réponses entières pour la
 *  page d'accueil. Volontairement large — c'est le client qui nettoie la
 *  syntaxe Markdown puis coupe à la longueur d'affichage. Tronquer court ici
 *  couperait en pleine syntaxe et laisserait des « ### » orphelins. */
const LAST_MESSAGE_EXCERPT = 600;

/**
 * Dernier message échangé avec un agent, toutes sessions confondues.
 *
 * Les sessions sont parcourues de la plus récente à la plus ancienne et on
 * s'arrête au premier message trouvé : une session fraîchement créée (donc
 * encore vide) ne doit pas masquer la dernière conversation réelle.
 *
 * Contrairement à listSessions(), on ne parse pas systématiquement tous les
 * historiques — seulement ceux nécessaires pour trouver un message.
 */
function sessionFileRefs(dir: string): Array<{ id: string; path: string; mtime: number }> {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => {
      const path = join(dir, f);
      return { id: f.slice(0, -".jsonl".length), path, mtime: statSync(path).mtimeMs };
    });
}

export function lastAgentMessage(agentId: string): AgentLastMessage | null {
  const sessions = [
    ...sessionFileRefs(agentSessionsDir(agentId)),
    ...sessionFileRefs(agentSessionsHistoryDir(agentId)),
  ].sort((a, b) => b.mtime - a.mtime);

  for (const session of sessions) {
    const events = readHistory(session.path);
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event.type !== "user_message" && event.type !== "assistant_message") continue;
      const text = event.text ?? "";
      return {
        sessionId: session.id,
        role: event.type === "user_message" ? "user" : "agent",
        text: text.slice(0, LAST_MESSAGE_EXCERPT),
        timestamp: event.timestamp,
      };
    }
  }
  return null;
}

/* ---- Délégations ---------------------------------------------------------
   Une délégation ouvre une vraie session sur l'agent cible. Son fichier était
   conservé indéfiniment et apparaissait dans la liste des sessions comme une
   conversation que l'utilisateur n'a jamais ouverte. On le supprime désormais
   après usage — mais sans rien perdre : l'échange est recopié ici, dans un
   journal dédié, pour rester consultable depuis la page Historique. */

export interface DelegationRecord {
  /** Agent qui a demandé le travail. */
  originAgentId: string;
  requestedAt: string;
  /** Ce qui a été demandé, et ce que l'agent a répondu. */
  request: string;
  response: string;
}

export function delegationLogPath(agentId: string): string {
  return join(agentDir(agentId), "delegations.jsonl");
}

export function appendDelegationRecord(agentId: string, record: DelegationRecord): void {
  try {
    mkdirSync(agentDir(agentId), { recursive: true, mode: 0o700 });
    appendFileSync(delegationLogPath(agentId), JSON.stringify(record) + "\n", { mode: 0o600 });
  } catch {
    // L'archivage ne doit jamais faire échouer une délégation en cours.
  }
}

export function readDelegationRecords(agentId: string): DelegationRecord[] {
  let raw: string;
  try {
    raw = readFileSync(delegationLogPath(agentId), "utf-8");
  } catch {
    return [];
  }
  const records: DelegationRecord[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as DelegationRecord);
    } catch {
      // ligne corrompue, ignorée (même politique que readHistory)
    }
  }
  return records;
}

/* ---- Messages marqués -----------------------------------------------------
   Un drapeau pointe un message précis d'une session (agent ou utilisateur),
   identifié par son horodatage — les événements d'historique n'ont pas
   d'identifiant propre, et le journal étant append-only, l'horodatage d'un
   message ne change jamais. */

export interface FlaggedResponse {
  id: string;
  sessionId: string;
  /** Horodatage de l'événement user_message/assistant_message visé. */
  messageTimestamp: string;
  /** Extrait figé, pour afficher le sommaire sans relire tous les historiques. */
  excerpt: string;
  createdAt: string;
}

export function flagsPath(agentId: string): string {
  return join(agentDir(agentId), "flags.json");
}

export function readFlags(agentId: string): FlaggedResponse[] {
  try {
    const parsed = JSON.parse(readFileSync(flagsPath(agentId), "utf-8"));
    return Array.isArray(parsed) ? (parsed as FlaggedResponse[]) : [];
  } catch {
    return [];
  }
}

function writeFlags(agentId: string, flags: FlaggedResponse[]): void {
  mkdirSync(agentDir(agentId), { recursive: true, mode: 0o700 });
  writeFileSync(flagsPath(agentId), JSON.stringify(flags, null, 2) + "\n", { mode: 0o600 });
}

const FLAG_EXCERPT_MAX = 160;

/** Pose ou retire le drapeau d'une réponse. Renvoie l'état résultant. */
export function toggleFlag(
  agentId: string,
  sessionId: string,
  messageTimestamp: string,
  excerpt: string
): { flagged: boolean; flags: FlaggedResponse[] } {
  const flags = readFlags(agentId);
  const index = flags.findIndex((f) => f.sessionId === sessionId && f.messageTimestamp === messageTimestamp);

  if (index >= 0) {
    flags.splice(index, 1);
    writeFlags(agentId, flags);
    return { flagged: false, flags };
  }

  flags.push({
    id: createSessionId(),
    sessionId,
    messageTimestamp,
    excerpt: excerpt.slice(0, FLAG_EXCERPT_MAX),
    createdAt: new Date().toISOString(),
  });
  writeFlags(agentId, flags);
  return { flagged: true, flags };
}

export function createSession(agentId: string): string {
  const id = createSessionId();
  mkdirSync(agentSessionsDir(agentId), { recursive: true, mode: 0o700 });
  writeFileSync(sessionFilePath(agentId, id), "", { mode: 0o600 });
  return id;
}

export function removeSession(agentId: string, sessionId: string): void {
  rmSync(sessionFilePath(agentId, sessionId), { force: true });
}

/**
 * Termine une session active en la déplaçant dans l'historique : son contenu
 * reste consultable (page Historique, export d'agent) mais elle sort du jeu
 * tant qu'elle n'a pas été explicitement réactivée (reactivateSession) — une
 * session archivée n'est jamais reprise en écrivant simplement sur son id.
 * Idempotent : sans effet si la session n'est plus (ou n'a jamais été) active,
 * pour rester sûr à appeler même si l'appelant a déjà refermé la session.
 */
export function archiveSession(agentId: string, sessionId: string): void {
  const active = sessionFilePath(agentId, sessionId);
  if (!existsSync(active)) return;
  mkdirSync(agentSessionsHistoryDir(agentId), { recursive: true, mode: 0o700 });
  renameSync(active, sessionHistoryFilePath(agentId, sessionId));
}

/**
 * Symétrique d'archiveSession : sort une session de l'historique pour la
 * remettre active. Son fichier retrouve son contenu tel quel, donc la
 * prochaine AgentSession construite sur cet id le verra non vide et
 * demandera un resume() au SDK (voir runtime/agent-session.ts) — la
 * conversation reprend exactement là où elle s'était arrêtée. Idempotent :
 * sans effet si la session n'est pas (ou plus) dans l'historique.
 */
export function reactivateSession(agentId: string, sessionId: string): void {
  const archived = sessionHistoryFilePath(agentId, sessionId);
  if (!existsSync(archived)) return;
  mkdirSync(agentSessionsDir(agentId), { recursive: true, mode: 0o700 });
  renameSync(archived, sessionFilePath(agentId, sessionId));
}

/**
 * Contrairement à archiveSession, efface la session pour de bon — active ou
 * déjà archivée, peu importe où elle se trouve. Purge aussi les drapeaux qui
 * la référencent, sans quoi le sommaire de la page Historique pointerait vers
 * une ancre qui n'existe plus.
 */
/** Names a session, active or archived: a line of its own file, so the name
 *  follows it into the history, an export and a resume. An empty name gives
 *  it back the one taken from its first message. False when it exists no more. */
export function renameSession(agentId: string, sessionId: string, title: string): boolean {
  const path = resolveSessionFilePath(agentId, sessionId);
  if (!existsSync(path)) return false;
  appendHistoryEvent(path, { type: "session_title", timestamp: new Date().toISOString(), text: title.slice(0, SESSION_TITLE_MAX) });
  return true;
}

export function deleteSessionPermanently(agentId: string, sessionId: string): void {
  rmSync(sessionFilePath(agentId, sessionId), { force: true });
  rmSync(sessionHistoryFilePath(agentId, sessionId), { force: true });
  writeFlags(
    agentId,
    readFlags(agentId).filter((f) => f.sessionId !== sessionId)
  );
}
