/**
 * Services come from repositories — all of them.
 *
 * Allkin ships no definition of its own any more (2026-11-16): the ones that
 * lived in src/services/<id>/index.ts are folders of the Allkin Hub,
 * Allkin's own repository (see repos.ts), and every other repository may
 * bring more. A service is a folder holding a declarative file,
 *
 *   services/<id>/service.json     the definition — the fields of
 *                                  ServiceDefinition (services/types.ts), plus
 *                                  `locales` for the texts the user reads
 *   services/<id>/README.md        the help, in English; README-FR.md,
 *                                  README-ES.md, README-DE.md for the others
 *
 * A definition is data, never code: it says where the API is, how the secret
 * travels and how to probe the connection. It is read field by field against
 * the shape below — an unknown field is dropped, a field of the wrong type
 * refuses the whole definition.
 *
 * Loaded definitions are registered in PROVIDER_PRESETS, in the order of the
 * repositories: Allkin's own first, then the added ones, and the first to
 * name an id keeps it — a repository of the user's own, or the workshop of an
 * agent, never replaces GitHub's definition with its own. A local source is
 * read from disk on every load; a remote one lists its services in its
 * `catalogue.json` (`services: [{ id, definition, readmes }]`), kept on the
 * disk: the last copy read is what a start, a worker and a machine without
 * network work from.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR } from "./config.js";
import { currentLanguage } from "./i18n.js";
import { allRepos, repoIsSigned, repoValidates, type RepoSource } from "./repos.js";
import { CATALOGUE_SIGNATURE_SUFFIX, isCatalogueSignatureValid } from "./catalogue-signature.js";
import { PROVIDER_PRESETS } from "./services/index.js";
import type { ServiceDefinition } from "./services/types.js";
import { PENDING, type Validation } from "./validation-status.js";

const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const FETCH_TIMEOUT_MS = 20_000;
const CATALOGUE_MAX_BYTES = 4 * 1024 * 1024;
const README_MAX_BYTES = 512 * 1024;
const CACHE_TTL_MS = 60 * 60 * 1000;
const README_NAMES = new Set(["README.md", "README-FR.md", "README-ES.md", "README-DE.md"]);
/** What one of Allkin's repositories offers was published by the owner (the
 *  same words as plugins-repo.ts, which this file must not import: it loads
 *  the whole plugin store). */
const ALLKIN_VALIDATION: Validation = { status: "validated", by: "Allkin" };

export const SERVICE_AUTH_TYPES = ["oauth2", "api_key", "session", "basic", "none"] as const;
export const SERVICE_CATEGORIES = ["ai", "dev", "cloud", "office", "messaging", "media", "home", "data", "finance", "marketing", "generic"] as const;

/* ---------------------------------------------------------------------------
   The shape of a definition
   ------------------------------------------------------------------------- */

type Shape =
  | "string"
  | "boolean"
  | "number"
  | "strings"
  | "stringMap"
  | readonly string[] // one of
  | { object: Record<string, Shape>; required?: string[] }
  | { list: Record<string, Shape>; required?: string[] };

const METHODS = ["*", "GET", "POST", "PUT", "PATCH", "DELETE"] as const;

const DEFINITION_SHAPE: Record<string, Shape> = {
  label: "string",
  authType: SERVICE_AUTH_TYPES,
  category: SERVICE_CATEGORIES,
  apiBaseUrl: "string",
  needsBaseUrl: "boolean",
  baseUrlTemplate: {
    object: { template: "string", label: "string", note: "string", placeholder: "string", pattern: "string" },
    required: ["template", "label"],
  },
  extraHosts: "strings",
  secretPlacement: ["header", "query", "path"],
  bodyFormat: ["json", "form"],
  responseFormat: ["json", "xml"],
  pathStyle: ["path", "query"],
  sessionLogin: {
    object: {
      path: "string",
      userField: "string",
      passField: "string",
      bodyTemplate: "string",
      bodyFormat: ["form", "json"],
      cookieName: "string",
      tokenField: "string",
      tokenHeader: "string",
      expiresField: "string",
      ttlSeconds: "number",
      failureBody: "string",
      userLabel: "string",
      passLabel: "string",
    },
    required: ["path", "userField", "passField"],
  },
  csrf: { object: { header: "string", path: "string", status: "number" }, required: ["header", "path"] },
  apiKeyHeader: "string",
  apiKeyPrefix: "string",
  apiKeySuffix: "string",
  extraHeaders: "stringMap",
  oauthGrant: ["authorization_code", "client_credentials"],
  tokenClientAuth: ["body", "basic"],
  tokenGrantType: "string",
  oauthAccountField: { object: { param: "string", label: "string", note: "string" }, required: ["param", "label"] },
  authorizeUrl: "string",
  tokenUrl: "string",
  commonScopes: { list: { value: "string", label: "string" }, required: ["value", "label"] },
  baseScopes: "strings",
  uploadBaseUrl: "string",
  testPath: "string",
  testQuery: "stringMap",
  testMethod: ["GET", "POST"],
  testBody: "string",
  testExpect: "string",
  liveTest: {
    object: { path: "string", method: "string", params: "stringMap", label: "string" },
    required: ["path", "method", "params", "label"],
  },
  sensitivePaths: {
    list: { method: METHODS, path: "string", action: ["confirm", "deny", "allow"], label: "string", warning: "string" },
    required: ["method", "path", "action", "label"],
  },
  pinnedParam: { object: { name: "string", label: "string", hint: "string", required: "boolean" }, required: ["name", "label"] },
  logo: "string",
  glyph: "string",
  icon: "string",
  color: "string",
  colorDark: "string",
  description: "string",
  agentGuide: "string",
  docUrl: "string",
  advanced: "boolean",
};

/**
 * What only one of Allkin's own repositories may declare: a transport the
 * core runs in place of an HTTP call (a mailbox, a machine over SSH), the
 * tools of Home Assistant's WebSocket API, a request signature, the core's
 * handling of a Gmail mailbox, the account a service borrows its token from. Each one
 * moves credentials another way than "a secret set in a request bounded to
 * the service's host", so it is taken from the catalogue the owner signed and
 * from nowhere else: a definition of another source that names one is
 * refused whole, never loaded without it — an SSH service read as an HTTP one
 * would send its password where the address says.
 */
const RESERVED_SHAPE: Record<string, Shape> = {
  mail: { object: { imapPort: "number", smtpPort: "number" }, required: ["imapPort", "smtpPort"] },
  ssh: { object: { port: "number" }, required: ["port"] },
  homeAssistant: "boolean",
  requestSigning: ["ovh-v1"],
  // The core's own handling of a Gmail mailbox (gmail-api.ts).
  gmail: "boolean",
  // The account whose token the service borrows: see ServiceDefinition.account.
  account: "string",
};

/**
 * The texts a definition shows the user, which `locales.<language>` may say
 * in another language: a mirror of the definition holding those texts only.
 * A list is translated position by position — as many entries as the
 * definition's, `{}` where nothing changes.
 */
const LOCALE_SHAPE: Record<string, Shape> = {
  label: "string",
  description: "string",
  baseUrlTemplate: { object: { label: "string", note: "string", placeholder: "string" } },
  sessionLogin: { object: { userLabel: "string", passLabel: "string" } },
  oauthAccountField: { object: { label: "string", note: "string" } },
  commonScopes: { list: { label: "string" } },
  liveTest: { object: { label: "string", params: "stringMap" } },
  sensitivePaths: { list: { label: "string", warning: "string" } },
  pinnedParam: { object: { label: "string", hint: "string" } },
};

/** The fields a definition may carry, for the tools that document or check one. */
export const SERVICE_DEFINITION_FIELDS = Object.keys(DEFINITION_SHAPE);

export class ServiceDefinitionError extends Error {
  constructor(
    /** The field at fault, dotted ("sessionLogin.path"). */
    public field: string,
    public reason: "required" | "type" | "value" | "reserved",
  ) {
    super(`${field}: ${reason}`);
  }
}

const MAX_TEXT = 20_000;

const isChoice = (shape: Shape): shape is readonly string[] => Array.isArray(shape);

function readShape(value: unknown, shape: Shape, field: string): unknown {
  const wrong = (): never => {
    throw new ServiceDefinitionError(field, "type");
  };
  if (shape === "string") return typeof value === "string" && value.length <= MAX_TEXT ? value : wrong();
  if (shape === "boolean") return typeof value === "boolean" ? value : wrong();
  if (shape === "number") return typeof value === "number" && Number.isFinite(value) ? value : wrong();
  if (shape === "strings") {
    return Array.isArray(value) && value.length <= 50 && value.every((v) => typeof v === "string") ? value : wrong();
  }
  if (shape === "stringMap") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return wrong();
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length <= 50 && entries.every(([, v]) => typeof v === "string") ? Object.fromEntries(entries) : wrong();
  }
  if (isChoice(shape)) {
    if (typeof value !== "string" || !shape.includes(value)) throw new ServiceDefinitionError(field, "value");
    return value;
  }
  const readObject = (raw: unknown, fields: Record<string, Shape>, required: string[] | undefined, at: string) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ServiceDefinitionError(at, "type");
    const out: Record<string, unknown> = {};
    for (const [key, sub] of Object.entries(fields)) {
      const v = (raw as Record<string, unknown>)[key];
      if (v === undefined || v === null) {
        if (required?.includes(key)) throw new ServiceDefinitionError(`${at}.${key}`, "required");
        continue;
      }
      out[key] = readShape(v, sub, `${at}.${key}`);
    }
    return out;
  };
  if ("object" in shape) return readObject(value, shape.object, shape.required, field);
  if (!Array.isArray(value) || value.length > 100) return wrong();
  return value.map((item, index) => readObject(item, shape.list, shape.required, `${field}[${index}]`));
}

type Texts = Record<string, unknown>;

/**
 * Puts the translations in place: every text of `node` that a language says
 * otherwise becomes a getter, resolved when read — the language can change
 * while the server runs. A text the definition does not have is not
 * translated: English is the base, never a gap.
 */
function localize(node: Texts, overlays: Record<string, Texts>): void {
  /** What each language says of `key`, kept when it has the kind asked. */
  const said = <T>(key: string, is: (value: unknown) => value is T): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [language, overlay] of Object.entries(overlays)) {
      const value = overlay[key];
      if (is(value)) out[language] = value;
    }
    return out;
  };
  const isText = (value: unknown): value is string => typeof value === "string";
  const isList = (value: unknown): value is Texts[] => Array.isArray(value);
  const isGroup = (value: unknown): value is Texts => Boolean(value) && typeof value === "object" && !Array.isArray(value);

  for (const key of new Set(Object.values(overlays).flatMap((overlay) => Object.keys(overlay)))) {
    const base = node[key];
    if (isText(base)) {
      const texts = said(key, isText);
      Object.defineProperty(node, key, { enumerable: true, configurable: true, get: () => texts[currentLanguage()] ?? base });
    } else if (isList(base)) {
      const lists = said(key, isList);
      base.forEach((item, index) => {
        if (!isGroup(item)) return;
        const at: Record<string, Texts> = {};
        for (const [language, list] of Object.entries(lists)) if (isGroup(list[index])) at[language] = list[index];
        localize(item, at);
      });
    } else if (isGroup(base)) {
      localize(base, said(key, isGroup));
    }
  }
}

/**
 * A definition read from JSON. Throws a ServiceDefinitionError naming the
 * field at fault. The texts follow the language of the reader when the file
 * carries them in `locales.<language>`. `trusted` is true for one of Allkin's
 * own repositories only: see RESERVED_SHAPE.
 */
export function parseServiceDefinition(raw: unknown, { trusted = false } = {}): ServiceDefinition {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ServiceDefinitionError("service.json", "type");
  const source = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, shape] of Object.entries(DEFINITION_SHAPE)) {
    const value = source[key];
    if (value === undefined || value === null) continue;
    out[key] = readShape(value, shape, key);
  }
  for (const [key, shape] of Object.entries(RESERVED_SHAPE)) {
    const value = source[key];
    if (value === undefined || value === null || value === false) continue;
    if (!trusted) throw new ServiceDefinitionError(key, "reserved");
    out[key] = readShape(value, shape, key);
  }
  for (const key of ["label", "authType", "category"]) {
    if (out[key] === undefined || out[key] === "") throw new ServiceDefinitionError(key, "required");
  }
  // A generic definition (`advanced`) names no address: the user types everything.
  if (!out.apiBaseUrl && !out.needsBaseUrl && !out.baseUrlTemplate && !out.advanced) throw new ServiceDefinitionError("apiBaseUrl", "required");
  // A mailbox is not reached over HTTP: its address names the host (imaps://…).
  const scheme = out.mail ? /^imaps:\/\// : /^https?:\/\//;
  if (typeof out.apiBaseUrl === "string" && !scheme.test(out.apiBaseUrl)) throw new ServiceDefinitionError("apiBaseUrl", "value");

  /* A definition comes from a repository; the address and the credentials come
     from the user. What it adds to that address must not be able to move it:
     glued to `https://nas.local`, a path `.evil.com/login` or `@evil.com/x`
     names another machine, and the password typed for the NAS goes there. So a
     path starts with "/" (or is only a query), and the addresses a definition
     names itself are complete and encrypted. */
  const path = (value: unknown): boolean => value === undefined || (typeof value === "string" && /^([/?][^\\\s]*)?$/.test(value));
  const nested = (key: string): Record<string, unknown> | undefined => out[key] as Record<string, unknown> | undefined;
  if (!path(nested("sessionLogin")?.path)) throw new ServiceDefinitionError("sessionLogin.path", "value");
  if (!path(nested("csrf")?.path)) throw new ServiceDefinitionError("csrf.path", "value");
  if (!path(nested("liveTest")?.path)) throw new ServiceDefinitionError("liveTest.path", "value");
  if (!path(out.testPath)) throw new ServiceDefinitionError("testPath", "value");
  for (const key of ["authorizeUrl", "tokenUrl", "docUrl"]) {
    if (out[key] !== undefined && !/^https:\/\/[^\s]+$/.test(out[key] as string)) throw new ServiceDefinitionError(key, "value");
  }
  if (out.account !== undefined && !ID_PATTERN.test(out.account as string)) throw new ServiceDefinitionError("account", "value");
  // Uploads stay on the API's own host: the credentials go there too.
  if (out.uploadBaseUrl !== undefined) {
    let same = false;
    try {
      const upload = new URL(out.uploadBaseUrl as string);
      same = upload.protocol === "https:" && typeof out.apiBaseUrl === "string" && upload.host === new URL(out.apiBaseUrl).host && !upload.search && !upload.hash;
    } catch {
      same = false;
    }
    if (!same) throw new ServiceDefinitionError("uploadBaseUrl", "value");
  }
  for (const host of (out.extraHosts as string[] | undefined) ?? []) {
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i.test(host)) throw new ServiceDefinitionError("extraHosts", "value");
  }

  // The translated texts: read against their own shape, then resolved when
  // the definition is read (see localize).
  const overlays: Record<string, Texts> = {};
  const locales = source.locales;
  if (locales && typeof locales === "object" && !Array.isArray(locales)) {
    for (const [language, texts] of Object.entries(locales as Record<string, unknown>)) {
      if (!/^[a-z]{2}$/.test(language) || !texts || typeof texts !== "object" || Array.isArray(texts)) continue;
      const overlay: Texts = {};
      for (const [key, shape] of Object.entries(LOCALE_SHAPE)) {
        const value = (texts as Texts)[key];
        if (value === undefined || value === null) continue;
        overlay[key] = readShape(value, shape, `locales.${language}.${key}`);
      }
      overlays[language] = overlay;
    }
  }
  localize(out, overlays);
  return out as unknown as ServiceDefinition;
}

/* ---------------------------------------------------------------------------
   Loading
   ------------------------------------------------------------------------- */

interface ExternalService {
  repo: RepoSource;
  validation: Validation;
  /** Local source: the folder of the service. */
  dir?: string;
  /** Remote source: the README files its catalogue lists. */
  readmes?: string[];
}

type Found = { id: string; definition: ServiceDefinition } & ExternalService;

/** What is currently registered, by service id. */
const external = new Map<string, ExternalService>();
/** What each source offered when it was last read, by repository id. */
const offered = new Map<string, Found[]>();

/** Where a service comes from. */
export function externalServiceInfo(id: string): { repo: string; repoName: string; validation: Validation } | undefined {
  const entry = external.get(id);
  return entry ? { repo: entry.repo.id, repoName: entry.repo.name, validation: entry.validation } : undefined;
}

function scanLocalServices(repo: RepoSource): Found[] {
  const root = join(repo.path!, "services");
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return [];
  }
  const out: Found[] = [];
  for (const id of names) {
    const dir = join(root, id);
    try {
      if (!ID_PATTERN.test(id) || !statSync(dir).isDirectory()) continue;
      const definition = parseServiceDefinition(JSON.parse(readFileSync(join(dir, "service.json"), "utf-8")));
      // A local folder is never one of Allkin's (see repoValidates).
      out.push({ id, definition, repo, dir, validation: PENDING });
    } catch {
      // Left out: its author sees why in the tool that writes it (workshop.ts).
    }
  }
  return out;
}

export function remoteCachePath(repoId: string): string {
  return join(CACHE_DIR, `allkin-services-${repoId}.json`);
}

/**
 * The list of services a former repository of Allkin's left on the disk,
 * handed to the one that took its place (2026-12-15, the four repositories
 * merged into the Allkin Hub): until the new catalogue has been read once,
 * that list is what keeps the services existing — a connection whose
 * definition is not there is refused. Only a list that was checked against
 * the owner's signature when it was written is taken, and only for a source
 * that is signed itself; it is marked old, so the catalogue is read at the
 * first occasion. Does nothing once the new source has a copy of its own.
 */
export function adoptFormerServiceList(formerId: string, formerUrl: string, repo: RepoSource): boolean {
  if (!repo.url || !repoIsSigned(repo.id) || existsSync(remoteCachePath(repo.id))) return false;
  try {
    const cached = JSON.parse(readFileSync(remoteCachePath(formerId), "utf-8")) as { url?: string; services?: unknown; verified?: boolean };
    if (cached?.url !== formerUrl || cached.verified !== true || !Array.isArray(cached.services)) return false;
    mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    const path = remoteCachePath(repo.id);
    const aside = `${path}.${process.pid}.tmp`;
    // No `fetchedAt`: never fresh, the catalogue is read at the next load.
    writeFileSync(aside, JSON.stringify({ url: repo.url, services: cached.services, verified: true }) + "\n", { mode: 0o600 });
    renameSync(aside, path);
    return true;
  } catch {
    return false;
  }
}

async function fetchText(url: string, maxBytes: number): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: "follow" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) throw new Error("too large");
  return buffer.toString("utf-8");
}

/** The copy of a remote catalogue kept on the disk, when it is this source's
 *  and — for a signed one — was checked when it was written. */
function readCachedList(repo: RepoSource): { list: unknown; fresh: boolean } | undefined {
  try {
    const cached = JSON.parse(readFileSync(remoteCachePath(repo.id), "utf-8")) as { url?: string; fetchedAt?: string; services?: unknown; verified?: boolean };
    // A copy kept from before catalogues were signed was never checked.
    if (cached?.url !== repo.url || (repoIsSigned(repo.id) && cached?.verified !== true)) return undefined;
    const fresh = Boolean(cached.fetchedAt) && Date.now() - Date.parse(cached.fetchedAt!) < CACHE_TTL_MS;
    return { list: cached.services, fresh };
  } catch {
    return undefined;
  }
}

/** The entries of a remote catalogue, read one by one: a malformed one does
 *  not empty the list of the others. */
function readRemoteList(repo: RepoSource, list: unknown): Found[] {
  // Only the catalogue the owner signed declares a transport or says "validated".
  const trusted = repoValidates(repo.id);
  const out: Found[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    try {
      const entry = raw as Record<string, unknown>;
      if (typeof entry.id !== "string" || !ID_PATTERN.test(entry.id)) continue;
      out.push({
        id: entry.id,
        definition: parseServiceDefinition(entry.definition, { trusted }),
        repo,
        validation: trusted ? ALLKIN_VALIDATION : PENDING,
        readmes: Array.isArray(entry.readmes) ? entry.readmes.filter((n): n is string => typeof n === "string" && README_NAMES.has(n)) : [],
      });
    } catch {
      // Left out, the others stay.
    }
  }
  return out;
}

async function fetchRemoteServices(repo: RepoSource, refresh: boolean): Promise<Found[] | undefined> {
  const cached = readCachedList(repo);
  if (cached?.fresh && !refresh) return readRemoteList(repo, cached.list);
  const signed = repoIsSigned(repo.id);
  try {
    const catalogue = await fetchText(`${repo.url}/catalogue.json`, CATALOGUE_MAX_BYTES);
    // The definitions of services are part of the signed catalogue (see
    // catalogue-signature.ts): unsigned, the last known list stands.
    if (signed) {
      const signature = await fetchText(`${repo.url}/catalogue.json${CATALOGUE_SIGNATURE_SUFFIX}`, 1024);
      if (!isCatalogueSignatureValid(Buffer.from(catalogue, "utf-8"), signature)) throw new Error("signature");
    }
    const list: unknown = JSON.parse(catalogue).services;
    mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    // Written aside then renamed: the server and every agent's worker read
    // this file, and none must find half of it.
    const path = remoteCachePath(repo.id);
    const aside = `${path}.${process.pid}.tmp`;
    writeFileSync(
      aside,
      JSON.stringify({ url: repo.url, fetchedAt: new Date().toISOString(), services: list ?? [], ...(signed ? { verified: true } : {}) }) + "\n",
      { mode: 0o600 },
    );
    renameSync(aside, path);
    return readRemoteList(repo, list);
  } catch {
    // Unreachable: the last known list, however old, or what was read before.
    return cached ? readRemoteList(repo, cached.list) : undefined;
  }
}

/** Registers what the sources offered, in their order of precedence:
 *  Allkin's own, then the added ones. The first to name an id keeps it. */
function register(): void {
  for (const id of external.keys()) delete PROVIDER_PRESETS[id];
  external.clear();
  const repos = allRepos();
  for (const id of offered.keys()) if (!repos.some((repo) => repo.id === id)) offered.delete(id);
  for (const repo of repos) {
    for (const { id, definition, ...rest } of offered.get(repo.id) ?? []) {
      if (external.has(id)) continue;
      PROVIDER_PRESETS[id] = definition;
      external.set(id, rest);
    }
  }
}

/**
 * What can be read without waiting: the local folders, read again — one being
 * written changes at any time —, and for a remote source not read yet in this
 * process, the copy of its catalogue kept on the disk. That copy is what
 * makes the services exist as soon as the server or a worker starts, and on a
 * machine that cannot reach the repositories.
 */
export function loadLocalServices(): void {
  for (const repo of allRepos()) {
    if (repo.path) offered.set(repo.id, scanLocalServices(repo));
    else if (!offered.has(repo.id)) {
      const cached = readCachedList(repo);
      if (cached) offered.set(repo.id, readRemoteList(repo, cached.list));
    }
  }
  register();
}

let loading: Promise<void> | null = null;

/** Every source, in the order of the repositories. Never throws: a source
 *  that does not answer keeps what it offered the last time. */
export function loadExternalServices({ refresh = false } = {}): Promise<void> {
  loading ??= (async () => {
    try {
      for (const repo of allRepos()) {
        if (repo.path) offered.set(repo.id, scanLocalServices(repo));
        else {
          const found = await fetchRemoteServices(repo, refresh);
          if (found) offered.set(repo.id, found);
        }
      }
      register();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** The help of a service, in the asked language or the English base. */
export async function externalServiceReadme(id: string, language: string): Promise<{ markdown: string; base: boolean } | undefined> {
  const entry = external.get(id);
  if (!entry) return undefined;
  const own = language ? `README-${language.toUpperCase()}.md` : "";
  for (const name of own ? [own, "README.md"] : ["README.md"]) {
    if (entry.dir) {
      const path = join(entry.dir, name);
      if (existsSync(path)) return { markdown: readFileSync(path, "utf-8"), base: name === "README.md" };
    } else if (entry.readmes?.includes(name)) {
      // Fetched when the help is opened, and kept: the copy answers when the
      // repository does not.
      const kept = join(CACHE_DIR, "allkin-service-readmes", entry.repo.id, id, name);
      try {
        const markdown = await fetchText(`${entry.repo.url}/services/${id}/${name}`, README_MAX_BYTES);
        try {
          mkdirSync(join(kept, ".."), { recursive: true, mode: 0o700 });
          writeFileSync(kept, markdown, { mode: 0o600 });
        } catch {
          // A copy that cannot be kept changes nothing to this answer.
        }
        return { markdown, base: name === "README.md" };
      } catch {
        if (existsSync(kept)) return { markdown: readFileSync(kept, "utf-8"), base: name === "README.md" };
        // Next candidate.
      }
    }
  }
  return undefined;
}

/** The folder of a local service, for the images of its help. */
export function externalServiceDir(id: string): string | undefined {
  return external.get(id)?.dir;
}
