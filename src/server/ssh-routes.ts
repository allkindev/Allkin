/**
 * Routes of Settings › Network and SSH (2026-10-21, ssh-server.ts): the machine's SSH
 * server and the keys allowed to sign in as Allkin's user.
 *
 *   GET    /api/ssh[?fresh=1]              the server, its settings, the keys
 *   PUT    /api/ssh/settings               { port?, password?, root?, closeOldPorts? }
 *   POST   /api/ssh/keys                   { key }: one more key allowed
 *   POST   /api/ssh/keys/generate          { comment }: a new pair, its private half in the answer
 *   DELETE /api/ssh/keys?fingerprint=…     a key taken off the list
 *
 * A refusal carries a `code` (ssh-server.ts, SshErrorCode): the page decides
 * on it, never on the text. Every change leaves a line in the journal, a
 * refusal too; a private key never does.
 */
import type { Express, Request, Response } from "express";
import { t } from "../i18n.js";
import { logEvent } from "../journal.js";
import { addSshKey, changeSshSettings, generateSshKey, removeSshKey, SshError, sshState, type SshErrorCode } from "../ssh-server.js";
import { checkSshSettings } from "../sshd-settings.js";

export interface SshRoutesDeps {
  /** Where the web server listens. */
  listening: { host: string; port: number };
}

const SSH_ERRORS: Record<SshErrorCode, number> = {
  "needs-root": 403,
  "not-installed": 409,
  refused: 400,
  "invalid-key": 400,
  "duplicate-key": 409,
  "unknown-key": 404,
  "keys-elsewhere": 409,
  "last-way-in": 409,
  "port-busy": 409,
  "server-silent": 502,
  failed: 502,
};

function sshMessage(error: SshError): string {
  switch (error.code) {
    case "needs-root":
      return t("http.ssh.needsRoot");
    case "not-installed":
      return t("http.ssh.notInstalled");
    case "refused":
      return error.detail ? t("http.ssh.refused", { detail: error.detail }) : t("http.ssh.refusedNoDetail");
    case "invalid-key":
      return t("http.ssh.invalidKey");
    case "duplicate-key":
      return t("http.ssh.duplicateKey");
    case "unknown-key":
      return t("http.ssh.unknownKey");
    case "keys-elsewhere":
      return t("http.ssh.keysElsewhere");
    case "last-way-in":
      return t("http.ssh.lastWayIn");
    case "port-busy":
      return t("http.ssh.portBusy");
    case "server-silent":
      return t("http.ssh.serverSilent");
    default:
      return error.detail ? t("http.ssh.failed", { detail: error.detail }) : t("http.ssh.failedNoDetail");
  }
}

type SshAction = "settings" | "add" | "generate" | "remove";

/** A key, for the journal: its kind, its comment, and the head of its
 *  fingerprint — enough to tell it from the others, and short of what the
 *  journal takes for a secret (a long mixed run, secret-detect.ts), which
 *  would mask some fingerprints whole and not others. */
function keyData(key: { fingerprint: string; type: string; comment: string }): Record<string, string> {
  return { fingerprint: key.fingerprint.slice(0, "SHA256:".length + 16), type: key.type, ...(key.comment ? { comment: key.comment } : {}) };
}

function sendSshError(res: Response, error: unknown, action: SshAction): void {
  const errorCode = error instanceof SshError ? error.code : "unexpected";
  logEvent("ssh.failed", { data: { action, errorCode } });
  if (error instanceof SshError) {
    if (error.code === "failed" || error.code === "refused") console.warn(`[ssh] ${action}: ${error.detail || "no detail"}`);
    res.status(SSH_ERRORS[error.code]).json({ error: sshMessage(error), code: error.code });
    return;
  }
  console.error(`[ssh] ${action}: ${error instanceof Error ? error.message : error}`);
  res.status(500).json({ error: t("http.common.serverError") });
}

export function registerSshRoutes(app: Express, _deps: SshRoutesDeps): void {
  app.get("/api/ssh", async (req: Request, res: Response) => {
    try {
      res.json(await sshState(req.query.fresh === "1"));
    } catch (error) {
      console.error(`[ssh] state: ${error instanceof Error ? error.message : error}`);
      res.status(500).json({ error: t("http.common.serverError") });
    }
  });

  app.put("/api/ssh/settings", async (req: Request, res: Response) => {
    let patch;
    try {
      patch = checkSshSettings({ port: req.body?.port, password: req.body?.password, root: req.body?.root });
    } catch {
      res.status(400).json({ error: t("http.common.badRequest") });
      return;
    }
    // The ports of before a change of port, closed once the new one worked.
    const closeOldPorts = req.body?.closeOldPorts === true;
    if (Object.keys(patch).length === 0 && !closeOldPorts) {
      res.status(400).json({ error: t("http.common.badRequest") });
      return;
    }
    try {
      const before = closeOldPorts ? ((await sshState()).managed.keepPorts ?? []) : [];
      const { reloaded, keptPorts, state } = await changeSshSettings(patch, { closeOldPorts });
      console.log(`[ssh] settings ${JSON.stringify(patch)} written${closeOldPorts ? ", old ports closed" : ""}, server ${reloaded}`);
      // Letting passwords or root in again weakens the machine: a warning.
      // "passwords", not "password": the journal empties a field named after a secret.
      const weaker = patch.password === true || patch.root === "yes";
      const data = {
        ...(patch.port !== undefined ? { port: patch.port } : {}),
        ...(patch.password !== undefined ? { passwords: patch.password } : {}),
        ...(patch.root !== undefined ? { root: patch.root } : {}),
        // The old ports a change of port leaves open, and the ones closed since.
        ...(keptPorts.length ? { keptPorts: keptPorts.join(", ") } : {}),
        ...(before.length ? { closedPorts: before.join(", ") } : {}),
        reloaded,
      };
      logEvent("ssh.settings.changed", { level: weaker ? "warning" : "info", data });
      res.json({ reloaded, keptPorts, ssh: state });
    } catch (error) {
      sendSshError(res, error, "settings");
    }
  });

  app.post("/api/ssh/keys", async (req: Request, res: Response) => {
    const line = typeof req.body?.key === "string" ? req.body.key : "";
    try {
      const key = await addSshKey(line);
      console.log(`[ssh] key ${key.fingerprint} allowed`);
      logEvent("ssh.key.added", { data: keyData(key) });
      res.json({ key, ssh: await sshState() });
    } catch (error) {
      sendSshError(res, error, "add");
    }
  });

  app.post("/api/ssh/keys/generate", async (req: Request, res: Response) => {
    const comment = typeof req.body?.comment === "string" ? req.body.comment : "";
    try {
      const { privateKey, fileName, key } = await generateSshKey(comment);
      console.log(`[ssh] key pair ${key.fingerprint} made, its public half allowed`);
      // The fingerprint names the key; its private half is in this answer only.
      logEvent("ssh.key.generated", { data: keyData(key) });
      res.setHeader("Cache-Control", "no-store");
      res.json({ privateKey, fileName, key, ssh: await sshState() });
    } catch (error) {
      sendSshError(res, error, "generate");
    }
  });

  app.delete("/api/ssh/keys", async (req: Request, res: Response) => {
    const fingerprint = typeof req.query.fingerprint === "string" ? req.query.fingerprint : "";
    try {
      const key = await removeSshKey(fingerprint);
      console.log(`[ssh] key ${key.fingerprint} removed`);
      logEvent("ssh.key.removed", { data: keyData(key) });
      res.json({ ssh: await sshState() });
    } catch (error) {
      sendSshError(res, error, "remove");
    }
  });
}
