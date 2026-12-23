/**
 * The Updates window of the tab bar (2026-12-22, web/updates.js): what waits
 * to be installed — Allkin and its engine, then the integrations that came
 * from the repositories — read in one go.
 *
 *   GET  /api/updates                 everything the window shows
 *   POST /api/updates/check           the check made each time a user signs in,
 *                                     unlocks or opens Allkin
 *   POST /api/updates/allkin/install  installs Allkin; the restart waits for
 *                                     the agents at work
 *   POST /api/updates/allkin/now      stops waiting for them
 *
 * The rest goes through the routes that exist: a check asked for, of Allkin
 * (POST /api/system/update/check), of the repositories
 * (GET /api/plugin-catalogue?refresh=1, GET /api/skill-catalogue?refresh=1),
 * an integration installed or a version set aside (/api/plugins/:id/…).
 * Reading goes to the network only when the catalogue kept is too old.
 */
import type { Express, Request, Response } from "express";
import { currentLanguage, t } from "../i18n.js";
import { checkPluginUpdates, ignoredPluginUpdate, lastSkillUpdates } from "../plugin-update-watch.js";
import { fetchPluginCatalogue } from "../plugins-repo.js";
import { compareVersions, isNativePlugin, listPlugins } from "../plugins-store.js";
import { listSkills } from "../skills-store.js";
import { checkForUpdate, finishUpdateNow, readReleaseAgain, readUpdateState, startUpdate } from "./updater.js";

export interface UpdatesRoutesDeps {
  /** How many agents are working, or waiting for the user in the middle of a turn. */
  agentsAtWork: () => number;
}

async function waitingIntegrations() {
  const installed = listPlugins().filter((plugin) => !isNativePlugin(plugin.id));
  const catalogue = await fetchPluginCatalogue();
  const updates = [];
  for (const plugin of installed) {
    const version = plugin.manifest?.version;
    const entry = catalogue.plugins.find((e) => e.id === plugin.id);
    if (!version || !entry || compareVersions(entry.version, version) <= 0) continue;
    if (ignoredPluginUpdate(plugin.id) === entry.version) continue;
    const had = new Set((plugin.manifest?.permissions ?? []).map((p) => p.id));
    updates.push({
      id: plugin.id,
      name: entry.locales?.[currentLanguage()]?.name ?? entry.name,
      installedVersion: version,
      version: entry.version,
      repoName: entry.repoName,
      icon: entry.icon ? `/api/plugin-catalogue/${plugin.id}/icon` : null,
      // It asks for a right the installed version did not: it stays stopped
      // until the user grants it.
      newRights: entry.permissions.some((p) => !had.has(p.id)),
    });
  }
  return { updates, installed: installed.length, fetchedAt: catalogue.fetchedAt, failed: catalogue.failed };
}

/* The check of a sign-in. Two pages opened at once share one, and a page
   reloaded over and over asks once a minute at most: GitHub counts the calls
   of an address (60 an hour). A sign-in is never held back nor told of a
   failure: the last answer stays, and the reason is in the log. */
const SIGN_IN_CHECK_GAP_MS = 60_000;
let signInCheck: Promise<void> | null = null;
let signInCheckedAt = 0;

function checkAtSignIn(): Promise<void> {
  if (signInCheck) return signInCheck;
  if (Date.now() - signInCheckedAt < SIGN_IN_CHECK_GAP_MS) return Promise.resolve();
  signInCheckedAt = Date.now();
  signInCheck = (async () => {
    // Not while an installation runs: it installs what the last check read.
    if ((await readUpdateState()).job.status === "running") return;
    const [allkin] = await Promise.allSettled([checkForUpdate(), checkPluginUpdates()]);
    if (allkin.status === "rejected") console.error(`[update] check at sign-in failed: ${allkin.reason instanceof Error ? allkin.reason.message : String(allkin.reason)}`);
  })().finally(() => (signInCheck = null));
  return signInCheck;
}

export function registerUpdatesRoutes(app: Express, { agentsAtWork }: UpdatesRoutesDeps): void {
  app.get("/api/updates", async (_req: Request, res: Response) => {
    try {
      const allkin = await readUpdateState();
      // A repository that does not answer hides nothing of Allkin's own.
      const integrations = await waitingIntegrations().catch((error: unknown) => ({
        updates: [],
        installed: 0,
        fetchedAt: null,
        failed: [],
        error: error instanceof Error ? error.message : String(error),
      }));
      res.json({ allkin, integrations, skills: { installed: listSkills().length, last: lastSkillUpdates() }, agentsAtWork: agentsAtWork() });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/updates/check", async (_req: Request, res: Response) => {
    try {
      await checkAtSignIn();
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/updates/allkin/install", async (_req: Request, res: Response) => {
    try {
      if (!(await readReleaseAgain())) {
        res.status(409).json({ error: t("server.update.newerSince"), code: "newer-version" });
        return;
      }
      await startUpdate({ atWork: agentsAtWork });
      res.json({ ok: true });
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/updates/allkin/now", (_req: Request, res: Response) => {
    res.json({ ok: finishUpdateNow() });
  });
}
