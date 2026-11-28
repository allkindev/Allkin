/**
 * The file list of a catalogue entry — a plugin or a skill — and its bounds.
 *
 * A repository is served as raw files, which cannot list a folder: the
 * catalogue enumerates the files of each entry with their size and SHA-256
 * digest, and Allkin downloads them one by one, checking both. The rules on
 * names and sizes are the same for every kind of entry; they live here so that
 * the two parsers (plugins-repo.ts, skills-store.ts) cannot drift apart.
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const MAX_FILES = 500;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_BUNDLE_BYTES = 100 * 1024 * 1024;

export interface CatalogueFile {
  path: string;
  size: number;
  sha256: string;
  executable: boolean;
}

/**
 * A file path read from a catalogue. Relative, in plain segments: neither
 * `..`, nor an absolute path, nor an exotic character — otherwise a catalogue
 * could write outside the folder of its entry.
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length > 300) return false;
  const segments = path.split("/");
  return segments.length <= 12 && segments.every((s) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(s) && s !== "." && s !== "..");
}

/** The `files` array of an entry, checked file by file. Throws on anything odd. */
export function parseCatalogueFiles(raw: unknown): CatalogueFile[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FILES) throw new Error("invalid files");
  const files: CatalogueFile[] = [];
  let total = 0;
  const seen = new Set<string>();
  for (const f of raw as Record<string, unknown>[]) {
    if (
      !f ||
      typeof f.path !== "string" ||
      !isSafeRelativePath(f.path) ||
      seen.has(f.path) ||
      typeof f.size !== "number" ||
      !Number.isInteger(f.size) ||
      f.size < 0 ||
      f.size > MAX_FILE_BYTES ||
      typeof f.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(f.sha256)
    ) {
      throw new Error("invalid file");
    }
    seen.add(f.path);
    total += f.size;
    files.push({ path: f.path, size: f.size, sha256: f.sha256, executable: f.executable === true });
  }
  if (total > MAX_BUNDLE_BYTES) throw new Error("entry too large");
  return files;
}

const IGNORED_NAMES = new Set(["node_modules", ".git", ".DS_Store"]);

/** The files of a local folder, as a catalogue would list them (digest left
 *  empty: nothing to check, the folder is the source). Throws past the bounds
 *  of an entry, or on a name Allkin would refuse. */
export function listFolderFiles(dir: string): CatalogueFile[] {
  const files: CatalogueFile[] = [];
  let total = 0;
  const walk = (current: string): void => {
    for (const name of readdirSync(current).sort()) {
      if (IGNORED_NAMES.has(name)) continue;
      const path = join(current, name);
      const st = statSync(path);
      if (st.isDirectory()) walk(path);
      else if (st.isFile()) {
        const rel = relative(dir, path).split(sep).join("/");
        if (!isSafeRelativePath(rel)) throw new Error(`unsafe file name: ${rel}`);
        if (st.size > MAX_FILE_BYTES) throw new Error(`file too large: ${rel}`);
        total += st.size;
        files.push({ path: rel, size: st.size, sha256: "", executable: Boolean(st.mode & 0o100) });
        if (files.length > MAX_FILES || total > MAX_BUNDLE_BYTES) throw new Error("entry too large");
      }
    }
  };
  walk(dir);
  return files;
}
