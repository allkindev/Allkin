/**
 * The avatars the repositories offer (2026-12-22): the list for the gallery,
 * and one picture at a time, fetched when it is shown, its size and digest
 * checked, then kept in the cache under its digest.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { MAX_AVATAR_BYTES, scanLocalAvatars, type AvatarLibraryEntry } from "./avatars-store.js";
import { CACHE_DIR } from "./config.js";
import { fetchBytes, fetchPluginCatalogue } from "./plugins-repo.js";
import { listExtraRepos } from "./repos.js";

const PICTURES_DIR = join(CACHE_DIR, "avatars");
const TYPES: Record<string, string> = { ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg" };

/** Every library of every source; the first source to name an id keeps it. */
export async function listAvatarLibraries(): Promise<AvatarLibraryEntry[]> {
  let { avatars } = await fetchPluginCatalogue();
  // A catalogue kept from before the libraries existed names none: read again.
  if (!avatars.length) avatars = (await fetchPluginCatalogue({ refresh: true })).avatars;
  const all = [...avatars];
  for (const repo of listExtraRepos()) {
    if (!repo.path) continue;
    for (const entry of scanLocalAvatars(repo)) if (!all.some((l) => l.id === entry.id)) all.push(entry);
  }
  return all.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

/** One picture of a library, or undefined when it is not one or is not what the catalogue says. */
export async function fetchAvatarPicture(libraryId: string, itemId: string): Promise<{ type: string; data: Buffer } | undefined> {
  const library = (await listAvatarLibraries()).find((l) => l.id === libraryId);
  const item = library?.items.find((i) => i.id === itemId);
  const file = library?.files.find((f) => f.path === item?.file);
  if (!library || !file) return undefined;
  const type = TYPES[extname(file.path)]!;
  if (library.dir) {
    const path = join(library.dir, file.path);
    const st = lstatSync(path);
    return st.isFile() && st.size <= MAX_AVATAR_BYTES ? { type, data: readFileSync(path) } : undefined;
  }
  const kept = join(PICTURES_DIR, `${file.sha256}${extname(file.path)}`);
  if (existsSync(kept)) return { type, data: readFileSync(kept) };
  const data = await fetchBytes(`${library.filesUrl ?? library.repoUrl}/avatars/${library.id}/${file.path}`, MAX_AVATAR_BYTES);
  if (data.length !== file.size || createHash("sha256").update(data).digest("hex") !== file.sha256) return undefined;
  try {
    mkdirSync(PICTURES_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(kept, data, { mode: 0o600 });
  } catch {
    // Without the cache the picture is fetched again: harmless.
  }
  return { type, data };
}
