/**
 * What the tiles of the home page (2026-10-20, style "Mosaïque") and the
 * System page read beside /api/overview — on demand, never in its poll of 4
 * seconds:
 *
 *   GET /api/home/conversations[?limit=N]  the active conversations to resume,
 *                                          all agents together, newest first
 *   GET /api/home/tasks                    today's occurrences of the scheduled
 *                                          tasks, past and to come
 *
 * Counted from files and dates (server/home-stats.ts): no model is asked.
 */
import type { Express, Request, Response } from "express";
import { recentConversations, todayTasks } from "./home-stats.js";

const MAX_CONVERSATIONS = 12;

export function registerHomeRoutes(app: Express): void {
  app.get("/api/home/conversations", (req: Request, res: Response) => {
    const asked = Number(req.query.limit);
    const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, MAX_CONVERSATIONS) : 6;
    res.json({ conversations: recentConversations(limit) });
  });

  app.get("/api/home/tasks", (_req: Request, res: Response) => {
    res.json({ tasks: todayTasks(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  });
}
