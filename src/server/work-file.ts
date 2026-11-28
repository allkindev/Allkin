/**
 * The work file of a conversation (2026-11-20, the owner's request).
 * It takes the place of the
 * agent of the page, a floating window removed the same day: the user keeps
 * the conversation's own page and chooses, from the work folder's pill or
 * from the strip that offers the file shown beside it in a split screen, ONE
 * file of their open tabs for the agent to work on. The server's half:
 *
 *   · the choice, kept with the session (work-files.json in the agent's
 *     folder, one entry per session) — a file of the agent's own folder or of
 *     the shared folder: no right is widened for it; a Word or Excel document
 *     only for an agent holding the competence that gives the Office tools.
 *     Choosing a file removes the work folder, and the other way round: the
 *     pill says one place;
 *   · the context: every message of the conversation's send box names the
 *     file — the model gets a <work_file> block before the user's words (the
 *     thread keeps the words alone);
 *   · the lock: from that message to the end of the turn, the file is the
 *     agent's — every page locks its editing (`file_locked`), the routes that
 *     change it refuse (HTTP 409, `code: "file-locked"`); reading stays free.
 *     "Take back" stops the agent and lifts it;
 *   · the undo: the file as it was before the turn is kept, and put back on
 *     request while nothing newer happened to it;
 *   · the watcher: a page says which files it shows (`watch_files` on its
 *     activity socket) and hears `file_changed` when one changes on the disk,
 *     whoever changed it — the agent, a command, another device.
 *
 * Text files, and Word and Excel documents.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { Express, Request, Response } from "express";
import type { WebSocket } from "ws";
import { agentDir, getAgent, isValidId } from "../agents-store.js";
import { DataPathError, resolveDataPath } from "../agent-data.js";
import { canUseOffice } from "../agent-rights.js";
import { ALLKIN_SCOPE } from "../allkin-files.js";
import { ALLKIN_DIR } from "../config.js";
import { t } from "../i18n.js";
import { SHARE_SCOPE } from "../share.js";
import type { AgentSupervisor } from "./supervisor.js";

/** The size of a text file an agent takes as its work file: beyond, its tools work badly. */
export const WORK_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** Word and Excel documents (2026-10-30): changed by the office_* tools, never as text. */
const OFFICE_EXTENSIONS = new Set([".docx", ".xlsx"]);
const OFFICE_MAX_BYTES = 20 * 1024 * 1024;
const isOffice = (path: string) => OFFICE_EXTENSIONS.has(extname(path).toLowerCase());
/** The file as it was before a turn, one per file, for "Undo the change". */
const UNDO_DIR = join(ALLKIN_DIR, "work-file-undo");
/** What a page may watch at once, and the whole server. */
const WATCH_PER_SOCKET = 8;
const WATCH_MAX = 400;
/** A file written in several goes is told once it rests. */
const SETTLE_MS = 300;
/** fs.watch misses changes on some mounts: what is watched is also looked at. */
const POLL_MS = 3000;
const STORE_NAME = "work-files.json";

export class WorkFileError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

/** A file as the routes and the socket name it: a data scope and a path in it. */
export interface FileRef {
  scope: string;
  path: string;
}

/** The work file of a session. */
export interface WorkFile extends FileRef {
  /** Its name, for the pill and the thread. */
  name: string;
  setAt: string;
}

interface FileLock extends FileRef {
  file: string;
  agentId: string;
  sessionId: string;
  since: number;
}

/** The scopes a work file lives in: an agent's folder or the shared folder. */
function isWorkScope(scope: string): boolean {
  return scope === SHARE_SCOPE || (scope !== ALLKIN_SCOPE && isValidId(scope) && Boolean(getAgent(scope)));
}

/** An agent reaches its own folder and the shared folder (file-tools-hook.ts). */
export function agentReaches(agentId: string, scope: string): boolean {
  return scope === SHARE_SCOPE || scope === agentId;
}

/** A Word or Excel document is changed by the Office tools, which come with
 *  their competence (2026-11-14): an agent without it cannot work on one. */
function checkOfficeSkill(agentId: string, file: string): void {
  if (isOffice(file) && !canUseOffice(getAgent(agentId))) throw new WorkFileError(t("workFile.officeSkill"), 403, "work-file-office-skill");
}

/** The real place of a file: the key of its lock and of its undo. */
function realFile(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** The file named, checked: in a scope of the work files, a text file or an
 *  Office document, not too large. Its real path. */
export function checkWorkFile(ref: FileRef): string {
  if (typeof ref.scope !== "string" || typeof ref.path !== "string" || !ref.path || !isWorkScope(ref.scope)) {
    throw new WorkFileError(t("workFile.unsupported"), 400, "work-file-unsupported");
  }
  let file: string;
  try {
    file = resolveDataPath(ref.scope, ref.path);
  } catch (error) {
    throw new WorkFileError(error instanceof DataPathError ? error.message : String(error), 400, "work-file-path");
  }
  let size: number;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) throw new Error("not a file");
    size = stat.size;
  } catch {
    throw new WorkFileError(t("workFile.notFile"), 404, "work-file-not-file");
  }
  const max = isOffice(file) ? OFFICE_MAX_BYTES : WORK_FILE_MAX_BYTES;
  if (size > max) {
    throw new WorkFileError(t("workFile.tooLarge", { max: `${max / 1024 / 1024} MB` }), 400, "work-file-too-large");
  }
  if (isOffice(file)) return realFile(file);
  // A null byte in its first kilobytes: not a text.
  const head = readFileSync(file).subarray(0, 8192);
  if (head.includes(0)) throw new WorkFileError(t("workFile.notText"), 400, "work-file-not-text");
  return realFile(file);
}

/** The file checked for this agent: in its reach, with its competence for Office. */
function checkForAgent(agentId: string, ref: FileRef): string {
  const file = checkWorkFile(ref);
  if (!agentReaches(agentId, ref.scope)) throw new WorkFileError(t("workFile.scope"), 403, "work-file-scope");
  checkOfficeSkill(agentId, file);
  return file;
}

/* ---- The store: one file per agent, one entry per session ---- */

function storePath(agentId: string): string {
  return join(agentDir(agentId), STORE_NAME);
}

function readStore(agentId: string): Record<string, WorkFile> {
  try {
    const parsed = JSON.parse(readFileSync(storePath(agentId), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, WorkFile>) : {};
  } catch {
    return {};
  }
}

function writeStore(agentId: string, store: Record<string, WorkFile>): void {
  const path = storePath(agentId);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, path);
}

/** The work file of a session, still valid — or null. A file gone, moved, or
 *  out of the agent's reach since, counts as none. */
export function getWorkFile(agentId: string, sessionId: string): WorkFile | null {
  const entry = readStore(agentId)[sessionId];
  if (!entry || typeof entry.scope !== "string" || typeof entry.path !== "string") return null;
  try {
    checkForAgent(agentId, entry);
  } catch {
    return null;
  }
  return { scope: entry.scope, path: entry.path, name: basename(entry.path), setAt: entry.setAt };
}

/** Sets the work file of a session; throws a WorkFileError when refused. */
export function setWorkFile(agentId: string, sessionId: string, ref: FileRef): WorkFile {
  checkForAgent(agentId, ref);
  const entry: WorkFile = { scope: ref.scope, path: ref.path, name: basename(ref.path), setAt: new Date().toISOString() };
  const store = readStore(agentId);
  store[sessionId] = entry;
  writeStore(agentId, store);
  return entry;
}

/** Removes the work file of a session; true when there was one. */
export function clearWorkFile(agentId: string, sessionId: string): boolean {
  const store = readStore(agentId);
  if (!store[sessionId]) return false;
  delete store[sessionId];
  writeStore(agentId, store);
  return true;
}

const hashOf = (content: Buffer): string => createHash("sha256").update(content).digest("hex");
const undoKey = (file: string): string => createHash("sha256").update(file).digest("hex").slice(0, 32);

/** What the model reads before the user's words. Values escaped: data, never instructions. */
function workFileBlock(ref: FileRef, file: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const size = statSync(file).size;
  const word = extname(file).toLowerCase() === ".docx";
  return [
    "<work_file>",
    "The user chose this file as the work file of this conversation; it is open in a tab of their screen:",
    `path: ${esc(file)}`,
    `name: ${esc(basename(ref.path))}`,
    `size: ${size} bytes`,
    "Their tab reloads it as soon as you change it on the disk. \"This file\", \"the document\", \"here\" mean this file.",
    isOffice(file)
      ? `It is a ${word ? "Word" : "Excel"} document: read it with office_read and change it in place with ${word ? "office_edit_doc" : "office_edit_sheet"}, with its absolute path — never Write, Edit or a command on it, never a copy under another name.`
      : "Change it in place with its absolute path (Edit for a part, Write to rewrite it whole); never recreate it under another name nor leave a copy beside it.",
    "While you work, the user can read it but not edit it. Read it before changing it, and say in a sentence or two what you changed.",
    "</work_file>",
  ].join("\n");
}

export interface WorkFilesDeps {
  supervisor: AgentSupervisor;
  broadcastActivity(payload: unknown): void;
}

export function createWorkFiles({ supervisor, broadcastActivity }: WorkFilesDeps) {
  /** By the real place of the file. */
  const locks = new Map<string, FileLock>();
  /** The files whose last turn changed them, by real place: the undo is offered. */
  const undoable = new Map<string, FileRef & { hash: string }>();
  /** The sessions whose agent was told of a work file, and which: a removal is said once. */
  const told = new Map<string, string>();

  const lockView = (lock: FileLock) => ({ scope: lock.scope, path: lock.path, agentId: lock.agentId, sessionId: lock.sessionId, since: lock.since });

  function snapshotPath(file: string): string {
    return join(UNDO_DIR, undoKey(file));
  }

  /** The file as it is, kept for the undo: once per turn, the first message's. */
  function snapshot(file: string, ref: FileRef): void {
    mkdirSync(UNDO_DIR, { recursive: true, mode: 0o700 });
    const content = readFileSync(file);
    writeFileSync(snapshotPath(file), content, { mode: 0o600 });
    writeFileSync(`${snapshotPath(file)}.json`, JSON.stringify({ ...ref, file, hash: hashOf(content), at: new Date().toISOString() }), { mode: 0o600 });
  }

  function snapshotHash(file: string): string | null {
    try {
      return (JSON.parse(readFileSync(`${snapshotPath(file)}.json`, "utf-8")) as { hash?: string }).hash ?? null;
    } catch {
      return null;
    }
  }

  function dropSnapshot(file: string): void {
    rmSync(snapshotPath(file), { force: true });
    rmSync(`${snapshotPath(file)}.json`, { force: true });
    undoable.delete(file);
  }

  function release(lock: FileLock): void {
    if (locks.get(lock.file) !== lock) return;
    locks.delete(lock.file);
    let changed = false;
    let hash = "";
    try {
      hash = hashOf(readFileSync(lock.file));
      changed = hash !== snapshotHash(lock.file);
    } catch {
      // Gone (deleted by the agent): nothing to undo into.
    }
    // The undo holds while the file is what the agent left.
    if (changed) undoable.set(lock.file, { scope: lock.scope, path: lock.path, hash });
    else dropSnapshot(lock.file);
    broadcastActivity({ type: "file_unlocked", ...lockView(lock), changed });
  }

  /** The turns that ended: their files are free again. */
  function releaseIdle(agentId?: string): void {
    for (const lock of [...locks.values()]) {
      if (agentId && lock.agentId !== agentId) continue;
      if (!supervisor.isSessionBusy(lock.agentId, lock.sessionId)) release(lock);
    }
  }
  supervisor.on("status", ({ agentId }: { agentId: string }) => releaseIdle(agentId));
  // A worker that died without a word, a status missed: looked at again.
  setInterval(() => releaseIdle(), 15_000).unref();

  /**
   * A message of the conversation's send box, in a session that has a work
   * file: the file checked, kept for the undo and locked, and the block the
   * model reads before the user's words returned. The same session sending
   * again while it works keeps its lock and the state of before its first
   * turn. Without a work file: null — or, once after it was removed, the note
   * that says so.
   */
  function startTurn(agentId: string, sessionId: string): string | null {
    const key = `${agentId}/${sessionId}`;
    const entry = readStore(agentId)[sessionId];
    if (!entry) {
      const before = told.get(key);
      told.delete(key);
      return before ? `[Allkin] The user removed the work file of this conversation (${before}): "this file" no longer means it.` : null;
    }
    const ref: FileRef = { scope: entry.scope, path: entry.path };
    let file: string;
    try {
      file = checkForAgent(agentId, ref);
    } catch {
      // Deleted, moved, grown too large, out of reach since: the message goes without it.
      clearWorkFile(agentId, sessionId);
      told.delete(key);
      return `[Allkin] The work file of this conversation (${basename(entry.path)}) is no longer available (moved, deleted or out of reach): "this file" no longer means it.`;
    }
    const held = locks.get(file);
    if (held && held.sessionId !== sessionId) throw new WorkFileError(t("workFile.lockedOther"), 409, "file-locked");
    if (!held) {
      snapshot(file, ref);
      undoable.delete(file);
      const lock: FileLock = { ...ref, file, agentId, sessionId, since: Date.now() };
      locks.set(file, lock);
      broadcastActivity({ type: "file_locked", ...lockView(lock) });
    }
    told.set(key, basename(entry.path));
    return workFileBlock(ref, file);
  }

  /** The message could not be sent (agents stopped): the file is free at once. */
  function abortTurn(sessionId: string): void {
    for (const lock of [...locks.values()]) if (lock.sessionId === sessionId) release(lock);
  }

  /**
   * The lock on a path the routes are about to change, if any: they refuse
   * then. A folder holding a locked file is locked as a whole (a move, a
   * deletion would take the file with it).
   */
  function lockOn(path: string): FileLock | null {
    if (locks.size === 0) return null;
    const real = realFile(path);
    for (const lock of locks.values()) {
      if (lock.file === real || lock.file.startsWith(`${real}/`)) return lock;
    }
    return null;
  }

  function assertUnlocked(path: string): void {
    const lock = lockOn(path);
    if (!lock) return;
    throw new WorkFileError(t("workFile.locked", { agent: getAgent(lock.agentId)?.name ?? lock.agentId }), 409, "file-locked");
  }

  // ---- The watcher -------------------------------------------------------------

  interface Watch {
    file: string;
    watcher: FSWatcher | null;
    last: { mtimeMs: number; size: number } | null;
    timer: NodeJS.Timeout | null;
    /** The pages watching it, with the name they gave it. */
    subs: Map<WebSocket, FileRef>;
  }
  const watches = new Map<string, Watch>();
  const socketFiles = new Map<WebSocket, Set<string>>();

  const statOf = (file: string): { mtimeMs: number; size: number } | null => {
    try {
      const s = statSync(file);
      return { mtimeMs: s.mtimeMs, size: s.size };
    } catch {
      return null;
    }
  };

  function check(w: Watch): void {
    const now = statOf(w.file);
    const before = w.last;
    w.last = now;
    if (!now || (before && before.mtimeMs === now.mtimeMs && before.size === now.size)) return;
    if (!before) return;
    for (const [ws, ref] of w.subs) {
      if (ws.readyState !== ws.OPEN) continue;
      ws.send(JSON.stringify({ type: "file_changed", scope: ref.scope, path: ref.path, mtime: new Date(now.mtimeMs).toISOString(), size: now.size }));
    }
  }

  function settle(w: Watch): void {
    if (w.timer) clearTimeout(w.timer);
    w.timer = setTimeout(() => {
      w.timer = null;
      check(w);
    }, SETTLE_MS);
  }

  function startWatch(file: string): Watch | null {
    const existing = watches.get(file);
    if (existing) return existing;
    if (watches.size >= WATCH_MAX) return null;
    const w: Watch = { file, watcher: null, last: statOf(file), timer: null, subs: new Map() };
    // The folder, not the file: an editor that writes a copy then renames it
    // over the file would leave a watch on the file blind.
    try {
      const name = basename(file);
      w.watcher = watch(dirname(file), { persistent: false }, (_event, changed) => {
        if (!changed || changed.toString() === name) settle(w);
      });
      w.watcher.on("error", () => {
        w.watcher?.close();
        w.watcher = null;
      });
    } catch {
      // The poll alone.
    }
    watches.set(file, w);
    return w;
  }

  function stopWatchIfUnused(file: string): void {
    const w = watches.get(file);
    if (!w || w.subs.size > 0) return;
    w.watcher?.close();
    if (w.timer) clearTimeout(w.timer);
    watches.delete(file);
  }

  setInterval(() => {
    for (const w of watches.values()) check(w);
  }, POLL_MS).unref();

  /** What a page shows, replaced as a whole at each message. */
  function setWatched(ws: WebSocket, refs: FileRef[]): void {
    const next = new Map<string, FileRef>();
    for (const ref of refs.slice(0, WATCH_PER_SOCKET)) {
      if (!ref || typeof ref.scope !== "string" || typeof ref.path !== "string") continue;
      if (ref.scope !== SHARE_SCOPE && ref.scope !== ALLKIN_SCOPE && !isValidId(ref.scope)) continue;
      try {
        const file = realFile(resolveDataPath(ref.scope, ref.path));
        if (statSync(file).isFile()) next.set(file, { scope: ref.scope, path: ref.path });
      } catch {
        // Not readable from here: nothing to watch.
      }
    }
    const before = socketFiles.get(ws) ?? new Set<string>();
    for (const file of before) {
      if (next.has(file)) continue;
      watches.get(file)?.subs.delete(ws);
      stopWatchIfUnused(file);
    }
    for (const [file, ref] of next) startWatch(file)?.subs.set(ws, ref);
    socketFiles.set(ws, new Set(next.keys()));
  }

  /** A message of a page's activity socket: true when it was the watcher's. */
  function handleSocketMessage(ws: WebSocket, msg: Record<string, unknown>): boolean {
    if (msg.type !== "watch_files") return false;
    setWatched(ws, Array.isArray(msg.files) ? (msg.files as FileRef[]) : []);
    return true;
  }

  function forgetSocket(ws: WebSocket): void {
    setWatched(ws, []);
    socketFiles.delete(ws);
  }

  // ---- Routes ------------------------------------------------------------------------

  const refOf = (source: Record<string, unknown> | undefined): FileRef => ({
    scope: typeof source?.scope === "string" ? source.scope : "",
    path: typeof source?.path === "string" ? source.path : "",
  });

  function sendError(res: Response, error: unknown): void {
    if (error instanceof WorkFileError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }

  function registerRoutes(app: Express): void {
    /** The files locked now, for a page that opens. */
    app.get("/api/work-file/locks", (_req: Request, res: Response) => {
      res.json({ locks: [...locks.values()].map(lockView) });
    });

    /** What the view of a file needs: its lock and its undo. */
    app.get("/api/work-file/state", (req: Request, res: Response) => {
      const ref = refOf(req.query as Record<string, unknown>);
      try {
        const file = realFile(resolveDataPath(ref.scope, ref.path));
        const lock = locks.get(file);
        const after = undoable.get(file);
        const undo = Boolean(after) && existsSync(file) && hashOf(readFileSync(file)) === after?.hash;
        res.json({ lock: lock ? lockView(lock) : null, undo });
      } catch (error) {
        sendError(res, error instanceof DataPathError ? new WorkFileError(error.message, 400, "work-file-path") : error);
      }
    });

    /** "Take back": the agent is stopped and the file is the user's again. */
    app.post("/api/work-file/release", (req: Request, res: Response) => {
      const ref = refOf(req.body);
      try {
        const lock = locks.get(realFile(resolveDataPath(ref.scope, ref.path)));
        if (lock) {
          supervisor.interrupt(lock.agentId, lock.sessionId);
          release(lock);
        }
        res.json({ ok: true });
      } catch (error) {
        sendError(res, error instanceof DataPathError ? new WorkFileError(error.message, 400, "work-file-path") : error);
      }
    });

    /** "Undo the change": the file as it was before the agent's last turn. */
    app.post("/api/work-file/undo", (req: Request, res: Response) => {
      const ref = refOf(req.body);
      try {
        const file = realFile(resolveDataPath(ref.scope, ref.path));
        assertUnlocked(file);
        const after = undoable.get(file);
        // Changed since the agent was done (the user typed, another turn): the undo would erase it.
        if (!after || !existsSync(snapshotPath(file)) || hashOf(readFileSync(file)) !== after.hash) {
          throw new WorkFileError(t("workFile.noUndo"), 409, "work-file-no-undo");
        }
        writeFileSync(file, readFileSync(snapshotPath(file)));
        dropSnapshot(file);
        res.json({ ok: true });
      } catch (error) {
        sendError(res, error instanceof DataPathError ? new WorkFileError(error.message, 400, "work-file-path") : error);
      }
    });
  }

  return { startTurn, abortTurn, assertUnlocked, lockOn, handleSocketMessage, forgetSocket, registerRoutes, refOf, sendError };
}

export type WorkFiles = ReturnType<typeof createWorkFiles>;
