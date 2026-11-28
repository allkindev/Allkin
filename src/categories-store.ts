/**
 * Catégories d'agents — un simple fichier JSON (~/.allkin/categories.json),
 * même posture que config.json : pas un dossier par entrée comme
 * services-store.ts, la liste reste courte et se lit d'un bloc à chaque fois.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { CATEGORIES_PATH, ensureAllkinDir } from "./config.js";
import { listAgents, updateAgent } from "./agents-store.js";
import { currentLanguage, t } from "./i18n.js";

export interface AgentCategory {
  id: string;
  name: string;
  /** A Phosphor glyph, by its name (see CATEGORY_ICONS in web/app.js); none:
   *  the interface draws its standard icon. */
  icon?: string | null;
  createdAt: string;
}

/** The id the locked "System" category of the system agents had (2026-10-14
 *  to 2026-11-14). */
const RETIRED_SYSTEM_CATEGORY_ID = "system";

/** The System category leaves with the system agents (retired.ts): removed
 *  from the list, and from any agent that still names it. True when it was there. */
export function removeSystemCategory(): boolean {
  const categories = readCategories();
  if (!categories.some((c) => c.id === RETIRED_SYSTEM_CATEGORY_ID)) return false;
  writeCategories(categories.filter((c) => c.id !== RETIRED_SYSTEM_CATEGORY_ID));
  for (const agent of listAgents()) {
    if (agent.categoryId === RETIRED_SYSTEM_CATEGORY_ID) updateAgent(agent.id, { categoryId: null });
  }
  return true;
}

/** An object icon chosen in the icon picker, "object:<drawing>:<family>"
 *  (2026-11-04), or the name of a glyph chosen before: only its shape is
 *  checked here, the interface knows the list it offers and falls back on its
 *  standard icon for any other. */
const ICON_PATTERN = /^(?:object:[A-Za-z]+:[a-z]+|[a-z0-9]+(?:-[a-z0-9]+)*)$/;

function cleanIcon(icon: unknown): string | null {
  if (icon === null || icon === undefined || icon === "") return null;
  if (typeof icon !== "string" || icon.length > 40 || !ICON_PATTERN.test(icon)) {
    throw new Error(t("stores.categories.invalidIcon"));
  }
  return icon;
}

function readCategories(): AgentCategory[] {
  try {
    const parsed = JSON.parse(readFileSync(CATEGORIES_PATH, "utf-8"));
    return Array.isArray(parsed) ? (parsed as AgentCategory[]) : [];
  } catch {
    return [];
  }
}

function writeCategories(categories: AgentCategory[]): void {
  ensureAllkinDir();
  writeFileSync(CATEGORIES_PATH, JSON.stringify(categories, null, 2) + "\n", { mode: 0o600 });
}

export function listCategories(): AgentCategory[] {
  return readCategories().sort((a, b) => a.name.localeCompare(b.name, currentLanguage()));
}

export function categoryExists(id: string): boolean {
  return readCategories().some((c) => c.id === id);
}

export function createCategory(name: string, icon?: unknown): AgentCategory {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(t("stores.categories.nameRequired"));
  const categories = readCategories();
  if (categories.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) {
    throw new Error(t("stores.categories.exists", { name: trimmed }));
  }
  const category: AgentCategory = { id: randomUUID(), name: trimmed, icon: cleanIcon(icon), createdAt: new Date().toISOString() };
  categories.push(category);
  writeCategories(categories);
  return category;
}

/** Changes the name, the icon, or both: a field left out stays as it is. */
export function updateCategory(id: string, changes: { name?: unknown; icon?: unknown }): AgentCategory {
  const categories = readCategories();
  const category = categories.find((c) => c.id === id);
  if (!category) throw new Error(t("stores.categories.unknown"));
  if (changes.name !== undefined) {
    const trimmed = typeof changes.name === "string" ? changes.name.trim() : "";
    if (!trimmed) throw new Error(t("stores.categories.nameRequired"));
    if (categories.some((c) => c.id !== id && c.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(t("stores.categories.exists", { name: trimmed }));
    }
    category.name = trimmed;
  }
  if (changes.icon !== undefined) category.icon = cleanIcon(changes.icon);
  writeCategories(categories);
  return category;
}

/** Supprime la catégorie et détache tout agent qui la portait — comme
 *  removeService() pour enabledServiceIds : un agent.json ne doit jamais
 *  pointer vers une catégorie qui n'existe plus. */
export function removeCategory(id: string): void {
  writeCategories(readCategories().filter((c) => c.id !== id));
  for (const agent of listAgents()) {
    if (agent.categoryId === id) updateAgent(agent.id, { categoryId: null });
  }
}
