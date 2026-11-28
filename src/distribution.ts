/**
 * Configuration de distribution — allkin.config.json, à la racine du dépôt.
 *
 * À ne pas confondre avec ~/.allkin/config.json (voir config.ts) : celui-ci
 * appartient à la personne qui utilise Allkin (son nom, son mot de passe, sa
 * clé), celui-là appartient à celle qui le DIFFUSE. Il décide de ce que le
 * premier démarrage a le droit de demander, avant même qu'il y ait un
 * utilisateur :
 *
 *   - `referenceServer` : l'installation doit-elle être activée par un code à
 *     six chiffres validé auprès d'un serveur de référence ? C'est ce qui
 *     distingue une installation libre d'une installation distribuée à des
 *     personnes précises ;
 *   - `support` : où la page Aide renvoie — la documentation, la communauté
 *     (installations libres, autohébergées), l'espace client (abonnés) and
 *     the project's page (its source, on GitHub) ;
 *   - `aiProvider` : le moteur IA vient-il de la clé Anthropic de
 *     l'utilisateur (`anthropic`), ou d'une passerelle tenue par le
 *     distributeur (`integrated`) ? En mode intégré, plus aucune clé n'est
 *     demandée : les requêtes partent vers `gatewayUrl`, qui les relaie vers
 *     Anthropic et facture les jetons de son côté.
 *   - `network`: the coordination server of the Allkin network — a Headscale
 *     kept by the distributor, which the Network window offers to subscribers
 *     next to Tailscale and a personal Headscale (see tailscale.ts). Empty:
 *     the Allkin network is not offered.
 *
 * Le fichier est versionné avec ses valeurs par défaut (aucun serveur de
 * référence, clé Anthropic) — une installation ordinaire n'a rien à y toucher.
 * Comme la mise à jour est un fast-forward git qui refuse un dépôt modifié
 * (voir server/updater.ts), le réglage local passe de préférence par
 * allkin.config.local.json, ignoré par git, qui recouvre le premier champ par
 * champ.
 *
 * Rien ici n'est un secret : ces valeurs finissent, pour partie, dans le
 * navigateur (l'interface doit savoir quelles étapes afficher). Le jeton de la
 * passerelle, lui, est rendu par le serveur de référence à l'activation et
 * atterrit dans ~/.allkin/config.json.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Racine du dépôt : un niveau au-dessus de ce fichier, en source (src/) comme
 *  en compilé (dist/). */
const ROOT_DIR = fileURLToPath(new URL("../", import.meta.url));

export const DISTRIBUTION_CONFIG_PATH = join(ROOT_DIR, "allkin.config.json");
export const DISTRIBUTION_LOCAL_CONFIG_PATH = join(ROOT_DIR, "allkin.config.local.json");

/** `anthropic` : clé de l'utilisateur. `integrated` : passerelle du distributeur. */
export type AiProviderMode = "anthropic" | "integrated";

export interface DistributionConfig {
  referenceServer: {
    /** Vrai = premier démarrage précédé d'un code d'activation à six chiffres. */
    enabled: boolean;
    /** Racine HTTPS du serveur de référence, sans barre finale. */
    url: string;
  };
  aiProvider: {
    mode: AiProviderMode;
    /** mode `integrated` seulement : base d'API compatible Anthropic vers
     *  laquelle les sessions sont envoyées (ANTHROPIC_BASE_URL). */
    gatewayUrl: string;
  };
  support: {
    /** La documentation complète. */
    docsUrl: string;
    /** Le support communautaire, pour qui héberge Allkin lui-même. Vide = pas
     *  de lien (la page Aide le dit sans en inventer un). */
    communityUrl: string;
    /** L'espace client des abonnés, d'où partent leurs demandes de support. */
    consoleUrl: string;
    /** The project's page — its source, on GitHub — the Help page's bar links
     *  to (2026-11-23). Empty = no button. */
    projectUrl: string;
  };
  systemPassword: {
    /**
     * Vrai = le mot de passe choisi dans Allkin devient aussi celui du compte
     * Unix qui fait tourner le service (voir system-password.ts). Réservé aux
     * machines livrées, où Allkin est seul maître du compte. Faux par défaut :
     * sur un poste ou un serveur existant, Allkin n'a pas à toucher au mot de
     * passe de session de quelqu'un — et avec sudo sans mot de passe, il le
     * pourrait. Réglable ici seulement, jamais depuis l'interface : ce n'est
     * pas à l'utilisateur de l'interface de décider du compte système.
     */
    sync: boolean;
  };
  network: {
    /** Root URL of the Allkin network's coordination server, joined with
     *  `tailscale up --login-server`. Empty = not offered. */
    loginServer: string;
  };
}

const DEFAULTS: DistributionConfig = {
  referenceServer: { enabled: false, url: "" },
  aiProvider: { mode: "anthropic", gatewayUrl: "" },
  support: { docsUrl: "https://docs.allk.in", communityUrl: "https://forum.allk.in", consoleUrl: "https://allk.in", projectUrl: "https://github.com/allkindev/Allkin" },
  systemPassword: { sync: false },
  network: { loginServer: "" },
};

function readJsonFile(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.warn(`[allkin] ${path} ignored: not a JSON object.`);
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    console.warn(`[allkin] ${path} unreadable (${error instanceof Error ? error.message : error}) — using default values.`);
    return null;
  }
}

function section(raw: Record<string, unknown> | null, key: string): Record<string, unknown> {
  const value = raw?.[key];
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function pickString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string") return candidate.trim().replace(/\/+$/, "");
  }
  return undefined;
}

function pickBoolean(...candidates: unknown[]): boolean | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "boolean") return candidate;
  }
  return undefined;
}

/**
 * Fusionne le fichier versionné et sa surcharge locale, puis refuse les
 * combinaisons impossibles. La règle est toujours la même : une installation
 * mal réglée doit rester utilisable plutôt que de tomber en panne au premier
 * message — on désactive ce qui ne peut pas fonctionner et on le dit dans le
 * journal, là où l'administrateur le lira.
 */
function normalize(): DistributionConfig {
  const base = readJsonFile(DISTRIBUTION_CONFIG_PATH);
  const local = readJsonFile(DISTRIBUTION_LOCAL_CONFIG_PATH);

  const refBase = section(base, "referenceServer");
  const refLocal = section(local, "referenceServer");
  const aiBase = section(base, "aiProvider");
  const aiLocal = section(local, "aiProvider");
  const pwBase = section(base, "systemPassword");
  const supBase = section(base, "support");
  const supLocal = section(local, "support");
  const pwLocal = section(local, "systemPassword");
  const netBase = section(base, "network");
  const netLocal = section(local, "network");

  const config: DistributionConfig = {
    referenceServer: {
      enabled: pickBoolean(refLocal.enabled, refBase.enabled) ?? DEFAULTS.referenceServer.enabled,
      url: pickString(refLocal.url, refBase.url) ?? DEFAULTS.referenceServer.url,
    },
    aiProvider: {
      mode: (pickString(aiLocal.mode, aiBase.mode) as AiProviderMode) || DEFAULTS.aiProvider.mode,
      gatewayUrl: pickString(aiLocal.gatewayUrl, aiBase.gatewayUrl) ?? DEFAULTS.aiProvider.gatewayUrl,
    },
    support: {
      docsUrl: pickString(supLocal.docsUrl, supBase.docsUrl) ?? DEFAULTS.support.docsUrl,
      communityUrl: pickString(supLocal.communityUrl, supBase.communityUrl) ?? DEFAULTS.support.communityUrl,
      consoleUrl: pickString(supLocal.consoleUrl, supBase.consoleUrl) ?? DEFAULTS.support.consoleUrl,
      projectUrl: pickString(supLocal.projectUrl, supBase.projectUrl) ?? DEFAULTS.support.projectUrl,
    },
    systemPassword: {
      sync: pickBoolean(pwLocal.sync, pwBase.sync) ?? DEFAULTS.systemPassword.sync,
    },
    network: {
      loginServer: pickString(netLocal.loginServer, netBase.loginServer) ?? DEFAULTS.network.loginServer,
    },
  };
  if (config.network.loginServer && !/^https:\/\//.test(config.network.loginServer)) {
    console.warn("[allkin] network.loginServer ignored: not an https address — the Allkin network is not offered.");
    config.network.loginServer = "";
  }
  for (const key of ["docsUrl", "communityUrl", "consoleUrl", "projectUrl"] as const) {
    const url = config.support[key];
    if (url && !/^https?:\/\//.test(url)) {
      console.warn(`[allkin] support.${key} ignored: not an http(s) address.`);
      config.support[key] = "";
    }
  }
  // The member area receives the account's token on every exchange (allkin-account.ts):
  // never in clear, except to this very machine, for a site under development.
  const consoleUrl = config.support.consoleUrl;
  if (consoleUrl && !/^https:\/\//.test(consoleUrl) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(consoleUrl)) {
    console.warn("[allkin] support.consoleUrl ignored: the account's token only travels over https.");
    config.support.consoleUrl = "";
  }

  if (config.referenceServer.enabled && !/^https?:\/\//.test(config.referenceServer.url)) {
    console.warn("[allkin] referenceServer.enabled without a valid URL — activation by code disabled.");
    config.referenceServer.enabled = false;
  }

  if (config.aiProvider.mode !== "anthropic" && config.aiProvider.mode !== "integrated") {
    console.warn(`[allkin] unknown aiProvider.mode ("${config.aiProvider.mode}") — falling back to anthropic mode.`);
    config.aiProvider.mode = "anthropic";
  }

  if (config.aiProvider.mode === "integrated" && !/^https?:\/\//.test(config.aiProvider.gatewayUrl)) {
    console.warn("[allkin] aiProvider.mode=integrated without a valid gatewayUrl — falling back to anthropic mode (the user is asked for a key).");
    config.aiProvider.mode = "anthropic";
    config.aiProvider.gatewayUrl = "";
  }

  return config;
}

let cached: DistributionConfig | null = null;

/** Lue une fois par processus : ce fichier ne change qu'entre deux
 *  installations, et le service redémarre à chaque mise à jour. */
export function readDistributionConfig(): DistributionConfig {
  if (!cached) cached = normalize();
  return cached;
}

/** Relit le fichier — pour les tests, et pour un rechargement à chaud. */
export function reloadDistributionConfig(): DistributionConfig {
  cached = null;
  return readDistributionConfig();
}

/** Vrai quand le premier démarrage commence par un code à six chiffres. */
export function requiresActivation(config = readDistributionConfig()): boolean {
  return config.referenceServer.enabled;
}

/** Vrai quand l'utilisateur fournit lui-même sa clé Anthropic. */
export function usesUserApiKey(config = readDistributionConfig()): boolean {
  return config.aiProvider.mode === "anthropic";
}

/** A subscriber's installation: activated by code, or its engine comes from
 *  the distributor's gateway. It gets the customer area in Help and may join
 *  the Allkin network. */
export function isSubscriber(config = readDistributionConfig()): boolean {
  return requiresActivation(config) || !usesUserApiKey(config);
}

/** Vrai quand le mot de passe d'Allkin est aussi reporté sur le compte système. */
export function syncsSystemPassword(config = readDistributionConfig()): boolean {
  return config.systemPassword.sync;
}
