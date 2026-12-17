/**
 * Notifications — ce qui s'est passé pendant que l'utilisateur regardait
 * ailleurs : un agent a répondu, un agent a rencontré une erreur ou s'est
 * arrêté pour de bon, le service d'un plugin a planté, une mise à jour est
 * disponible… Rangées dans ~/.allkin/notifications.json : on les retrouve sur
 * tous ses appareils, et après un redémarrage.
 *
 * Ce qui ATTEND l'utilisateur (une commande à valider, un formulaire à
 * remplir) n'est pas ici : c'est un état vivant du superviseur, recalculé à
 * chaque demande (voir GET /api/notifications dans server/http.ts) — le
 * stocker, ce serait risquer d'afficher une attente déjà levée.
 *
 * Une notification non lue du même sujet (même `key`) est mise à jour plutôt
 * que doublée : trois réponses d'un agent pendant qu'on est ailleurs donnent
 * une notification « a répondu (3) », pas trois.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { ensureAllkinDir, NOTIFICATIONS_PATH } from "./config.js";
import { preferences, type Preferences } from "./preferences.js";

const MAX_NOTIFICATIONS = 200;

/** `script`: written by a script (`allkin notify`). */
export type NotificationKind = "reply" | "error" | "agent_down" | "plugin_crashed" | "update_available" | "update_done" | "update_failed" | "plugin_update" | "script" | "goal";
export type NotificationLevel = "info" | "success" | "warning" | "error";

/** Où mène un clic sur la notification — interprété par l'interface. */
export interface NotificationTarget {
  view: "chat" | "plugins" | "settings-system" | "system";
  agentId?: string;
  pluginId?: string;
}

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  level: NotificationLevel;
  title: string;
  body?: string;
  agentId?: string;
  target?: NotificationTarget;
  /** Mise à jour de plugin : de quoi l'installer ou l'ignorer depuis la
   *  notification elle-même. */
  plugin?: { id: string; name: string; version: string };
  /** Regroupe les notifications d'un même sujet (voir l'en-tête du fichier). */
  key?: string;
  /** Combien d'événements cette notification résume (≥ 1). */
  count: number;
  at: string;
  read: boolean;
}

export type NewNotification = Omit<AppNotification, "id" | "count" | "at" | "read">;

type Listener = (notification: AppNotification | null) => void;
const listeners = new Set<Listener>();

/** Prévenu à chaque changement : la notification ajoutée ou mise à jour, ou
 *  null pour un changement d'ensemble (lu, effacé). */
export function onNotificationsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(notification: AppNotification | null): void {
  for (const listener of listeners) {
    try {
      listener(notification);
    } catch (error) {
      console.error("[notifications] listener failed:", error);
    }
  }
}

function readAll(): AppNotification[] {
  try {
    const parsed = JSON.parse(readFileSync(NOTIFICATIONS_PATH, "utf-8"));
    return Array.isArray(parsed) ? (parsed as AppNotification[]) : [];
  } catch {
    return [];
  }
}

function writeAll(list: AppNotification[]): void {
  ensureAllkinDir();
  writeFileSync(NOTIFICATIONS_PATH, JSON.stringify(list.slice(0, MAX_NOTIFICATIONS), null, 2) + "\n", { mode: 0o600 });
}

/** La plus récente en premier. */
export function listNotifications(): AppNotification[] {
  return readAll().sort((a, b) => b.at.localeCompare(a.at));
}

export function unreadNotificationCount(): number {
  return readAll().filter((n) => !n.read).length;
}

/** Which switch of Settings › Notifications governs each kind. */
const KIND_GROUP: Record<NotificationKind, keyof Preferences["notify"]> = {
  reply: "replies",
  error: "errors",
  agent_down: "errors",
  plugin_crashed: "errors",
  update_available: "updates",
  update_done: "updates",
  update_failed: "updates",
  plugin_update: "updates",
  script: "replies",
  goal: "replies",
};

export function addNotification(input: NewNotification): AppNotification {
  // Turned off by the user: neither kept nor pushed. The caller gets the
  // notification all the same, and has nothing to check.
  if (!preferences().notify[KIND_GROUP[input.kind]]) {
    return { ...input, id: randomUUID(), count: 1, at: new Date().toISOString(), read: true };
  }
  const list = listNotifications();
  const now = new Date().toISOString();
  /* Une notification non lue du même sujet est mise à jour plutôt que
     doublée. Les RÉPONSES d'un agent vont plus loin : un seul rang par agent,
     lu ou non — trois réponses dans la journée ne font pas trois lignes, la
     ligne remonte et redevient non lue. Le compte repart de 1 après lecture. */
  const mergeRead = input.kind === "reply";
  const existing = input.key ? list.find((n) => n.key === input.key && (!n.read || mergeRead)) : undefined;
  let notification: AppNotification;
  if (existing) {
    Object.assign(existing, { ...input, count: existing.read ? 1 : existing.count + 1, at: now, read: false });
    notification = existing;
    list.splice(list.indexOf(existing), 1);
    list.unshift(existing);
  } else {
    notification = { ...input, id: randomUUID(), count: 1, at: now, read: false };
    list.unshift(notification);
  }
  try {
    writeAll(list);
  } catch (error) {
    // Une notification perdue ne doit jamais faire échouer ce qui l'a émise.
    console.error("[notifications] could not be saved:", error);
  }
  changed(notification);
  return notification;
}

/** Marque comme lues : toutes, celles d'une liste d'ids, ou celles d'un agent. */
export function markNotificationsRead(filter: { ids?: string[]; agentId?: string } = {}): number {
  const list = readAll();
  let count = 0;
  for (const n of list) {
    if (n.read) continue;
    const match = filter.ids ? filter.ids.includes(n.id) : filter.agentId ? n.agentId === filter.agentId : true;
    if (match) {
      n.read = true;
      count++;
    }
  }
  if (count > 0) {
    writeAll(list);
    changed(null);
  }
  return count;
}

/** Efface celles qui répondent au critère (sans rien écrire s'il n'y en a pas). */
export function removeNotificationsWhere(match: (n: AppNotification) => boolean): void {
  const list = readAll();
  const kept = list.filter((n) => !match(n));
  if (kept.length === list.length) return;
  writeAll(kept);
  changed(null);
}

/** Efface une notification, ou toutes. */
export function removeNotifications(id?: string): void {
  writeAll(id ? readAll().filter((n) => n.id !== id) : []);
  changed(null);
}

/** An agent renamed (agent-rename.ts): its notifications follow it — the
 *  agent, the page they open, and the key that merges them. */
export function renameAgentInNotifications(oldId: string, newId: string): void {
  const list = readAll();
  let touched = false;
  const swap = (value: string | undefined) => (value === oldId ? ((touched = true), newId) : value);
  for (const n of list as Array<AppNotification & { target?: { agentId?: string }; key?: string }>) {
    n.agentId = swap(n.agentId) as typeof n.agentId;
    if (n.target) n.target.agentId = swap(n.target.agentId);
    if (typeof n.key === "string" && n.key.endsWith(`:${oldId}`)) {
      n.key = `${n.key.slice(0, -oldId.length)}${newId}`;
      touched = true;
    }
  }
  if (!touched) return;
  writeAll(list);
  changed(null);
}
