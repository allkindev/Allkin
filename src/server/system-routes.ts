/**
 * Routes of the System page (2026-10-20, style "Pilotage") and of its two
 * windows:
 *
 *   GET /api/system/info        everything the window "System information"
 *                               shows (src/system-info.ts); the page's card
 *                               reads it too
 *   GET /api/system/processes   every process of the machine, for the window
 *                               "Processes", read again every few seconds
 *                               while it is open
 *   GET /api/system/history     the processor and the memory over the last
 *                               hour, 24 hours or week (?range=1h|24h|7d,
 *                               src/system-history.ts): the timeline
 *
 * The live figures — processor, memory, disk, Allkin's own processes — go to
 * the open pages on the activity socket every 2 s (server/http.ts): these
 * routes only answer what a page asks for once in a while.
 *
 * And the date and time of the machine, in Settings › System (2026-10-20,
 * src/machine-time.ts):
 *
 *   GET /api/system/time        its clock, its time zone, its synchronisation
 *   PUT /api/system/time/zone   { zone }: the time zone, set as root
 *   PUT /api/system/time/sync   { on }: the synchronisation from the network
 *
 * Both changes answer the new state, and leave a line in the journal — a
 * refusal too.
 */
import type { Express, Request, Response } from "express";
import { cpus, totalmem } from "node:os";
import { t } from "../i18n.js";
import { logEvent } from "../journal.js";
import {
  machineTime,
  MachineTimeError,
  setMachineTimeSync,
  setMachineTimeZone,
  watchMachineTimeZone,
  type MachineTimeErrorCode,
} from "../machine-time.js";
import { HISTORY_RANGES, systemHistory, startSystemHistory, type HistoryRange } from "../system-history.js";
import { systemDetails } from "../system-info.js";
import { listAllProcesses } from "../system-stats.js";
import { localVersion } from "./updater.js";

export interface SystemRoutesDeps {
  /** Where the server listens since it started. */
  listening: { host: string; port: number };
  /** The machine's time zone changed: the agents' workers read it again. */
  timeZoneChanged: () => void;
}

const TIME_ERRORS: Record<MachineTimeErrorCode, number> = {
  "no-systemd": 409,
  "needs-root": 403,
  "unknown-zone": 400,
  "no-sync": 409,
  failed: 502,
};

function timeMessage(error: MachineTimeError): string {
  switch (error.code) {
    case "no-systemd":
      return t("http.time.noSystemd");
    case "needs-root":
      return t("http.time.needsRoot");
    case "unknown-zone":
      return t("http.time.unknownZone");
    case "no-sync":
      return t("http.time.noSync");
    default:
      return error.detail ? t("http.time.failed", { detail: error.detail }) : t("http.time.failedNoDetail");
  }
}

/** A change of the time refused: its line in the journal (the reason as a
 *  code), then the answer — the code decides in the page, the text is shown. */
function sendTimeError(res: Response, error: unknown, what: "zone" | "sync", zone?: string): void {
  const errorCode = error instanceof MachineTimeError ? error.code : "unexpected";
  // The zone asked only once the machine took it for one of its own (the
  // refusals that come after that check): never a text typed at random.
  const known = zone && (errorCode === "failed" || errorCode === "needs-root") ? { zone } : {};
  logEvent("time.failed", { data: { what, errorCode, ...known } });
  if (error instanceof MachineTimeError) {
    if (error.code === "failed") console.warn(`[time] ${what}: ${error.detail || "no detail"}`);
    res.status(TIME_ERRORS[error.code]).json({ error: timeMessage(error), code: error.code });
    return;
  }
  console.error(`[time] ${what}: ${error instanceof Error ? error.message : error}`);
  res.status(500).json({ error: t("http.common.serverError") });
}

export function registerSystemRoutes(app: Express, deps: SystemRoutesDeps): void {
  startSystemHistory();
  watchMachineTimeZone(deps.timeZoneChanged);

  app.get("/api/system/info", (_req: Request, res: Response) => {
    res.json(systemDetails({ version: localVersion(), listen: deps.listening }));
  });

  app.get("/api/system/processes", async (_req: Request, res: Response) => {
    try {
      // The `ps` that takes the reading is no process of the machine: it only
      // exists the time of measuring itself, always at the top.
      const processes = (await listAllProcesses()).filter((p) => !(p.ppid === process.pid && /^ps\b/.test(p.command)));
      res.json({ processes, cores: cpus().length, memTotal: totalmem(), serverPid: process.pid, generatedAt: new Date().toISOString() });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/system/history", (req: Request, res: Response) => {
    const range = typeof req.query.range === "string" && req.query.range ? req.query.range : "1h";
    if (!HISTORY_RANGES.includes(range as HistoryRange)) {
      res.status(400).json({ error: t("http.common.invalidParameter", { name: "range" }) });
      return;
    }
    res.json(systemHistory(range as HistoryRange));
  });

  app.get("/api/system/time", async (_req: Request, res: Response) => {
    try {
      res.json(await machineTime());
    } catch (error) {
      console.error(`[time] read: ${error instanceof Error ? error.message : error}`);
      res.status(500).json({ error: t("http.common.serverError") });
    }
  });

  app.put("/api/system/time/zone", async (req: Request, res: Response) => {
    const zone = typeof req.body?.zone === "string" ? req.body.zone.trim() : "";
    try {
      const { from, to } = await setMachineTimeZone(zone);
      if (from !== to) {
        console.log(`[time] time zone of the machine: ${from || "unknown"} → ${to}`);
        logEvent("time.zone.changed", { data: { from, to } });
        deps.timeZoneChanged();
      }
      res.json(await machineTime());
    } catch (error) {
      sendTimeError(res, error, "zone", zone);
    }
  });

  app.put("/api/system/time/sync", async (req: Request, res: Response) => {
    const on: unknown = req.body?.on;
    if (typeof on !== "boolean") {
      res.status(400).json({ error: t("http.common.invalidParameter", { name: "on" }) });
      return;
    }
    try {
      if (await setMachineTimeSync(on)) {
        console.log(`[time] synchronisation of the clock ${on ? "on" : "off"}`);
        // A clock left to itself drifts: switching it off is a warning.
        logEvent("time.sync.changed", { level: on ? "info" : "warning", data: { on } });
      }
      res.json(await machineTime());
    } catch (error) {
      sendTimeError(res, error, "sync");
    }
  });
}
