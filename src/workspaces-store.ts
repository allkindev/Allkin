/**
 * Workspaces — des listes d'onglets enregistrées sous un nom choisi par
 * l'utilisateur (~/.allkin/workspaces.json), pour retrouver d'un geste un
 * ensemble de fenêtres : « Rédaction », « Maintenance serveur »…
 *
 * Sur le serveur plutôt que dans le navigateur, comme les onglets eux-mêmes :
 * un workspace enregistré sur l'ordinateur se rouvre sur le téléphone, et part
 * avec la sauvegarde de ~/.allkin.
 *
 * Le serveur ne sait rien de ce qu'est un onglet : il garde la description
 * qu'en donne l'interface (agent, nature, chemin, nom), bornée et nettoyée, et
 * c'est l'interface qui décide à la restauration ce qui peut encore s'ouvrir
 * (un agent supprimé depuis, un plugin désinstallé…). Même posture que
 * categories-store.ts : un seul fichier, lu d'un bloc.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isValidId } from "./agents-store.js";
import { ensureAllkinDir, WORKSPACES_PATH } from "./config.js";
import { t } from "./i18n.js";

export const WORKSPACE_NAME_MIN = 2;
export const WORKSPACE_NAME_MAX = 40;
/** Letters (any alphabet), digits, spaces and a few signs, not starting with a
 *  space nor holding two in a row. The interface drops anything else as it is
 *  typed (filterWorkspaceName, web/app.js). */
const WORKSPACE_NAME_PATTERN = /^(?! )(?!.* {2})[\p{L}\p{M}\p{N} _\-.,'’()&+#!]+$/u;

/** The name trimmed, or an error in the user's language. */
function checkName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new Error(t("stores.workspaces.nameRequired"));
  if (name.length > WORKSPACE_NAME_MAX) throw new Error(t("stores.workspaces.nameTooLong", { max: WORKSPACE_NAME_MAX }));
  if (name.length < WORKSPACE_NAME_MIN || !WORKSPACE_NAME_PATTERN.test(name)) {
    throw new Error(t("stores.workspaces.nameInvalid", { min: WORKSPACE_NAME_MIN, max: WORKSPACE_NAME_MAX }));
  }
  return name;
}
const MAX_WORKSPACES = 50;
const MAX_TABS = 80;
const FIELD_MAX = 500;

export interface WorkspaceTab {
  agentId: string | null;
  kind: string;
  path: string | null;
  name: string;
  mode?: string;
  /** A conversation: the session it showed (2026-10-13). */
  sessionId?: string;
  /** Pinned at the left of the tab bar (2026-10-22); only ever true. */
  pinned?: true;
}

export interface Workspace {
  id: string;
  name: string;
  tabs: WorkspaceTab[];
  /** Index, dans `tabs`, de l'onglet affiché au moment de l'enregistrement. */
  active: number | null;
  /** Les onglets s'y enregistrent d'eux-mêmes à chaque changement (réglé
   *  depuis le menu du nom du workspace ; non par défaut). */
  autoSave?: boolean;
  createdAt: string;
  updatedAt: string;
}

function readWorkspaces(): Workspace[] {
  try {
    const parsed = JSON.parse(readFileSync(WORKSPACES_PATH, "utf-8"));
    return Array.isArray(parsed) ? (parsed as Workspace[]) : [];
  } catch {
    return [];
  }
}

function writeWorkspaces(workspaces: Workspace[]): void {
  ensureAllkinDir();
  writeFileSync(WORKSPACES_PATH, JSON.stringify(workspaces, null, 2) + "\n", { mode: 0o600 });
}

/** Le plus récemment enregistré en premier : c'est celui qu'on cherche. */
export function listWorkspaces(): Workspace[] {
  return readWorkspaces().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= FIELD_MAX ? value : null;
}

function cleanTabs(raw: unknown): WorkspaceTab[] {
  if (!Array.isArray(raw)) return [];
  const tabs: WorkspaceTab[] = [];
  for (const entry of raw.slice(0, MAX_TABS)) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const kind = text(e.kind);
    if (!kind) continue;
    const tab: WorkspaceTab = {
      agentId: text(e.agentId),
      kind,
      path: text(e.path),
      name: text(e.name) ?? "",
    };
    const mode = text(e.mode);
    if (mode) tab.mode = mode;
    const sessionId = text(e.sessionId);
    if (sessionId && isValidId(sessionId)) tab.sessionId = sessionId;
    if (e.pinned === true) tab.pinned = true;
    tabs.push(tab);
  }
  return tabs;
}

/**
 * Enregistre les onglets sous ce nom. Un workspace du même nom (sans tenir
 * compte de la casse) est remplacé : c'est le geste « mettre à jour mon
 * workspace », pas un doublon qu'on aurait ensuite à distinguer.
 */
export function saveWorkspace(input: { name?: unknown; tabs?: unknown; active?: unknown }): Workspace {
  // A workspace saved again under its own name keeps it, even one named
  // before the name had its limits.
  const sent = typeof input.name === "string" ? input.name.trim() : "";
  const known = sent ? readWorkspaces().find((w) => w.name === sent) : undefined;
  const name = known ? known.name : checkName(input.name);
  const tabs = cleanTabs(input.tabs);
  if (tabs.length === 0) throw new Error(t("stores.workspaces.noTabs"));
  const active =
    typeof input.active === "number" && Number.isInteger(input.active) && input.active >= 0 && input.active < tabs.length
      ? input.active
      : null;

  const workspaces = readWorkspaces();
  const now = new Date().toISOString();
  const existing = workspaces.find((w) => w.name.toLocaleLowerCase("fr-FR") === name.toLocaleLowerCase("fr-FR"));
  if (existing) {
    Object.assign(existing, { name, tabs, active, updatedAt: now });
    writeWorkspaces(workspaces);
    return existing;
  }
  if (workspaces.length >= MAX_WORKSPACES) {
    throw new Error(t("stores.workspaces.limit", { max: MAX_WORKSPACES }));
  }
  const workspace: Workspace = { id: randomUUID(), name, tabs, active, createdAt: now, updatedAt: now };
  workspaces.push(workspace);
  writeWorkspaces(workspaces);
  return workspace;
}

/** Renomme un workspace ; refuse un nom vide, trop long, ou déjà pris par un
 *  autre (sans tenir compte de la casse). */
export function renameWorkspace(id: string, rawName: unknown): Workspace {
  const name = checkName(rawName);
  const workspaces = readWorkspaces();
  const workspace = workspaces.find((w) => w.id === id);
  if (!workspace) throw new Error(t("stores.workspaces.notFound"));
  const lower = name.toLocaleLowerCase("fr-FR");
  if (workspaces.some((w) => w.id !== id && w.name.toLocaleLowerCase("fr-FR") === lower)) {
    throw new Error(t("stores.workspaces.nameTaken", { name }));
  }
  workspace.name = name;
  workspace.updatedAt = new Date().toISOString();
  writeWorkspaces(workspaces);
  return workspace;
}

/** Coche ou décoche « Enregistrer automatiquement ». */
export function setWorkspaceAutoSave(id: string, value: unknown): Workspace {
  if (typeof value !== "boolean") throw new Error(t("stores.workspaces.autoSaveInvalid"));
  const workspaces = readWorkspaces();
  const workspace = workspaces.find((w) => w.id === id);
  if (!workspace) throw new Error(t("stores.workspaces.notFound"));
  workspace.autoSave = value;
  writeWorkspaces(workspaces);
  return workspace;
}

export function removeWorkspace(id: string): void {
  writeWorkspaces(readWorkspaces().filter((w) => w.id !== id));
}

/** An agent renamed (agent-rename.ts): the saved tabs follow it. */
export function renameAgentInWorkspaces(oldId: string, newId: string): void {
  const workspaces = readWorkspaces();
  let touched = false;
  for (const workspace of workspaces) {
    for (const tab of workspace.tabs ?? []) {
      if (tab.agentId === oldId) {
        tab.agentId = newId;
        touched = true;
      }
    }
  }
  if (touched) writeWorkspaces(workspaces);
}
