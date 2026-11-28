/**
 * Preview of an HTML file (2026-10-19): the page an agent wrote, shown by the
 * text editor the way a browser shows it — its scripts, its styles, the
 * pictures beside it.
 *
 * Never in Allkin's origin: a script of the page would act with the owner's
 * session. The page gets an origin of its own, an opaque one: the frame is
 * sandboxed without `allow-same-origin`, and the answer says `sandbox` again in
 * its policy, so the page stays shut in when it is opened on its own. Its
 * scripts run and reach nothing of Allkin: no cookie, no storage, no reading of
 * the API (another origin), no change (its origin is "null", which
 * refuseForeignOrigin turns away).
 *
 * A browser does not join the session cookie to what a sandboxed page asks for
 * (checked in Chromium on 2026-10-19): its stylesheet and its pictures would
 * answer 401. So the address carries a ticket, given to a signed-in page for
 * one file. It reads the folder of that file and what is under it — nothing
 * else, nothing written —, from the address that asked for it, while the
 * session that asked for it stays open, and for half an hour after its last
 * use. Tickets live in memory: a restart forgets them, the editor asks again.
 */
import { randomBytes } from "node:crypto";
import { posix, relative, sep } from "node:path";
import type { Request, Response } from "express";
import { agentDataDir, resolveDataPath } from "../agent-data.js";
import { t } from "../i18n.js";

/** Outside /api: no session comes with what a previewed page asks for. */
export const PREVIEW_ROUTE = "/preview/:ticket/*path";

/** The files that have a preview: pages. */
export const PREVIEW_EXTENSIONS = new Set([".html", ".htm"]);

const TICKET_BYTES = 24;
const TICKET_IDLE_MS = 30 * 60_000;
/** The editor asks for a ticket each time it shows a page: past this many,
 *  the oldest go. */
const MAX_TICKETS = 200;

/**
 * What the page may do: what a page does in a browser — its own scripts and
 * styles, those of a CDN, pictures and fonts from anywhere, forms, pop-ups,
 * dialogs —, in an origin of its own, framed by Allkin only. Taking over the
 * whole tab (`allow-top-navigation`) is not given.
 */
const PREVIEW_POLICY = [
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals",
  "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'",
  "frame-ancestors 'self'",
].join("; ");

interface Ticket {
  agentId: string;
  /** The folder of the file in the agent's data/, with "/" ("" at its root). */
  folder: string;
  ip: string;
  /** The session that asked for it: the ticket ends with it. */
  session: string;
  expiresAt: number;
}

export interface HtmlPreviewOptions {
  /** Is this session still open? Asked at each use, without renewing it. */
  sessionAlive(token: string): boolean;
  /** A ticket shown from another address than the one it was given to. */
  foreignAddress(req: Request, agentId: string): void;
}

export function createHtmlPreview({ sessionAlive, foreignAddress }: HtmlPreviewOptions) {
  const tickets = new Map<string, Ticket>();

  function prune(now: number): void {
    for (const [id, ticket] of tickets) if (ticket.expiresAt <= now) tickets.delete(id);
    // A Map keeps the order of insertion: the first ones are the oldest.
    for (const id of tickets.keys()) {
      if (tickets.size < MAX_TICKETS) break;
      tickets.delete(id);
    }
  }

  return {
    /** The address of the preview of `filePath`, a file of the agent's data/
     *  already resolved and checked (resolveDataPath) by the caller. */
    issue(agentId: string, filePath: string, ip: string, session: string): string {
      const inData = relative(agentDataDir(agentId), filePath).split(sep).join("/");
      const folder = posix.dirname(inData);
      const now = Date.now();
      prune(now);
      const id = randomBytes(TICKET_BYTES).toString("base64url");
      tickets.set(id, { agentId, folder: folder === "." ? "" : folder, ip, session, expiresAt: now + TICKET_IDLE_MS });
      return `/preview/${id}/${encodeURIComponent(posix.basename(inData))}`;
    },

    /** GET PREVIEW_ROUTE: the page, or a file beside it. */
    serve(req: Request, res: Response): void {
      const notFound = () => {
        if (!res.headersSent) res.status(404).type("text/plain").send(t("http.files.notFound"));
      };
      const id = String(req.params.ticket);
      const ticket = tickets.get(id);
      const now = Date.now();
      if (!ticket || ticket.expiresAt <= now || !sessionAlive(ticket.session)) {
        tickets.delete(id);
        notFound();
        return;
      }
      if (ticket.ip !== (req.ip ?? "")) {
        foreignAddress(req, ticket.agentId);
        notFound();
        return;
      }
      ticket.expiresAt = now + TICKET_IDLE_MS;
      const rest = req.params.path as unknown as string[] | string;
      const wanted = posix.join(ticket.folder, ...(Array.isArray(rest) ? rest : [rest]));
      // The folder of the page and what is under it: a "../" that climbs out
      // of it finds nothing, even inside data/.
      const inFolder = ticket.folder
        ? wanted === ticket.folder || wanted.startsWith(`${ticket.folder}/`)
        : wanted !== ".." && !wanted.startsWith("../");
      let filePath: string;
      try {
        if (!inFolder) throw new Error("outside the folder of the page");
        filePath = resolveDataPath(ticket.agentId, wanted);
      } catch {
        notFound();
        return;
      }
      res.sendFile(
        filePath,
        {
          dotfiles: "allow",
          cacheControl: false,
          etag: false,
          lastModified: false,
          headers: { "Content-Security-Policy": PREVIEW_POLICY, "Cache-Control": "no-store" },
        },
        (error) => {
          if (error) notFound();
        },
      );
    },
  };
}
