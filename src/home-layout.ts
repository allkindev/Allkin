/**
 * The layout of the home page: which widgets, where, how big, framed or not.
 *
 * One layout for the whole installation, kept on the server
 * (~/.allkin/home-layout.json) so that every device shows the same page. When
 * the file is absent the interface uses its default layout (see
 * web/home-widgets.js); "Reset" removes the file.
 *
 * The grid has HOME_GRID_COLUMNS columns; x and w count columns, y and h count
 * rows of the interface's fixed height. What a widget shows is the
 * interface's business: the server only checks the shape, so that a broken or
 * hostile request cannot store anything but a layout.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR } from "./config.js";
import { t } from "./i18n.js";

export const HOME_GRID_COLUMNS = 12;
const MAX_WIDGETS = 60;
const MAX_ROW = 400;
const MAX_HEIGHT = 40;
const MAX_OPTIONS_BYTES = 16 * 1024;
const MAX_VERSION = 100;
const ID_PATTERN = /^[a-z0-9-]{1,40}$/;
/** A core type ("machine"), or a plugin's: "<plugin id>:<key>". */
const TYPE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}(:[a-z0-9][a-z0-9._-]{0,63})?$/i;

const LAYOUT_PATH = join(ALLKIN_DIR, "home-layout.json");

export interface HomeWidget {
  id: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The border and shadow of a card. */
  frame: boolean;
  /** The ground of a card. */
  background: boolean;
  /** What the widget itself keeps (the text of a note…). */
  options: Record<string, unknown>;
}

export interface HomeLayout {
  /** The version of the home page the layout was made for: 1 before the
   *  Mosaïque of 2026-10-20 (absent from older files), 2 since. The interface
   *  moves an older layout to its new default once (web/home-widgets.js). */
  version: number;
  widgets: HomeWidget[];
  updatedAt: string;
}

export class HomeLayoutError extends Error {}

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

function parseWidget(raw: unknown, index: number): HomeWidget {
  const fail = (field: string) => {
    throw new HomeLayoutError(t("stores.homeLayout.invalidWidget", { index: index + 1, field }));
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("widget");
  const w = raw as Record<string, unknown>;
  if (typeof w.id !== "string" || !ID_PATTERN.test(w.id)) fail("id");
  if (typeof w.type !== "string" || !TYPE_PATTERN.test(w.type)) fail("type");
  if (!isInt(w.w, 1, HOME_GRID_COLUMNS)) fail("w");
  if (!isInt(w.x, 0, HOME_GRID_COLUMNS - (w.w as number))) fail("x");
  if (!isInt(w.y, 0, MAX_ROW)) fail("y");
  if (!isInt(w.h, 1, MAX_HEIGHT)) fail("h");
  const options = w.options ?? {};
  if (!options || typeof options !== "object" || Array.isArray(options)) fail("options");
  if (Buffer.byteLength(JSON.stringify(options)) > MAX_OPTIONS_BYTES) fail("options");
  return {
    id: w.id as string,
    type: w.type as string,
    x: w.x as number,
    y: w.y as number,
    w: w.w as number,
    h: w.h as number,
    frame: w.frame !== false,
    background: w.background !== false,
    options: options as Record<string, unknown>,
  };
}

/** Checks a layout sent by the interface; throws HomeLayoutError. */
export function parseHomeLayout(raw: unknown): HomeLayout {
  const widgets = (raw as { widgets?: unknown })?.widgets;
  if (!Array.isArray(widgets)) throw new HomeLayoutError(t("stores.homeLayout.invalid"));
  if (widgets.length > MAX_WIDGETS) throw new HomeLayoutError(t("stores.homeLayout.tooMany", { max: MAX_WIDGETS }));
  const parsed = widgets.map(parseWidget);
  const ids = new Set<string>();
  for (const widget of parsed) {
    if (ids.has(widget.id)) throw new HomeLayoutError(t("stores.homeLayout.duplicateId", { id: widget.id }));
    ids.add(widget.id);
  }
  const version = (raw as { version?: unknown })?.version;
  return { version: isInt(version, 1, MAX_VERSION) ? version : 1, widgets: parsed, updatedAt: new Date().toISOString() };
}

/** The stored layout, or null: the interface then shows its default one. */
export function readHomeLayout(): HomeLayout | null {
  if (!existsSync(LAYOUT_PATH)) return null;
  try {
    const stored = JSON.parse(readFileSync(LAYOUT_PATH, "utf-8"));
    const layout = parseHomeLayout(stored);
    return { ...layout, updatedAt: typeof stored.updatedAt === "string" ? stored.updatedAt : layout.updatedAt };
  } catch (error) {
    // A file damaged by hand: the default layout rather than an empty page.
    console.error("[home] unreadable home-layout.json:", error instanceof Error ? error.message : error);
    return null;
  }
}

export function writeHomeLayout(raw: unknown): HomeLayout {
  const layout = parseHomeLayout(raw);
  writeFileSync(LAYOUT_PATH, JSON.stringify(layout, null, 2) + "\n", { mode: 0o600 });
  return layout;
}

/** Back to the default layout. */
export function resetHomeLayout(): void {
  rmSync(LAYOUT_PATH, { force: true });
}
