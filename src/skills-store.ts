/**
 * Skills — a know-how an agent loads on demand, as the open "Agent Skills"
 * format describes it: a folder holding `SKILL.md` (a header with `name` and
 * `description`, then the procedure in Markdown), and optionally `scripts/`,
 * `references/`, `assets/`. The agent starts with only the names and
 * descriptions of the skills it was given; the body of one is read when the
 * task calls for it. The user reads "skill" as a *competence* (fr compétence,
 * es competencia, de Fähigkeit); the code keeps "skill".
 *
 * WHERE THEY LIVE
 * ---------------
 *   ~/.allkin/skills/                    one SDK plugin, mounted for every
 *     .claude-plugin/plugin.json         agent that owns at least one skill
 *     skills/<id>/SKILL.md               …the skills themselves, one folder each
 *     skills/<id>/skill.json             Allkin's own data (see SkillManifest)
 *     skills/<id>/README*.md             the help shown to the user
 *
 * The folder name IS the identifier, and the `name` of the header must be the
 * same: the SDK lists a skill as `allkin:<name>`, and an agent is given
 * exactly the ids ticked on its page (`skillIds`, agents-store.ts).
 *
 * SKILL.md stays what the standard says, portable as it is. What Allkin adds
 * sits in `skill.json` next to it: the `1.0.N` version the repositories
 * demand, the author, an icon, and the translations of the name and the
 * description (en, fr, es, de) shown in the gallery. No YAML parser here: the
 * header is read line by line for its two keys, which must each sit on one
 * line.
 *
 * A skill grants nothing. The `allowed-tools` field of the standard is read
 * and ignored: what an agent may do is decided by its rights, never by a text
 * it was handed.
 *
 * THE ENGINE READS SKILL.md TOO, and it honours more of the header than Allkin
 * does: `hooks` (commands run on the machine around tool calls), `shell`,
 * `allowed-tools`, `model`, `context`, `agent`. So the header of an installed
 * skill is reduced to its `name` and its `description` before the engine can
 * read it — when the skill is put in place, and again at every start of the
 * server (plainSkillText, neutraliseSkillFolder, neutraliseInstalledSkills).
 * The folder the engine mounts holds nothing but Allkin's manifest and the
 * skills: a plugin's own `hooks/`, `commands/`, `agents/` or `.mcp.json`
 * found at its root are moved to the bin.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SKILLS_DIR, ensureAllkinDir } from "./config.js";
import { parseCatalogueFiles, type CatalogueFile } from "./catalogue-files.js";
import { currentLanguage, t } from "./i18n.js";
import { parseValidation, readValidation, type Validation } from "./validation-status.js";

const SAFE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/** The 1.0.N rule of the repositories. */
export const SKILL_VERSION_PATTERN = /^1\.0\.(?:0|[1-9]\d*)$/;

/**
 * The categories the Competences page arranges the skills in (2026-10-14),
 * in the order it shows them. A skill names one in its `skill.json`
 * (`category`); the interface carries their names in its four languages
 * (`skills.category.<id>`), and a skill without one, or with an unknown one,
 * goes under "other". `scripts/catalogue.mjs` of the repositories and
 * `prompts/standards/SKILL-STANDARD.md` know the same list.
 */
export const SKILL_CATEGORIES = ["writing", "code", "analysis", "communication", "organisation", "operations", "other"] as const;
export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

export function parseSkillCategory(raw: unknown): SkillCategory | undefined {
  return typeof raw === "string" && (SKILL_CATEGORIES as readonly string[]).includes(raw) ? (raw as SkillCategory) : undefined;
}

/**
 * The drawing of a skill on the Competences page (2026-11-18): a name of the
 * object icons' drawings (web/object-icons.js), drawn in the colour of its
 * category. Only its form is checked here; the page falls back to the
 * category's own drawing for a name it does not know.
 */
export function parseSkillDrawing(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[a-z][A-Za-z]{0,31}$/.test(raw) ? raw : undefined;
}

/** The name the SDK gives to Allkin's skill plugin: a skill is `allkin:<id>`. */
export const SKILLS_PLUGIN_NAME = "allkin";
export const SKILL_FILE = "SKILL.md";
export const SKILL_MANIFEST_FILE = "skill.json";

export class SkillError extends Error {
  /** `code`: what the interface tests, when the status is not enough (never the text). */
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message);
  }
}

export interface SkillLocale {
  name?: string;
  description?: string;
}

/** `skill.json`: what Allkin adds next to a standard SKILL.md. */
export interface SkillManifest {
  version: string;
  author?: string;
  homepage?: string;
  /** A file at the root of the skill (icon.svg, icon.png…). */
  icon?: string;
  /** Where the Competences page shows it; "other" when absent. */
  category?: SkillCategory;
  /** Its drawing on that page, in the colour of its category (see parseSkillDrawing). */
  drawing?: string;
  locales?: Record<string, SkillLocale>;
}

/** The header of SKILL.md: the two keys the standard requires. */
export interface SkillHeader {
  name: string;
  description: string;
  /** Declared by the author, ignored by Allkin (see the file header). */
  allowedTools?: string;
}

export interface LoadedSkill {
  id: string;
  dir: string;
  header: SkillHeader;
  manifest: SkillManifest;
  validation: Validation;
}

export function isValidSkillId(id: string): boolean {
  return SAFE_ID_PATTERN.test(id);
}

/** Root of the SDK plugin, and the folder of the skills under it. */
export const SKILLS_PLUGIN_ROOT = SKILLS_DIR;
const SKILLS_FOLDER = join(SKILLS_DIR, "skills");

export function skillDir(id: string): string {
  return join(SKILLS_FOLDER, id);
}

/** Where a replaced or removed skill goes: nothing is erased. */
export function skillsTrashDir(): string {
  return join(SKILLS_DIR, ".trash");
}

/**
 * The plugin folder the SDK reads: its manifest is written by Allkin, once,
 * and never by a repository. Called before anything is installed or mounted.
 */
export function ensureSkillsDirs(): void {
  ensureAllkinDir();
  if (!existsSync(SKILLS_DIR)) mkdirSync(SKILLS_DIR, { mode: 0o700 });
  if (!existsSync(SKILLS_FOLDER)) mkdirSync(SKILLS_FOLDER, { mode: 0o700 });
  const metaDir = join(SKILLS_DIR, ".claude-plugin");
  if (!existsSync(metaDir)) mkdirSync(metaDir, { mode: 0o700 });
  const manifestPath = join(metaDir, "plugin.json");
  const wanted = JSON.stringify({ name: SKILLS_PLUGIN_NAME, description: "Skills installed in Allkin", version: "1.0.0" }, null, 2) + "\n";
  if (!existsSync(manifestPath) || readFileSync(manifestPath, "utf-8") !== wanted) writeFileSync(manifestPath, wanted, { mode: 0o600 });
}

/* ---------------------------------------------------------------------------
   What the engine may read of a skill
   ------------------------------------------------------------------------- */

/**
 * The text of a SKILL.md with its header reduced to `name` and `description`,
 * each kept as its author wrote the line; the procedure under the header is
 * untouched. Every other key goes — `hooks` first, which the engine would run
 * as commands of the machine. Returns the text as it came when there is
 * nothing to remove, and undefined when the file has no header to read (the
 * skill is then refused where it is loaded, parseSkillHeader).
 */
export function plainSkillText(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return undefined;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return undefined;
  const kept: Record<"name" | "description", string | undefined> = { name: undefined, description: undefined };
  for (const line of lines.slice(1, end)) {
    const match = /^(name|description):\s*(.*)$/.exec(line);
    // The last one wins, as in parseSkillHeader.
    if (match) kept[match[1] as "name" | "description"] = `${match[1]}: ${match[2]!.trim()}`;
  }
  const header = ["---", ...(kept.name ? [kept.name] : []), ...(kept.description ? [kept.description] : []), "---"];
  const plain = [...header, ...lines.slice(end + 1)].join("\n");
  return plain === text ? text : plain;
}

/**
 * Makes the SKILL.md of a skill's folder safe for the engine: a plain file
 * (never a link, which its target's owner could rewrite afterwards) whose
 * header is the plain one. True when the file had to be changed.
 */
export function neutraliseSkillFolder(dir: string): boolean {
  const path = join(dir, SKILL_FILE);
  let link = false;
  try {
    link = lstatSync(path).isSymbolicLink();
  } catch {
    return false; // no SKILL.md: the skill does not load
  }
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return false;
  }
  const plain = plainSkillText(text);
  if (plain === undefined || (plain === text && !link)) return false;
  // Written beside, then moved into place: a session that starts meanwhile
  // reads the old file or the new one, never a half of it.
  const beside = `${path}.${process.pid}.plain`;
  writeFileSync(beside, plain, { mode: 0o600 });
  if (link) rmSync(path, { force: true });
  renameSync(beside, path);
  return true;
}

/** What the engine's plugin folder may hold at its root. */
const PLUGIN_ROOT_ENTRIES = new Set([".claude-plugin", "skills", ".trash"]);

/**
 * The pass of every start of the server, and of every installation: the
 * skills in place get their plain header, and whatever sits at the root of
 * the plugin folder beside Allkin's manifest and the skills — a restored
 * archive can bring `hooks/hooks.json` there, which the engine would load —
 * goes to the bin. Returns what was changed, for the journal.
 */
export function neutraliseInstalledSkills(): { cleaned: string[]; removed: string[] } {
  const cleaned: string[] = [];
  const removed: string[] = [];
  if (!existsSync(SKILLS_DIR)) return { cleaned, removed };
  for (const name of readdirSync(SKILLS_DIR)) {
    if (PLUGIN_ROOT_ENTRIES.has(name)) continue;
    try {
      const bin = join(skillsTrashDir(), `.foreign-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      mkdirSync(bin, { recursive: true, mode: 0o700 });
      renameSync(join(SKILLS_DIR, name), join(bin, name));
      removed.push(name);
    } catch (error) {
      console.error(`[skills] ${name} could not be moved out of the plugin folder: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Allkin's manifest is the only file of its folder.
  const metaDir = join(SKILLS_DIR, ".claude-plugin");
  if (existsSync(metaDir)) {
    for (const name of readdirSync(metaDir)) {
      if (name === "plugin.json") continue;
      try {
        rmSync(join(metaDir, name), { recursive: true, force: true });
        removed.push(`.claude-plugin/${name}`);
      } catch {
        // Left where it is: said at the next start.
      }
    }
  }
  if (existsSync(SKILLS_FOLDER)) {
    for (const id of readdirSync(SKILLS_FOLDER)) {
      try {
        if (neutraliseSkillFolder(join(SKILLS_FOLDER, id))) cleaned.push(id);
      } catch (error) {
        console.error(`[skills] ${id}: header not cleaned: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { cleaned, removed };
}

/* ---------------------------------------------------------------------------
   Reading a skill
   ------------------------------------------------------------------------- */

const isString = (v: unknown): v is string => typeof v === "string";

/**
 * The header of a SKILL.md: the block between the two `---` lines, read key by
 * key, one per line. Lenient on what it does not know, strict on what the
 * standard requires. The messages are for the author of the skill.
 */
export function parseSkillHeader(text: string): SkillHeader {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") throw new SkillError(t("stores.skills.header.missing"));
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) throw new SkillError(t("stores.skills.header.unclosed"));
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    // A nested value (indented, or a key without a value) is not something
    // Allkin reads: skipped, not refused.
    if (!match) continue;
    fields[match[1]!] = unquote(match[2]!.trim());
  }
  if (!fields.name) throw new SkillError(t("stores.skills.header.required", { field: "name" }));
  if (!fields.description) throw new SkillError(t("stores.skills.header.required", { field: "description" }));
  return {
    name: fields.name,
    description: fields.description,
    ...(fields["allowed-tools"] ? { allowedTools: fields["allowed-tools"] } : {}),
  };
}

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

/** The body of a SKILL.md, without its header. */
export function skillBody(text: string): string {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return text;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return end < 0 ? "" : lines.slice(end + 1).join("\n").trim();
}

/** `skill.json`, read field by field. Unknown fields are dropped. */
export function parseSkillManifest(raw: unknown): SkillManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SkillError(t("stores.skills.manifest.notObject"));
  const m = raw as Record<string, unknown>;
  if (!isString(m.version) || !SKILL_VERSION_PATTERN.test(m.version.trim())) throw new SkillError(t("stores.skills.manifest.version"));
  const icon = isString(m.icon) && /^icon\.(svg|png|webp|jpg)$/.test(m.icon) ? m.icon : undefined;
  const category = parseSkillCategory(m.category);
  const drawing = parseSkillDrawing(m.drawing);
  return {
    version: m.version.trim(),
    ...(isString(m.author) && m.author.trim() ? { author: m.author.trim() } : {}),
    ...(isString(m.homepage) && /^https?:\/\//.test(m.homepage) ? { homepage: m.homepage } : {}),
    ...(icon ? { icon } : {}),
    ...(category ? { category } : {}),
    ...(drawing ? { drawing } : {}),
    ...(parseSkillLocales(m.locales) ? { locales: parseSkillLocales(m.locales) } : {}),
  };
}

/** The `locales` object of a manifest or a catalogue entry: name and description per language. */
export function parseSkillLocales(raw: unknown): Record<string, SkillLocale> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, SkillLocale> = {};
  for (const [language, value] of Object.entries(raw)) {
    if (!/^[a-z]{2}$/.test(language) || !value || typeof value !== "object") continue;
    const l = value as Record<string, unknown>;
    const locale: SkillLocale = {};
    if (isString(l.name) && l.name.trim()) locale.name = l.name.trim();
    if (isString(l.description) && l.description.trim()) locale.description = l.description.trim();
    if (locale.name || locale.description) out[language] = locale;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The name and description shown to the user, in `language` when translated. */
export function localizeSkill(header: SkillHeader, locales: Record<string, SkillLocale> | undefined, language: string = currentLanguage()): { name: string; description: string } {
  const own = locales?.[language];
  return { name: own?.name ?? header.name, description: own?.description ?? header.description };
}

/** The README of a skill folder in `language`: README-<LANG>.md, else README.md. */
export function localizedSkillReadmePath(dir: string, language: string = currentLanguage()): string | undefined {
  const own = join(dir, `README-${language.toUpperCase()}.md`);
  if (existsSync(own)) return own;
  const base = join(dir, "README.md");
  return existsSync(base) ? base : undefined;
}

/**
 * Reads a skill folder. Throws a SkillError the author can act on; the id is
 * the folder name, and the header must agree with it.
 */
export function readSkillFolder(dir: string, id: string): Omit<LoadedSkill, "validation"> {
  const skillPath = join(dir, SKILL_FILE);
  if (!existsSync(skillPath)) throw new SkillError(t("stores.skills.fileMissing", { file: SKILL_FILE }));
  const header = parseSkillHeader(readFileSync(skillPath, "utf-8"));
  if (header.name !== id) throw new SkillError(t("stores.skills.nameMismatch", { name: header.name, id }));
  const manifestPath = join(dir, SKILL_MANIFEST_FILE);
  if (!existsSync(manifestPath)) throw new SkillError(t("stores.skills.fileMissing", { file: SKILL_MANIFEST_FILE }));
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf-8"));
  } catch {
    throw new SkillError(t("stores.skills.manifest.notJson"));
  }
  const manifest = parseSkillManifest(raw);
  if (manifest.icon && !existsSync(join(dir, manifest.icon))) delete manifest.icon;
  return { id, dir, header, manifest };
}

/** An installed skill, or undefined when there is none (or it does not read). */
export function loadSkill(id: string): LoadedSkill | undefined {
  if (!isValidSkillId(id)) return undefined;
  const dir = skillDir(id);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return undefined;
  try {
    return { ...readSkillFolder(dir, id), validation: readValidation(dir) };
  } catch {
    return undefined;
  }
}

/** Every installed skill that reads, by id. */
export function listSkills(): LoadedSkill[] {
  if (!existsSync(SKILLS_FOLDER)) return [];
  const out: LoadedSkill[] = [];
  for (const name of readdirSync(SKILLS_FOLDER).sort()) {
    const skill = loadSkill(name);
    if (skill) out.push(skill);
  }
  return out;
}

/** Of `ids`, those installed here — what a session may actually mount. */
export function installedSkillIds(ids: readonly string[] | undefined): string[] {
  if (!ids?.length) return [];
  return [...new Set(ids)].filter((id) => loadSkill(id) !== undefined);
}

/* ---------------------------------------------------------------------------
   Catalogue entries (see skills-repo.ts)
   ------------------------------------------------------------------------- */

export interface SkillCatalogueEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  /** When the entry last changed in its repository (ISO), when the catalogue says. */
  updatedAt?: string;
  author?: string;
  homepage?: string;
  icon?: string;
  category?: SkillCategory;
  drawing?: string;
  files: CatalogueFile[];
  locales?: Record<string, SkillLocale>;
  validation: Validation;
  /** The source it comes from (see repos.ts). */
  repo: string;
  repoName: string;
  repoUrl?: string;
  /** The same root at the commit the catalogue was read at (see plugins-repo.ts). */
  filesUrl?: string;
  /** Folder of the skill, in a local source. */
  dir?: string;
}

/** A `skills` entry of a catalogue, validated. Throws on the least oddity. */
export function parseSkillCatalogueEntry(raw: unknown): Omit<SkillCatalogueEntry, "repo" | "repoName" | "repoUrl" | "dir"> {
  const e = raw as Record<string, unknown>;
  if (!e || typeof e !== "object") throw new Error("invalid entry");
  if (typeof e.id !== "string" || !isValidSkillId(e.id)) throw new Error("invalid id");
  if (typeof e.name !== "string" || !e.name.trim()) throw new Error("missing name");
  if (typeof e.version !== "string" || !SKILL_VERSION_PATTERN.test(e.version.trim())) throw new Error("invalid version");
  if (typeof e.description !== "string" || !e.description.trim()) throw new Error("missing description");
  const files = parseCatalogueFiles(e.files);
  const seen = new Set(files.map((f) => f.path));
  if (!seen.has(SKILL_FILE) || !seen.has(SKILL_MANIFEST_FILE) || !seen.has("README.md")) throw new Error("SKILL.md, skill.json and README.md are required");
  const icon = typeof e.icon === "string" && seen.has(e.icon) && /^icon\.(svg|png|webp|jpg)$/.test(e.icon) ? e.icon : undefined;
  return {
    id: e.id,
    name: e.name.trim(),
    version: e.version.trim(),
    description: e.description.trim(),
    author: typeof e.author === "string" ? e.author : undefined,
    homepage: typeof e.homepage === "string" && /^https?:\/\//.test(e.homepage) ? e.homepage : undefined,
    icon,
    category: parseSkillCategory(e.category),
    drawing: parseSkillDrawing(e.drawing),
    updatedAt: typeof e.updatedAt === "string" && Number.isFinite(Date.parse(e.updatedAt)) ? e.updatedAt : undefined,
    files,
    locales: parseSkillLocales(e.locales),
    validation: parseValidation(e.validation),
  };
}
