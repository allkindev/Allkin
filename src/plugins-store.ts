/**
 * Plugins — un dossier par plugin sous ~/.allkin/plugins/<id>/, installé depuis
 * le catalogue du dépôt de plugins (voir plugins-repo.ts).
 *
 * STRUCTURE COMMUNE
 * -----------------
 *   plugin.json   obligatoire — le manifeste (nom, version, droits, réglages,
 *                 service, interface web) ; voir PluginManifest
 *   README.md     obligatoire — la page Documentation du plugin
 *   icon.svg|png  facultatif  — la vignette
 *   …             le reste appartient au plugin
 *
 * Le nom du dossier EST l'identifiant : il n'y a pas de second nom à garder
 * cohérent, et renommer le dossier revient à installer un autre plugin.
 *
 * CE QU'ALLKIN RETIENT D'UN PLUGIN vit à part, sous ~/.allkin/plugin-data/<id>/
 * (settings.json en 0600, journal du service, dossier data/) : remplacer le
 * dossier du plugin par sa nouvelle version ne perd ni la configuration ni les
 * droits accordés.
 *
 * LES DROITS
 * ----------
 * Un plugin tourne sur l'hôte, avec l'utilisateur d'Allkin : Allkin ne peut pas
 * l'empêcher d'ouvrir un fichier. Ce qu'il peut faire, et qu'il fait, c'est ne
 * rien lancer tant que chaque droit déclaré n'a pas été accordé depuis
 * l'interface — et arrêter le service dès qu'on en retire un. Un droit apparu
 * dans une nouvelle version n'est donc jamais accordé d'office : le service
 * reste arrêté jusqu'à ce que quelqu'un l'ait lu et coché.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_WEB_PORT, PLUGIN_DATA_DIR, PLUGINS_DIR, ensureAllkinDir, readConfig } from "./config.js";
import { currentLanguage, t } from "./i18n.js";
import { capableServices, isServiceCapability, type ServiceCapability } from "./service-capabilities.js";

const SAFE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export class PluginError extends Error {
  /** `code`: what the interface tests, when the status is not enough (never the text). */
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message);
  }
}

/* ---------------------------------------------------------------------------
   Catalogue des droits
   ------------------------------------------------------------------------- */

export type PermissionRisk = "low" | "mid" | "high";

export interface PermissionInfo {
  /** Read when it is shown: the language may change while the server runs. */
  readonly label: string;
  readonly description: string;
  risk: PermissionRisk;
}

/**
 * Les droits qu'Allkin sait nommer. Un plugin peut en déclarer d'autres : ils
 * s'affichent alors avec l'identifiant brut et la raison donnée par le plugin,
 * classés à risque élevé — ce qu'on ne sait pas décrire, on ne le minimise pas.
 */
export const PLUGIN_PERMISSIONS: Record<string, PermissionInfo> = {
  network: {
    get label() {
      return t("stores.plugins.permission.network.label");
    },
    get description() {
      return t("stores.plugins.permission.network.description");
    },
    risk: "mid",
  },
  filesystem: {
    get label() {
      return t("stores.plugins.permission.filesystem.label");
    },
    get description() {
      return t("stores.plugins.permission.filesystem.description");
    },
    risk: "high",
  },
  exec: {
    get label() {
      return t("stores.plugins.permission.exec.label");
    },
    get description() {
      return t("stores.plugins.permission.exec.description");
    },
    risk: "high",
  },
  root: {
    get label() {
      return t("stores.plugins.permission.root.label");
    },
    get description() {
      return t("stores.plugins.permission.root.description");
    },
    risk: "high",
  },
  interface: {
    get label() {
      return t("stores.plugins.permission.interface.label");
    },
    get description() {
      return t("stores.plugins.permission.interface.description");
    },
    risk: "high",
  },
  agents: {
    get label() {
      return t("stores.plugins.permission.agents.label");
    },
    get description() {
      return t("stores.plugins.permission.agents.description");
    },
    risk: "high",
  },
  agent: {
    get label() {
      return t("stores.plugins.permission.agent.label");
    },
    get description() {
      return t("stores.plugins.permission.agent.description");
    },
    risk: "mid",
  },
  repository: {
    get label() {
      return t("stores.plugins.permission.repository.label");
    },
    get description() {
      return t("stores.plugins.permission.repository.description");
    },
    risk: "mid",
  },
};

/* ---------------------------------------------------------------------------
   Manifeste
   ------------------------------------------------------------------------- */

/* "service": one of the connected services that have the `capability` the
   setting names. The plugin gets its identifier, never its key — see
   service-capabilities.ts. */
export type SettingType = "text" | "textarea" | "number" | "boolean" | "secret" | "select" | "service";
const SETTING_TYPES = new Set<SettingType>(["text", "textarea", "number", "boolean", "secret", "select", "service"]);

export interface PluginSetting {
  key: string;
  label: string;
  type: SettingType;
  help?: string;
  required?: boolean;
  default?: string | number | boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
  /** For a setting of type "service": what the service must be able to do. */
  capability?: ServiceCapability;
}

export interface PluginPermission {
  id: string;
  /** Pourquoi le plugin en a besoin — affiché à côté de l'interrupteur. */
  reason?: string;
}

/** Version de l'API `window.Allkin` que cette version d'Allkin fournit aux
 *  plugins d'interface. Un plugin qui en demande une autre n'est pas chargé :
 *  mieux vaut une fonction absente qu'une page cassée. */
export const PLUGIN_UI_API_VERSION = 1;

/** Extensions servies aux plugins d'interface, avec leur type. */
export const PLUGIN_UI_FILE_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/**
 * The texts of a manifest in another language (`locales` in plugin.json).
 * The fields at the top of the manifest are written in the plugin's own
 * language; a translation replaces them field by field, and whatever it lacks
 * stays as written.
 */
export interface PluginManifestLocale {
  name?: string;
  description?: string;
  /** Permission id -> reason. */
  permissions?: Record<string, string>;
  /** Setting key -> its texts; `options` maps an option's value to its label. */
  settings?: Record<string, { label?: string; help?: string; placeholder?: string; options?: Record<string, string> }>;
}

export interface PluginManifest {
  /** Translations of the texts below, by language code. */
  locales?: Record<string, PluginManifestLocale>;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  permissions: PluginPermission[];
  settings: PluginSetting[];
  /**
   * Ids of the plugins this one cannot work without. Those missing are
   * installed with it, after the user was told (see missingDependencies in
   * plugins-repo.ts). Installing is all Allkin does: a required plugin gets
   * its rights like any other, on its own page.
   */
  requires?: string[];
  /** Présent = le plugin a un processus à faire tourner en continu. */
  service?: {
    command: string;
    args: string[];
    env: Record<string, string>;
  };
  /**
   * Présent = plugin d'interface : ses fichiers sont chargés dans la page
   * d'Allkin, dans l'ordre donné (voir web/app.js, « Plugins d'interface »).
   * Suppose le droit `interface`.
   */
  ui?: {
    apiVersion: number;
    /** Fragments HTML : chaque <template data-slot="…"> y est posé à l'endroit
     *  de la page qui porte ce nom. */
    html: string[];
    styles: string[];
    scripts: string[];
    /** Capacités fournies — « file-explorer », « markdown-editor »… — pour
     *  l'affichage et l'ordre de chargement. */
    provides: string[];
  };
  /**
   * Présent = le plugin dispose de son propre agent (droit `agent`) : Allkin le
   * crée à l'activation, sans aucun droit, avec le rôle écrit par le plugin,
   * et le tient à jour — voir src/plugin-agents.ts.
   */
  agent?: {
    name: string;
    description?: string;
    /** Markdown files of the plugin that make the agent's role (CLAUDE.md),
     *  joined in this order. One file is the common case; several let a
     *  plugin ship a reference document next to the role itself. */
    prompt: string[];
    model?: string;
    effort?: string;
    thinking?: string;
    /** The agent works in a folder of its own that outlives it
     *  (plugin-data/<id>/workspace) instead of the data folder of the agent,
     *  which is deleted with it. */
    workspace?: boolean;
    /** The agent may read the web (needs the `network` right). */
    web?: boolean;
  };
  /**
   * The workspace of the plugin's agent is a repository (see repos.ts): the
   * plugins and services written there appear in the galleries of this Allkin
   * and install from there. Needs `agent.workspace` and the `repository` right.
   */
  repository?: boolean;
  /** Présent = le service sert une interface web, affichée dans un onglet. */
  web?: {
    /** Port fixe, ou… */
    port?: number;
    /** …clé d'un réglage de type number qui le donne. */
    portSetting?: string;
    /** Chemin d'arrivée dans l'onglet. Défaut : "/". */
    path: string;
    /** Transmettre le chemin complet (/plugins/<id>/web/…) au lieu de retirer
     *  le préfixe — pour les applications qui savent servir sous un chemin de
     *  base (--base, BASE_URL…) et écrivent leurs liens en absolu. */
    keepPrefix: boolean;
  };
}

/** Compares two versions "x.y.z", number by number; a missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * The built-in tools: every Allkin has them. Installed on their own when
 * missing (see installMissingNativePlugins), reinstallable, never uninstalled.
 */
export const NATIVE_PLUGIN_IDS: readonly string[] = ["file-explorer", "image-editor", "markdown-editor", "text-editor"];

export function isNativePlugin(id: string): boolean {
  return NATIVE_PLUGIN_IDS.includes(id);
}

export function isValidPluginId(id: string): boolean {
  return SAFE_ID_PATTERN.test(id);
}

export function pluginDir(id: string): string {
  return join(PLUGINS_DIR, id);
}

export function pluginDataDir(id: string): string {
  return join(PLUGIN_DATA_DIR, id);
}

export function ensurePluginsDirs(): void {
  ensureAllkinDir();
  if (!existsSync(PLUGINS_DIR)) mkdirSync(PLUGINS_DIR, { mode: 0o700 });
  if (!existsSync(PLUGIN_DATA_DIR)) mkdirSync(PLUGIN_DATA_DIR, { mode: 0o700 });
}

const isString = (v: unknown): v is string => typeof v === "string";

/**
 * Lit et valide plugin.json. Les erreurs sont faites pour être lues par
 * l'auteur du plugin : elles nomment le champ fautif, pas une exception JSON.
 */
export function parsePluginManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PluginError(t("stores.plugins.manifest.notObject"));
  const m = raw as Record<string, unknown>;
  if (!isString(m.name) || !m.name.trim()) throw new PluginError(t("stores.plugins.manifest.required", { field: "name" }));
  if (!isString(m.version) || !m.version.trim()) throw new PluginError(t("stores.plugins.manifest.required", { field: "version" }));

  const permissions: PluginPermission[] = [];
  if (m.permissions !== undefined) {
    if (!Array.isArray(m.permissions)) throw new PluginError(t("stores.plugins.manifest.mustBeList", { field: "permissions" }));
    for (const p of m.permissions) {
      // Forme courte acceptée : "network" plutôt que { "id": "network" }.
      const entry = isString(p) ? { id: p } : (p as Record<string, unknown>);
      if (!entry || !isString(entry.id) || !/^[a-z0-9][a-z0-9_-]*$/.test(entry.id)) {
        throw new PluginError(t("stores.plugins.manifest.permissionId"));
      }
      if (permissions.some((x) => x.id === entry.id)) continue;
      permissions.push({ id: entry.id, reason: isString(entry.reason) ? entry.reason : undefined });
    }
  }

  const settings: PluginSetting[] = [];
  if (m.settings !== undefined) {
    if (!Array.isArray(m.settings)) throw new PluginError(t("stores.plugins.manifest.mustBeList", { field: "settings" }));
    for (const s of m.settings as Record<string, unknown>[]) {
      if (!s || !isString(s.key) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(s.key)) {
        throw new PluginError(t("stores.plugins.manifest.settingKey"));
      }
      if (settings.some((x) => x.key === s.key)) throw new PluginError(t("stores.plugins.manifest.settingDuplicate", { key: s.key }));
      const type = (s.type ?? "text") as SettingType;
      if (!SETTING_TYPES.has(type)) throw new PluginError(t("stores.plugins.manifest.settingUnknownType", { key: s.key }));
      const options = Array.isArray(s.options)
        ? (s.options as unknown[]).map((o) =>
            isString(o) ? { value: o, label: o } : { value: String((o as any)?.value ?? ""), label: String((o as any)?.label ?? (o as any)?.value ?? "") },
          )
        : undefined;
      if (type === "select" && !options?.length) throw new PluginError(t("stores.plugins.manifest.selectWithoutOptions", { key: s.key }));
      if (type === "service" && !isServiceCapability(s.capability)) throw new PluginError(t("stores.plugins.manifest.serviceCapability", { key: s.key }));
      const def = s.default;
      settings.push({
        key: s.key,
        label: isString(s.label) ? s.label : s.key,
        type,
        help: isString(s.help) ? s.help : undefined,
        required: s.required === true,
        default: typeof def === "string" || typeof def === "number" || typeof def === "boolean" ? def : undefined,
        options,
        placeholder: isString(s.placeholder) ? s.placeholder : undefined,
        ...(type === "service" ? { capability: s.capability as ServiceCapability } : {}),
      });
    }
  }

  let service: PluginManifest["service"];
  if (m.service !== undefined) {
    const s = m.service as Record<string, unknown>;
    if (!s || !isString(s.command) || !s.command.trim()) throw new PluginError(t("stores.plugins.manifest.required", { field: "service.command" }));
    if (s.args !== undefined && (!Array.isArray(s.args) || !s.args.every(isString))) {
      throw new PluginError(t("stores.plugins.manifest.serviceArgs"));
    }
    const env: Record<string, string> = {};
    if (s.env && typeof s.env === "object") {
      for (const [k, v] of Object.entries(s.env)) if (isString(v)) env[k] = v;
    }
    service = { command: s.command, args: (s.args as string[] | undefined) ?? [], env };
  }

  let web: PluginManifest["web"];
  if (m.web !== undefined) {
    const w = m.web as Record<string, unknown>;
    if (!service) throw new PluginError(t("stores.plugins.manifest.webNeedsService"));
    const port = typeof w?.port === "number" ? w.port : undefined;
    const portSetting = isString(w?.portSetting) ? w.portSetting : undefined;
    if (port === undefined && portSetting === undefined) {
      throw new PluginError(t("stores.plugins.manifest.webNeedsPort"));
    }
    if (port !== undefined && !isValidPort(port)) throw new PluginError(t("stores.plugins.manifest.webPortInvalid"));
    if (portSetting !== undefined && !settings.some((x) => x.key === portSetting && x.type === "number")) {
      throw new PluginError(t("stores.plugins.manifest.webPortSetting"));
    }
    const path = isString(w.path) && w.path.startsWith("/") ? w.path : "/";
    web = { port, portSetting, path, keepPrefix: w.keepPrefix === true };
  }

  let ui: PluginManifest["ui"];
  if (m.ui !== undefined) {
    const u = m.ui as Record<string, unknown>;
    if (!u || typeof u !== "object") throw new PluginError(t("stores.plugins.manifest.mustBeObject", { field: "ui" }));
    const files = (key: string): string[] => {
      const list = u[key] ?? [];
      if (!Array.isArray(list) || !list.every(isString)) throw new PluginError(t("stores.plugins.manifest.mustBeFileList", { field: `ui.${key}` }));
      for (const f of list) {
        const ext = f.slice(f.lastIndexOf(".")).toLowerCase();
        if (!isSafePluginFilePath(f) || !PLUGIN_UI_FILE_TYPES[ext]) {
          throw new PluginError(t("stores.plugins.manifest.uiFileRefused", { file: f }));
        }
      }
      return list;
    };
    if (typeof u.apiVersion !== "number") throw new PluginError(t("stores.plugins.manifest.required", { field: "ui.apiVersion" }));
    ui = {
      apiVersion: u.apiVersion,
      html: files("html"),
      styles: files("styles"),
      scripts: files("scripts"),
      provides: Array.isArray(u.provides) ? u.provides.filter(isString) : [],
    };
  }

  let agent: PluginManifest["agent"];
  if (m.agent !== undefined) {
    const a = m.agent as Record<string, unknown>;
    if (!a || typeof a !== "object") throw new PluginError(t("stores.plugins.manifest.mustBeObject", { field: "agent" }));
    if (!isString(a.name) || !a.name.trim()) throw new PluginError(t("stores.plugins.manifest.required", { field: "agent.name" }));
    const prompts = Array.isArray(a.prompt) ? a.prompt : [a.prompt];
    if (
      prompts.length === 0 ||
      prompts.length > 8 ||
      !prompts.every((f): f is string => isString(f) && isSafePluginFilePath(f) && f.toLowerCase().endsWith(".md"))
    ) {
      throw new PluginError(t("stores.plugins.manifest.agentPrompt"));
    }
    if (!permissions.some((p) => p.id === "agent")) {
      throw new PluginError(t("stores.plugins.manifest.agentNeedsRight"));
    }
    if (a.web === true && !permissions.some((p) => p.id === "network")) {
      throw new PluginError(t("stores.plugins.manifest.agentWebNeedsRight"));
    }
    agent = {
      name: a.name.trim().slice(0, 60),
      description: isString(a.description) ? a.description.slice(0, 100) : undefined,
      prompt: prompts,
      model: isString(a.model) ? a.model : undefined,
      effort: isString(a.effort) ? a.effort : undefined,
      thinking: isString(a.thinking) ? a.thinking : undefined,
      ...(a.workspace === true ? { workspace: true } : {}),
      ...(a.web === true ? { web: true } : {}),
    };
  }

  const repository = m.repository === true;
  if (repository && (!agent?.workspace || !permissions.some((p) => p.id === "repository"))) {
    throw new PluginError(t("stores.plugins.manifest.repositoryNeeds"));
  }

  let requires: string[] | undefined;
  if (m.requires !== undefined) {
    if (!Array.isArray(m.requires) || !m.requires.every((r) => isString(r) && isValidPluginId(r))) {
      throw new PluginError(t("stores.plugins.manifest.requires"));
    }
    requires = [...new Set(m.requires as string[])];
  }

  const locales = parseManifestLocales(m.locales);
  return {
    ...(locales ? { locales } : {}),
    name: m.name.trim(),
    version: m.version.trim(),
    description: isString(m.description) ? m.description : undefined,
    author: isString(m.author) ? m.author : undefined,
    homepage: isString(m.homepage) && /^https?:\/\//.test(m.homepage) ? m.homepage : undefined,
    permissions,
    settings,
    service,
    ui,
    web,
    agent,
    ...(requires?.length ? { requires } : {}),
    ...(repository ? { repository } : {}),
  };
}

/** Keeps only strings from a { key: text } object. */
function stringMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) if (isString(value)) out[key] = value;
  return Object.keys(out).length ? out : undefined;
}

/**
 * The `locales` object of a manifest. Lenient on purpose: a faulty
 * translation must not keep a working plugin from loading — what is not
 * understood is dropped, and the manifest's own text is shown instead.
 */
export function parseManifestLocales(raw: unknown): Record<string, PluginManifestLocale> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const locales: Record<string, PluginManifestLocale> = {};
  for (const [language, value] of Object.entries(raw)) {
    if (!/^[a-z]{2}$/.test(language) || !value || typeof value !== "object") continue;
    const l = value as Record<string, unknown>;
    const locale: PluginManifestLocale = {};
    if (isString(l.name) && l.name.trim()) locale.name = l.name.trim();
    if (isString(l.description)) locale.description = l.description;
    const permissions = stringMap(l.permissions);
    if (permissions) locale.permissions = permissions;
    if (l.settings && typeof l.settings === "object" && !Array.isArray(l.settings)) {
      const settings: NonNullable<PluginManifestLocale["settings"]> = {};
      for (const [key, texts] of Object.entries(l.settings as Record<string, unknown>)) {
        if (!texts || typeof texts !== "object") continue;
        const x = texts as Record<string, unknown>;
        const options = stringMap(x.options);
        settings[key] = {
          ...(isString(x.label) ? { label: x.label } : {}),
          ...(isString(x.help) ? { help: x.help } : {}),
          ...(isString(x.placeholder) ? { placeholder: x.placeholder } : {}),
          ...(options ? { options } : {}),
        };
      }
      locale.settings = settings;
    }
    locales[language] = locale;
  }
  return Object.keys(locales).length ? locales : undefined;
}

/**
 * The manifest as the user reads it: its texts in `language` when the plugin
 * translated them, as written otherwise. Behaviour fields are untouched.
 */
export function localizeManifest(manifest: PluginManifest, language: string = currentLanguage()): PluginManifest {
  const l = manifest.locales?.[language];
  if (!l) return manifest;
  return {
    ...manifest,
    name: l.name ?? manifest.name,
    description: l.description ?? manifest.description,
    permissions: manifest.permissions.map((p) => ({ ...p, reason: l.permissions?.[p.id] ?? p.reason })),
    settings: manifest.settings.map((s) => {
      const x = l.settings?.[s.key];
      if (!x) return s;
      return {
        ...s,
        label: x.label ?? s.label,
        help: x.help ?? s.help,
        placeholder: x.placeholder ?? s.placeholder,
        options: s.options?.map((o) => ({ ...o, label: x.options?.[o.value] ?? o.label })),
      };
    }),
  };
}

/**
 * The README of a plugin folder in `language`: README-<LANG>.md when it
 * exists, else README.md. Returns the path, or undefined when there is none.
 */
export function localizedReadmePath(dir: string, language: string = currentLanguage()): string | undefined {
  const own = join(dir, `README-${language.toUpperCase()}.md`);
  if (existsSync(own)) return own;
  const base = join(dir, "README.md");
  return existsSync(base) ? base : undefined;
}

/** Chemin relatif sûr dans le dossier d'un plugin : segments simples, ni « .. »
 *  ni chemin absolu. */
export function isSafePluginFilePath(path: string): boolean {
  if (path.length > 300) return false;
  const segments = path.split("/");
  return segments.length <= 12 && segments.every((s) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(s));
}

function isValidPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

/* ---------------------------------------------------------------------------
   Réglages enregistrés
   ------------------------------------------------------------------------- */

export type SettingValue = string | number | boolean;

export interface PluginSettingsFile {
  /** Droits accordés, par identifiant. */
  grants: string[];
  values: Record<string, SettingValue>;
  /** L'utilisateur autorise le plugin à tourner en service — et donc à
   *  redémarrer avec Allkin. */
  serviceAllowed: boolean;
  updatedAt?: string;
}

function settingsPath(id: string): string {
  return join(pluginDataDir(id), "settings.json");
}

export function readPluginSettings(id: string): PluginSettingsFile {
  try {
    const raw = JSON.parse(readFileSync(settingsPath(id), "utf-8"));
    return {
      grants: Array.isArray(raw.grants) ? raw.grants.filter(isString) : [],
      values: raw.values && typeof raw.values === "object" ? raw.values : {},
      serviceAllowed: raw.serviceAllowed === true,
      updatedAt: isString(raw.updatedAt) ? raw.updatedAt : undefined,
    };
  } catch {
    return { grants: [], values: {}, serviceAllowed: false };
  }
}

function writePluginSettings(id: string, settings: PluginSettingsFile): void {
  ensurePluginsDirs();
  mkdirSync(pluginDataDir(id), { recursive: true, mode: 0o700 });
  writeFileSync(settingsPath(id), JSON.stringify({ ...settings, updatedAt: new Date().toISOString() }, null, 2) + "\n", {
    mode: 0o600,
  });
}

/** Valeur effective d'un réglage : l'enregistrée, sinon le défaut du manifeste. */
export function effectiveValues(manifest: PluginManifest, settings: PluginSettingsFile): Record<string, SettingValue> {
  const out: Record<string, SettingValue> = {};
  for (const s of manifest.settings) {
    const v = settings.values[s.key] ?? s.default;
    if (v !== undefined && v !== "") out[s.key] = v;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Lecture d'un plugin
   ------------------------------------------------------------------------- */

export interface LoadedPlugin {
  id: string;
  dir: string;
  /** Absent quand plugin.json est illisible : `error` dit pourquoi. */
  manifest?: PluginManifest;
  error?: string;
  hasReadme: boolean;
  icon?: string;
  settings: PluginSettingsFile;
}

const ICON_FILES = ["icon.svg", "icon.png", "icon.webp", "icon.jpg"];

export function loadPlugin(id: string): LoadedPlugin | undefined {
  if (!isValidPluginId(id)) return undefined;
  const dir = pluginDir(id);
  try {
    if (!statSync(dir).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const plugin: LoadedPlugin = {
    id,
    dir,
    hasReadme: existsSync(join(dir, "README.md")),
    icon: ICON_FILES.find((f) => existsSync(join(dir, f))),
    settings: readPluginSettings(id),
  };
  const manifestPath = join(dir, "plugin.json");
  if (!existsSync(manifestPath)) {
    plugin.error = t("stores.plugins.manifest.missing");
    return plugin;
  }
  try {
    plugin.manifest = parsePluginManifest(JSON.parse(readFileSync(manifestPath, "utf-8")));
  } catch (error) {
    plugin.error =
      error instanceof PluginError ? error.message : t("stores.plugins.manifest.unreadable", { reason: (error as Error).message });
  }
  if (plugin.manifest && !plugin.hasReadme) plugin.error = t("stores.plugins.readmeRequired");
  return plugin;
}

export function listPlugins(): LoadedPlugin[] {
  ensurePluginsDirs();
  return readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isValidPluginId(d.name))
    .map((d) => loadPlugin(d.name))
    .filter((p): p is LoadedPlugin => p !== undefined)
    .sort((a, b) => (a.manifest?.name ?? a.id).localeCompare(b.manifest?.name ?? b.id, currentLanguage()));
}

/** Port de l'interface web, s'il est connu et utilisable. */
export function pluginWebPort(plugin: LoadedPlugin): number | undefined {
  const web = plugin.manifest?.web;
  if (!web) return undefined;
  const port = web.port ?? Number(effectiveValues(plugin.manifest!, plugin.settings)[web.portSetting!]);
  return isValidPort(port) ? port : undefined;
}

/**
 * Ce qui empêche le service de démarrer, en phrases. Vide = il peut partir.
 * C'est la seule source de vérité : l'interface l'affiche, le gestionnaire de
 * services le consulte avant chaque lancement.
 */
/**
 * Ce qui empêche un plugin d'interface d'être chargé dans la page. Vide = il
 * l'est au prochain chargement de l'interface.
 */
export function uiBlockers(plugin: LoadedPlugin): string[] {
  const manifest = plugin.manifest;
  if (!manifest) return [plugin.error ?? t("stores.plugins.invalid")];
  if (plugin.error) return [plugin.error];
  if (!manifest.ui) return [t("stores.plugins.noUi")];
  const out: string[] = [];
  if (manifest.ui.apiVersion !== PLUGIN_UI_API_VERSION) {
    out.push(t("stores.plugins.blocker.apiVersion", { wanted: manifest.ui.apiVersion, provided: PLUGIN_UI_API_VERSION }));
  }
  const missing = manifest.permissions.filter((p) => !plugin.settings.grants.includes(p.id));
  if (missing.length) {
    out.push(
      t("stores.plugins.blocker.rightsNotGranted", { rights: missing.map((p) => PLUGIN_PERMISSIONS[p.id]?.label ?? p.id).join(", ") }),
    );
  }
  if (!manifest.permissions.some((p) => p.id === "interface")) {
    out.push(t("stores.plugins.blocker.interfaceRight"));
  }
  return out;
}

export function serviceBlockers(plugin: LoadedPlugin): string[] {
  const manifest = plugin.manifest;
  if (!manifest) return [plugin.error ?? t("stores.plugins.invalid")];
  if (plugin.error) return [plugin.error];
  if (!manifest.service) return [t("stores.plugins.noService")];
  const out: string[] = [];
  const missing = manifest.permissions.filter((p) => !plugin.settings.grants.includes(p.id));
  if (missing.length) {
    out.push(
      t("stores.plugins.blocker.rightsNotGranted", { rights: missing.map((p) => PLUGIN_PERMISSIONS[p.id]?.label ?? p.id).join(", ") }),
    );
  }
  const values = effectiveValues(manifest, plugin.settings);
  const empty = manifest.settings.filter((s) => s.required && s.type !== "boolean" && values[s.key] === undefined);
  if (empty.length) out.push(t("stores.plugins.blocker.requiredSettingsEmpty", { settings: empty.map((s) => s.label).join(", ") }));
  if (manifest.web) {
    const port = pluginWebPort(plugin);
    if (port === undefined) out.push(t("stores.plugins.blocker.webPortInvalid"));
    else if (port === (readConfig().webPort ?? DEFAULT_WEB_PORT)) out.push(t("stores.plugins.blocker.portIsAllkin", { port }));
  }
  if (!plugin.settings.serviceAllowed) out.push(t("stores.plugins.blocker.serviceNotAllowed"));
  return out;
}

/* ---------------------------------------------------------------------------
   Enregistrement
   ------------------------------------------------------------------------- */

export interface SaveSettingsInput {
  grants?: unknown;
  values?: unknown;
  serviceAllowed?: unknown;
}

/**
 * Enregistre ce que l'utilisateur a réglé. Seuls les droits DÉCLARÉS peuvent
 * être accordés et seuls les réglages DÉCLARÉS sont retenus : rien de ce qui
 * arrive du navigateur ne peut élargir ce que le plugin a demandé.
 *
 * Un secret laissé vide garde sa valeur : le navigateur ne l'a jamais reçu,
 * il ne peut donc pas le renvoyer.
 */
export function savePluginSettings(id: string, input: SaveSettingsInput): PluginSettingsFile {
  const plugin = loadPlugin(id);
  if (!plugin) throw new PluginError(t("stores.plugins.notFound"), 404);
  if (!plugin.manifest) throw new PluginError(plugin.error ?? t("stores.plugins.invalid"));
  const manifest = plugin.manifest;
  const next: PluginSettingsFile = { ...plugin.settings, values: { ...plugin.settings.values } };

  if (input.grants !== undefined) {
    if (!Array.isArray(input.grants)) throw new PluginError(t("stores.plugins.save.mustBeList", { field: "grants" }));
    const declared = new Set(manifest.permissions.map((p) => p.id));
    next.grants = [...new Set(input.grants.filter(isString))].filter((g) => declared.has(g));
  }

  if (input.values !== undefined) {
    if (!input.values || typeof input.values !== "object") throw new PluginError(t("stores.plugins.save.mustBeObject", { field: "values" }));
    const values = input.values as Record<string, unknown>;
    for (const s of manifest.settings) {
      if (!(s.key in values)) continue;
      const v = values[s.key];
      if (s.type === "secret" && (v === "" || v === null || v === undefined)) continue;
      if (v === null || v === "") {
        delete next.values[s.key];
        continue;
      }
      next.values[s.key] = coerceSetting(s, v);
    }
  }

  if (input.serviceAllowed !== undefined) {
    if (!manifest.service && input.serviceAllowed === true) throw new PluginError(t("stores.plugins.noService"));
    next.serviceAllowed = input.serviceAllowed === true;
  }

  writePluginSettings(id, next);
  return next;
}

function coerceSetting(s: PluginSetting, v: unknown): SettingValue {
  switch (s.type) {
    case "boolean":
      return v === true || v === "true";
    case "number": {
      const n = typeof v === "number" ? v : Number(v);
      if (!Number.isFinite(n)) throw new PluginError(t("stores.plugins.setting.number", { label: s.label }));
      return n;
    }
    case "select": {
      const str = String(v);
      if (!s.options!.some((o) => o.value === str)) throw new PluginError(t("stores.plugins.setting.notOffered", { label: s.label }));
      return str;
    }
    case "service": {
      // Checked when it is chosen, and again each time it is used: a service
      // may be removed or paused afterwards.
      const id = String(v);
      if (!capableServices(s.capability!).some((service) => service.id === id)) throw new PluginError(t("stores.plugins.setting.serviceNotOffered", { label: s.label }));
      return id;
    }
    default:
      if (!isString(v)) throw new PluginError(t("stores.plugins.setting.text", { label: s.label }));
      if (v.length > 20_000) throw new PluginError(t("stores.plugins.setting.tooLong", { label: s.label }));
      return v;
  }
}

/* ---------------------------------------------------------------------------
   Vue publique
   ------------------------------------------------------------------------- */

/** Ce qui part au navigateur : jamais la valeur d'un secret, seulement le fait
 *  qu'il en existe une. */
export function publicValues(manifest: PluginManifest, settings: PluginSettingsFile) {
  const values: Record<string, SettingValue> = {};
  const secretsSet: string[] = [];
  for (const s of manifest.settings) {
    const v = settings.values[s.key];
    if (s.type === "secret") {
      if (v !== undefined && v !== "") secretsSet.push(s.key);
    } else if (v !== undefined) {
      values[s.key] = v;
    }
  }
  return { values, secretsSet };
}
