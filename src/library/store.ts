/**
 * The library of an agent (2026-12-20): what the user sends it to remember,
 * kept in its own folder, `data/Library/`, where the user sees it in the
 * explorer and where the agent writes with its ordinary file tools.
 *
 *   sources/<YYYY-MM>/<file>   the files as they came, never changed
 *   texts/<id>.txt             their text, read once by Allkin (extract.ts)
 *   cards/<id>.md              one card per file, written by the agent
 *   map/<page>.md              the map: a page per person, project, place, subject…
 *   index.md                   the map's summary, written by the agent
 *   log.md                     what was added, corrected, forgotten
 *   catalog.json               the list of the sources, written by Allkin alone
 *
 * Everything here is in the agent's folder, saved by the backups, carried by
 * an export with the rest of its files; the search index alone lives beside
 * it (search.ts), built again from these files.
 */
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { deleteDataEntry, ensureAgentDataDir, safeUploadName } from "../agent-data.js";
import type { SourceKind } from "./extract.js";

export const LIBRARY_DIR = "Library";

export interface SourceRecord {
  id: string;
  /** The file's name as it came. */
  name: string;
  title?: string;
  kind: SourceKind;
  format: string;
  /** Relative to the agent's data folder: Library/sources/2026-12/report.pdf */
  file: string;
  /** Relative to the agent's data folder: Library/texts/<id>.txt, when there is a text. */
  text?: string;
  chars: number;
  bytes: number;
  sha256: string;
  added: string;
  read: "full" | "partial" | "none";
  note?: string;
  pages?: number;
  /** Where the agent found it: Upload/report.pdf, a path of the shared folder… */
  from?: string;
  /** The mail or the archive it came out of. */
  parent?: string;
}

interface Catalog {
  version: 1;
  sources: SourceRecord[];
}

export function libraryDir(agentId: string): string {
  return join(ensureAgentDataDir(agentId), LIBRARY_DIR);
}

const catalogPath = (agentId: string) => join(libraryDir(agentId), "catalog.json");
export const cardPath = (id: string) => `${LIBRARY_DIR}/cards/${id}.md`;

export function readCatalog(agentId: string): SourceRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(catalogPath(agentId), "utf-8")) as Catalog;
    return Array.isArray(parsed.sources) ? parsed.sources.filter((s) => s && typeof s.id === "string" && typeof s.file === "string") : [];
  } catch {
    return [];
  }
}

/** Changes the catalog as it is on the disk now: another session of the agent may have written it meanwhile. */
function updateCatalog(agentId: string, change: (sources: SourceRecord[]) => SourceRecord[]): void {
  const dir = libraryDir(agentId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const next: Catalog = { version: 1, sources: change(readCatalog(agentId)) };
  const tmp = `${catalogPath(agentId)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, catalogPath(agentId));
}

export function findSource(agentId: string, id: string): SourceRecord | undefined {
  const wanted = id.trim().replace(/^cards\//, "").replace(/\.md$/, "");
  return readCatalog(agentId).find((s) => s.id === wanted);
}

/** « Compte rendu – réunion.docx » → « compte-rendu-reunion », at most 40. */
function slug(text: string): string {
  const whole = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (whole.length <= 40) return whole || "file";
  const cut = whole.slice(0, 41);
  const dash = cut.lastIndexOf("-");
  return cut.slice(0, dash > 10 ? dash : 40);
}

export function fileSha256(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    for (let n = readSync(fd, chunk, 0, chunk.length, null); n > 0; n = readSync(fd, chunk, 0, chunk.length, null)) hash.update(chunk.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function freePath(dir: string, name: string): string {
  const ext = extname(name);
  const base = basename(name, ext);
  let candidate = join(dir, name);
  for (let n = 2; existsSync(candidate); n++) candidate = join(dir, `${base} (${n})${ext}`);
  return candidate;
}

const toData = (agentId: string, absolute: string) => relative(ensureAgentDataDir(agentId), absolute).split(sep).join("/");

export interface Placed {
  record: SourceRecord;
  /** Already in the library, the same bytes: nothing was copied. */
  duplicate: boolean;
  absolute: string;
}

/**
 * Puts a file in the library: a copy under `sources/<month>/` (a file already
 * there stays where it is), a record with a new id. The same bytes twice are
 * one source: the record already there comes back.
 */
export function placeSource(agentId: string, absolute: string, options: { name?: string; from?: string; parent?: string } = {}): Placed {
  const sha256 = fileSha256(absolute);
  const known = readCatalog(agentId).find((s) => s.sha256 === sha256 && existsSync(join(ensureAgentDataDir(agentId), s.file)));
  if (known) return { record: known, duplicate: true, absolute: join(ensureAgentDataDir(agentId), known.file) };

  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const name = safeUploadName(options.name ?? basename(absolute));
  const sourcesRoot = join(libraryDir(agentId), "sources");
  let stored = absolute;
  if (!toData(agentId, absolute).startsWith(`${LIBRARY_DIR}/sources/`)) {
    const dir = join(sourcesRoot, month);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    stored = freePath(dir, name);
    copyFileSync(absolute, stored);
  }
  const ids = new Set(readCatalog(agentId).map((s) => s.id));
  const day = now.toISOString().slice(0, 10).replace(/-/g, "");
  let id = `${day}-${slug(basename(name, extname(name)))}`;
  for (let n = 2; ids.has(id); n++) id = `${day}-${slug(basename(name, extname(name)))}-${n}`;
  const record: SourceRecord = {
    id,
    name,
    kind: "other",
    format: extname(name).slice(1).toLowerCase() || "file",
    file: toData(agentId, stored),
    chars: 0,
    bytes: statSync(stored).size,
    sha256,
    added: now.toISOString(),
    read: "none",
    ...(options.from ? { from: options.from } : {}),
    ...(options.parent ? { parent: options.parent } : {}),
  };
  updateCatalog(agentId, (sources) => [...sources, record]);
  return { record, duplicate: false, absolute: stored };
}

/** A file that came out of another (a mail's attachment, an archive's entry): written into the library, then placed. */
export function placeChild(agentId: string, parent: SourceRecord, name: string, bytes: Buffer): Placed {
  const dir = join(libraryDir(agentId), "sources", parent.added.slice(0, 7), `${parent.id} files`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = freePath(dir, safeUploadName(name));
  writeFileSync(target, bytes, { mode: 0o600 });
  const placed = placeSource(agentId, target, { name: basename(target), parent: parent.id, from: parent.file });
  // The same bytes were in the library already: the copy just made goes, nothing of the user's.
  if (placed.duplicate) rmSync(target, { force: true });
  return placed;
}

/** Records what was read of a source: its text in texts/, its kind and how far it was read. */
export function recordReading(agentId: string, id: string, reading: Pick<SourceRecord, "kind" | "format" | "read"> & { text: string; title?: string; note?: string; pages?: number }): SourceRecord {
  let text: string | undefined;
  if (reading.text) {
    const dir = join(libraryDir(agentId), "texts");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${id}.txt`), reading.text, { mode: 0o600 });
    text = `${LIBRARY_DIR}/texts/${id}.txt`;
  }
  let updated: SourceRecord | undefined;
  updateCatalog(agentId, (sources) =>
    sources.map((s) => {
      if (s.id !== id) return s;
      const { note: _note, title: _title, text: _text, pages: _pages, ...rest } = s;
      updated = {
        ...rest,
        kind: reading.kind,
        format: reading.format,
        read: reading.read,
        chars: reading.text.length,
        ...(text ? { text } : {}),
        ...(reading.title ? { title: reading.title.slice(0, 200) } : {}),
        ...(reading.note ? { note: reading.note } : {}),
        ...(reading.pages ? { pages: reading.pages } : {}),
      };
      return updated;
    }),
  );
  if (!updated) throw new Error(`The source ${id} is not in the library any more.`);
  return updated;
}

export function readSourceText(agentId: string, record: SourceRecord): string {
  if (!record.text) return "";
  try {
    return readFileSync(join(ensureAgentDataDir(agentId), record.text), "utf-8");
  } catch {
    return "";
  }
}

export function cardExists(agentId: string, id: string): boolean {
  return existsSync(join(ensureAgentDataDir(agentId), cardPath(id)));
}

/** Into the agent's bin, where the user may take it back. */
function deleteQuietly(agentId: string, rel: string): boolean {
  if (!existsSync(join(ensureAgentDataDir(agentId), rel))) return false;
  try {
    deleteDataEntry(agentId, rel);
    return true;
  } catch {
    return false;
  }
}

/**
 * Forgets a source: its file, its text and its card go to the agent's bin —
 * where the user may take them back —, the files that came out of it too,
 * and the catalog forgets them. The map is the agent's to correct: the pages
 * that name the card come back.
 */
export function forgetSource(agentId: string, id: string): { forgotten: SourceRecord[]; mapPages: string[] } {
  const all = readCatalog(agentId);
  const root = all.find((s) => s.id === id);
  if (!root) return { forgotten: [], mapPages: [] };
  const forgotten = [root];
  for (let i = 0; i < forgotten.length; i++) for (const child of all.filter((s) => s.parent === forgotten[i]!.id)) forgotten.push(child);
  for (const source of forgotten) {
    deleteQuietly(agentId, source.file);
    if (source.text) deleteQuietly(agentId, source.text);
    deleteQuietly(agentId, cardPath(source.id));
  }
  const gone = new Set(forgotten.map((s) => s.id));
  updateCatalog(agentId, (sources) => sources.filter((s) => !gone.has(s.id)));
  return { forgotten, mapPages: mapPagesNaming(agentId, [...gone]) };
}

/** Every Markdown file of the map, relative to the agent's data folder. */
export function mapFiles(agentId: string): string[] {
  const out: string[] = [];
  const root = libraryDir(agentId);
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(dir, name);
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory() && depth < 6) walk(full, depth + 1);
      else if (stat.isFile() && name.toLowerCase().endsWith(".md")) out.push(toData(agentId, full));
    }
  };
  walk(join(root, "map"), 0);
  if (existsSync(join(root, "index.md"))) out.push(`${LIBRARY_DIR}/index.md`);
  return out;
}

function mapPagesNaming(agentId: string, ids: string[]): string[] {
  const pages: string[] = [];
  for (const rel of mapFiles(agentId)) {
    try {
      const text = readFileSync(join(ensureAgentDataDir(agentId), rel), "utf-8");
      if (ids.some((id) => text.includes(id))) pages.push(rel);
    } catch {
      // A page that cannot be read names nothing.
    }
  }
  return pages;
}

/**
 * The text cut into passages of about two thousand characters, at the ends of
 * paragraphs when it can: what the search finds and what library_read gives,
 * the same cut on both sides.
 */
export function passages(text: string, size = 2000): string[] {
  const out: string[] = [];
  let current = "";
  const push = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  for (const paragraph of text.split(/\n(?=\s*\n)|\n(?=--- Page \d+ ---)|\n(?=## )/)) {
    if (current.length + paragraph.length > size && current) push();
    if (paragraph.length > size * 1.5) {
      // A paragraph without end: cut at the last sentence or space before the size.
      let rest = paragraph;
      while (rest.length > size * 1.5) {
        let at = Math.max(rest.lastIndexOf(". ", size), rest.lastIndexOf("\n", size));
        if (at < size / 2) at = rest.lastIndexOf(" ", size);
        if (at < size / 2) at = size;
        current += rest.slice(0, at + 1);
        push();
        rest = rest.slice(at + 1);
      }
      current += rest;
    } else {
      current += (current ? "\n" : "") + paragraph;
    }
  }
  push();
  return out;
}
