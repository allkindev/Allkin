import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { readDistributionConfig } from "./distribution.js";
// i18n.ts imports this module too: t() is only ever called inside functions.
import { t } from "./i18n.js";
import { openGateway } from "./translation-gateway/server.js";
import { MANUAL_UPSTREAM, manualUpstream, upstreamOf, UPSTREAMS, type Upstream } from "./translation-gateway/upstreams.js";

export const ALLKIN_DIR = join(homedir(), ".allkin");
export const CONFIG_PATH = join(ALLKIN_DIR, "config.json");
export const AGENTS_DIR = join(ALLKIN_DIR, "agents");
export const UPLOADS_DIR = join(ALLKIN_DIR, "uploads");
export const SERVICES_DIR = join(ALLKIN_DIR, "services");
export const CATEGORIES_PATH = join(ALLKIN_DIR, "categories.json");
/** Workspaces : des listes d'onglets enregistrées sous un nom, pour les
 *  rouvrir d'un geste depuis n'importe quel appareil (voir workspaces-store.ts). */
export const WORKSPACES_PATH = join(ALLKIN_DIR, "workspaces.json");
/** The open windows of the interface, saved on their own (open-tabs-store.ts). */
export const OPEN_TABS_PATH = join(ALLKIN_DIR, "open-tabs.json");
/** Historique des notifications de l'interface (voir notifications-store.ts). */
export const NOTIFICATIONS_PATH = join(ALLKIN_DIR, "notifications.json");
/** The event log: one file per day, one event per line (see journal.ts). */
export const JOURNAL_DIR = join(ALLKIN_DIR, "journal");
/** Ce qu'Allkin a téléchargé et peut retélécharger : rien d'irremplaçable n'y
 *  vit, le dossier peut être effacé à tout moment sans rien perdre. */
export const CACHE_DIR = join(ALLKIN_DIR, "cache");
export const SOCKET_PATH = join(ALLKIN_DIR, "allkin.sock");
/** Plugins installés : un sous-dossier par plugin, dont le nom est l'identifiant
 *  (plugin.json + README.md au minimum — voir plugins-store.ts). */
export const PLUGINS_DIR = join(ALLKIN_DIR, "plugins");
/** Ce qu'Allkin retient d'un plugin — droits accordés, configuration, journal
 *  du service — et son dossier de données. À part du code du plugin : remplacer
 *  un plugin par sa nouvelle version ne doit rien effacer de tout ça. */
export const PLUGIN_DATA_DIR = join(ALLKIN_DIR, "plugin-data");
/** Installed skills (see skills-store.ts): the folder is the one SDK plugin
 *  Allkin mounts for its agents, each skill a sub-folder of its `skills/`. */
export const SKILLS_DIR = join(ALLKIN_DIR, "skills");

// Ancien layout mono-agent (avant la restructuration multi-agents), conservé
// uniquement pour la migration automatique vers agents/dennis/.
export const LEGACY_CLAUDE_MD_PATH = join(ALLKIN_DIR, "CLAUDE.md");
export const LEGACY_HISTORY_PATH = join(ALLKIN_DIR, "history.jsonl");

// Anciens noms du dossier de données, du plus récent au plus ancien : le
// projet s'est appelé "Dennis", puis "Legion", avant "Allkin".
const LEGACY_HOME_DIRS = [join(homedir(), ".legion"), join(homedir(), ".dennis")];

export const DEFAULT_WEB_PORT = 9191;
export const DEFAULT_WEB_HOST = "0.0.0.0";
/** Défaut de agentIdleTimeoutMinutes. Assez long pour qu'une pause dans une
 *  conversation ne coûte pas un redémarrage, assez court pour qu'un agent
 *  sollicité une fois dans la journée ne squatte pas la mémoire jusqu'au soir. */
export const DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES = 15;

/**
 * D'où vient l'accès au moteur IA :
 *   - `env`     : ANTHROPIC_API_KEY était déjà dans l'environnement du service ;
 *   - `apiKey`  : l'utilisateur a saisi sa clé au premier démarrage ;
 *   - `oauth`   : un compte claude.ai (abonnement), par un jeton de connexion
 *                 Claude Code ou le compte connecté sur la machine — voir
 *                 anthropic-account.ts ;
 *   - `gateway` : personne n'a de clé — les requêtes passent par la passerelle
 *                 du distributeur (voir aiProvider dans allkin.config.json).
 */
export type AuthMode = "env" | "apiKey" | "oauth" | "gateway";

/**
 * Le moteur : d'où viennent réellement les réponses des agents.
 *
 *   - `anthropic`  : l'API d'Anthropic, avec la clé de l'utilisateur (ou celle
 *                    de l'environnement du service) — le cas par défaut ;
 *   - `compatible` : un point d'entrée tiers qui parle la même API Messages
 *                    (OpenRouter, Ollama, LiteLLM, un serveur maison). Allkin
 *                    ne fait que donner son adresse et son jeton au CLI.
 *
 * Ce choix vaut pour TOUTE l'instance : c'est le moteur de la machine, pas un
 * réglage d'agent. Le modèle, lui, reste propre à chaque agent.
 */
export type EngineMode = "anthropic" | "compatible";

/**
 * Le fournisseur choisi par l'utilisateur, tel qu'il le voit : c'est lui qui
 * décide du `mode` (Anthropic direct, ou point d'entrée compatible) et des
 * champs à remplir. `custom` est le fournisseur « manuel » : une adresse et un
 * jeton, sans raccourci.
 */
export type ProviderId = "anthropic" | "anthropic-account" | "openrouter" | "deepseek" | "zai" | "moonshot" | "minimax" | "nvidia" | "groq" | "openai" | "gemini" | "mistral" | "xai" | "ollama" | "lmstudio" | "litellm" | "custom" | "openai-format";
export const PROVIDER_IDS: ProviderId[] = ["anthropic", "anthropic-account", "openrouter", "deepseek", "zai", "moonshot", "minimax", "nvidia", "groq", "openai", "gemini", "mistral", "xai", "ollama", "lmstudio", "litellm", "custom", "openai-format"];

/**
 * The providers whose API is not in the Messages format the CLI speaks, but
 * in OpenAI's (`/chat/completions`) — 2026-12-18. The CLI reaches them
 * through the translation gateway of its own process (translation-gateway/):
 * each is named here with the provider it is behind that gateway. A provider
 * that speaks the Messages format itself is never put here.
 */
export const TRANSLATED_PROVIDERS: Partial<Record<ProviderId, string>> = {
  nvidia: "nvidia",
  groq: "groq",
  openai: "openai",
  gemini: "gemini",
  mistral: "mistral",
  xai: "xai",
  // Its address is the one the user typed (2026-12-20).
  "openai-format": MANUAL_UPSTREAM,
};

/**
 * The provider behind the gateway for an account of `provider` — at
 * `baseUrl`, the address its user typed, for the manual one. Undefined for a
 * provider that speaks the Messages format, or a manual address that is not
 * one.
 */
export function translatedUpstream(provider: ProviderId | undefined, baseUrl: string | undefined): Upstream | undefined {
  const id = provider ? TRANSLATED_PROVIDERS[provider] : undefined;
  if (id === MANUAL_UPSTREAM) return manualUpstream(baseUrl ?? "");
  return upstreamOf(id);
}

/**
 * The providers whose address is theirs to fix, not the user's to type: the
 * root of their Anthropic-compatible API (the CLI adds `/v1/messages`) — or,
 * for a translated provider, the root of its own API, which the gateway
 * calls. Their key is required. Another address of the same provider (a
 * region of its own) goes through `custom`.
 */
export const PROVIDER_BASE_URLS: Partial<Record<ProviderId, string>> = {
  openrouter: "https://openrouter.ai/api",
  deepseek: "https://api.deepseek.com/anthropic",
  zai: "https://api.z.ai/api/anthropic",
  moonshot: "https://api.moonshot.ai/anthropic",
  minimax: "https://api.minimax.io/anthropic",
  nvidia: UPSTREAMS.nvidia!.baseUrl,
  groq: UPSTREAMS.groq!.baseUrl,
  openai: UPSTREAMS.openai!.baseUrl,
  gemini: UPSTREAMS.gemini!.baseUrl,
  mistral: UPSTREAMS.mistral!.baseUrl,
  xai: UPSTREAMS.xai!.baseUrl,
};

/**
 * The providers that serve models under names of their own — one family, or
 * whatever a LiteLLM gateway was configured with. The
 * CLI asks for Claude models by name for its background work (titles,
 * summaries, sub-agents): there, every one of those names is pointed at the
 * account's model — see resolveApiKeyEnv.
 */
const SINGLE_FAMILY_PROVIDERS: ProviderId[] = ["deepseek", "zai", "moonshot", "minimax", "nvidia", "groq", "openai", "gemini", "mistral", "xai", "lmstudio", "litellm", "openai-format"];

/**
 * Réglages mémorisés d'UN fournisseur. Chacun garde les siens : passer
 * d'OpenRouter à Ollama puis revenir ne fait pas retaper la clé OpenRouter.
 * La clé Anthropic, elle, reste dans `apiKey` (historique, et lue par
 * resolveApiKeyEnv) — `providers.anthropic` n'y porte que le modèle.
 */
export interface ProviderSettings {
  baseUrl?: string;
  token?: string;
  model?: string;
}

/**
 * What is left of the first setup once the account is created (web/app.js,
 * "First setup"): the choice of the agents, "agents" — the one value written
 * since 2026-11-14. Absent = the setup is over, which is the case of every
 * installation older than it. "provider" and "tools" are the steps of the
 * older chain of screens: still read from a config.json stopped there, and
 * taken as "agents" (onboardingStep, server/http.ts).
 */
export type OnboardingStep = "provider" | "agents" | "tools";

export interface EngineConfig {
  /** Fournisseur à l'origine de ce moteur. Absent sur une configuration
   *  antérieure : activeProvider() le déduit alors de l'adresse. */
  provider?: ProviderId;
  mode: EngineMode;
  /** mode `compatible` : racine de l'API, ex. https://openrouter.ai/api */
  baseUrl?: string;
  /** Jeton présenté au fournisseur. Facultatif : un Ollama local n'en veut pas. */
  token?: string;
}

export interface AllkinConfig {
  authMode: AuthMode;
  /** Nom de la personne qui utilise Allkin : l'interface s'adresse à elle, et
   *  les agents savent à qui ils parlent. Réclamé au premier démarrage — tant
   *  qu'il est absent, l'interface web ne laisse rien faire d'autre. */
  userName?: string;
  /** What is typed on the login screen, next to the password. Absent in the
   *  configurations written before it existed: the name then serves as the
   *  login, as it always did — until the name is changed, which freezes the
   *  login to the old name (see PUT /api/settings). Same alphabet as the name. */
  loginName?: string;
  apiKey?: string;
  /** Jeton de connexion Claude Code (`claude setup-token`), pour le fournisseur
   *  « Compte Anthropic ». Secret, comme la clé. Absent avec authMode="oauth" =
   *  le compte connecté sur la machine sert (voir anthropic-account.ts). */
  oauthToken?: string;
  /** authMode="gateway" : jeton rendu par le serveur de référence à
   *  l'activation, présenté ensuite à la passerelle. Absent quand la
   *  passerelle ne demande rien. */
  gatewayToken?: string;
  model?: string;
  createdAt: string;
  /** Random UUID v4 naming this installation, drawn once at the first start and
   *  never drawn again: it survives updates and backups. Public through GET
   *  /api/setup-status, so a desktop client reaching one server by several
   *  addresses (Ethernet, Wi-Fi, VPN, Tailscale, a domain) shows it once. It
   *  reveals nothing about the machine. Absent only in a configuration written
   *  before it existed, until the next start (see ensureConfig). */
  instanceId?: string;
  webPasswordHash?: string;
  /** Code PIN de déverrouillage, haché comme le mot de passe. Absent = pas de
   *  verrouillage : l'interface ne demande alors que le mot de passe. */
  webPinHash?: string;
  /**
   * Code de première connexion déposé par l'exploitation (allkin-admin) sur une
   * machine livrée, en clair et pour une seule fois. Sa présence veut dire :
   * « cette machine attend son propriétaire ». Il tient lieu de mot de passe à
   * la connexion, oblige à en choisir un vrai dans la foulée, et disparaît à ce
   * moment-là (voir /api/login et /api/settings/password).
   */
  webInitialPassword?: string;
  /** Quand le code a été déposé — l'exploitation s'en sert pour son suivi. */
  webInitialPasswordAt?: string;
  webPort?: number;
  /** Agent chargé d'écrire le prompt des autres — proposé à la création d'un
   *  agent parti d'une base vierge. Doit avoir le droit « gestion des agents » ;
   *  un id qui ne le vérifie plus est ignoré (voir resolveOrchestrator). */
  orchestratorAgentId?: string;
  /** Moteur de l'instance (voir EngineConfig). Absent = Anthropic. */
  engine?: EngineConfig;
  /** Réglages mémorisés de chaque fournisseur, actif ou non (voir ProviderSettings). */
  providers?: Partial<Record<ProviderId, ProviderSettings>>;
  /** The AI accounts (see ai-accounts.ts): the credentials Allkin may run
   *  with. `activeAccountId` names the one in use; `authMode`, `apiKey`,
   *  `oauthToken`, `engine` and `model` are its projection. */
  accounts?: import("./ai-accounts.js").AiAccount[];
  activeAccountId?: string;
  /** First setup under way (see OnboardingStep). */
  onboarding?: OnboardingStep;
  /** The user chose to start Allkin without an AI provider (the first setup,
   *  when the connection attempt failed — 2026-11-15): the provider's page is
   *  not forced on them at each start. Gone as soon as an AI account exists
   *  (ai-accounts.ts). */
  withoutProvider?: boolean;
  /** The terms of use accepted at the first setup (terms.ts, 2026-11-20):
   *  their version, when, by which account. */
  termsAccepted?: import("./terms.js").TermsAcceptance;
  /** The root of the raw files of Allkin's own repository, by its id,
   *  when it is not GitHub's (a test bench; see repos.ts). */
  repoUrls?: Record<string, string>;
  /** Sources added by hand or by a plugin (see repos.ts). */
  repos?: unknown[];
  /** Language of the interface, of agent replies and of the prompts shown to
   *  the user. Absent = the system language (see resolveLanguage, language.ts). */
  language?: "en" | "fr" | "es" | "de";
  /** Interface d'écoute du serveur web. Par défaut toutes les interfaces —
   *  mettre "127.0.0.1" quand Allkin est joint via un proxy local
   *  (`tailscale serve`, Caddy...) : le port n'est alors plus exposé au
   *  réseau, et seul le proxy (donc du TLS) y accède. */
  webHost?: string;
  /** Minutes d'inactivité au bout desquelles le worker d'un agent est éteint,
   *  sa conversation étant rechargée depuis son historique au réveil (voir
   *  AgentSession.isResume). Chaque worker au repos occupe ~75 Mo sans rien
   *  faire : les éteindre déplace le plafond du nombre d'agents *créés* vers
   *  le nombre d'agents *actifs en même temps*, qui est la seule limite qui
   *  ait un sens. 0 désactive la veille (tout le monde reste allumé). */
  agentIdleTimeoutMinutes?: number;
  /** The image setting of before 2026-10-14: moved under `models` at start
   *  (capability-migration.ts), never written since. */
  imageGen?: { serviceId: string; model?: string };
  /** The capabilities of the services (src/capabilities/): for each one —
   *  image.generate, video.generate, speech.tts, speech.transcribe,
   *  document.read — the connected service that serves it for the agents
   *  and, optionally, the model; set on the service's page (2026-10-16), one
   *  service per capability. Kept under its old name: a config file is not
   *  renamed. */
  models?: Partial<Record<string, { serviceId: string; model?: string }>>;
  /** The lists of the agents each agent may call on were written down
   *  (relations-migration.ts, 2026-10-28): from then on an agent without a
   *  list reaches nobody. Set once, at the first start after that day. */
  relationsExplicit?: boolean;
  /** Emergency stop in force: every agent is stopped and none may start
   *  until the user resumes (see AgentSupervisor.pauseAll). Kept across a
   *  restart: a stop decided by the user outlives a crash. */
  emergencyStop?: { since: string };
  /** Plain choices of the installation, see src/preferences.ts. */
  preferences?: Partial<import("./preferences.js").Preferences>;
  /** The Network window (server/network.ts): the coordination server Tailscale
   *  joins when switched on there, and the address of a personal Headscale.
   *  Absent: the server Tailscale is signed in to, else Tailscale's own. */
  network?: { server?: import("./tailscale.js").ServerKind; headscaleUrl?: string };
  /** Allkin's firewall (firewall.ts), as the user chose and confirmed it:
   *  what is closed to the Internet, and whether the local network stays
   *  open. Absent: no rules. */
  firewall?: { mode: import("./firewall-rules.js").FirewallMode; lan: boolean };
  /** The linked Allkin account (see allkin-account.ts): the opaque Bearer
   *  token obtained by pairing this installation to a site account, and the
   *  account's public facts kept for display. `token` ends in "token", so a
   *  backup taken without secrets strips it (server/backup.ts); the file is
   *  0600 and config.json is hidden from the agents (allkin-files.ts). Absent
   *  = no account linked. `checkedAt`: when the site last confirmed it — an
   *  active subscription it has not confirmed for a week opens nothing.
   *  `site`: the address of the site that issued the token, the only one the
   *  token is ever sent to. */
  allkinAccount?: {
    token: string;
    site?: string;
    email?: string;
    name?: string;
    plan?: string | null;
    planName?: string | null;
    status?: string;
    active?: boolean;
    cycle?: string;
    features?: import("./allkin-account.js").AllkinAccountFeatures | null;
    linkedAt: string;
    checkedAt?: string;
  };
}

/**
 * Renomme ~/.legion (ou, plus ancien encore, ~/.dennis) -> ~/.allkin, une
 * seule fois, si une ancienne installation existe encore et que le nouveau
 * dossier n'a pas déjà été créé. Doit tourner avant tout autre accès à
 * ALLKIN_DIR.
 */
export function migrateLegacyHomeDirIfNeeded(): void {
  if (existsSync(ALLKIN_DIR)) return;
  const legacy = LEGACY_HOME_DIRS.find((dir) => existsSync(dir));
  if (!legacy) return;
  renameSync(legacy, ALLKIN_DIR);
}

export function allkinDirExists(): boolean {
  return existsSync(ALLKIN_DIR);
}

export function configExists(): boolean {
  return existsSync(CONFIG_PATH);
}

export function ensureAllkinDir(): void {
  if (!existsSync(ALLKIN_DIR)) {
    mkdirSync(ALLKIN_DIR, { mode: 0o700 });
  }
}

export function readConfig(): AllkinConfig {
  const raw = readFileSync(CONFIG_PATH, "utf-8");
  return JSON.parse(raw) as AllkinConfig;
}

/**
 * Garantit un config.json exploitable sans jamais rien demander en ligne de
 * commande : la configuration réelle (clé API, mot de passe web) se fait
 * désormais depuis l'interface web au premier lancement (voir POST
 * /api/setup côté serveur). Un config.json minimal — sans mot de passe web —
 * suffit à démarrer le service ; c'est son absence de webPasswordHash qui
 * déclenche la page de configuration initiale côté web.
 */
export function ensureConfig(): AllkinConfig {
  migrateLegacyHomeDirIfNeeded();
  ensureAllkinDir();
  if (!configExists()) {
    const config: AllkinConfig = { authMode: "env", createdAt: new Date().toISOString(), instanceId: randomUUID() };
    writeConfig(config);
    return config;
  }

  const config = readConfig();
  if (!config.instanceId) {
    config.instanceId = randomUUID();
    writeConfig(config);
  }
  /* Un mot de passe de première connexion l'emporte sur celui déjà choisi :
     c'est ainsi qu'on réinitialise l'accès à une machine (voir /api/login). Il
     n'est donc plus retiré ici — seulement signalé s'il ne peut pas être saisi
     dans les six cases de l'interface. */
  if (config.webInitialPassword && !FIRST_LOGIN_PASSWORD_PATTERN.test(config.webInitialPassword)) {
    console.warn(
      "[auth] first-login password in the wrong format: 6 characters, upper case letters and digits only. " +
        "It cannot be typed in — run scripts/first-login-password.mjs again after removing it."
    );
  }
  return config;
}

/** Le mot de passe de première connexion : exactement 6 caractères, majuscules
 *  et chiffres, sensible à la casse. C'est ce que saisissent les six cases de
 *  l'interface, et ce que génère scripts/first-login-password.mjs. */
export const FIRST_LOGIN_PASSWORD_PATTERN = /^[A-Z0-9]{6}$/;

/** Le nom de l'utilisateur : lettres (accents compris), chiffres et tiret,
 *  20 caractères au plus. */
export const USER_NAME_MAX = 20;
const USER_NAME_PATTERN = /^[\p{L}\p{N}-]+$/u;

/** null si le nom convient, sinon le message à montrer tel quel. */
export function validateUserName(name: string): string | null {
  if (!name) return t("data.config.userName.required");
  if (name.length > USER_NAME_MAX) return t("data.config.userName.tooLong", { max: USER_NAME_MAX });
  if (!USER_NAME_PATTERN.test(name)) return t("data.config.userName.characters");
  return null;
}

export function validateLoginName(login: string): string | null {
  if (!login) return t("data.config.loginName.required");
  if (login.length > USER_NAME_MAX) return t("data.config.loginName.tooLong", { max: USER_NAME_MAX });
  if (!USER_NAME_PATTERN.test(login)) return t("data.config.loginName.characters");
  return null;
}

/** The identifier the login screen expects: the login when set, the name
 *  otherwise (configurations written before the login existed). */
export function effectiveLoginName(config: AllkinConfig): string {
  return config.loginName ?? config.userName ?? "";
}

export function writeConfig(config: AllkinConfig): void {
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  // Le `mode` de writeFileSync n'agit qu'à la CRÉATION du fichier. Or le
  // parcours normal crée un config.json vide au premier démarrage (voir
  // ensureConfig), puis y écrit la clé API, l'empreinte du mot de passe et
  // celle du code : sans ce chmod, ces secrets resteraient dans un fichier
  // lisible par tout le monde sur la machine.
  chmodSync(CONFIG_PATH, 0o600);
}

/**
 * L'environnement à donner aux sessions d'agent : c'est le seul endroit où se
 * décide quel moteur elles joignent.
 *
 * En mode passerelle, la clé Anthropic est retirée de l'environnement — même
 * si le service en a hérité une : le distributeur veut que TOUT passe par sa
 * passerelle (c'est elle qui compte les jetons), et une clé résiduelle
 * court-circuiterait silencieusement la facturation.
 */
/** Vrai quand l'instance tourne sur un moteur tiers utilisable (adresse posée). */
/**
 * Whether the engine's own Claude names (its side requests, a sub-agent's
 * default) are pointed at one model of the provider (resolveApiKeyEnv): they
 * are fixed when the engine starts, so a session that changes its model must
 * start its engine again for them to follow.
 */
export function namesClaudeModels(config: AllkinConfig): boolean {
  return usesCompatibleEngine(config) && Boolean(config.engine!.provider && SINGLE_FAMILY_PROVIDERS.includes(config.engine!.provider));
}

/**
 * Whether the engine's WebSearch can work: it asks the API to run its own
 * search tool, which a provider of another format has no equivalent of — the
 * translation gateway refuses it. Such an agent keeps WebFetch alone.
 */
export function searchesTheWeb(config: AllkinConfig): boolean {
  return !(usesCompatibleEngine(config) && config.engine!.provider && TRANSLATED_PROVIDERS[config.engine!.provider]);
}

export function usesCompatibleEngine(config: AllkinConfig): boolean {
  return config.engine?.mode === "compatible" && Boolean(config.engine.baseUrl?.trim());
}

/**
 * Le fournisseur actif. Une configuration écrite avant le choix par
 * fournisseur n'a qu'une adresse : on la reconnaît, faute de mieux, et tout ce
 * qu'on ne reconnaît pas est un fournisseur manuel.
 */
export function activeProvider(config: AllkinConfig): ProviderId {
  if (!usesCompatibleEngine(config)) return config.authMode === "oauth" ? "anthropic-account" : "anthropic";
  if (config.engine?.provider) return config.engine.provider;
  const url = config.engine?.baseUrl ?? "";
  if (/openrouter\.ai/i.test(url)) return "openrouter";
  if (/ollama\.com|:11434/i.test(url)) return "ollama";
  return "custom";
}

/**
 * Asynchronous since 2026-12-18: a translated provider is reached through the
 * gateway of this process, which is started here the first time one is used.
 * `gatewayDoor` names a door of its own there for one engine, whose waits a
 * conversation can then watch (watchGateway); it changes nothing for a
 * provider that is not translated.
 */
export async function resolveApiKeyEnv(config: AllkinConfig, gatewayDoor?: string): Promise<Record<string, string | undefined>> {
  /* Moteur tiers : le CLI parle à cette adresse-là, avec ce jeton-là. La clé
     Anthropic est retirée de l'environnement — sans quoi le CLI retomberait
     sur l'API d'Anthropic sans le dire, et l'utilisateur croirait payer chez
     l'un en payant chez l'autre. */
  if (usesCompatibleEngine(config)) {
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    const translated = config.engine!.provider && TRANSLATED_PROVIDERS[config.engine!.provider] ? translatedUpstream(config.engine!.provider, config.engine!.baseUrl) : undefined;
    if (config.engine!.provider && TRANSLATED_PROVIDERS[config.engine!.provider] && !translated) {
      // A manual address that is not one: refused, never sent to the engine as it is.
      throw new Error(`The address of this AI account is not an http(s) address: ${config.engine!.baseUrl ?? ""}`);
    }
    if (translated) {
      /* A provider of another format: the CLI talks to the translation
         gateway, with a ticket in place of the key — which stays in this
         process and is the gateway's to present. */
      const door = await openGateway(translated, config.engine!.token ?? "", gatewayDoor);
      env.ANTHROPIC_BASE_URL = door.url;
      env.ANTHROPIC_AUTH_TOKEN = door.token;
    } else {
      env.ANTHROPIC_BASE_URL = config.engine!.baseUrl!.trim().replace(/\/+$/, "");
      /* Always a token, even for an engine that wants none (a local Ollama):
         without one the CLI falls back on the Claude account signed in on the
         machine (~/.claude/.credentials.json) and fails on its OAuth session
         instead of reaching the engine. The engine ignores a token it does not
         check. */
      env.ANTHROPIC_AUTH_TOKEN = config.engine!.token || "allkin-no-token";
    }
    /* A provider of one family knows no Claude name: the CLI's own requests
       (the small fast model, a sub-agent's default) would be refused, or
       mapped by the provider to a model nobody chose. They go to the model
       `config` names — an agent's session passes its own: the account's model
       may be one the agent left for good reason, one that does not answer. */
    const model = config.model?.trim();
    if (model && namesClaudeModels(config)) {
      for (const name of ["ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) {
        env[name] = model;
      }
    }
    /* The engine knows the windows of Claude's models alone, and counts any
       other against 200,000 tokens — its gauge and its compaction with it.
       Its own setting for that is given the window the provider states for
       the model, when it states one. */
    if (!env.CLAUDE_CODE_MAX_CONTEXT_TOKENS) {
      const { contextWindowOf } = await import("./models-catalog.js");
      const window = await contextWindowOf(config, model);
      if (window) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(window);
    }
    return env;
  }
  if (config.authMode === "gateway") {
    const { aiProvider } = readDistributionConfig();
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    env.ANTHROPIC_BASE_URL = aiProvider.gatewayUrl;
    if (config.gatewayToken) env.ANTHROPIC_AUTH_TOKEN = config.gatewayToken;
    return env;
  }
  if (config.authMode === "oauth") {
    /* Compte claude.ai : toute clé API est retirée — le CLI la prendrait avant
       le compte, sans le dire, et l'utilisateur paierait à l'usage en croyant
       être sur son abonnement. Sans jeton, le CLI lit le compte connecté sur
       la machine (~/.claude/.credentials.json). */
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    delete env.ANTHROPIC_BASE_URL;
    if (config.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = config.oauthToken;
    else delete env.CLAUDE_CODE_OAUTH_TOKEN;
    return env;
  }
  if (config.authMode === "apiKey" && config.apiKey) {
    return { ...process.env, ANTHROPIC_API_KEY: config.apiKey };
  }
  return process.env;
}
