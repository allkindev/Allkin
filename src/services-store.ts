/**
 * Connexions à des services externes (Google & autres) — un fichier JSON par
 * connexion sous ~/.allkin/services/, même posture de sécurité que
 * config.json (mode 0600, pas de couche de chiffrement séparée). Les secrets
 * (clientSecret, jetons, clé API) ne sortent jamais de ce module : toute
 * fonction destinée à l'API HTTP publique doit passer par listServices()/
 * getRedactedService(), jamais par getService().
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SERVICES_DIR, ensureAllkinDir } from "./config.js";
import { listAgents, updateAgent } from "./agents-store.js";
import { PROVIDER_PRESETS } from "./services/index.js";
import { sonderMail } from "./mail-transport.js";
import { probeSsh, type SshFailureCode } from "./ssh-transport.js";
import { forgetServiceUsage } from "./service-usage.js";
import { t } from "./i18n.js";
import type { OAuthGrant, RequestSigning, SecretPlacement, ServiceAuthType, ServiceDefinition } from "./services/types.js";

/* The register and its types live under `src/services/`; the definitions
   themselves come from the repositories (services-repo.ts). They are
   re-exported here because this module is the way in for the connections:
   the callers need not know where a definition comes from, only that a
   service exists. */
export { PROVIDER_PRESETS };
export type { SecretPlacement, ServiceAuthType, ServiceDefinition } from "./services/index.js";

export type ServiceStatus = "pending" | "connected" | "error";


export interface ServiceConnection {
  id: string;
  label: string;
  provider: string; // "google" | "custom" | ...
  authType: ServiceAuthType;
  createdAt: string;
  status: ServiceStatus;
  lastError?: string;

  // oauth2
  /** Voir OAuthGrant (services/types.ts). Absent = authorization_code. */
  oauthGrant?: OAuthGrant;
  clientId?: string;
  clientSecret?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  scopes?: string[];
  apiBaseUrl?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: string;

  // api_key
  apiKey?: string;
  /** Où poser le secret. Absent = "header", le comportement d'origine. */
  secretPlacement?: SecretPlacement;
  /** Signature par requête (voir RequestSigning). Quand elle est présente,
   *  les trois secrets vivent dans clientId / clientSecret / apiKey. */
  requestSigning?: RequestSigning;
  /** Nom de l'en-tête ou du paramètre de requête. Défaut : "Authorization". */
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  /** Ce qui suit le secret. Indispensable aux formats entre guillemets,
   *  ex. `Authorization: MediaBrowser Token="<clé>"`. */
  apiKeySuffix?: string;
  /** En-têtes constants exigés par certaines API, indépendants du secret —
   *  `Notion-Version`, `Accept` d'une version d'API… */
  extraHeaders?: Record<string, string>;
  /** Valeur du paramètre imposé — voir ServiceDefinition.pinnedParam. */
  pinnedValue?: string;
  /**
   * Ce que l'utilisateur veut dire aux agents sur CETTE installation.
   *
   * Le mode d'emploi de l'API vit dans la définition du service (agentGuide) :
   * il vaut pour tout le monde. Ce qui suit ne vaut que pour cette connexion —
   * « le salon c'est light.salon », « ne touche pas au dépôt archives ». Aucune
   * définition générique ne peut le savoir, et c'est souvent ce qui manque à un
   * agent pour viser juste du premier coup.
   */
  agentNotes?: string;
  /**
   * Laisse l'agent VOIR la clé de ce service dans les réponses.
   *
   * Par défaut Allkin la remplace : beaucoup d'API la répètent dans ce qu'elles
   * renvoient — un flux Torznab la remet dans le lien de téléchargement de
   * chaque résultat — et une seule requête suffirait à la déposer dans le
   * contexte, où elle resterait pour toute la conversation.
   *
   * Mais un masque casse ce qu'il protège quand l'URL rendue n'est utilisable
   * QUE telle quelle : une adresse signée, un lien à usage unique, un jeton de
   * téléchargement inclus dans la réponse. L'agent reçoit alors une adresse
   * morte.
   *
   * Ce réglage est donc par CONNEXION, et à décocher par défaut. Il ne se
   * justifie que pour les services dont on a constaté que la reconstruction est
   * impossible — pas par confort. La clé exposée est lue par le modèle, part
   * chez le fournisseur du modèle avec le reste du contexte, et se retrouve
   * dans les fichiers de session sur le disque.
   */
  exposeSecret?: boolean;
  /**
   * Les appels que la définition soumet à validation (`sensitivePaths`,
   * action « confirm ») passent sans rien demander.
   *
   * Par CONNEXION, et décoché par défaut : c'est l'utilisateur qui décide que
   * cet agent peut envoyer un mail ou payer une commande sans lui, jamais la
   * définition. Les règles « deny » restent des refus — ce réglage lève une
   * question, pas une interdiction.
   */
  autoApprove?: boolean;
  /**
   * Paused by the user: its settings are kept, but no agent can call it (the
   * call tool refuses it) and it is left out of the agents' list of services.
   */
  paused?: boolean;
  /**
   * An SSH service (services/ssh): the fingerprint of the host's key,
   * "SHA256:…" as `ssh-keygen -l` prints it, learnt at the first successful
   * test and checked before every call (ssh-transport.ts). Absent = never
   * tested: no agent reaches the machine until it is.
   */
  hostKey?: string;
  /**
   * The connection this one borrows its token from (2026-11-30, see
   * ServiceDefinition.account): a product of an account — Gmail through the
   * Google account. It holds no client, no secret and no token of its own.
   */
  accountId?: string;
  /**
   * On an account: the products the user ticked, by definition id, each with
   * the scopes ticked for it. One connection per product follows this list
   * (syncAccountProducts), and `scopes` is the union of them all.
   */
  products?: Record<string, string[]>;
}

/** An SSH host's fingerprint, as the server writes it: SHA-256, base64 without padding. */
export const SSH_HOST_KEY_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}$/;

/** Vue publique, jamais de secret — c'est la seule forme exposée à l'API HTTP. */
export type RedactedServiceConnection = Omit<
  ServiceConnection,
  "clientSecret" | "accessToken" | "refreshToken" | "apiKey"
> & { hasCredentials: boolean };

const SAFE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function slugify(label: string): string {
  return (
    label
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "service"
  );
}

/**
 * Une URL de base sans barre oblique finale.
 *
 * Les chemins d'appel commencent tous par « / » : une base qui s'achève par une
 * barre produit « //System/Info », que Jellyfin et la plupart des proxys
 * inverses renvoient en 404. Or copier l'adresse depuis la barre du navigateur
 * la ramène presque toujours. On la retire donc à l'entrée plutôt que de
 * laisser l'utilisateur chercher pourquoi son serveur « ne répond pas ».
 */
function normaliserBaseUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  const propre = url.trim().replace(/\/+$/, "");
  return propre || undefined;
}

function ensureServicesDir(): void {
  ensureAllkinDir();
  if (!existsSync(SERVICES_DIR)) {
    mkdirSync(SERVICES_DIR, { mode: 0o700 });
  }
}

/**
 * fetch() for a request that carries the credentials of a service: a
 * redirection is only followed while it stays on the same host, over the same
 * scheme. By default fetch follows anywhere, and replays every header but
 * Authorization and Cookie — a key in a header of its own (X-Api-Key,
 * PRIVATE-TOKEN…) would go to whatever address the service answers with, the
 * machine's own network included. A redirection that leaves is returned as it
 * is: the caller sees the 3xx and its Location, nothing is sent there.
 */
export async function fetchSameHost(url: string | URL, init: RequestInit = {}): Promise<Response> {
  let current = new URL(url);
  let request: RequestInit = { ...init, redirect: "manual" };
  for (let hop = 0; ; hop++) {
    const res = await fetch(current, request);
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location || hop >= 5) return res;
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      return res;
    }
    if (next.host !== current.host || next.protocol !== current.protocol) return res;
    // As a browser does: 303, and 301/302 after anything but a read, become a GET without body.
    const method = (request.method ?? "GET").toUpperCase();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== "GET" && method !== "HEAD")) {
      const { body: _body, ...rest } = request;
      request = { ...rest, method: "GET" };
    }
    await res.body?.cancel().catch(() => {});
    current = next;
  }
}

/* Checked here, where the path is built, and not route by route: an
   identifier from a request ("../config") must never name a file outside the
   folder, whichever function it reaches. */
function serviceFilePath(id: string): string {
  if (!isValidServiceId(id)) throw new Error(`invalid service id: ${JSON.stringify(id)}`);
  return join(SERVICES_DIR, `${id}.json`);
}

function serviceExists(id: string): boolean {
  return isValidServiceId(id) && existsSync(serviceFilePath(id));
}

function generateServiceId(label: string): string {
  const base = slugify(label);
  if (!serviceExists(base)) return base;
  let n = 2;
  while (serviceExists(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

export function isValidServiceId(id: string): boolean {
  return typeof id === "string" && SAFE_ID_PATTERN.test(id);
}

function redact(service: ServiceConnection): RedactedServiceConnection {
  const { clientSecret, accessToken, refreshToken, apiKey, ...rest } = service;
  return { ...rest, hasCredentials: Boolean(clientSecret || accessToken || apiKey) };
}

function allConnections(): ServiceConnection[] {
  ensureServicesDir();
  return readdirSync(SERVICES_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => getService(f.slice(0, -".json".length)))
    .filter((s): s is ServiceConnection => s !== undefined);
}

export function listServices(): RedactedServiceConnection[] {
  return allConnections()
    .map(withAccountState)
    .map(redact)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * The connection a service borrows its token from, or undefined when it holds
 * its own. The link is checked on every use, against the definitions in
 * force: the service's must name the account's (only Allkin's own catalogue
 * can, see services-repo.ts), and an account is never itself a product.
 */
export function accountOf(service: ServiceConnection): ServiceConnection | undefined {
  if (!service.accountId) return undefined;
  const account = isValidServiceId(service.accountId) ? getService(service.accountId) : undefined;
  const wanted = PROVIDER_PRESETS[service.provider]?.account;
  if (!account || !wanted || account.provider !== wanted || account.authType !== "oauth2" || account.accountId) {
    throw new Error(t("stores.services.account.missing", { label: service.label }));
  }
  return account;
}

/** A product shows the state of its account while that one is not connected:
 *  it has nothing of its own to be connected with. */
function withAccountState(service: ServiceConnection): ServiceConnection {
  if (!service.accountId) return service;
  let account: ServiceConnection | undefined;
  try {
    account = accountOf(service);
  } catch (error) {
    return { ...service, status: "error", lastError: error instanceof Error ? error.message : String(error) };
  }
  if (!account) return service;
  if (account.status !== "connected") return { ...service, status: account.status, lastError: account.lastError };
  // Connected, and never tried itself: it has nothing of its own to wait for.
  return service.status === "pending" ? { ...service, status: "connected" } : service;
}

/** Every secret a call of this service travels with — its own, and its
 *  account's: what an answer must never hand back to an agent. */
export function serviceSecrets(service: ServiceConnection): string[] {
  let account: ServiceConnection | undefined;
  try {
    account = accountOf(service);
  } catch {
    account = undefined;
  }
  return [service, account]
    .flatMap((one) => (one ? [one.apiKey, one.accessToken, one.refreshToken, one.clientSecret] : []))
    .filter((secret): secret is string => Boolean(secret));
}

/** The definitions that may be connected through an account's, by id. */
export function accountProducts(provider: string): [string, ServiceDefinition][] {
  return Object.entries(PROVIDER_PRESETS).filter(([, preset]) => preset.account === provider);
}

/** The scopes an account asks for: what its definition always asks, then what is ticked. */
export function requestedScopes(service: ServiceConnection): string[] {
  return [...new Set([...(PROVIDER_PRESETS[service.provider]?.baseScopes ?? []), ...(service.scopes ?? [])])];
}

/**
 * What the form sent as the products of an account, kept when it names
 * products of that account and scopes their definitions offer; undefined
 * when the definition is not an account's, or nothing was sent.
 */
function readProducts(provider: string, raw: unknown): Record<string, string[]> | undefined {
  const products = accountProducts(provider);
  if (!products.length || !raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [id, preset] of products) {
    const asked = (raw as Record<string, unknown>)[id];
    if (!Array.isArray(asked)) continue;
    const offered = new Set((preset.commonScopes ?? []).map((scope) => scope.value));
    const kept = asked.filter((scope): scope is string => typeof scope === "string" && offered.has(scope));
    if (kept.length) out[id] = [...new Set(kept)];
  }
  return out;
}

/**
 * One connection per product ticked on an account, none for the others.
 *
 * A product is a service like any other for the agents — granted one by one,
 * bounded to its own address, guarded by its own definition —, only without
 * credentials: it borrows the account's token. Unticking a product removes
 * its connection, and takes it from the agents that had it.
 *
 * Nothing is removed while the definitions are not there (a catalogue never
 * read on this machine): an empty list of products is not "none ticked".
 */
export function syncAccountProducts(accountId: string): { added: string[]; removed: string[] } {
  const account = getService(accountId);
  const changes = { added: [] as string[], removed: [] as string[] };
  if (!account || account.accountId || account.authType !== "oauth2" || !account.products) return changes;
  const linked = allConnections().filter((service) => service.accountId === account.id);
  const labels = new Set(allConnections().map((service) => service.label));
  for (const [provider, preset] of accountProducts(account.provider)) {
    const wanted = Boolean(account.products[provider]?.length);
    const existing = linked.filter((service) => service.provider === provider);
    if (wanted && existing.length === 0) {
      // The product's own name while it is free, the account's beside it otherwise.
      const label = labels.has(preset.label) ? `${preset.label} (${account.label})` : preset.label;
      const service: ServiceConnection = {
        id: generateServiceId(label),
        label,
        provider,
        authType: "oauth2",
        createdAt: new Date().toISOString(),
        status: "pending",
        apiBaseUrl: preset.apiBaseUrl,
        accountId: account.id,
      };
      writeService(service);
      labels.add(label);
      changes.added.push(service.id);
    }
    if (!wanted) {
      for (const service of existing) {
        removeService(service.id);
        changes.removed.push(service.id);
      }
    }
  }
  return changes;
}

/** The products connected through an account. */
export function linkedServices(accountId: string): ServiceConnection[] {
  return allConnections().filter((service) => service.accountId === accountId);
}

/** Version complète, avec secrets — usage interne uniquement (outil MCP, échange/renouvellement OAuth). */
export function getService(id: string): ServiceConnection | undefined {
  try {
    return JSON.parse(readFileSync(serviceFilePath(id), "utf-8")) as ServiceConnection;
  } catch {
    return undefined;
  }
}

function writeService(service: ServiceConnection): void {
  writeFileSync(serviceFilePath(service.id), JSON.stringify(service, null, 2) + "\n", { mode: 0o600 });
}

export interface CreateServiceInput {
  label: string;
  provider: string;
  authType: ServiceAuthType;
  oauthGrant?: OAuthGrant;
  clientId?: string;
  clientSecret?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  scopes?: string[];
  apiBaseUrl?: string;
  apiKey?: string;
  secretPlacement?: SecretPlacement;
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  apiKeySuffix?: string;
  extraHeaders?: Record<string, string>;
  pinnedValue?: string;
  agentNotes?: string;
  /**
   * Laisse l'agent VOIR la clé de ce service dans les réponses.
   *
   * Par défaut Allkin la remplace : beaucoup d'API la répètent dans ce qu'elles
   * renvoient — un flux Torznab la remet dans le lien de téléchargement de
   * chaque résultat — et une seule requête suffirait à la déposer dans le
   * contexte, où elle resterait pour toute la conversation.
   *
   * Mais un masque casse ce qu'il protège quand l'URL rendue n'est utilisable
   * QUE telle quelle : une adresse signée, un lien à usage unique, un jeton de
   * téléchargement inclus dans la réponse. L'agent reçoit alors une adresse
   * morte.
   *
   * Ce réglage est donc par CONNEXION, et à décocher par défaut. Il ne se
   * justifie que pour les services dont on a constaté que la reconstruction est
   * impossible — pas par confort. La clé exposée est lue par le modèle, part
   * chez le fournisseur du modèle avec le reste du contexte, et se retrouve
   * dans les fichiers de session sur le disque.
   */
  exposeSecret?: boolean;
  /** Voir ServiceConnection.autoApprove. */
  autoApprove?: boolean;
  /** An SSH service: the fingerprint its test learnt (ServiceConnection.hostKey). */
  hostKey?: string;
  /** An account: the products ticked (ServiceConnection.products), as the form sent them. */
  products?: unknown;
}

export function createService(input: CreateServiceInput): RedactedServiceConnection {
  ensureServicesDir();
  const label = input.label.trim();
  if (!label) throw new Error(t("stores.services.nameRequired"));
  // Complète avec le préréglage du fournisseur (URLs bien connues) si le
  // client ne les a pas fournies explicitement — évite de dupliquer les
  // endpoints Google côté frontend.
  const preset = PROVIDER_PRESETS[input.provider];
  if (!preset) throw new Error(t("stores.services.definitionMissing", { label, provider: input.provider }));

  // An account's scopes are those of its ticked products, nothing typed.
  const products = readProducts(input.provider, input.products);
  const scopes = products ? [...new Set(Object.values(products).flat())] : input.scopes;

  const service: ServiceConnection = {
    id: generateServiceId(label),
    label,
    provider: input.provider,
    authType: input.authType,
    createdAt: new Date().toISOString(),
    // Jamais « connecté » sur parole : le statut ne devient positif qu'après
    // une sonde réussie (voir probeService et la route /test).
    status: "pending",
    oauthGrant: input.oauthGrant ?? preset?.oauthGrant,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    authorizeUrl: input.authorizeUrl || preset?.authorizeUrl,
    tokenUrl: input.tokenUrl || preset?.tokenUrl,
    scopes,
    ...(products ? { products } : {}),
    apiBaseUrl: normaliserBaseUrl(input.apiBaseUrl) || preset?.apiBaseUrl,
    apiKey: input.apiKey,
    // Le préréglage sert de valeur par défaut, jamais d'imposition : ce que le
    // client précise l'emporte, ligne à ligne.
    secretPlacement: input.secretPlacement ?? preset?.secretPlacement,
    requestSigning: preset?.requestSigning,
    apiKeyHeader: input.apiKeyHeader || preset?.apiKeyHeader,
    apiKeyPrefix: input.apiKeyPrefix ?? preset?.apiKeyPrefix,
    apiKeySuffix: input.apiKeySuffix ?? preset?.apiKeySuffix,
    extraHeaders: input.extraHeaders ?? preset?.extraHeaders,
    pinnedValue: input.pinnedValue,
    agentNotes: input.agentNotes,
    exposeSecret: input.exposeSecret,
    autoApprove: input.autoApprove,
    ...(preset?.ssh && input.hostKey && SSH_HOST_KEY_PATTERN.test(input.hostKey) ? { hostKey: input.hostKey } : {}),
  };
  writeService(service);
  if (products) syncAccountProducts(service.id);
  return redact(service);
}

export function updateService(id: string, patch: Partial<ServiceConnection>): RedactedServiceConnection {
  const current = getService(id);
  if (!current) throw new Error(t("stores.services.unknown", { id }));
  const updated: ServiceConnection = { ...current, ...patch, id: current.id };
  writeService(updated);
  return redact(updated);
}

/**
 * Signature OVHcloud v1.
 *
 *   X-Ovh-Signature: "$1$" + SHA1(AS + "+" + CK + "+" + METHODE + "+" + URL
 *                                  + "+" + CORPS + "+" + HORODATAGE)
 *
 * Les trois secrets sont rangés dans des champs qui existaient déjà, plutôt
 * que d'en ajouter trois à ServiceConnection pour un seul fournisseur :
 *
 *   clientId      application key      (AK) — public, part en clair
 *   clientSecret  application secret   (AS) — ne quitte jamais la machine
 *   apiKey        consumer key         (CK) — public, part en clair
 *
 * L'AS n'est PAS transmis : il ne sert qu'à calculer l'empreinte. C'est tout
 * l'intérêt de ce schéma sur un simple jeton — intercepter une requête ne
 * permet pas d'en forger une autre.
 *
 * L'horodatage vient de l'horloge locale. OVH tolère quelques secondes de
 * dérive ; au-delà il répond « Invalid signature », et c'est la machine qu'il
 * faut remettre à l'heure, pas la clé qu'il faut changer.
 */
function signerRequete(
  service: ServiceConnection,
  methode: string,
  url: URL,
  corps: string
): Record<string, string> {
  const ak = service.clientId;
  const as = service.clientSecret;
  const ck = service.apiKey;
  if (!ak || !as || !ck) {
    throw new Error(t("stores.services.ovhKeysMissing", { label: service.label }));
  }

  const horodatage = Math.floor(Date.now() / 1000).toString();
  // L'URL complète, telle qu'elle partira — paramètres compris : signer autre
  // chose que ce qu'on envoie donne une signature systématiquement refusée.
  const aSigner = [as, ck, methode.toUpperCase(), url.toString(), corps, horodatage].join("+");
  const empreinte = createHash("sha1").update(aSigner).digest("hex");

  return {
    "X-Ovh-Application": ak,
    "X-Ovh-Consumer": ck,
    "X-Ovh-Timestamp": horodatage,
    "X-Ovh-Signature": `$1$${empreinte}`,
  };
}

/**
 * Prépare la requête : URL finale et en-têtes, secret injecté au bon endroit.
 *
 * C'est ici que se tient la promesse d'Allkin — l'agent nomme un service, il ne
 * voit jamais la clé. Elle est lue, posée dans la requête et oubliée ; rien de
 * ce qui revient à l'agent ne la contient.
 *
 * Trois placements possibles (voir SecretPlacement) : en-tête, paramètre de
 * requête, ou segment de chemin via le gabarit `{secret}` de l'URL de base.
 */
const CSRF_TTL_MS = 10 * 60_000;
const csrfCache = new Map<string, { value: string; at: number }>();

/** The value of the anti-forgery header, from the service's own answer. */
async function jetonCsrf(
  service: ServiceConnection,
  csrf: NonNullable<ServiceDefinition["csrf"]>,
  base: string,
  headers: Record<string, string>
): Promise<string> {
  const cache = csrfCache.get(service.id);
  if (cache && Date.now() - cache.at < CSRF_TTL_MS) return cache.value;
  const res = await fetchSameHost(base + csrf.path, { method: "POST", headers, signal: AbortSignal.timeout(15_000) });
  const value = res.headers.get(csrf.header);
  if (!value || (csrf.status && res.status !== csrf.status && !res.ok)) {
    throw new Error(t("stores.services.csrfMissing", { label: service.label, header: csrf.header, status: res.status }));
  }
  csrfCache.set(service.id, { value, at: Date.now() });
  return value;
}

export async function prepareRequest(
  service: ServiceConnection,
  path: string,
  query: Record<string, string>,
  /* Nécessaires aux API qui SIGNENT la requête plutôt que d'y poser un secret :
     l'empreinte porte sur la méthode et le corps autant que sur l'URL. Les
     valeurs par défaut gardent les appelants qui n'en ont pas besoin — une
     sonde est toujours un GET sans corps. */
  methode: string = "GET",
  corps: string = "",
  /* `upload`: the call carries a file — it goes to the definition's upload
     root when it names one (ServiceDefinition.uploadBaseUrl), on the same
     host, the path unchanged. */
  options: { upload?: boolean } = {}
): Promise<{ url: URL; headers: Record<string, string> }> {
  /* No definition, no call. The definitions come from the repositories
     (services-repo.ts): one that is not there — its catalogue never read on
     this machine, its repository removed — takes with it what guards the
     calls (the sensitive paths, the pinned parameter, the transport). Going
     on with what the connection remembers would call the API unguarded. */
  if (!PROVIDER_PRESETS[service.provider]) {
    throw new Error(t("stores.services.definitionMissing", { label: service.label, provider: service.provider }));
  }
  if (!service.apiBaseUrl) throw new Error(t("stores.services.noBaseUrl", { label: service.label }));

  const headers: Record<string, string> = { ...(service.extraHeaders ?? {}) };
  // Filet pour les services enregistrés avant la normalisation, et pour ceux
  // qu'un préréglage fournit : le chemin commence par « / », la base ne doit
  // pas s'achever par une.
  let base = service.apiBaseUrl.replace(/\/+$/, "");
  const uploadBase = options.upload ? PROVIDER_PRESETS[service.provider]?.uploadBaseUrl : undefined;
  if (uploadBase) {
    // The definition was checked against its own address; the connection's
    // may have been typed since. The credentials never follow to another host.
    if (new URL(uploadBase).host !== new URL(base).host) {
      throw new Error(t("stores.services.pathLeavesHost", { from: new URL(base).host, to: new URL(uploadBase).host }));
    }
    base = uploadBase.replace(/\/+$/, "");
  }

  /* Une API qui signe n'a aucun secret à « placer » : l'application secret ne
     part jamais, il ne sert qu'à calculer l'empreinte. On saute donc tout le
     bloc d'injection ci-dessous, et on signe à la toute fin — une fois l'URL
     complète et VÉRIFIÉE. Signer plus tôt ferait deux dégâts : l'empreinte ne
     porterait pas sur l'URL réellement envoyée, et surtout on court-circuiterait
     les garde-fous de fin de fonction (chemin relatif, hôte inchangé). */
  const aSigner = service.requestSigning === "ovh-v1";

  if (aSigner) {
    // rien à injecter ici
  } else if (service.authType === "oauth2") {
    // A product of an account travels with the account's token (accountOf):
    // asked by id, so that a renewed one is kept.
    const account = accountOf(service);
    if (account?.paused) throw new Error(t("stores.services.account.paused", { label: service.label, account: account.label }));
    // L'objet, pas l'identifiant : ce service peut être un brouillon que la
    // sonde éprouve avant enregistrement (voir getValidAccessToken).
    headers.Authorization = `Bearer ${await getValidAccessToken(account ? account.id : service)}`;
  } else if (service.authType === "none") {
    // A public API: nothing to inject, the host limit below still applies.
  } else if (service.authType === "basic") {
    if (!service.clientId || !service.clientSecret) {
      throw new Error(t("stores.services.session.credentialsMissing", { label: service.label, user: t("stores.services.session.defaultUser"), password: t("stores.services.session.defaultPassword") }));
    }
    headers.Authorization = `Basic ${Buffer.from(`${service.clientId}:${service.clientSecret}`).toString("base64")}`;
  } else if (service.authType === "session") {
    /* Une session suit exactement le cycle d'un jeton porteur : mise en cache,
       renouvelée à l'expiration, jamais montrée à l'agent. Seule la façon de la
       REJOUER change, et c'est la définition qui le dit.

       Côté cookie, on n'envoie QUE le nôtre : rejouer d'autres cookies ferait
       voyager, au gré des redirections, des choses que ce service n'a pas à
       recevoir. */
    const connexion = PROVIDER_PRESETS[service.provider]?.sessionLogin;
    if (!connexion) {
      throw new Error(t("stores.services.noSessionSupport", { label: service.label }));
    }
    const preuve = await getValidAccessToken(service);
    if (connexion.tokenField) {
      if (connexion.tokenHeader) headers[connexion.tokenHeader] = preuve;
      else headers.Authorization = `Bearer ${preuve}`;
    } else {
      // La preuve EST la paire « nom=valeur » : voir ouvrirSession, le nom du
      // cookie n'est pas connu d'avance.
      headers.Cookie = preuve;
    }
  } else {
    if (!service.apiKey) throw new Error(t("stores.services.noApiKey", { label: service.label }));
    const valeur = `${service.apiKeyPrefix ?? ""}${service.apiKey}${service.apiKeySuffix ?? ""}`;
    const nom = service.apiKeyHeader || "Authorization";
    if (service.secretPlacement === "path") {
      if (!base.includes("{secret}")) {
        throw new Error(t("stores.services.secretPlaceholderMissing", { label: service.label, placeholder: "{secret}" }));
      }
      // Posé tel quel, sans encodage : un jeton Telegram contient un « : »,
      // parfaitement légal dans un segment de chemin, et l'encoder casserait
      // l'appel. On refuse en revanche les caractères qui, eux, changeraient la
      // structure de l'URL — c'est là qu'un secret mal formé deviendrait une
      // faille plutôt qu'une erreur.
      if (/[/?#]/.test(service.apiKey)) {
        throw new Error(t("stores.services.keyForbiddenChars", { label: service.label }));
      }
      base = base.replaceAll("{secret}", service.apiKey);
    } else if (service.secretPlacement === "query") {
      query = { ...query, [nom]: valeur };
    } else {
      headers[nom] = valeur;
    }
  }

  /* An anti-forgery token the API itself hands out (Transmission): asked
     once with the same credentials, kept a while, replayed in its header. */
  const csrf = PROVIDER_PRESETS[service.provider]?.csrf;
  if (csrf) headers[csrf.header] = await jetonCsrf(service, csrf, base, headers);

  /* Une URL ABSOLUE n'est recevable que vers un hôte secondaire déclaré.
     ------------------------------------------------------------------------
     C'est le cas des liens qu'une API rend dans ses réponses : le PDF d'une
     facture OVH vit sur www.ovh.com, avec sa propre signature dans les
     paramètres. Le recoller à l'URL de base produirait une adresse absurde.

     La condition est stricte : l'hôte doit figurer dans `extraHosts`, une
     liste qui vient de la définition du service et jamais de l'agent. Toute
     autre adresse absolue est refusée ici, avant même la vérification d'hôte
     plus bas — un message clair vaut mieux qu'un « hôte bâtard » à déchiffrer. */
  const hotesSecondaires = PROVIDER_PRESETS[service.provider]?.extraHosts ?? [];
  let url: URL;

  if (/^https?:\/\//i.test(path)) {
    const absolue = new URL(path);
    if (!hotesSecondaires.includes(absolue.host)) {
      throw new Error(
        hotesSecondaires.length
          ? t("stores.services.urlRefusedAllowed", { host: absolue.host, hosts: hotesSecondaires.join(", ") })
          : t("stores.services.urlRefused", { host: absolue.host })
      );
    }
    url = absolue;
  } else if (PROVIDER_PRESETS[service.provider]?.pathStyle === "query" && !path.startsWith("?") && path !== "") {
    /* API sans chemin : l'URL de base EST l'endpoint. Un « / » seul est le
       réflexe de tout appelant — on le laisse passer en le traitant comme rien,
       parce que refuser une intention parfaitement claire n'apprend rien à
       personne. Un vrai chemin, en revanche, est une erreur de compréhension :
       on le dit AVANT l'appel, plutôt que de laisser le service répondre un 404
       muet qui ne désigne pas la cause. */
    if (path !== "/") {
      throw new Error(t("stores.services.pathRefusedNoPaths", { path }));
    }
    url = new URL(base);
  } else if (path === "" || path.startsWith("?")) {
    /* Certaines API n'ont PAS de chemin : l'URL de base est l'endpoint, et tout
       se joue dans les paramètres. Torznab est le cas d'école — un indexeur
       s'interroge par `…/api?t=caps`, jamais par `…/api/quelquechose`.

       Coller un « / » y change l'adresse : `…/api` et `…/api/` sont deux
       ressources différentes, et la seconde répond 404 chez la plupart des
       implémentations. On accepte donc la chaîne vide et la requête seule, et
       on fusionne ses paramètres dans ceux de la base — qui peut déjà en
       porter, quand l'utilisateur a collé une URL complète. */
    url = new URL(base);
    for (const [cle, valeur] of new URLSearchParams(path.slice(1))) url.searchParams.append(cle, valeur);
  } else {
    /* Sinon le chemin est relatif, point. L'exiger explicitement rend le refus
       lisible : sans cette règle, « //evil.com/x » se collait à l'URL de base et
       produisait un hôte bâtard, refusé plus loin mais avec un message
       incompréhensible. */
    if (!path.startsWith("/")) {
      throw new Error(t("stores.services.pathRefusedRelative", { path }));
    }
    url = new URL(base + path);
  }
  for (const [cle, valeur] of Object.entries(query)) url.searchParams.set(cle, valeur);

  /* Le paramètre imposé est posé EN DERNIER, donc il écrase celui que l'agent
     aurait fourni. C'est là toute sa valeur : une consigne dans le prompt se
     contourne, un paramètre réécrit avant l'envoi, non. */
  const pin = PROVIDER_PRESETS[service.provider]?.pinnedParam;
  if (pin && service.pinnedValue) url.searchParams.set(pin.name, service.pinnedValue);

  /* L'agent choisit le chemin : il ne doit pas pouvoir s'en servir pour changer
     d'hôte et faire partir la clé ailleurs. Un chemin qui commence par `//` ou
     par un schéma complet y suffirait. On compare donc l'hôte obtenu à celui de
     l'URL de base, et on refuse toute divergence — c'est ce qui borne un
     identifiant au service auquel il appartient. */
  const attendu = new URL(base).host;
  const secondaires = hotesSecondaires;
  const horsHote = url.host !== attendu;
  if (horsHote && !secondaires.includes(url.host)) {
    throw new Error(
      secondaires.length
        ? t("stores.services.pathLeavesHostAllowed", { from: attendu, to: url.host, hosts: secondaires.join(", ") })
        : t("stores.services.pathLeavesHost", { from: attendu, to: url.host })
    );
  }
  /* Nor may the path climb out of the API's root. On a host that serves
     several APIs — www.googleapis.com: Calendar, Drive, Gmail — a connection
     is bounded to its own (`/calendar/v3`), and its guards are written for
     that one; an address resolves `..` and `%2e%2e` alike, so the check is
     made on the result. It matters most where one token opens several
     products (an account, see accountOf). */
  const racine = new URL(base).pathname.replace(/\/+$/, "");
  if (!horsHote && racine && url.pathname !== racine && !url.pathname.startsWith(`${racine}/`)) {
    throw new Error(t("stores.services.pathLeavesBase", { path }));
  }
  if (horsHote) {
    /* Hôte secondaire : on retire TOUT ce qui identifie le compte. Ces URL
       portent leur propre autorisation — une signature dans leurs paramètres —
       et y joindre la clé du service reviendrait à la confier à un tiers, pour
       rien. C'est la contrepartie qui rend `extraHosts` acceptable. */
    for (const nom of Object.keys(headers)) delete headers[nom];
    if (service.secretPlacement === "query") url.searchParams.delete(service.apiKeyHeader || "Authorization");
    // And never in clear: what goes to a secondary host is a signed address.
    if (url.protocol !== "https:") throw new Error(t("stores.services.pathLeavesHost", { from: attendu, to: url.host }));
  }

  /* Ici, et pas avant : l'URL est complète (paramètres et paramètre imposé
     compris) et elle a passé les contrôles d'hôte. C'est exactement celle qui
     partira, donc exactement celle qu'il faut signer.

     Mais JAMAIS vers un hôte secondaire. La signature identifie le compte ;
     l'envoyer ailleurs qu'à l'API du service la donne à un tiers, pour rien —
     ces URL portent déjà leur propre autorisation. Le nettoyage plus haut ne
     suffisait pas : il s'exécute avant cette ligne, qui la réintroduisait. */
  if (aSigner && !horsHote) Object.assign(headers, signerRequete(service, methode, url, corps));

  return { url, headers };
}

/**
 * @param sessionPath Fichier d'historique de la session : chaque appel y laisse
 *   une ligne. Une commande shell était tracée, un appel à un agenda ou à une
 *   boîte mail ne l'était pas — alors qu'il touche des données qui ne sont même
 *   pas sur la machine, et qu'on n'a aucun autre moyen de savoir après coup ce
 *   qu'un agent y a fait.
 * @param lectureSeule Restreint cet agent aux méthodes qui ne modifient rien.
 *   Les portées OAuth ne savent pas dire « lecture seule sur ce compte » : ce
 *   garde-fou-ci est le seul qui distingue consulter de changer.
 */
/**
 * Réécrit le paramètre imposé dans un corps JSON.
 *
 * L'imposer dans l'URL ne suffit pas : l'API Telegram accepte les mêmes champs
 * dans le corps, et un agent qui y glisse un autre `chat_id` contournerait la
 * contrainte. On réécrit donc les deux, ou on laisse le corps intact quand ce
 * n'est pas du JSON — l'URL fait alors foi.
 */
export function forcerParamImpose(service: ServiceConnection, body: string | undefined): string | undefined {
  const pin = PROVIDER_PRESETS[service.provider]?.pinnedParam;
  if (!pin || !service.pinnedValue || !body) return body;
  try {
    const objet = JSON.parse(body);
    if (objet && typeof objet === "object" && !Array.isArray(objet)) {
      objet[pin.name] = service.pinnedValue;
      return JSON.stringify(objet);
    }
  } catch {
    // Corps non-JSON : rien à réécrire, la contrainte de l'URL reste.
  }
  return body;
}

export interface ProbeResult {
  ok: boolean;
  /** Statut HTTP obtenu, ou null si rien n'est parti. */
  status: number | null;
  /** Ce qu'on dit à l'utilisateur. Rédigé pour lui, pas pour un journal. */
  message: string;
  /** Vrai quand l'hôte répond mais qu'on n'a pas pu valider la clé, faute de
   *  requête de référence pour ce service. */
  partiel?: boolean;
  /** An SSH service: the fingerprint the host showed — to pin on a first
   *  test, or the new one when `sshCode` is "hostkey-changed". */
  hostKey?: string;
  sshCode?: SshFailureCode;
}

/**
 * Éprouve une connexion en l'utilisant vraiment.
 *
 * Un service à clé était marqué « connecté » dès sa création, sans que rien
 * n'ait jamais été appelé : une URL fautive ou une clé périmée ne se voyait
 * qu'au premier usage par un agent, c'est-à-dire trop tard. On envoie donc une
 * requête inoffensive — celle du préréglage quand il en déclare une — et le
 * statut découle du résultat.
 *
 * Passe par prepareRequest(), le même code que les appels réels : une sonde qui
 * emprunterait un autre chemin ne prouverait rien de ce chemin-là.
 */
export async function probeService(service: ServiceConnection): Promise<ProbeResult> {
  const preset = PROVIDER_PRESETS[service.provider];

  // Une boîte mail ne se sonde pas en HTTP : IMAP et SMTP, chacun le sien.
  if (preset?.mail) {
    const r = await sonderMail(service, preset.mail);
    return { ok: r.ok, status: null, message: r.message };
  }
  // A machine over SSH: signing in is the test, and it learns the host's key.
  if (preset?.ssh) {
    const r = await probeSsh(service, preset.ssh);
    return { ok: r.ok, status: null, message: r.message, ...(r.hostKey ? { hostKey: r.hostKey } : {}), ...(r.code ? { sshCode: r.code } : {}) };
  }
  const chemin = preset?.testPath;

  try {
    // Sans requête de référence, on se contente de joindre la racine : ça
    // distingue déjà une URL fautive d'une URL correcte, et c'est honnête de
    // le dire plutôt que d'annoncer une connexion vérifiée.
    const methode = preset?.testMethod ?? "GET";
    const corps = methode === "POST" ? preset?.testBody ?? "{}" : "";
    const { url, headers } = await prepareRequest(service, chemin ?? "/", preset?.testQuery ?? {}, methode, corps);
    if (corps) headers["Content-Type"] = "application/json";
    const res = await fetchSameHost(url, { method: methode, headers, ...(corps ? { body: corps } : {}), signal: AbortSignal.timeout(15_000) });

    if (res.status === 401 || res.status === 403) {
      /* En client_credentials, un 403 ne dit rien de la clé : un secret
         invalide aurait échoué bien plus tôt, à l'obtention du jeton. Arrivé
         jusqu'ici, le jeton est bon et c'est le compte qui n'a pas le droit —
         chez la plupart des fournisseurs, parce qu'aucune politique ne lui en
         a encore accordé. Le dire évite de repartir chercher une faute de
         frappe dans un secret parfaitement correct. */
      if (res.status === 403 && service.oauthGrant === "client_credentials") {
        return {
          ok: false,
          status: 403,
          message: t("stores.services.probe.forbiddenResource"),
        };
      }
      /* Le corps de la réponse est repris : les API disent souvent précisément
         ce qui cloche — OVH répond « This application key is invalid » plutôt
         qu'un refus muet — et notre phrase générique le masquait, laissant
         chercher entre trois causes possibles. */
      const detail = (await res.text().catch(() => "")).trim().slice(0, 200);
      return {
        ok: false,
        status: res.status,
        message:
          t("stores.services.probe.refused", { status: res.status }) +
          (detail ? ` ${t("stores.services.serviceAnswer", { body: detail })}` : ""),
      };
    }
    /* `undefined`, pas « faux » : une requête de référence peut très bien être
       la chaîne vide — c'est le cas d'une API dont l'URL de base EST l'endpoint,
       qui s'éprouve par ses seuls paramètres. La tester comme un booléen la
       faisait passer pour absente, et la sonde annonçait ne rien avoir vérifié
       alors qu'elle venait de valider la clé. */
    if (chemin === undefined) {
      return { ok: true, status: res.status, partiel: true, message: t("stores.services.probe.keyUnchecked", { status: res.status }) };
    }
    if (res.status === 404) {
      // Le serveur répond, mais pas là où on frappe : c'est l'URL de base qui
      // est en cause, presque jamais la clé.
      return {
        ok: false,
        status: 404,
        message: url.search
          ? t("stores.services.probe.notFoundWithParams", { path: url.pathname })
          : t("stores.services.probe.notFound", { path: url.pathname }),
      };
    }
    if (res.status >= 400) {
      const texte = await res.text().catch(() => "");
      return { ok: false, status: res.status, message: t("stores.services.probe.httpError", { status: res.status, body: texte.slice(0, 200) }).trim() };
    }

    /* Un 200 ne suffit pas quand le service est aussi un site web : une URL de
       base incomplète tombe sur la page d'accueil, qui répond 200 avec du HTML.
       Sans ce contrôle la sonde annonçait « Connexion vérifiée » alors que
       l'agent allait recevoir la page du site à la place de l'API. */
    const attendu = preset?.testExpect;
    if (attendu) {
      const debut = (await res.text().catch(() => "")).slice(0, 4_000);
      if (!debut.includes(attendu)) {
        return {
          ok: false,
          status: res.status,
          message: /^\s*<(!doctype|html)/i.test(debut)
            ? t("stores.services.probe.notApiWebPage", { status: res.status })
            : t("stores.services.probe.notApi", { status: res.status }),
        };
      }
    }
    return { ok: true, status: res.status, message: t("stores.services.probe.verified") };
  } catch (error) {
    /* `fetch` ne dit rien de lui-même : son message vaut « fetch failed », et la
       vraie raison (DNS, port fermé, TLS) est enfouie dans `cause`. Sans la
       déplier, l'utilisateur reçoit un message qui ne l'aide en rien. */
    const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
    const brut = [error instanceof Error ? error.message : String(error), cause?.code, cause?.message]
      .filter(Boolean)
      .join(" ");
    const message = /timeout|abort/i.test(brut)
      ? t("stores.services.probe.noAnswer")
      : /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(brut)
        ? t("stores.services.probe.hostNotFound")
        : /ECONNREFUSED/i.test(brut)
          ? t("stores.services.probe.connectionRefused")
          : /CERT|SSL|self.signed|UNABLE_TO_VERIFY/i.test(brut)
            ? t("stores.services.probe.tlsRefused")
            : /ECONNRESET|EPIPE/i.test(brut)
              ? t("stores.services.probe.connectionReset")
              : t("stores.services.probe.failed", { reason: brut });
    return { ok: false, status: null, message };
  }
}

/**
 * Essai qui produit un effet visible — pour Telegram, un vrai message.
 *
 * `probeService` prouve que la clé est valide ; il ne prouve pas que le message
 * arrive quelque part. Pour un service dont le métier est d'envoyer, seule la
 * destination compte, et elle ne se vérifie qu'en envoyant.
 */
export async function liveTestService(service: ServiceConnection): Promise<ProbeResult> {
  const essai = PROVIDER_PRESETS[service.provider]?.liveTest;
  if (!essai) return { ok: false, status: null, message: t("stores.services.liveTest.unavailable") };

  try {
    const { url, headers } = await prepareRequest(service, essai.path, essai.params);
    const res = await fetchSameHost(url, { method: essai.method, headers, signal: AbortSignal.timeout(15_000) });
    const texte = await res.text().catch(() => "");
    if (!res.ok) {
      return { ok: false, status: res.status, message: t("stores.services.liveTest.failed", { status: res.status, body: texte.slice(0, 220) }).trim() };
    }
    return { ok: true, status: res.status, message: t("stores.services.liveTest.sent") };
  } catch (error) {
    return { ok: false, status: null, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Champs qu'un humain peut retoucher depuis l'interface. Les jetons OAuth n'y
 *  sont pas : ils se gagnent par le flux de connexion, jamais à la main. */
export interface EditServiceInput {
  label?: string;
  apiBaseUrl?: string;
  scopes?: string[];
  clientId?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  secretPlacement?: SecretPlacement;
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  apiKeySuffix?: string;
  pinnedValue?: string;
  agentNotes?: string;
  /**
   * Laisse l'agent VOIR la clé de ce service dans les réponses.
   *
   * Par défaut Allkin la remplace : beaucoup d'API la répètent dans ce qu'elles
   * renvoient — un flux Torznab la remet dans le lien de téléchargement de
   * chaque résultat — et une seule requête suffirait à la déposer dans le
   * contexte, où elle resterait pour toute la conversation.
   *
   * Mais un masque casse ce qu'il protège quand l'URL rendue n'est utilisable
   * QUE telle quelle : une adresse signée, un lien à usage unique, un jeton de
   * téléchargement inclus dans la réponse. L'agent reçoit alors une adresse
   * morte.
   *
   * Ce réglage est donc par CONNEXION, et à décocher par défaut. Il ne se
   * justifie que pour les services dont on a constaté que la reconstruction est
   * impossible — pas par confort. La clé exposée est lue par le modèle, part
   * chez le fournisseur du modèle avec le reste du contexte, et se retrouve
   * dans les fichiers de session sur le disque.
   */
  exposeSecret?: boolean;
  /** Voir ServiceConnection.autoApprove. */
  autoApprove?: boolean;
  /** Vide ou absent = on garde le secret déjà enregistré. Un formulaire ne
   *  peut pas réafficher une clé (elle ne sort jamais d'ici) : sans cette
   *  règle, modifier un simple libellé l'effacerait. */
  apiKey?: string;
  clientSecret?: string;
  /** An SSH service: the fingerprint to trust from now on (the page's test
   *  showed it); "" forgets it, and no agent reaches the machine until the
   *  next test. */
  hostKey?: string;
  /** An SSH service signs in with one of the two: the other secret is dropped. */
  sshAuth?: "password" | "key";
  /** An account: the products ticked, as the form sent them. */
  products?: unknown;
}

/**
 * Modification d'un service par l'utilisateur.
 *
 * Séparée d'updateService(), qui sert au flux OAuth et écrit ce qu'on lui donne :
 * ici on protège deux choses que ce flux n'a pas à connaître — les secrets qu'on
 * ne peut pas réafficher, et la cohérence entre des identifiants OAuth et les
 * jetons qu'ils ont produits.
 */
export function editService(id: string, input: EditServiceInput): RedactedServiceConnection {
  const current = getService(id);
  if (!current) throw new Error(t("stores.services.unknown", { id }));

  const label = input.label?.trim();
  if (input.label !== undefined && !label) throw new Error(t("stores.services.nameRequired"));

  /* A product of an account has a name, notes and its own switches; its
     credentials, its scopes and its address are the account's and its
     definition's — nothing typed changes them. */
  if (current.accountId) {
    const updated: ServiceConnection = { ...current };
    if (label) updated.label = label;
    if (input.agentNotes !== undefined) updated.agentNotes = input.agentNotes;
    if (input.autoApprove !== undefined) updated.autoApprove = input.autoApprove;
    writeService(updated);
    return redact(withAccountState(updated));
  }
  const products = input.products !== undefined ? readProducts(current.provider, input.products) : undefined;
  // An account's scopes are those of its ticked products, nothing typed.
  if (products) input = { ...input, scopes: [...new Set(Object.values(products).flat())] };

  const updated: ServiceConnection = { ...current };
  if (label) updated.label = label;
  if (products) updated.products = products;
  for (const cle of ["clientId", "authorizeUrl", "tokenUrl", "apiKeyHeader", "apiKeyPrefix", "apiKeySuffix"] as const) {
    if (input[cle] !== undefined) updated[cle] = input[cle];
  }
  if (input.apiBaseUrl !== undefined) updated.apiBaseUrl = normaliserBaseUrl(input.apiBaseUrl);
  if (input.secretPlacement !== undefined) updated.secretPlacement = input.secretPlacement;
  if (input.scopes !== undefined) updated.scopes = input.scopes;
  if (input.pinnedValue !== undefined) updated.pinnedValue = input.pinnedValue;
  if (input.agentNotes !== undefined) updated.agentNotes = input.agentNotes;
  if (input.exposeSecret !== undefined) updated.exposeSecret = input.exposeSecret;
  if (input.autoApprove !== undefined) updated.autoApprove = input.autoApprove;
  // Un champ de secret laissé vide veut dire « inchangé », jamais « efface ».
  if (input.apiKey) updated.apiKey = input.apiKey;
  if (input.clientSecret) updated.clientSecret = input.clientSecret;
  if (PROVIDER_PRESETS[current.provider]?.ssh) {
    if (input.sshAuth === "password") delete updated.apiKey;
    if (input.sshAuth === "key") delete updated.clientSecret;
    if (input.hostKey === "") delete updated.hostKey;
    else if (input.hostKey !== undefined && SSH_HOST_KEY_PATTERN.test(input.hostKey)) updated.hostKey = input.hostKey;
  }

  /* Changer ce qui a produit les jetons les périme : de nouveaux identifiants
     ou de nouvelles portées ne correspondent plus à ce que le fournisseur a
     accordé. On repasse donc en « à connecter » et on jette les jetons, plutôt
     que de laisser le service paraître connecté et échouer au premier appel. */
  if (current.authType === "oauth2" || current.authType === "session") {
    const identifiantsChanges =
      (input.clientId !== undefined && input.clientId !== current.clientId) ||
      Boolean(input.clientSecret) ||
      // The same scopes in another order are the same grant.
      (input.scopes !== undefined && [...new Set(input.scopes)].sort().join(" ") !== [...new Set(current.scopes ?? [])].sort().join(" "));
    if (identifiantsChanges && current.accessToken) {
      delete updated.accessToken;
      delete updated.refreshToken;
      delete updated.tokenExpiresAt;
      updated.status = "pending";
      updated.lastError = undefined;
    }
  }

  writeService(updated);
  if (products) syncAccountProducts(updated.id);
  return redact(updated);
}

/** Pauses or resumes a service; its settings are untouched. */
export function setServicePaused(id: string, paused: boolean): RedactedServiceConnection {
  const current = getService(id);
  if (!current) throw new Error(t("stores.services.unknown", { id }));
  const updated: ServiceConnection = { ...current };
  if (paused) updated.paused = true;
  else delete updated.paused;
  writeService(updated);
  return redact(updated);
}

export function removeService(id: string): void {
  // The products of an account go with it: they have no token without it.
  for (const product of linkedServices(id)) removeService(product.id);
  rmSync(serviceFilePath(id), { force: true });
  forgetServiceUsage(id);
  for (const agent of listAgents()) {
    if (agent.enabledServiceIds?.includes(id)) {
      updateAgent(agent.id, { enabledServiceIds: agent.enabledServiceIds.filter((s) => s !== id) });
    }
  }
}

const TOKEN_REFRESH_MARGIN_MS = 60_000;

/**
 * Obtient un jeton pour un service OAuth2, en travaillant sur l'OBJET et non
 * sur un identifiant en base.
 *
 * La distinction n'est pas cosmétique : la sonde de connexion éprouve un
 * service qui n'est pas encore enregistré (voir le « brouillon » de
 * /api/services/test). Une fonction qui relit le service par son id échouait
 * là-dessus sur « Service inconnu : brouillon » — un message incompréhensible
 * pour qui essayait simplement d'ajouter un service.
 *
 * Ne persiste rien : c'est l'appelant qui décide s'il y a quelque chose à
 * enregistrer, et il ne peut le faire que pour un service qui existe.
 */

/**
 * Ouvre une session : identifiant et mot de passe contre une preuve périssable.
 *
 * C'est le pendant de `demanderJeton` pour les applications auto-hébergées, qui
 * n'ont ni OAuth2 ni clé d'API. Le mot de passe ne sert QUE là, et ne quitte
 * jamais Allkin ; ce qui voyage ensuite est la preuve — révocable côté service
 * sans toucher au mot de passe.
 *
 * Deux formes de preuve, décrites par la définition (voir sessionLogin) :
 *   · un COOKIE, qu'il faut découper soi-même d'un `Set-Cookie`, `fetch`
 *     n'ayant pas de bocal à cookies             (qBittorrent) ;
 *   · un JETON dans le JSON de la réponse, rejoué en `Authorization: Bearer`
 *                                               (Nginx Proxy Manager).
 *
 * Le piège commun à ces API maison : l'échec n'est pas toujours un code
 * d'erreur. qBittorrent répond 200 « Fails. », Nginx Proxy Manager répond 400
 * là où on attendrait 401 — d'où `failureBody`, et d'où le corps de la réponse
 * recopié dans les messages. Une session refusée doit dire POURQUOI, sinon on
 * cherche une faute de frappe dans un mot de passe parfaitement correct.
 */
async function ouvrirSession(
  service: ServiceConnection
): Promise<{ accessToken: string; expiresAt?: string }> {
  const connexion = PROVIDER_PRESETS[service.provider]?.sessionLogin;
  if (!connexion) throw new Error(t("stores.services.noSessionSupport", { label: service.label }));
  if (!service.apiBaseUrl) throw new Error(t("stores.services.noBaseUrl", { label: service.label }));
  // What the form calls the two fields, named inside the messages below.
  const user = connexion.userLabel ?? t("stores.services.session.defaultUser");
  const password = connexion.passLabel ?? t("stores.services.session.defaultPassword");
  if (!service.clientId || !service.clientSecret) {
    throw new Error(t("stores.services.session.credentialsMissing", { label: service.label, user, password }));
  }

  const identifiants = {
    [connexion.userField]: service.clientId,
    [connexion.passField]: service.clientSecret,
  };
  const enJson = connexion.bodyFormat === "json" || Boolean(connexion.bodyTemplate);
  // A template carries the whole envelope; the two values go in JSON-escaped.
  const corpsEnvoye = connexion.bodyTemplate
    ? connexion.bodyTemplate
        .replaceAll("{user}", JSON.stringify(service.clientId).slice(1, -1))
        .replaceAll("{password}", JSON.stringify(service.clientSecret).slice(1, -1))
    : enJson
      ? JSON.stringify(identifiants)
      : new URLSearchParams(identifiants);

  const cible = new URL(service.apiBaseUrl.replace(/\/+$/, "") + connexion.path);
  const res = await fetch(cible, {
    method: "POST",
    headers: {
      "Content-Type": enJson ? "application/json" : "application/x-www-form-urlencoded",
      // Sans quoi certains rendent du HTML sur une erreur, et le message
      // qu'on remonte à l'utilisateur devient une page entière.
      ...(enJson ? { Accept: "application/json" } : {}),
    },
    body: corpsEnvoye,
    // Sans quoi une redirection emporterait les identifiants ailleurs.
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });

  const corps = (await res.text().catch(() => "")).trim();
  /* Extrait du corps, pour les messages d'erreur. Les API maison y disent
     précisément ce qui cloche (« Invalid email or password ») et le masquer
     derrière une phrase générique fait chercher entre trois causes.

     Sauf quand c'est du HTML : c'est alors le serveur web qui répond, pas
     l'API, et recopier sa page d'erreur n'apprend rien. Le dire en une phrase
     vaut mieux — c'est presque toujours qu'il manque le chemin de l'API à la
     fin de l'URL de base. */
  const estHtml = /^\s*<(!doctype|html)/i.test(corps);
  const extrait = estHtml
    ? ` ${t("stores.services.session.answerIsWebPage")}`
    : corps.length > 0 && corps.length < 200
      ? ` ${t("stores.services.serviceAnswer", { body: corps })}`
      : "";

  if (res.status === 401 || res.status === 403 || (connexion.failureBody && corps.includes(connexion.failureBody))) {
    throw new Error(t("stores.services.session.refused", { label: service.label, user, password }) + extrait);
  }
  if (res.status === 404) {
    /* Le formulaire de connexion existe toujours, sur toute installation : un
       404 dessus ne parle donc pas des identifiants mais de l'adresse. Le dire
       évite de faire chercher un mot de passe parfaitement correct. */
    throw new Error(t("stores.services.session.loginNotFound", { label: service.label, path: connexion.path }));
  }
  if (!res.ok) throw new Error(t("stores.services.session.httpError", { label: service.label, status: res.status }) + extrait);

  /* ---- Un jeton rendu dans le corps ----
     Nginx Proxy Manager : `{ "token": "eyJ…", "expires": "2026-…Z" }`. On lit
     la date qu'il annonce plutôt que d'en supposer une — contrairement au
     cookie plus bas, elle est absolue et fiable. */
  if (connexion.tokenField) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(corps) as Record<string, unknown>;
    } catch {
      throw new Error(t("stores.services.session.notJson", { label: service.label }) + extrait);
    }

    // A dotted path reaches a nested token (Pi-hole: session.sid).
    const jeton = connexion.tokenField.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), data);
    if (typeof jeton !== "string" || jeton.length === 0) {
      /* Cas vu chez Nginx Proxy Manager : un compte protégé par
         double authentification reçoit un 200 sans jeton, avec un
         `requires_2fa` à la place. Recopier le corps est ce qui permet de le
         comprendre — il n'y a rien à corriger dans le mot de passe. */
      throw new Error(
        t("stores.services.session.noToken", { label: service.label, field: connexion.tokenField }) + extrait
      );
    }

    /* Une date annoncée n'est crue que si elle est lisible ET future : un
       service qui rendrait une date passée ferait redemander un jeton à chaque
       appel, en boucle et sans jamais le dire. */
    let expiresAt: string | undefined;
    const annoncee = connexion.expiresField ? data[connexion.expiresField] : undefined;
    if (typeof annoncee === "string") {
      const quand = Date.parse(annoncee);
      if (Number.isFinite(quand) && quand > Date.now()) expiresAt = new Date(quand).toISOString();
    }
    return {
      accessToken: jeton,
      expiresAt: expiresAt ?? new Date(Date.now() + (connexion.ttlSeconds ?? 1800) * 1000).toISOString(),
    };
  }

  if (!connexion.cookieName) {
    throw new Error(t("stores.services.session.noProofLocation", { label: service.label }));
  }
  const nomCookie = connexion.cookieName;

  /* `getSetCookie()` rend les en-têtes Set-Cookie un par un — les concaténer
     comme le fait `get()` rendrait le découpage ambigu, une date d'expiration
     contenant elle-même des virgules. */
  const cookies = res.headers.getSetCookie?.() ?? [];
  /* On reconnaît le cookie par un fragment de son nom, et on garde la paire
     « nom=valeur » ENTIÈRE. Le nom exact peut dépendre de l'installation :
     qBittorrent 5 y met son port (QBT_SID_8080) là où la version 4 écrivait
     SID. Rejouer le nom reçu plutôt qu'un nom supposé rend le service
     indifférent à ces variations. */
  const paire = cookies
    .map((c) => c.split(";")[0])
    .find((c) => c.split("=")[0].includes(nomCookie));
  if (!paire) {
    throw new Error(t("stores.services.session.noCookie", { label: service.label, cookie: nomCookie }));
  }

  /* On ne lit pas l'expiration annoncée par le cookie : celle de qBittorrent
     est une durée d'INACTIVITÉ, remise à zéro à chaque appel. Une durée fixe et
     prudente vaut mieux — au pire on rouvre une session pour rien, ce qui
     coûte un aller-retour. */
  const duree = (connexion.ttlSeconds ?? 1800) * 1000;
  return { accessToken: paire, expiresAt: new Date(Date.now() + duree).toISOString() };
}
async function demanderJeton(
  service: ServiceConnection
): Promise<{ accessToken: string; refreshToken?: string; expiresAt?: string }> {
  if (service.authType === "session") return ouvrirSession(service);

  /* Deux façons de retrouver un jeton, selon le flux du service.
     ------------------------------------------------------------------------
     client_credentials n'a pas de refresh_token, et n'en a pas besoin : le
     couple identifiant/secret EST la preuve d'identité, on redemande un jeton
     neuf avec. C'est ce qui rend ce flux adapté à un agent — rien n'expire
     jamais définitivement, il n'y a personne à renvoyer vers un navigateur.

     authorization_code, lui, échange le refresh_token : le jeton était rendu
     au nom d'un humain, et sans son refresh_token il faut le redemander à cet
     humain. */
  const parCredentials = service.oauthGrant === "client_credentials";

  if (parCredentials) {
    if (!service.tokenUrl || !service.clientId || !service.clientSecret) {
      throw new Error(t("stores.services.oauth.clientCredentialsMissing", { label: service.label }));
    }
  } else if (!service.refreshToken || !service.tokenUrl || !service.clientId) {
    throw new Error(t("stores.services.oauth.tokenExpired", { label: service.label }));
  }

  /* La portée d'un client_credentials vient du PRÉRÉGLAGE, pas des cases que
     l'utilisateur a cochées — et elle n'est pas facultative.

     OVH répond `invalid_scope` quand on ne lui en envoie AUCUNE : la portée
     n'est pas ce qui restreint l'accès (c'est l'IAM qui s'en charge), c'est un
     champ obligatoire de la demande. La faire dépendre d'une case à cocher
     revenait à laisser l'utilisateur casser sa connexion en ne cochant rien,
     sans qu'aucun libellé ne le prévienne. */
  const porteesParDefaut = PROVIDER_PRESETS[service.provider]?.commonScopes?.map((s) => s.value) ?? [];
  const portees = service.scopes?.length ? service.scopes : porteesParDefaut;

  // Basic: the pair goes in a header, not in the body (see tokenClientAuth).
  const enBasic = PROVIDER_PRESETS[service.provider]?.tokenClientAuth === "basic";
  const preset = PROVIDER_PRESETS[service.provider];
  const body = parCredentials
    ? new URLSearchParams({
        grant_type: preset?.tokenGrantType ?? "client_credentials",
        ...(enBasic ? {} : { client_id: service.clientId!, client_secret: service.clientSecret! }),
        // A third value some servers want with the pair (Zoom's account id).
        ...(preset?.oauthAccountField && service.apiKey ? { [preset.oauthAccountField.param]: service.apiKey } : {}),
        ...(portees.length ? { scope: portees.join(" ") } : {}),
      })
    : new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: service.refreshToken!,
        client_id: service.clientId!,
        ...(service.clientSecret ? { client_secret: service.clientSecret } : {}),
      });

  const poster = (corps: URLSearchParams) =>
    fetch(service.tokenUrl!, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(PROVIDER_PRESETS[service.provider]?.extraHeaders ?? {}),
        ...(enBasic ? { Authorization: `Basic ${Buffer.from(`${service.clientId}:${service.clientSecret ?? ""}`).toString("base64")}` } : {}),
      },
      body: corps,
    });

  const res = await poster(body);
  const texteErreur = res.ok ? "" : await res.text().catch(() => "");

  if (!res.ok) {
    // Le message du serveur d'autorisation est recopié tel quel : « invalid_client »
    // dit exactement ce qu'il faut corriger, et le masquer derrière une phrase
    // générique ferait chercher ailleurs.
    throw new Error(t("stores.services.oauth.serverRefused", { status: res.status, body: texteErreur.slice(0, 300) }));
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number; refresh_token?: string };
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? service.refreshToken,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : undefined,
  };
}

/**
 * Jeton d'accès valide pour un service oauth2, renouvelé au besoin. Usage
 * interne uniquement (outil MCP / routes OAuth) — ne jamais renvoyer la valeur
 * retournée dans une réponse HTTP publique.
 *
 * Accepte soit un identifiant (service enregistré : le jeton obtenu est
 * conservé), soit l'objet lui-même (brouillon de la sonde : rien n'est écrit,
 * puisqu'il n'existe nulle part).
 */
export async function getValidAccessToken(idOuService: string | ServiceConnection): Promise<string> {
  const enregistre = typeof idOuService === "string";
  const service = enregistre ? getService(idOuService) : idOuService;
  if (!service) throw new Error(t("stores.services.unknown", { id: idOuService as string }));
  if (service.authType === "api_key") throw new Error(t("stores.services.noTokenFlow"));
  const account = accountOf(service);
  if (account) return getValidAccessToken(account.id);

  /* Une session s'ouvre comme un client_credentials : les identifiants
     suffisent, il n'y a personne à renvoyer vers un navigateur. Le reste de la
     fonction — cache, marge d'expiration, renouvellement, persistance — vaut
     pour l'un comme pour l'autre. */
  const sansEtapeHumaine = service.authType === "session" || service.oauthGrant === "client_credentials";

  if (!service.accessToken && !sansEtapeHumaine) {
    throw new Error(t("stores.services.notConnected", { label: service.label }));
  }

  const expiresAt = service.tokenExpiresAt ? new Date(service.tokenExpiresAt).getTime() : 0;
  if (service.accessToken && expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) {
    return service.accessToken;
  }

  let jeton: Awaited<ReturnType<typeof demanderJeton>>;
  try {
    jeton = await demanderJeton(service);
  } catch (error) {
    // L'échec n'est consigné que pour un service qui existe : un brouillon n'a
    // pas de fiche où écrire, et la sonde rapporte l'erreur à l'écran.
    if (enregistre) {
      updateService(service.id, {
        status: "error",
        lastError: error instanceof Error ? error.message.slice(0, 300) : String(error),
      });
    }
    throw error;
  }

  if (enregistre) {
    updateService(service.id, {
      accessToken: jeton.accessToken,
      refreshToken: jeton.refreshToken,
      tokenExpiresAt: jeton.expiresAt,
      status: "connected",
      lastError: undefined,
    });
  }
  return jeton.accessToken;
}
