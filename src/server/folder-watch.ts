/**
 * The folder a page shows, followed on the disk (2026-12-17).
 *
 * The explorer says which folder it shows (`watch_folder` on the page's
 * activity socket, one at a time) and is sent the folder's new listing
 * (`folder_changed`) whenever something in it is added, removed or changed,
 * whoever did it: an agent, a command, another device. The listing travels
 * with the message: a page that asked for it again would count as a person's
 * activity, and one left open on a busy folder would never lock itself.
 *
 * Two ways of knowing, for one folder however many pages show it: the
 * system's own signal (fs.watch), and a look every few seconds, for what it
 * does not tell — a mount of another machine, what changes inside a subfolder
 * shown with its date.
 *
 * A page is only told of a folder it may list: the listing is the one of the
 * route, with its refusals.
 */
import { realpathSync, watch, type FSWatcher } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { resolveDataPath } from "../agent-data.js";
import { isValidId } from "../agents-store.js";
import { ALLKIN_SCOPE } from "../allkin-files.js";
import { SHARE_SCOPE } from "../share.js";

/** A change in several goes (a copy, an archive) is told once it rests. */
const SETTLE_MS = 250;
/** Between two listings sent for one folder, a file written without end included. */
const GAP_MS = 1000;
const GAP_LARGE_MS = 4000;
const POLL_MS = 3000;
/** Past this, only the folder itself is looked at, its items left to the system's signal. */
const LARGE = 500;
const WATCH_MAX = 200;
/** Made up by the system at each reading: never the same twice, nothing to follow. */
const VIRTUAL = /^\/(proc|sys)(\/|$)/;

interface FolderRef {
  scope: string;
  path: string;
}

interface FolderWatch {
  dir: string;
  watcher: FSWatcher | null;
  /** The folder itself: another one may take its name. */
  inode: number | null;
  /** What the folder looked like, null until the first look. */
  print: string | null;
  large: boolean;
  timer: NodeJS.Timeout | null;
  sentAt: number;
  looking: boolean;
  /** Something happened during the look. */
  again: boolean;
  missing: boolean;
  subs: Map<WebSocket, FolderRef>;
}

export interface FolderWatches {
  handleSocketMessage(ws: WebSocket, msg: Record<string, unknown>): boolean;
  forgetSocket(ws: WebSocket): void;
}

/** `listing`: what the route of a folder answers; throws when it refuses. */
export function createFolderWatches(listing: (scope: string, path: string) => object): FolderWatches {
  const watches = new Map<string, FolderWatch>();
  const shown = new Map<WebSocket, FolderWatch>();

  function send(ws: WebSocket, ref: FolderRef): void {
    if (ws.readyState !== ws.OPEN) return;
    try {
      ws.send(JSON.stringify({ type: "folder_changed", scope: ref.scope, path: ref.path, listing: listing(ref.scope, ref.path) }));
    } catch {
      // Refused or gone meanwhile: the next look says which.
    }
  }

  /** The folder's look: its own date and, when it is not large, its items'. */
  async function look(w: FolderWatch): Promise<{ inode: number; print: string } | null> {
    try {
      const own = await stat(w.dir);
      if (!own.isDirectory()) return null;
      let print = `${own.ino}:${own.ctimeMs}`;
      const names = await readdir(w.dir).catch(() => [] as string[]);
      w.large = names.length > LARGE;
      if (!w.large) {
        const items = await Promise.all(
          names.map((name) =>
            stat(join(w.dir, name)).then(
              (s) => `${name}:${s.ino}:${s.size}:${s.ctimeMs}`,
              () => name,
            ),
          ),
        );
        print += `\n${items.sort().join("\n")}`;
      }
      return { inode: own.ino, print };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      // Not readable for now: nothing new to say.
      return { inode: w.inode ?? 0, print: w.print ?? "" };
    }
  }

  function follow(w: FolderWatch): void {
    w.watcher?.close();
    w.watcher = null;
    try {
      const watcher = watch(w.dir, { persistent: false }, () => settle(w));
      watcher.on("error", () => {
        watcher.close();
        if (w.watcher === watcher) w.watcher = null;
      });
      w.watcher = watcher;
    } catch {
      // No more signals to be had from the system, or not allowed: the look alone.
    }
  }

  /** `signalled`: the system says something changed there. */
  async function check(w: FolderWatch, signalled: boolean): Promise<void> {
    if (w.looking) {
      w.again ||= signalled;
      return;
    }
    w.looking = true;
    const now = await look(w);
    w.looking = false;
    if (w.subs.size === 0) return;
    if (!now) {
      // Put in place of another, a folder is missing for an instant: two looks.
      if (w.missing) {
        for (const [ws, ref] of w.subs) if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "folder_changed", scope: ref.scope, path: ref.path, gone: true }));
      } else {
        w.missing = true;
        settle(w, GAP_MS);
      }
      return;
    }
    const first = w.print === null;
    const changed = now.print !== w.print || w.missing || (signalled && w.large);
    if (w.inode !== null && (now.inode !== w.inode || w.missing)) follow(w);
    w.missing = false;
    w.inode = now.inode;
    w.print = now.print;
    if (changed && (!first || signalled)) {
      w.sentAt = Date.now();
      for (const [ws, ref] of w.subs) send(ws, ref);
    }
    if (w.again) {
      w.again = false;
      settle(w);
    }
  }

  function settle(w: FolderWatch, wait = SETTLE_MS): void {
    // Not put off at each signal: a file written without end would never be told.
    if (w.timer) return;
    const gap = w.sentAt + (w.large ? GAP_LARGE_MS : GAP_MS) - Date.now();
    w.timer = setTimeout(() => {
      w.timer = null;
      void check(w, true);
    }, Math.max(wait, gap));
    w.timer.unref();
  }

  const poll = setInterval(() => {
    for (const w of watches.values()) if (!w.timer) void check(w, false);
  }, POLL_MS);
  poll.unref();

  function leave(ws: WebSocket): void {
    const w = shown.get(ws);
    shown.delete(ws);
    if (!w) return;
    w.subs.delete(ws);
    if (w.subs.size > 0) return;
    w.watcher?.close();
    if (w.timer) clearTimeout(w.timer);
    watches.delete(w.dir);
  }

  function setShown(ws: WebSocket, ref: FolderRef | null, withListing: boolean): void {
    leave(ws);
    if (!ref) return;
    let dir: string;
    try {
      dir = resolveDataPath(ref.scope, ref.path, { names: true });
    } catch {
      // Out of reach: the route says so to the page.
      return;
    }
    try {
      dir = realpathSync(dir);
    } catch {
      // Not there any more: the looks say it.
    }
    if (VIRTUAL.test(dir)) return;
    let w = watches.get(dir);
    if (!w) {
      if (watches.size >= WATCH_MAX) return;
      w = { dir, watcher: null, inode: null, print: null, large: false, timer: null, sentAt: 0, looking: false, again: false, missing: false, subs: new Map() };
      watches.set(dir, w);
      follow(w);
    }
    w.subs.set(ws, ref);
    shown.set(ws, w);
    void check(w, false);
    if (withListing) send(ws, ref);
  }

  return {
    handleSocketMessage(ws, msg) {
      if (msg.type !== "watch_folder") return false;
      const { scope, path } = msg;
      const known = typeof scope === "string" && typeof path === "string" && (scope === SHARE_SCOPE || scope === ALLKIN_SCOPE || isValidId(scope));
      setShown(ws, known ? { scope, path } : null, msg.listing === true);
      return true;
    },
    forgetSocket: leave,
  };
}
