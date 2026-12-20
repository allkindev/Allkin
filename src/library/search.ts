/**
 * The search of a library (2026-12-20): by the words, accents ignored,
 * ranked by BM25 — SQLite's FTS5, in Node since version 22. The index is a
 * table built from the files, nothing more: `agents/<id>/library-index.sqlite`,
 * out of the agent's data folder (the agent cannot touch it), out of the
 * backups (built again), brought up to date before each search from the files'
 * dates and sizes — so a card or a page of the map the agent has just written
 * is found at once.
 *
 * A Node without its SQLite (before 22.13 without the flag) searches by
 * reading the files: slower on a large library, the same answers in kind.
 */
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "../agents-store.js";
import { ensureAgentDataDir } from "../agent-data.js";
import { cardPath, LIBRARY_DIR, mapFiles, passages, readCatalog } from "./store.js";

export interface SearchHit {
  kind: "source" | "card" | "map";
  /** The source a hit belongs to (a source or its card). */
  id?: string;
  path: string;
  part: number;
  snippet: string;
}

export type SearchScope = "all" | "sources" | "cards" | "map";

interface Indexed {
  path: string;
  kind: SearchHit["kind"];
  id?: string;
  title: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Database = any;

const INDEX_VERSION = "1";
const indexPath = (agentId: string) => join(agentDir(agentId), "library-index.sqlite");
const opened = new Map<string, Database>();
let sqlite: { DatabaseSync: new (path: string) => Database } | null | undefined;

async function loadSqlite(): Promise<typeof sqlite> {
  if (sqlite !== undefined) return sqlite;
  try {
    sqlite = (await import("node:sqlite")) as unknown as typeof sqlite;
  } catch {
    sqlite = null;
  }
  return sqlite;
}

/** Lower case, accents off: how the fallback and the query compare words. */
export const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function wordsOf(query: string): string[] {
  const words = fold(query).match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length >= 2))].slice(0, 16);
}

/** What the index holds: the texts of the sources, the cards, the map and its summary. */
function currentFiles(agentId: string): Indexed[] {
  const files: Indexed[] = [];
  for (const source of readCatalog(agentId)) {
    if (source.text) files.push({ path: source.text, kind: "source", id: source.id, title: `${source.title ?? ""} ${source.name}`.trim() });
    files.push({ path: cardPath(source.id), kind: "card", id: source.id, title: `${source.title ?? ""} ${source.name}`.trim() });
  }
  for (const page of mapFiles(agentId)) files.push({ path: page, kind: "map", title: page.replace(`${LIBRARY_DIR}/map/`, "").replace(/\.md$/, "").replace(/[-_]/g, " ") });
  return files;
}

function stamp(agentId: string, rel: string): { mtime: number; size: number } | null {
  try {
    const st = statSync(join(ensureAgentDataDir(agentId), rel));
    return st.isFile() ? { mtime: Math.floor(st.mtimeMs), size: st.size } : null;
  } catch {
    return null;
  }
}

function readText(agentId: string, rel: string): string {
  try {
    return readFileSync(join(ensureAgentDataDir(agentId), rel), "utf-8");
  } catch {
    return "";
  }
}

function openIndex(agentId: string, lib: NonNullable<typeof sqlite>): Database {
  const known = opened.get(agentId);
  if (known) return known;
  const path = indexPath(agentId);
  const create = (): Database => {
    const db = new lib.DatabaseSync(path);
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
    db.exec(`CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, mtime INTEGER, size INTEGER);
      CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(body, title, path UNINDEXED, kind UNINDEXED, ref UNINDEXED, part UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');`);
    const version = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: string } | undefined;
    if (version?.value !== INDEX_VERSION) {
      db.exec("DELETE FROM files; DELETE FROM passages;");
      db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('version', ?)").run(INDEX_VERSION);
    }
    return db;
  };
  let db: Database;
  try {
    db = create();
  } catch {
    // A damaged index is only a table built from the files: built again.
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    db = create();
  }
  opened.set(agentId, db);
  return db;
}

function refresh(agentId: string, db: Database): void {
  const files = currentFiles(agentId);
  const known = new Map<string, { mtime: number; size: number }>();
  for (const row of db.prepare("SELECT path, mtime, size FROM files").all() as { path: string; mtime: number; size: number }[]) known.set(row.path, row);
  const wanted = new Set<string>();
  const removeRows = db.prepare("DELETE FROM passages WHERE path = ?");
  const removeFile = db.prepare("DELETE FROM files WHERE path = ?");
  const insert = db.prepare("INSERT INTO passages(body, title, path, kind, ref, part) VALUES (?, ?, ?, ?, ?, ?)");
  const keep = db.prepare("INSERT OR REPLACE INTO files(path, mtime, size) VALUES (?, ?, ?)");
  db.exec("BEGIN");
  try {
    for (const file of files) {
      const now = stamp(agentId, file.path);
      if (!now) continue;
      wanted.add(file.path);
      const before = known.get(file.path);
      if (before && before.mtime === now.mtime && before.size === now.size) continue;
      removeRows.run(file.path);
      passages(readText(agentId, file.path)).forEach((body, i) => insert.run(body, file.title, file.path, file.kind, file.id ?? "", i + 1));
      keep.run(file.path, now.mtime, now.size);
    }
    for (const path of known.keys()) {
      if (wanted.has(path)) continue;
      removeRows.run(path);
      removeFile.run(path);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const scopeKind: Record<SearchScope, SearchHit["kind"] | null> = { all: null, sources: "source", cards: "card", map: "map" };

export async function searchLibrary(agentId: string, query: string, options: { limit?: number; scope?: SearchScope } = {}): Promise<SearchHit[]> {
  const words = wordsOf(query);
  if (!words.length) return [];
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 40);
  const kind = scopeKind[options.scope ?? "all"];
  const lib = await loadSqlite();
  if (lib) {
    try {
      const db = openIndex(agentId, lib);
      refresh(agentId, db);
      const term = (w: string) => `"${w.replace(/"/g, '""')}"${w.length >= 4 ? "*" : ""}`;
      const run = (match: string, max: number) =>
        db
          .prepare(
            `SELECT path, kind, ref, part, snippet(passages, 0, '«', '»', '…', 28) AS snip FROM passages WHERE passages MATCH ? ${kind ? "AND kind = ?" : ""} ORDER BY bm25(passages, 1.0, 4.0) LIMIT ?`,
          )
          .all(...(kind ? [match, kind, max] : [match, max])) as { path: string; kind: SearchHit["kind"]; ref: string; part: number; snip: string }[];
      // Every word first; then any of them, for what the first pass did not fill.
      const rows = run(words.map(term).join(" "), limit);
      if (rows.length < limit && words.length > 1) {
        const seen = new Set(rows.map((r) => `${r.path}#${r.part}`));
        for (const r of run(words.map(term).join(" OR "), limit * 2)) {
          if (rows.length >= limit) break;
          if (!seen.has(`${r.path}#${r.part}`)) rows.push(r);
        }
      }
      return rows.map((r) => ({ kind: r.kind, ...(r.ref ? { id: r.ref } : {}), path: r.path, part: Number(r.part), snippet: r.snip.replace(/\s+/g, " ").trim() }));
    } catch (error) {
      console.error(`[library] the index failed, the files are read instead: ${error instanceof Error ? error.message : error}`);
    }
  }
  return scan(agentId, words, limit, kind);
}

/** The search without an index: every passage read, scored by the words it holds. */
function scan(agentId: string, words: string[], limit: number, kind: SearchHit["kind"] | null): SearchHit[] {
  const scored: (SearchHit & { score: number })[] = [];
  for (const file of currentFiles(agentId)) {
    if (kind && file.kind !== kind) continue;
    if (!existsSync(join(ensureAgentDataDir(agentId), file.path))) continue;
    const title = fold(file.title);
    passages(readText(agentId, file.path)).forEach((body, i) => {
      const folded = fold(body);
      let score = 0;
      let first = -1;
      for (const w of words) {
        const at = folded.indexOf(w);
        if (at >= 0) {
          score += 1 + Math.min(4, folded.split(w).length - 2) * 0.2;
          if (first < 0 || at < first) first = at;
        }
        if (title.includes(w)) score += 2;
      }
      if (score <= 0) return;
      const start = Math.max(0, first - 120);
      scored.push({ kind: file.kind, ...(file.id ? { id: file.id } : {}), path: file.path, part: i + 1, snippet: `${start ? "…" : ""}${body.slice(start, start + 300).replace(/\s+/g, " ").trim()}…`, score });
    });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score: _score, ...hit }) => hit);
}

/** The index of an agent, closed and removed: when the agent goes, or to build it again. */
export function dropLibraryIndex(agentId: string): void {
  opened.get(agentId)?.close();
  opened.delete(agentId);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${indexPath(agentId)}${suffix}`, { force: true });
}
