/**
 * Chargeur du texte imposé aux agents (`prompts/agent-rules.md`).
 *
 * Tout ce qu'Allkin dit à ses agents — droits, limites, périmètre, contexte
 * machine — vit dans ce fichier Markdown, pas dans des littéraux TypeScript :
 * c'est du texte que l'utilisateur doit pouvoir lire et corriger sans toucher
 * au code, ni recompiler, ni redémarrer le service. Le code garde ce qui est
 * de la logique : quelle section sert dans quel cas, et dans quel ordre.
 *
 * Deux emplacements, par ordre de priorité :
 *   1. ~/.allkin/agent-rules.md — la copie de l'utilisateur, si elle existe.
 *      Outside the repository, so never overwritten by an update (which
 *      refuses to run over a locally modified repository).
 *   2. prompts/agent-rules.md — le défaut livré, qui suit les mises à jour.
 */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLKIN_DIR } from "./config.js";
import { t } from "./i18n.js";

/** Défaut livré. Même chemin depuis src/ (tsx) et dist/ : tous deux ont
 *  `prompts/` pour voisin de leur dossier parent. */
const DEFAULT_RULES_PATH = fileURLToPath(new URL("../prompts/agent-rules.md", import.meta.url));

/** Surcharge locale, prioritaire dès qu'elle existe. */
export const RULES_OVERRIDE_PATH = join(ALLKIN_DIR, "agent-rules.md");

const SECTION_MARKER = /^<!--\s*@([a-zA-Z0-9._-]+)\s*-->\s*$/;

interface RulesCache {
  path: string;
  mtimeMs: number;
  sections: Map<string, string>;
}

let cache: RulesCache | null = null;

export function activeRulesPath(): string {
  return existsSync(RULES_OVERRIDE_PATH) ? RULES_OVERRIDE_PATH : DEFAULT_RULES_PATH;
}

function parseRules(raw: string): Map<string, string> {
  const sections = new Map<string, string>();
  let current: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (current !== null) sections.set(current, buffer.join("\n").trim());
    buffer = [];
  };

  for (const line of raw.split("\n")) {
    const marker = SECTION_MARKER.exec(line);
    if (marker) {
      flush();
      current = marker[1]!;
      continue;
    }
    // Tout ce qui précède le premier marqueur (le mode d'emploi du fichier)
    // n'appartient à aucune section et n'est donc jamais envoyé à un agent.
    if (current !== null) buffer.push(line);
  }
  flush();
  return sections;
}

/** Relit le fichier dès que sa date de modification change : éditer le texte
 *  prend effet à la session suivante, sans redémarrer le service. */
function loadSections(): Map<string, string> {
  const path = activeRulesPath();
  const mtimeMs = statSync(path).mtimeMs;
  if (cache && cache.path === path && cache.mtimeMs === mtimeMs) return cache.sections;

  const sections = parseRules(readFileSync(path, "utf-8"));
  cache = { path, mtimeMs, sections };
  return sections;
}

/**
 * Texte d'une section, `{{variables}}` remplacées.
 *
 * Une section absente lève : un agent amputé de la moitié de ses règles est
 * pire qu'un agent qui refuse de démarrer, et le message remonte tel quel dans
 * la conversation, ce qui rend la faute de frappe immédiatement visible.
 */
export function rule(id: string, vars: Record<string, string | undefined> = {}): string {
  const text = loadSections().get(id);
  if (text === undefined) {
    throw new Error(t("templates.rules.missingSection", { id, path: activeRulesPath() }));
  }
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => vars[name] ?? "");
}

/**
 * Same as rule(), for a section added after the file format was first shipped.
 *
 * A user who keeps their own ~/.allkin/agent-rules.md wrote it before the
 * section existed: rule() would throw, and every agent would refuse to start
 * after an update. Such a section falls back on the text built into the code —
 * the user can still override it by adding the section to their copy.
 */
export function optionalRule(id: string, fallback: string, vars: Record<string, string | undefined> = {}): string {
  const text = loadSections().get(id) ?? fallback;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => vars[name] ?? "");
}

/**
 * Same as optionalRule(), the fallback being the section of the shipped file:
 * for a section added after a user may have saved their own copy.
 */
export function shippedRule(id: string, vars: Record<string, string | undefined> = {}): string {
  const fallback = parseRules(defaultRulesText()).get(id);
  if (fallback === undefined) throw new Error(t("templates.rules.missingSection", { id, path: DEFAULT_RULES_PATH }));
  return optionalRule(id, fallback, vars);
}

/* ---- Editing from the interface (Settings › System) ----------------------- */

/** The text shipped with Allkin. */
export function defaultRulesText(): string {
  return readFileSync(DEFAULT_RULES_PATH, "utf-8");
}

/** The text in force, and whether it is the user's own copy. */
export function activeRules(): { text: string; custom: boolean } {
  const custom = existsSync(RULES_OVERRIDE_PATH);
  return { text: readFileSync(custom ? RULES_OVERRIDE_PATH : DEFAULT_RULES_PATH, "utf-8"), custom };
}

/**
 * Sections of the shipped file that `text` lacks. The code asks for them when
 * it builds a prompt: saving a copy without them would keep agents from
 * starting.
 */
export function missingRuleSections(text: string): string[] {
  const own = parseRules(text);
  return [...parseRules(defaultRulesText()).keys()].filter((id) => !own.has(id));
}

/** Writes the user's copy. The next session of each agent reads it. */
export function saveCustomRules(text: string): void {
  writeFileSync(RULES_OVERRIDE_PATH, text.endsWith("\n") ? text : text + "\n", { mode: 0o600 });
  cache = null;
}

/** Back to the shipped text: the user's copy is removed. */
export function removeCustomRules(): void {
  rmSync(RULES_OVERRIDE_PATH, { force: true });
  cache = null;
}
