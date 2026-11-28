/**
 * Webhook d'upload : une URL par agent, appelable depuis n'importe où (un
 * formulaire, un scanner, Zapier, un `curl` dans un script), qui dépose le
 * fichier reçu dans le dossier Upload/ de cet agent (voir agent-data.ts).
 *
 * Ce que la route n'est pas : une seconde porte d'entrée de l'API. Elle ne sait
 * faire qu'une chose — écrire un fichier dans un dossier — et le jeton qui
 * l'ouvre ne donne accès à rien d'autre : ni lecture, ni conversation, ni
 * réglages. C'est ce qui permet de le coller dans un service tiers sans lui
 * confier la machine.
 *
 * Le jeton vit dans agent.json (agents-store.ts) et n'est créé qu'à la demande :
 * un agent dont on n'a jamais ouvert le webhook n'en a pas, et son URL n'existe
 * donc pas. Le retirer depuis les réglages referme la porte immédiatement.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { getAgent, isValidId, listAgents, setAgentWebhookToken } from "../agents-store.js";
import { agentUploadDir, reserveUploadName, reserveUploadPath, UPLOAD_DIR_NAME } from "../agent-data.js";
import { findWebhookTrigger } from "../event-triggers-store.js";
import { t } from "../i18n.js";
import { logEvent, withActor } from "../journal.js";
import { WEBHOOK_EVENT } from "../journal-events.js";
import { readMission } from "../missions-store.js";

/** 32 octets en hexadécimal : à deviner, c'est hors de portée, et ça reste
 *  copiable-collable dans une URL sans encodage. */
const TOKEN_BYTES = 32;
/** Plafond par fichier déposé. Généreux (un scan, une vidéo courte), mais fini :
 *  la route est ouverte au réseau, elle ne doit pas pouvoir remplir le disque
 *  en une requête. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
/** What an agent's Upload/ may hold in all. A limit per file and per minute
 *  still fills a disk in an hour: past this, deliveries are refused until the
 *  folder is emptied. */
const MAX_UPLOAD_FOLDER_BYTES = 2 * 1024 * 1024 * 1024;

function uploadFolderBytes(agentId: string): number {
  const dir = agentUploadDir(agentId);
  let total = 0;
  try {
    for (const name of readdirSync(dir)) {
      try {
        total += statSync(join(dir, name)).size;
      } catch {
        // Gone meanwhile.
      }
    }
  } catch {
    // No folder yet: nothing in it.
  }
  return total;
}

/** Nombre de fichiers acceptés dans un même envoi multipart. */
const MAX_UPLOAD_FILES = 20;

export function webhookPath(token: string): string {
  return `/api/webhook/${token}`;
}

/** The address of an action "on a webhook" (2026-11-17): calling it starts
 *  the action. Its own path, beside the agents' upload addresses. */
export function actionWebhookPath(token: string): string {
  return `/api/webhook/action/${token}`;
}

/** What a call of an action's address may carry: a form, a JSON payload — not
 *  a file to store (an agent's upload address is for that). */
export const MAX_ACTION_BODY_BYTES = 1024 * 1024;

/** Jeton de l'agent, créé au premier appel. Deux ouvertures successives de la
 *  page de réglages doivent montrer la même URL — c'est une adresse qu'on colle
 *  ailleurs, pas un code à usage unique. */
export function ensureWebhookToken(agentId: string): string {
  const agent = getAgent(agentId);
  if (!agent) throw new Error(t("server.webhook.unknownAgent", { agent: agentId }));
  if (agent.webhookToken) return agent.webhookToken;
  const token = randomBytes(TOKEN_BYTES).toString("hex");
  setAgentWebhookToken(agentId, token);
  return token;
}

/** Remplace le jeton : l'ancienne URL cesse de fonctionner sur-le-champ. */
export function rotateWebhookToken(agentId: string): string {
  const token = randomBytes(TOKEN_BYTES).toString("hex");
  setAgentWebhookToken(agentId, token);
  return token;
}

export function revokeWebhookToken(agentId: string): void {
  setAgentWebhookToken(agentId, undefined);
}

function tokensMatch(candidate: string, stored: string): boolean {
  const a = Buffer.from(candidate);
  const b = Buffer.from(stored);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Agent portant ce jeton, s'il existe. Comparaison à temps constant et
 *  parcours complet de la liste : le temps de réponse ne doit renseigner ni sur
 *  la validité du jeton, ni sur la position de l'agent. */
function agentForToken(token: string): string | undefined {
  let found: string | undefined;
  for (const agent of listAgents()) {
    if (agent.webhookToken && tokensMatch(token, agent.webhookToken)) found = agent.id;
  }
  return found;
}

/** Extension déduite du type de contenu, pour les dépôts bruts (un webhook qui
 *  POSTe du JSON n'annonce aucun nom de fichier). Volontairement courte : tout
 *  ce qui n'est pas listé finit en .bin, ce qui reste lisible pour l'agent. */
const EXTENSION_BY_MIME: Record<string, string> = {
  "application/json": "json",
  "application/pdf": "pdf",
  "application/xml": "xml",
  "application/zip": "zip",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "text/csv": "csv",
  "text/html": "html",
  "text/plain": "txt",
  "text/xml": "xml",
};

function generatedName(contentType: string): string {
  const mime = contentType.split(";")[0].trim().toLowerCase();
  const ext = EXTENSION_BY_MIME[mime] ?? "bin";
  return `webhook-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`;
}

/**
 * The name of what a call of an action's address sent: always Allkin's own —
 * the line of the journal carries it, and nothing the caller chose goes
 * there. Its date and time are written so that the journal's mask never
 * takes them for a secret: letters break the run of digits ("20h54m36"), a
 * long run reading as a card number or a key.
 */
function actionCallName(contentType: string, now = new Date()): string {
  const mime = contentType.split(";")[0].trim().toLowerCase();
  const ext = EXTENSION_BY_MIME[mime] ?? "bin";
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `webhook-${day}-${pad(now.getHours())}h${pad(now.getMinutes())}m${pad(now.getSeconds())}.${ext}`;
}

/** Nom proposé par l'expéditeur pour un dépôt brut : paramètre d'URL puis
 *  en-tête, sinon un nom horodaté. Toujours repassé par safeUploadName —
 *  ces deux sources viennent du réseau. */
function rawUploadName(req: Request): string {
  const fromQuery = typeof req.query.filename === "string" ? req.query.filename : "";
  const fromHeader = typeof req.headers["x-filename"] === "string" ? req.headers["x-filename"] : "";
  return fromQuery || fromHeader || generatedName(req.headers["content-type"] ?? "");
}

/** L'agent résolu depuis le jeton, posé par le garde et relu par le stockage
 *  puis par la réponse. */
interface WebhookRequest extends Request {
  webhookAgentId?: string;
}

/**
 * Monte la route publique du webhook. À appeler AVANT express.json() et avant
 * le garde d'authentification de /api : le corps d'un webhook n'est pas
 * forcément du JSON (multipart, binaire brut), et cette route est la seule de
 * l'API à s'authentifier par jeton plutôt que par session.
 */
export function registerWebhookRoutes(app: Express): void {
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    // A function: the text is read when a request is refused, not when the route is set up.
    message: () => ({ error: t("server.webhook.tooMany") }),
  });

  function authenticate(req: WebhookRequest, res: Response, next: NextFunction): void {
    const token = typeof req.params.token === "string" ? req.params.token : "";
    // Un jeton n'a qu'une forme possible : tout ce qui n'y ressemble pas est
    // écarté sans même parcourir les agents.
    const agentId = /^[0-9a-f]{64}$/.test(token) ? agentForToken(token) : undefined;
    if (!agentId || !isValidId(agentId)) {
      res.status(404).json({ error: t("server.webhook.unknown") });
      return;
    }
    if (uploadFolderBytes(agentId) >= MAX_UPLOAD_FOLDER_BYTES) {
      res.status(507).json({ error: t("server.webhook.folderFull") });
      return;
    }
    req.webhookAgentId = agentId;
    next();
  }

  // Écriture directe dans Upload/ : le fichier ne transite jamais entièrement
  // par la mémoire du serveur, un envoi de 100 Mo ne coûte donc pas 100 Mo de
  // RSS. Le nom est réservé au moment où multer ouvre le fichier, ce qui règle
  // du même coup les collisions (voir reserveUploadName).
  const upload = multer({
    storage: multer.diskStorage({
      destination(req, _file, cb) {
        const agentId = (req as WebhookRequest).webhookAgentId;
        if (!agentId) {
          cb(new Error(t("server.webhook.notAuthenticated")), "");
          return;
        }
        cb(null, agentUploadDir(agentId));
      },
      filename(req, file, cb) {
        const agentId = (req as WebhookRequest).webhookAgentId as string;
        cb(null, reserveUploadName(agentId, file.originalname));
      },
    }),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_UPLOAD_FILES },
  });

  function isMultipart(req: Request): boolean {
    return (req.headers["content-type"] ?? "").toLowerCase().startsWith("multipart/form-data");
  }

  /* The address of an action (2026-11-17): a POST starts it. The route does
     one thing — it writes a line of the journal, `webhook.called`, about the
     action, signed by the caller (`webhook`, its address) —, and the action
     starts as any action on an event does (server/actions.ts): same runner,
     same limits of a burst, nobody there, the agent's rights and no more.
     What the caller sent, if anything, is kept as a file in the Upload/
     folder of the action's agent — where the outside drops — and the line
     names it; its content never goes in the journal, and reaches the agent
     as data it reads with its own file tools. An action that sends a mission
     keeps nothing: the mission leaves as it is. The key in the path is the
     only thing that opens it, and it opens nothing else. A POST by default;
     a GET too when the owner chose so (2026-11-18), for an address one
     merely opens. */
  function callAction(req: Request, res: Response): void {
    const token = typeof req.params.token === "string" ? req.params.token : "";
    const trigger = /^[0-9a-f]{64}$/.test(token) ? findWebhookTrigger(token) : undefined;
    // The agents it would wake: gone, and the address answers like one that never was.
    const agentIds = trigger ? (trigger.missionId ? (readMission(trigger.missionId)?.agentIds ?? []) : [trigger.agentId]) : [];
    if (!trigger || agentIds.length === 0 || agentIds.some((id) => !getAgent(id) || getAgent(id)?.plugin)) {
      res.status(404).json({ error: t("server.webhook.unknown") });
      return;
    }
    // A GET starts the action only when its owner said so (webhookGet): a
    // link merely opened, or previewed by a chat, starts nothing otherwise.
    if (req.method === "GET" && !trigger.webhookGet) {
      res.setHeader("Allow", "POST");
      res.status(405).json({ error: t("server.webhook.postOnly") });
      return;
    }
    const body = req.method === "POST" && Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const data: Record<string, string | number> = { method: req.method };
    if (body.length > 0 && !trigger.missionId) {
      if (uploadFolderBytes(trigger.agentId) >= MAX_UPLOAD_FOLDER_BYTES) {
        res.status(507).json({ error: t("server.webhook.folderFull") });
        return;
      }
      const target = reserveUploadPath(trigger.agentId, actionCallName(req.headers["content-type"] ?? ""));
      writeFileSync(target.absolutePath, body, { mode: 0o600 });
      data.file = target.relativePath;
      data.size = body.length;
      const contentType = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(contentType)) data.contentType = contentType;
    }
    withActor({ kind: "webhook", ...(req.ip ? { ip: req.ip } : {}) }, () =>
      logEvent(WEBHOOK_EVENT, { target: { kind: "task", id: trigger.id, name: trigger.label }, data }),
    );
    // Accepted: the action starts after the few seconds that gather a burst.
    res.status(202).json({ ok: true, ...(data.file ? { file: data.file } : {}) });
  }

  app.post("/api/webhook/action/:token", limiter, express.raw({ type: () => true, limit: MAX_ACTION_BODY_BYTES }), callAction);
  // A GET carries nothing: what its address says after "?" is neither kept nor read.
  app.get("/api/webhook/action/:token", limiter, callAction);

  // Deux formes acceptées, parce que les émetteurs de webhooks ne se
  // ressemblent pas : un formulaire/`curl -F` envoie du multipart (un ou
  // plusieurs fichiers, quel que soit le nom du champ), un service qui POSTe
  // sa charge utile envoie un corps brut — enregistré tel quel, sous le nom
  // donné en `?filename=` ou en en-tête `X-Filename`.
  app.post(
    "/api/webhook/:token",
    limiter,
    authenticate,
    (req: Request, res: Response, next: NextFunction) => {
      if (isMultipart(req)) {
        upload.any()(req, res, next);
        return;
      }
      express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES })(req, res, next);
    },
    (req: WebhookRequest, res: Response) => {
      const agentId = req.webhookAgentId as string;

      if (isMultipart(req)) {
        const files = (req.files as Express.Multer.File[] | undefined) ?? [];
        if (files.length === 0) {
          res.status(400).json({ error: t("server.webhook.noFile") });
          return;
        }
        // multer crée ses fichiers avec l'umask du processus ; le reste de
        // data/ est en 0600, un fichier déposé de l'extérieur n'a pas de raison
        // d'être plus lisible que ceux que l'agent écrit lui-même.
        for (const file of files) chmodSync(file.path, 0o600);
        res.status(201).json({
          ok: true,
          files: files.map((file) => ({ path: `${UPLOAD_DIR_NAME}/${file.filename}`, size: file.size })),
        });
        return;
      }

      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (body.length === 0) {
        res.status(400).json({ error: t("server.webhook.emptyBody") });
        return;
      }
      // Écrit en une fois : le corps brut est déjà entièrement en mémoire à ce
      // stade (express.raw), streamer n'apporterait rien.
      const target = reserveUploadPath(agentId, rawUploadName(req));
      writeFileSync(target.absolutePath, body, { mode: 0o600 });
      res.status(201).json({ ok: true, files: [{ path: target.relativePath, size: body.length }] });
    }
  );

  // Erreurs de multer (fichier trop gros, trop de fichiers) : sans ce
  // gestionnaire, express répondrait une page HTML d'erreur là où l'appelant
  // attend du JSON.
  app.use("/api/webhook", (err: Error, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    // What express.raw refuses of an action's address: too much was sent.
    if ((err as { type?: string }).type === "entity.too.large") {
      res.status(413).json({ error: t("server.webhook.fileTooBig", { max: Math.round(MAX_ACTION_BODY_BYTES / 1024 / 1024) }) });
      return;
    }
    if (err instanceof multer.MulterError) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? t("server.webhook.fileTooBig", { max: Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) })
          : err.code === "LIMIT_FILE_COUNT"
            ? t("server.webhook.tooManyFiles", { max: MAX_UPLOAD_FILES })
            : err.message;
      res.status(413).json({ error: message });
      return;
    }
    console.error(`[webhook] ${err.message}`);
    res.status(500).json({ error: t("server.webhook.failed") });
  });
}
