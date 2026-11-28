/**
 * The routes of the shortcuts (shortcuts-store.ts), out of http.ts since
 * 2026-10-22, when the page became the Mosaïque (style A).
 *
 * One list for every device: a web address, an element of Allkin (a window of
 * the tab bar) or a script an agent left in its data/ folder or in the shared
 * folder. A change is pushed to the open pages (`shortcuts_changed` on the
 * activity socket), which redraw their lists.
 *
 *   · a link wears its site's icon, looked for by the server when the link is
 *     saved (shortcut-pictures.ts), and any shortcut may wear a picture the
 *     user chose and framed instead;
 *   · a script runs through the file explorer's runner (script-run.ts): an
 *     NDJSON stream, closing it stops the script; its last runs are kept
 *     (shortcut-runs.ts) — how they ended, and the end of the last output.
 */
import express, { type Express, type Request, type Response } from "express";
import { DataPathError } from "../agent-data.js";
import { listAgents } from "../agents-store.js";
import { t } from "../i18n.js";
import { currentActor, logEvent, withActor } from "../journal.js";
import { arreterScript, lancerScript, ScriptError, type ScriptPret } from "../script-run.js";
import { SHARE_SCOPE } from "../share.js";
import { fetchFavicon, PICTURE_MAX_BYTES, readPicture, removePictures, savePicture } from "../shortcut-pictures.js";
import { forgetRuns, isRunning, lastRuns, liveRun, RUN_OUTPUT_MAX, runEnded, runOutput, runsOf, runStarted, type ShortcutRun } from "../shortcut-runs.js";
import {
  createShortcut,
  getShortcut,
  isValidShortcutId,
  listScriptCandidates,
  listShortcuts,
  removeShortcut,
  reorderShortcuts,
  setShortcutPictures,
  ShortcutError,
  type Shortcut,
  updateShortcut,
} from "../shortcuts-store.js";

export interface ShortcutRouteDeps {
  /** Sends an event to every open page (the activity socket). */
  broadcast: (payload: unknown) => void;
}

/** A shortcut as a page gets it: a script's last run, and whether it runs
 *  now — with the id that stops that run and when it began. */
type Listed = Shortcut & { lastRun?: ShortcutRun; running?: boolean; runId?: string; runningSince?: string };

export function registerShortcutRoutes(app: Express, deps: ShortcutRouteDeps): { push: () => void } {
  function decorate(shortcut: Shortcut, runs = lastRuns()): Listed {
    if (shortcut.kind !== "script") return shortcut;
    const lastRun = runs.get(shortcut.id);
    const live = liveRun(shortcut.id);
    return { ...shortcut, ...(lastRun ? { lastRun } : {}), running: Boolean(live), ...(live ? { runId: live.runId, runningSince: live.at } : {}) };
  }

  function listed(): Listed[] {
    const runs = lastRuns();
    return listShortcuts().map((shortcut) => decorate(shortcut, runs));
  }

  function push(): void {
    deps.broadcast({ type: "shortcuts_changed", shortcuts: listed() });
  }

  function sendError(res: Response, error: unknown): void {
    if (error instanceof ShortcutError) res.status(error.status).json({ error: error.message, ...(error.field ? { code: error.field } : {}) });
    else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }

  function requireShortcut(req: Request, res: Response): Shortcut | undefined {
    const shortcut = isValidShortcutId(req.params.shortcutId) ? getShortcut(req.params.shortcutId as string) : undefined;
    if (!shortcut) res.status(404).json({ error: t("stores.shortcuts.notFound") });
    return shortcut;
  }

  /** What the journal names: the shortcut, by the name it shows. */
  function target(shortcut: Shortcut) {
    const name = shortcut.name || shortcut.tab?.name || shortcut.script?.path || shortcut.url || "";
    return { kind: "shortcut" as const, id: shortcut.id, ...(name ? { name } : {}) };
  }

  /* ---- The icon of a link's site ---- */
  const looking = new Set<string>();
  function lookForFavicon(id: string): void {
    const shortcut = getShortcut(id);
    if (!shortcut || shortcut.kind !== "link" || !shortcut.url || looking.has(id)) return;
    looking.add(id);
    void fetchFavicon(shortcut.url)
      .then((bytes) => {
        // The address changed meanwhile: this icon is not its own any more.
        if (getShortcut(id)?.url !== shortcut.url) return;
        const stamp = bytes ? savePicture(id, "favicon", bytes) : null;
        if (!stamp) removePictures(id, "favicon");
        setShortcutPictures(id, { favicon: stamp ?? false });
        push();
      })
      .catch((error: unknown) => console.warn(`[shortcuts] icon of ${id}: ${error instanceof Error ? error.message : error}`))
      .finally(() => looking.delete(id));
  }

  /* ---- The list ---- */

  app.get("/api/shortcuts", (_req: Request, res: Response) => {
    const shortcuts = listed();
    // A link not looked at yet: its site's icon is looked for now, and the
    // list is pushed again once it is known.
    for (const shortcut of shortcuts) if (shortcut.kind === "link" && shortcut.favicon === undefined) lookForFavicon(shortcut.id);
    res.json({ shortcuts });
  });

  /** The files that look like scripts in the folders of the agents and in
   *  the shared one: what the editor of a shortcut offers to pick from. */
  app.get("/api/shortcuts/scripts", (_req: Request, res: Response) => {
    res.json({ scripts: listScriptCandidates([SHARE_SCOPE, ...listAgents().map((agent) => agent.id)]) });
  });

  app.post("/api/shortcuts", (req: Request, res: Response) => {
    try {
      const shortcut = createShortcut(req.body);
      logEvent("shortcut.created", { target: target(shortcut), data: { kind: shortcut.kind } });
      push();
      if (shortcut.kind === "link") lookForFavicon(shortcut.id);
      res.status(201).json({ shortcut: decorate(shortcut) });
    } catch (error) {
      sendError(res, error);
    }
  });

  // Before the routes with an id: "order" is not one.
  app.put("/api/shortcuts/order", (req: Request, res: Response) => {
    try {
      const shortcuts = reorderShortcuts(req.body?.ids);
      logEvent("shortcut.reordered", { data: { count: shortcuts.length } });
      push();
      res.json({ shortcuts: listed() });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.put("/api/shortcuts/:shortcutId", (req: Request, res: Response) => {
    const shortcut = requireShortcut(req, res);
    if (!shortcut) return;
    try {
      const updated = updateShortcut(shortcut.id, req.body);
      const fields = (["name", "url", "tab", "script"] as const).filter((key) => JSON.stringify(shortcut[key]) !== JSON.stringify(updated[key]));
      logEvent("shortcut.changed", { target: target(updated), data: { fields } });
      push();
      if (updated.kind === "link" && updated.favicon === undefined) lookForFavicon(updated.id);
      res.json({ shortcut: decorate(updated) });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.delete("/api/shortcuts/:shortcutId", (req: Request, res: Response) => {
    const shortcut = requireShortcut(req, res);
    if (!shortcut) return;
    removeShortcut(shortcut.id);
    removePictures(shortcut.id);
    forgetRuns(shortcut.id);
    logEvent("shortcut.removed", { target: target(shortcut), data: { kind: shortcut.kind } });
    push();
    res.json({ ok: true });
  });

  /* ---- The picture ---- */

  /** The picture the user chose, else the site's icon. The address carries a
   *  stamp: what it serves never changes, and is kept a week. */
  app.get("/api/shortcuts/:shortcutId/picture", (req: Request, res: Response) => {
    const shortcut = requireShortcut(req, res);
    if (!shortcut) return;
    const picture = (shortcut.picture && readPicture(shortcut.id, "custom")) || (typeof shortcut.favicon === "string" && readPicture(shortcut.id, "favicon")) || null;
    if (!picture) {
      res.status(404).json({ error: t("http.shortcuts.noPicture") });
      return;
    }
    res.setHeader("Content-Type", picture.type);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Cache-Control", "private, max-age=604800");
    res.end(picture.bytes);
  });

  /** A picture chosen and framed by the user (web/shortcuts.js crops it
   *  square), worn in place of any icon. */
  app.put(
    "/api/shortcuts/:shortcutId/picture",
    express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: PICTURE_MAX_BYTES }),
    (req: Request, res: Response) => {
      const shortcut = requireShortcut(req, res);
      if (!shortcut) return;
      const stamp = Buffer.isBuffer(req.body) ? savePicture(shortcut.id, "custom", req.body) : null;
      if (!stamp) {
        res.status(400).json({ error: t("http.shortcuts.pictureInvalid") });
        return;
      }
      const updated = setShortcutPictures(shortcut.id, { picture: stamp }) ?? shortcut;
      logEvent("shortcut.picture", { target: target(updated), data: { custom: true } });
      push();
      res.json({ shortcut: decorate(updated) });
    },
  );

  /** Back to the icon of its kind: the site's, for a link. */
  app.delete("/api/shortcuts/:shortcutId/picture", (req: Request, res: Response) => {
    const shortcut = requireShortcut(req, res);
    if (!shortcut) return;
    removePictures(shortcut.id, "custom");
    const updated = setShortcutPictures(shortcut.id, { picture: null }) ?? shortcut;
    logEvent("shortcut.picture", { target: target(updated), data: { custom: false } });
    push();
    res.json({ shortcut: decorate(updated) });
  });

  /** Looks for the site's icon again (it may have changed); the list is
   *  pushed once it is known. */
  app.post("/api/shortcuts/:shortcutId/favicon", (req: Request, res: Response) => {
    const shortcut = requireShortcut(req, res);
    if (!shortcut) return;
    if (shortcut.kind !== "link") {
      res.status(400).json({ error: t("http.shortcuts.notLink") });
      return;
    }
    lookForFavicon(shortcut.id);
    res.json({ ok: true });
  });

  /* ---- The script ---- */

  /** The runs kept, the newest first, and the end of the last one's output;
   *  `live`, the run in progress — its id, when it began, its output so far. */
  app.get("/api/shortcuts/:shortcutId/runs", (req: Request, res: Response) => {
    const shortcut = requireShortcut(req, res);
    if (!shortcut) return;
    res.json({ ...runsOf(shortcut.id), running: isRunning(shortcut.id), live: liveRun(shortcut.id) });
  });

  /** Runs the script of a shortcut: `start` (with the id that stops it), then
   *  `out` / `err` lines, then `end` — closing the connection stops the script
   *  (see /api/agents/:agentId/data/run, the same stream). */
  app.post("/api/shortcuts/:shortcutId/run", (req: Request, res: Response) => {
    const shortcut = requireShortcut(req, res);
    if (!shortcut) return;
    if (shortcut.kind !== "script" || !shortcut.script) {
      res.status(400).json({ error: t("http.shortcuts.notScript") });
      return;
    }
    const line = (value: unknown) => {
      if (!res.writableEnded) res.write(JSON.stringify(value) + "\n");
    };
    // Who ran it signs its end, which comes long after this request.
    const actor = currentActor();
    const startedAt = new Date().toISOString();
    let output = "";
    let ready: ScriptPret;
    try {
      ready = lancerScript({
        agentId: shortcut.script.agentId,
        chemin: shortcut.script.path,
        onSortie: (flux, texte) => {
          output = (output + texte).slice(-RUN_OUTPUT_MAX);
          runOutput(shortcut.id, texte);
          line({ type: flux, texte });
        },
        onFin: (end) => {
          const run = runEnded(shortcut.id, startedAt, end, output);
          withActor(actor, () =>
            logEvent(run.outcome === "failed" ? "shortcut.failed" : "shortcut.ran", {
              target: target(shortcut),
              data: { seconds: run.seconds, exitCode: run.exitCode, ...(run.cause ? { cause: run.cause } : {}) },
            }),
          );
          push();
          line({ type: "end", ...end });
          if (!res.writableEnded) res.end();
        },
      });
    } catch (error) {
      const status = error instanceof DataPathError ? 400 : error instanceof ScriptError ? 404 : 500;
      res.status(status).json({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
    runStarted(shortcut.id, ready.runId, startedAt);
    push();
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    line({ type: "start", runId: ready.runId, argv: ready.argv, cwd: ready.cwd, utilisateur: ready.utilisateur, nom: ready.nom });
    res.on("close", () => {
      if (!res.writableEnded) arreterScript(ready.runId);
    });
  });

  app.post("/api/shortcuts/:shortcutId/run/:runId/stop", (req: Request, res: Response) => {
    res.json({ ok: arreterScript(String(req.params.runId ?? "")) });
  });

  return { push };
}
