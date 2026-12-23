/**
 * Libraries of avatars (2026-12-22): what a repository holds in
 * `avatars/<id>/` — pictures, and `avatars.json` that names them. A library is
 * of one kind: `characters`, pictures on a transparent ground, or `grounds`,
 * what goes behind them. Read from the catalogue of a repository, or from the
 * folder of a local one; the pictures are fetched when the gallery shows them
 * (avatars-repo.ts). Raster pictures only: never an SVG, which can run.
 */
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listFolderFiles, parseCatalogueFiles, type CatalogueFile } from "./catalogue-files.js";
import type { RepoSource } from "./repos.js";

export const MAX_AVATAR_BYTES = 1024 * 1024;
const MAX_ITEMS = 200;
const ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const FILE = /^[a-z0-9][a-z0-9-]*\.(webp|png|jpg)$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const NAME_MAX = 60;

export interface AvatarItem {
  id: string;
  file: string;
  name: string;
  locales: Record<string, string>;
  /** What a character wears until another ground is chosen: a colour, or an item of a library of grounds. */
  ground?: string;
}

export interface AvatarLibrary {
  id: string;
  name: string;
  version: string;
  kind: "characters" | "grounds";
  order: number;
  locales: Record<string, string>;
  items: AvatarItem[];
  files: CatalogueFile[];
}

export interface AvatarLibraryEntry extends AvatarLibrary {
  repo: string;
  repoUrl?: string;
  filesUrl?: string;
  /** The folder of a local source. */
  dir?: string;
}

function readName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("missing name");
  return value.trim().slice(0, NAME_MAX);
}

function readLocales(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [language, name] of Object.entries(value && typeof value === "object" ? value : {})) {
    if (/^[a-z]{2}$/.test(language) && typeof name === "string" && name.trim()) out[language] = name.trim().slice(0, NAME_MAX);
  }
  return out;
}

/** A library as a catalogue lists it. Throws on what is not one; an item that does not read is left out. */
export function parseAvatarLibrary(raw: unknown, files?: CatalogueFile[]): AvatarLibrary {
  const e = raw as Record<string, unknown>;
  if (!e || typeof e !== "object" || typeof e.id !== "string" || !ID.test(e.id)) throw new Error("invalid id");
  if (e.kind !== "characters" && e.kind !== "grounds") throw new Error("invalid kind");
  if (!Array.isArray(e.items)) throw new Error("missing items");
  const kept = (files ?? parseCatalogueFiles(e.files)).filter((f) => FILE.test(f.path) && f.size <= MAX_AVATAR_BYTES);
  const items: AvatarItem[] = [];
  for (const i of e.items.slice(0, MAX_ITEMS) as Record<string, unknown>[]) {
    if (!i || typeof i.id !== "string" || !ID.test(i.id) || items.some((k) => k.id === i.id)) continue;
    if (typeof i.name !== "string" || !i.name.trim() || !kept.some((f) => f.path === i.file)) continue;
    const ground = typeof i.ground === "string" && (COLOR.test(i.ground) || ID.test(i.ground)) ? i.ground : undefined;
    items.push({ id: i.id, file: i.file as string, name: readName(i.name), locales: readLocales(i.locales), ...(ground ? { ground } : {}) });
  }
  if (!items.length) throw new Error("no item");
  return {
    id: e.id,
    name: readName(e.name),
    version: typeof e.version === "string" ? e.version : "",
    kind: e.kind,
    order: typeof e.order === "number" && Number.isFinite(e.order) ? e.order : 1000,
    locales: readLocales(e.locales),
    items,
    files: kept,
  };
}

/** The libraries of a local source, read from the disk on every call; one that does not read is left out. */
export function scanLocalAvatars(repo: RepoSource): AvatarLibraryEntry[] {
  const root = join(repo.path!, "avatars");
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return [];
  }
  const out: AvatarLibraryEntry[] = [];
  for (const id of names) {
    const dir = join(root, id);
    try {
      if (!lstatSync(dir).isDirectory() || statSync(join(dir, "avatars.json")).size > MAX_AVATAR_BYTES) continue;
      const manifest = JSON.parse(readFileSync(join(dir, "avatars.json"), "utf-8")) as Record<string, unknown>;
      // A link is never followed: it would show a file from anywhere.
      const files = listFolderFiles(dir).filter((f) => lstatSync(join(dir, f.path)).isFile());
      out.push({ ...parseAvatarLibrary({ ...manifest, id }, files), repo: repo.id, dir });
    } catch {
      // Left out: see above.
    }
  }
  return out;
}
