/**
 * Routes of the actions on the machine (2026-10-26, src/machine.ts):
 *
 *   GET  /api/machine                       its state: the restart the system
 *                                           waits for, the network, Tailscale,
 *                                           Allkin, and what can be done here
 *   GET  /api/machine/stops                 what a restart of the machine stops
 *                                           besides Allkin — its containers and
 *                                           virtual machines — and whether this
 *                                           page comes through Tailscale
 *   POST /api/machine/reboot                the machine restarts
 *   POST /api/machine/restart-allkin        Allkin restarts
 *   POST /api/machine/network/restart       the machine's network restarts
 *   POST /api/machine/network/test          the test of the connection
 *   POST /api/machine/tailscale/restart     Tailscale's service restarts
 *   POST /api/machine/tailscale/reconnect   a new sign-in: {status, authUrl?}
 *
 * An action answers before it acts (machine.ts). A refusal carries a `code`
 * (MachineErrorCode): the page decides on it, never on the text.
 */
import type { Express, Request, Response } from "express";
import { t } from "../i18n.js";
import {
  checkAction,
  MachineError,
  machineGuests,
  machineState,
  rebootMachine,
  reconnectTailscale,
  restartAllkin,
  restartNetwork,
  restartTailscale,
  setMachineDeps,
  testConnection,
  type MachineAction,
  type MachineErrorCode,
} from "../machine.js";
import { readDistributionConfig } from "../distribution.js";
import { tailscaleState } from "../tailscale.js";
import { viaTailscale } from "./network.js";

export interface MachineRoutesDeps {
  /** Stops every agent cleanly, before a restart. */
  stopAll: () => void;
}

const STATUS: Record<MachineErrorCode, number> = {
  "needs-root": 403,
  "not-service": 409,
  "no-network-service": 409,
  "no-tailscale": 409,
  busy: 409,
  failed: 502,
};

const MESSAGE: Record<MachineErrorCode, () => string> = {
  "needs-root": () => t("http.machine.needsRoot"),
  "not-service": () => t("http.machine.notService"),
  "no-network-service": () => t("http.machine.noNetworkService"),
  "no-tailscale": () => t("http.machine.noTailscale"),
  busy: () => t("http.machine.busy"),
  failed: () => t("http.machine.failedNoDetail"),
};

function sendError(res: Response, error: unknown, action: string): void {
  if (error instanceof MachineError) {
    if (error.code === "failed") console.warn(`[machine] ${action}: ${error.detail || "no detail"}`);
    const message = error.code === "failed" && error.detail ? t("http.machine.failed", { detail: error.detail }) : MESSAGE[error.code]();
    res.status(STATUS[error.code]).json({ error: message, code: error.code });
    return;
  }
  console.error(`[machine] ${action}: ${error instanceof Error ? error.message : error}`);
  res.status(500).json({ error: t("http.common.serverError") });
}

export function registerMachineRoutes(app: Express, deps: MachineRoutesDeps): void {
  setMachineDeps({ stopAll: deps.stopAll });

  app.get("/api/machine", async (_req: Request, res: Response) => {
    try {
      res.json(await machineState());
    } catch (error) {
      sendError(res, error, "state");
    }
  });

  app.get("/api/machine/stops", async (req: Request, res: Response) => {
    try {
      const [guests, ts] = await Promise.all([machineGuests(), tailscaleState(0, readDistributionConfig().network.loginServer)]);
      res.json({ guests, viaTailscale: viaTailscale(req, ts.self?.ips ?? []) });
    } catch (error) {
      sendError(res, error, "stops");
    }
  });

  /** An action that answers first and acts a moment later. */
  const later = (path: string, action: MachineAction, act: () => void | Promise<void>) => {
    app.post(path, async (_req: Request, res: Response) => {
      try {
        await checkAction(action);
        await act();
        res.json({ ok: true });
      } catch (error) {
        sendError(res, error, action);
      }
    });
  };
  later("/api/machine/reboot", "reboot", () => rebootMachine("page"));
  later("/api/machine/restart-allkin", "restart-allkin", () => restartAllkin("page"));
  later("/api/machine/network/restart", "restart-network", () => restartNetwork("page"));
  later("/api/machine/tailscale/restart", "restart-tailscale", () => restartTailscale("page"));

  app.post("/api/machine/tailscale/reconnect", async (_req: Request, res: Response) => {
    try {
      await checkAction("reconnect-tailscale");
      res.json(await reconnectTailscale("page"));
    } catch (error) {
      sendError(res, error, "reconnect-tailscale");
    }
  });

  app.post("/api/machine/network/test", async (_req: Request, res: Response) => {
    try {
      res.json(await testConnection());
    } catch (error) {
      sendError(res, error, "test");
    }
  });
}
