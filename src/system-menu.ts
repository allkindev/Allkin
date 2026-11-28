/**
 * The System menu as the user arranged it (2026-11-03): the order of the
 * pages of the System window and the ones hidden from it.
 *
 * One arrangement for the whole installation, kept on the server
 * (~/.allkin/system-menu.json) so that every device shows the same menu, like
 * the layout of the home page (home-layout.ts). When the file is absent the
 * interface shows its default order with every page; "Default order" removes
 * the file. A page is never deleted: a hidden one waits at the end of the
 * list, in the reorganize mode, with the button that puts it back.
 *
 * Which pages exist is the interface's business (SYSTEM_LAUNCHER_PAGES in
 * web/system-launcher.js): the server only checks the shape, so that a broken
 * or hostile request cannot store anything but a list of keys.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { t } from "./i18n.js";

const MENU_PATH = join(ALLKIN_DIR, "system-menu.json");
const MAX_KEYS = 40;
const KEY_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export interface SystemMenu {
  /** The keys of the pages, in the order shown; a page missing here goes after them. */
  order: string[];
  /** The keys of the pages hidden from the window. */
  hidden: string[];
  updatedAt: string;
}

export class SystemMenuError extends Error {}

function parseKeys(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > MAX_KEYS) throw new SystemMenuError(t("stores.systemMenu.invalid"));
  const keys: string[] = [];
  for (const key of raw) {
    if (typeof key !== "string" || !KEY_PATTERN.test(key) || keys.includes(key)) throw new SystemMenuError(t("stores.systemMenu.invalid"));
    keys.push(key);
  }
  return keys;
}

/** Checks a menu sent by the interface; throws SystemMenuError. */
export function parseSystemMenu(raw: unknown): SystemMenu {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SystemMenuError(t("stores.systemMenu.invalid"));
  const menu = raw as Record<string, unknown>;
  return { order: parseKeys(menu.order ?? []), hidden: parseKeys(menu.hidden ?? []), updatedAt: new Date().toISOString() };
}

/** The stored menu, or null: the interface then shows its default order. */
export function readSystemMenu(): SystemMenu | null {
  if (!existsSync(MENU_PATH)) return null;
  try {
    const stored = JSON.parse(readFileSync(MENU_PATH, "utf-8"));
    const menu = parseSystemMenu(stored);
    return { ...menu, updatedAt: typeof stored.updatedAt === "string" ? stored.updatedAt : menu.updatedAt };
  } catch (error) {
    // A file damaged by hand: the default menu rather than an empty window.
    console.error("[system-menu] unreadable system-menu.json:", error instanceof Error ? error.message : error);
    return null;
  }
}

export function writeSystemMenu(raw: unknown): SystemMenu {
  const menu = parseSystemMenu(raw);
  writeFileSync(MENU_PATH, JSON.stringify(menu, null, 2) + "\n", { mode: 0o600 });
  return menu;
}

/** "Default order": the file goes, every page comes back in its place. */
export function resetSystemMenu(): void {
  rmSync(MENU_PATH, { force: true });
}
