/**
 * Workshop — what a local repository (see repos.ts) offers to whoever writes
 * plugins, services and skills in it: the list of the projects it holds and,
 * above all, the CHECK of a project against the standard. An agent's workshop
 * (agent-workshop.ts) is read through it by the workshop tools
 * (workshop-tool.ts); the skeletons, the routes and the preview the Forge
 * drove left with it on 2026-11-14.
 *
 * The standard itself is written down (prompts/standards/, copied in the
 * competences "Create integrations" and "Create services"); this file is its
 * executable half. A rule that can be verified by a program is verified here,
 * so that neither an author nor an agent has to remember it — and so that the
 * same verdict is given to both: every issue carries a text for the person
 * (in their language) and one for the agent (in English, see `detail`).
 *
 * Errors are what Allkin refuses or what breaks at run time; warnings are what
 * the standard asks for without Allkin enforcing it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { t } from "./i18n.js";
import { listPluginFiles } from "./plugins-repo.js";
import { isValidPluginId, loadPlugin, parsePluginManifest, PLUGIN_PERMISSIONS, PluginError, type PluginManifest } from "./plugins-store.js";
import { isBuiltinRepoId, RepoError, type RepoSource } from "./repos.js";
import { externalServiceInfo, parseServiceDefinition, ServiceDefinitionError } from "./services-repo.js";
import { loadSkill, parseSkillHeader, parseSkillManifest, SKILL_FILE, SKILL_MANIFEST_FILE, SkillError } from "./skills-store.js";

export type ProjectKind = "plugin" | "service" | "skill";

export interface LintIssue {
  level: "error" | "warning";
  /** Stable name of the rule, for the tools. */
  code: string;
  /** The file at fault, relative to the project, when there is one. */
  file?: string;
  /** For the person, in their language. */
  message: string;
  /** For the agent that will fix it, in English. */
  detail: string;
}

/** `1.0.N`, nothing else. */
const VERSION_PATTERN = /^1\.0\.(?:0|[1-9]\d*)$/;
/** `README.md` is English for every kind of entry (a plugin's was French until 2026-11-15). */
const README_TRANSLATIONS_SERVICE = ["README-FR.md", "README-ES.md", "README-DE.md"];
const README_TRANSLATIONS_PLUGIN = README_TRANSLATIONS_SERVICE;
const README_TRANSLATIONS_SKILL = README_TRANSLATIONS_SERVICE;
const ICON_FILES = ["icon.svg", "icon.png", "icon.webp", "icon.jpg"];

type IssueKey =
  | "id"
  | "manifestMissing"
  | "manifestJson"
  | "manifest"
  | "version"
  | "description"
  | "readme"
  | "readmeTranslation"
  | "validation"
  | "icon"
  | "permissionReason"
  | "permissionUnknown"
  | "manifestLocale"
  | "uiRight"
  | "fileMissing"
  | "uiLocales"
  | "uiScope"
  | "uiLocaleKeys"
  | "serviceModule"
  | "files"
  | "versionNotBumped"
  | "definitionMissing"
  | "definitionJson"
  | "definition"
  | "serviceLocale"
  | "serviceTest"
  | "serviceGuide"
  | "serviceShadowed"
  | "serviceIcon"
  | "skillFileMissing"
  | "skillHeader"
  | "skillManifestJson"
  | "skillManifest"
  | "skillLocale"
  | "skillAllowedTools"
  | "skillBody";

function issue(level: LintIssue["level"], code: IssueKey, vars: Record<string, string | number> = {}, file?: string): LintIssue {
  const key = `stores.lint.${code}` as const;
  return { level, code, ...(file ? { file } : {}), message: t(key, vars), detail: t(key, vars, "en") };
}

function readJson(path: string): { value?: unknown; error?: string } {
  try {
    return { value: JSON.parse(readFileSync(path, "utf-8")) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/* ---------------------------------------------------------------------------
   Plugins
   ------------------------------------------------------------------------- */

export function lintPlugin(dir: string, id: string): LintIssue[] {
  const out: LintIssue[] = [];
  if (!isValidPluginId(id)) out.push(issue("error", "id", { id }));

  const manifestPath = join(dir, "plugin.json");
  if (!existsSync(manifestPath)) return [...out, issue("error", "manifestMissing", {}, "plugin.json")];
  const raw = readJson(manifestPath);
  if (raw.error) return [...out, issue("error", "manifestJson", { message: raw.error }, "plugin.json")];

  const loose = (raw.value ?? {}) as Record<string, unknown>;
  if (!VERSION_PATTERN.test(String(loose.version ?? ""))) out.push(issue("error", "version", { version: String(loose.version ?? "") }, "plugin.json"));
  if (typeof loose.description !== "string" || !loose.description.trim()) out.push(issue("error", "description", {}, "plugin.json"));

  let manifest: PluginManifest | undefined;
  try {
    manifest = parsePluginManifest(raw.value);
  } catch (error) {
    out.push(issue("error", "manifest", { message: error instanceof PluginError ? error.message : String(error) }, "plugin.json"));
  }

  const has = (file: string) => existsSync(join(dir, file));
  if (!has("README.md")) out.push(issue("error", "readme", {}, "README.md"));
  for (const file of README_TRANSLATIONS_PLUGIN) if (!has(file)) out.push(issue("warning", "readmeTranslation", { file }, file));
  if (!has("validation.json")) out.push(issue("warning", "validation", {}, "validation.json"));
  if (!ICON_FILES.some(has)) out.push(issue("warning", "icon", {}, "icon.svg"));

  try {
    listPluginFiles(dir);
  } catch (error) {
    out.push(issue("error", "files", { message: error instanceof Error ? error.message : String(error) }));
  }

  if (!manifest) return out;

  for (const p of manifest.permissions) {
    if (!PLUGIN_PERMISSIONS[p.id]) out.push(issue("warning", "permissionUnknown", { id: p.id }, "plugin.json"));
    else if (!p.reason?.trim()) out.push(issue("warning", "permissionReason", { id: p.id }, "plugin.json"));
  }
  // The manifest is written in French, the three other languages in `locales`.
  for (const language of ["en", "es", "de"]) {
    const l = manifest.locales?.[language];
    if (!l?.name || !l.description) out.push(issue("warning", "manifestLocale", { language }, "plugin.json"));
  }

  const required: string[] = [];
  if (manifest.ui) {
    if (!manifest.permissions.some((p) => p.id === "interface")) out.push(issue("error", "uiRight", {}, "plugin.json"));
    required.push(...manifest.ui.html, ...manifest.ui.styles, ...manifest.ui.scripts);
    if (!manifest.ui.scripts.some((f) => /(^|\/)locales\.js$/.test(f))) out.push(issue("warning", "uiLocales", {}, "plugin.json"));
    for (const file of manifest.ui.scripts) {
      if (!has(file)) continue;
      const source = readFileSync(join(dir, file), "utf-8");
      // Every script of the page shares one global scope: a top-level name
      // would collide with Allkin's own or with another plugin's.
      // What comes before the first statement — comments, "use strict" — does not count.
      let code = source;
      for (let before = ""; before !== code; ) {
        before = code;
        code = code.replace(/^\s*(?:\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|["']use strict["'];?)/, "");
      }
      const wrapped = /^\s*[;!]?\(\s*(?:async\s*)?(?:\(\s*\)\s*=>|function\b)/.test(code);
      // Without a wrapper, only a name declared at the top level is at risk: a
      // script made of calls alone (a dictionary) collides with nothing.
      const declares = /^(?:const|let|var|function|class|async function)\s/m.test(code);
      if (!wrapped && declares) out.push(issue("warning", "uiScope", { file }, file));
      if (/(^|\/)locales\.js$/.test(file)) {
        const keys = [...source.matchAll(/^\s*["']([A-Za-z0-9_.-]+)["']\s*:/gm)].map((m) => m[1]);
        const stray = keys.find((k) => !k.startsWith(`plugin.${id}.`));
        if (stray) out.push(issue("warning", "uiLocaleKeys", { id, key: stray }, file));
      }
    }
  }
  if (manifest.service) {
    const { command, args } = manifest.service;
    const script = command.startsWith("./") ? command.slice(2) : command === "node" && args?.[0] && /\.(?:m?js|cjs)$/.test(args[0]) ? args[0] : "";
    if (script) {
      required.push(script);
      if (script.endsWith(".js") && has(script) && /^\s*import\s/m.test(readFileSync(join(dir, script), "utf-8"))) {
        const pkg = readJson(join(dir, "package.json")).value as { type?: string } | undefined;
        if (pkg?.type !== "module") out.push(issue("warning", "serviceModule", { file: script }, "package.json"));
      }
    }
  }
  if (manifest.agent) required.push(...manifest.agent.prompt);
  for (const file of new Set(required)) if (!has(file)) out.push(issue("error", "fileMissing", { file }, file));

  // Same number as the installed copy, different content: Allkin would never
  // offer the update.
  const installed = loadPlugin(id);
  if (installed?.manifest?.version === manifest.version && installed.dir !== dir && differs(dir, installed.dir)) {
    out.push(issue("warning", "versionNotBumped", { version: manifest.version }, "plugin.json"));
  }
  return out;
}

/** Do two project folders hold different files? validation.json is left out:
 *  an install removes it on purpose (see installPluginFromDirectory). */
function differs(a: string, b: string): boolean {
  try {
    const left = listPluginFiles(a).filter((f) => f.path !== "validation.json");
    const right = listPluginFiles(b).filter((f) => f.path !== "validation.json");
    if (left.length !== right.length) return true;
    return left.some((file, index) => {
      const other = right[index];
      return other.path !== file.path || other.size !== file.size || !readFileSync(join(a, file.path)).equals(readFileSync(join(b, other.path)));
    });
  } catch {
    return true;
  }
}

/* ---------------------------------------------------------------------------
   Services
   ------------------------------------------------------------------------- */

export function lintService(dir: string, id: string): LintIssue[] {
  const out: LintIssue[] = [];
  if (!isValidPluginId(id)) out.push(issue("error", "id", { id }));
  // Allkin's repositories come first: a service of theirs keeps its identifier.
  if (isBuiltinRepoId(externalServiceInfo(id)?.repo ?? "")) out.push(issue("error", "serviceShadowed", { id }));

  const path = join(dir, "service.json");
  if (!existsSync(path)) return [...out, issue("error", "definitionMissing", {}, "service.json")];
  const raw = readJson(path);
  if (raw.error) return [...out, issue("error", "definitionJson", { message: raw.error }, "service.json")];

  const has = (file: string) => existsSync(join(dir, file));
  if (!has("README.md")) out.push(issue("error", "readme", {}, "README.md"));
  for (const file of README_TRANSLATIONS_SERVICE) if (!has(file)) out.push(issue("warning", "readmeTranslation", { file }, file));
  if (!has("validation.json")) out.push(issue("warning", "validation", {}, "validation.json"));

  try {
    const definition = parseServiceDefinition(raw.value);
    const loose = raw.value as Record<string, unknown>;
    if (!definition.description) out.push(issue("warning", "description", {}, "service.json"));
    const locales = (loose.locales ?? {}) as Record<string, { description?: unknown } | undefined>;
    // The definition is written in English, the three other languages in `locales`.
    for (const language of ["fr", "es", "de"]) {
      if (typeof locales[language]?.description !== "string") out.push(issue("warning", "serviceLocale", { language }, "service.json"));
    }
    if (!definition.testPath && !definition.liveTest) out.push(issue("warning", "serviceTest", {}, "service.json"));
    if (!definition.agentGuide) out.push(issue("warning", "serviceGuide", {}, "service.json"));
    if (!definition.logo && !definition.glyph && !definition.icon) out.push(issue("warning", "serviceIcon", {}, "service.json"));
  } catch (error) {
    const field = error instanceof ServiceDefinitionError ? error.field : "service.json";
    const reason = error instanceof ServiceDefinitionError ? error.reason : "type";
    out.push(issue("error", "definition", { field, reason }, "service.json"));
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Skills
   ------------------------------------------------------------------------- */

export function lintSkill(dir: string, id: string): LintIssue[] {
  const out: LintIssue[] = [];
  if (!isValidPluginId(id)) out.push(issue("error", "id", { id }));
  const has = (file: string) => existsSync(join(dir, file));

  if (!has(SKILL_FILE)) return [...out, issue("error", "skillFileMissing", { file: SKILL_FILE }, SKILL_FILE)];
  const text = readFileSync(join(dir, SKILL_FILE), "utf-8");
  try {
    const header = parseSkillHeader(text);
    if (header.name !== id) out.push(issue("error", "skillHeader", { message: t("stores.skills.nameMismatch", { name: header.name, id }, "en") }, SKILL_FILE));
    // Declared by the standard, ignored by Allkin: a skill grants nothing.
    if (header.allowedTools) out.push(issue("warning", "skillAllowedTools", {}, SKILL_FILE));
  } catch (error) {
    out.push(issue("error", "skillHeader", { message: error instanceof SkillError ? error.message : String(error) }, SKILL_FILE));
  }
  const bodyStart = text.indexOf("\n---", 3);
  if (bodyStart < 0 || !text.slice(bodyStart + 4).trim()) out.push(issue("warning", "skillBody", {}, SKILL_FILE));

  if (!has(SKILL_MANIFEST_FILE)) out.push(issue("error", "skillFileMissing", { file: SKILL_MANIFEST_FILE }, SKILL_MANIFEST_FILE));
  else {
    const raw = readJson(join(dir, SKILL_MANIFEST_FILE));
    if (raw.error) out.push(issue("error", "skillManifestJson", { message: raw.error }, SKILL_MANIFEST_FILE));
    else {
      try {
        const manifest = parseSkillManifest(raw.value);
        for (const language of ["fr", "es", "de"]) {
          const l = manifest.locales?.[language];
          if (!l?.name || !l.description) out.push(issue("warning", "skillLocale", { language }, SKILL_MANIFEST_FILE));
        }
        // Same number as the installed copy, different content: never offered as an update.
        const installed = loadSkill(id);
        if (installed?.manifest.version === manifest.version && installed.dir !== dir && differs(dir, installed.dir)) {
          out.push(issue("warning", "versionNotBumped", { version: manifest.version }, SKILL_MANIFEST_FILE));
        }
      } catch (error) {
        out.push(issue("error", "skillManifest", { message: error instanceof SkillError ? error.message : String(error) }, SKILL_MANIFEST_FILE));
      }
    }
  }

  if (!has("README.md")) out.push(issue("error", "readme", {}, "README.md"));
  for (const file of README_TRANSLATIONS_SKILL) if (!has(file)) out.push(issue("warning", "readmeTranslation", { file }, file));
  if (!has("validation.json")) out.push(issue("warning", "validation", {}, "validation.json"));
  try {
    listPluginFiles(dir);
  } catch (error) {
    out.push(issue("error", "files", { message: error instanceof Error ? error.message : String(error) }));
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Projects of a local repository
   ------------------------------------------------------------------------- */

export interface WorkshopProject {
  kind: ProjectKind;
  id: string;
  name: string;
  version: string | null;
  /** Plugins: the version installed in this Allkin, or null. */
  installedVersion: string | null;
  errors: number;
  warnings: number;
  /** What the plugin is made of, to offer the right actions. */
  parts: { service: boolean; web: boolean; ui: boolean; agent: boolean };
}

const KIND_FOLDERS: Record<ProjectKind, string> = { plugin: "plugins", service: "services", skill: "skills" };

function requireLocal(repo: RepoSource): string {
  if (!repo.path) throw new RepoError(t("stores.repos.notLocal"), 400);
  return repo.path;
}

export function projectDir(repo: RepoSource, kind: ProjectKind, id: string): string {
  if (!isValidPluginId(id)) throw new RepoError(t("stores.lint.id", { id }));
  return join(requireLocal(repo), KIND_FOLDERS[kind], id);
}

function folders(root: string): string[] {
  try {
    return readdirSync(root)
      .filter((name) => !name.startsWith(".") && statSync(join(root, name)).isDirectory())
      .sort();
  } catch {
    return [];
  }
}

export function lintProject(repo: RepoSource, kind: ProjectKind, id: string): LintIssue[] {
  const dir = projectDir(repo, kind, id);
  if (!existsSync(dir)) throw new RepoError(t("stores.repos.projectNotFound"), 404);
  switch (kind) {
    case "plugin":
      return lintPlugin(dir, id);
    case "service":
      return lintService(dir, id);
    case "skill":
      return lintSkill(dir, id);
  }
}

export function listProjects(repo: RepoSource): WorkshopProject[] {
  const root = requireLocal(repo);
  const out: WorkshopProject[] = [];
  const count = (issues: LintIssue[]) => ({
    errors: issues.filter((i) => i.level === "error").length,
    warnings: issues.filter((i) => i.level === "warning").length,
  });
  for (const id of folders(join(root, "plugins"))) {
    const dir = join(root, "plugins", id);
    const raw = (readJson(join(dir, "plugin.json")).value ?? {}) as Record<string, unknown>;
    out.push({
      kind: "plugin",
      id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name : id,
      version: typeof raw.version === "string" ? raw.version : null,
      installedVersion: loadPlugin(id)?.manifest?.version ?? null,
      ...count(lintPlugin(dir, id)),
      parts: { service: Boolean(raw.service), web: Boolean(raw.web), ui: Boolean(raw.ui), agent: Boolean(raw.agent) },
    });
  }
  for (const id of folders(join(root, "services"))) {
    const dir = join(root, "services", id);
    const raw = (readJson(join(dir, "service.json")).value ?? {}) as Record<string, unknown>;
    out.push({
      kind: "service",
      id,
      name: typeof raw.label === "string" && raw.label.trim() ? raw.label : id,
      version: null,
      installedVersion: null,
      ...count(lintService(dir, id)),
      parts: { service: false, web: false, ui: false, agent: false },
    });
  }
  for (const id of folders(join(root, "skills"))) {
    const dir = join(root, "skills", id);
    const raw = (readJson(join(dir, SKILL_MANIFEST_FILE)).value ?? {}) as Record<string, unknown>;
    let name = id;
    try {
      name = parseSkillHeader(readFileSync(join(dir, SKILL_FILE), "utf-8")).name;
    } catch {
      // The check says what is wrong.
    }
    out.push({
      kind: "skill",
      id,
      name,
      version: typeof raw.version === "string" ? raw.version : null,
      installedVersion: loadSkill(id)?.manifest.version ?? null,
      ...count(lintSkill(dir, id)),
      parts: { service: false, web: false, ui: false, agent: false },
    });
  }
  return out;
}
