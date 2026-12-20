import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { ZipArchive } from "archiver";
import AdmZip from "adm-zip";
import { accountInForce, getAiAccount } from "../ai-accounts.js";
import { readConfig } from "../config.js";
import type { Response } from "express";
import { checkAgentName,
  agentClaudeMdPath,
  agentDir,
  agentSessionsDir,
  delegationLogPath,
  flagsPath,
  getAgent,
  restoreAgent,
  slugify,
  type AgentAwaited,
  type AgentMeta,
} from "../agents-store.js";
import {
  findAgentAvatar,
  findAgentBanner,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_DIMENSION,
  MAX_BANNER_BYTES,
  MAX_BANNER_DIMENSION,
  readImageDimensions,
  writeAgentAvatar,
  writeAgentBanner,
  type AvatarExt,
} from "../agent-avatar.js";
import { ARCHIVE_DECLARED_MAX, ENTRY_DECLARED_MAX, type ImportCheckInput } from "../agent-import-check.js";
import { servedCapabilities } from "../capabilities/index.js";
import { currentLanguage, t } from "../i18n.js";
import { listServices } from "../services-store.js";
import { PROVIDER_PRESETS } from "../services/index.js";
import { installedSkillIds, loadSkill, localizeSkill, parseSkillLocales, type SkillLocale } from "../skills-store.js";
import { importMemory, memoryPath } from "../agent-memory.js";
import { localVersion } from "./updater.js";
import { SCREENSHOTS_DIR_NAME } from "../computers-protocol.js";

/**
 * Export/import d'un agent seul, par opposition à la sauvegarde complète de
 * ~/.allkin (backup.ts) : mêmes mécaniques (archiver en écriture), mais
 * l'archive ne contient que ce qui appartient à un agent, et sait se
 * réimporter en un agent tout neuf — jamais en écrasant un agent existant.
 */

export interface AgentExportOptions {
  sessions: boolean;
  data: boolean;
}

interface SectionStats {
  files: number;
  bytes: number;
}

interface WalkedFile {
  abs: string;
  /** Chemin relatif à la racine parcourue, toujours en séparateurs `/`. */
  rel: string;
  size: number;
}

function walk(root: string): WalkedFile[] {
  if (!existsSync(root)) return [];
  const out: WalkedFile[] = [];
  const stack: string[] = [""];
  while (stack.length > 0) {
    const rel = stack.pop() as string;
    const abs = rel ? join(root, rel) : root;
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      continue; // dossier disparu ou illisible : il ne bloque pas l'export
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push(childRel);
      } else if (entry.isFile()) {
        try {
          out.push({ abs: join(root, childRel), rel: childRel, size: statSync(join(root, childRel)).size });
        } catch {
          // fichier disparu entre le listage et le stat : simplement absent
        }
      }
    }
  }
  return out;
}

function stats(files: WalkedFile[]): SectionStats {
  return { files: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0) };
}

export function agentExportSummary(agentId: string): { sessions: SectionStats; data: SectionStats } {
  return {
    sessions: stats(walk(agentSessionsDir(agentId))),
    data: stats(walk(join(agentDir(agentId), "data"))),
  };
}

export function agentExportFilename(agent: AgentMeta): string {
  const now = new Date();
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
  return `allkin-agent-${slugify(agent.name)}-${stamp}.allkin`;
}

/* ---- What an agent needs (2026-10-22) ----
   Written next to it in the archive, `dependencies.json`: the competences it
   was given, the services it may call, the engine it runs on. The machine
   that imports it reads there what each one is — a service is known by its
   provider, not by the id of a connection that only exists here — and says
   which it has and which it lacks (server/agent-import.ts). Ids, names and
   providers: never a secret, never the address of a service. */

export interface ArchivedSkill {
  id: string;
  version?: string;
  name?: string;
  description?: string;
  locales?: Record<string, SkillLocale>;
}

export interface ArchivedService {
  /** A neutral name of the connection in the archive — its type, numbered
   *  (`gmail`, `gmail-2`): never the id of the machine it comes from, which
   *  is made from the name its owner gave it (2026-11-22). */
  id: string;
  /** Its definition (`services/<provider>/` in a repository), the same on every machine. */
  provider?: string;
  /** The capabilities it served there (image.generate…). */
  serves?: string[];
}

export interface AgentDependencies {
  schemaVersion: 1;
  allkinVersion?: string;
  exportedAt?: string;
  engine?: { provider?: string; model?: string };
  skills: ArchivedSkill[];
  services: ArchivedService[];
}

/** The name a type of service is known by — "Gmail", never the name its
 *  owner gave a connection of it, which stays on their machine (2026-11-22). */
export function serviceTypeLabel(provider: string | undefined): string {
  if (!provider) return "";
  if (provider === "custom") return t("server.export.readme.serviceCustom");
  return PROVIDER_PRESETS[provider]?.label ?? provider;
}

/** The ids of the agent's connections → the neutral names the archive gives
 *  them: their type, numbered from the second one (`gmail`, `gmail-2`). The id
 *  of a connection is made from the name its owner gave it ("Gmail d'Anto"
 *  → `gmail-d-anto`): it never leaves in an export (2026-11-22). */
function archivedServiceIds(agent: AgentMeta): Map<string, string> {
  const connections = new Map(listServices().map((service) => [service.id, service]));
  const aliases = new Map<string, string>();
  const used = new Set<string>();
  for (const id of agent.enabledServiceIds ?? []) {
    if (aliases.has(id)) continue;
    const provider = connections.get(id)?.provider;
    const base = provider && SAFE_ID.test(provider) && provider.length <= 56 ? provider : "service";
    let alias = base;
    for (let n = 2; used.has(alias); n += 1) alias = `${base}-${n}`;
    used.add(alias);
    aliases.set(id, alias);
  }
  return aliases;
}

/** The agent as its archive carries it: no webhook token (a secret of this
 *  installation), its connections under their neutral names — in the list of
 *  its services and in its pre-approved SSH patterns (`ssh:<service> …`). */
function agentForArchive(agent: AgentMeta, aliases: Map<string, string>): Record<string, unknown> {
  const rename = (id: string) => aliases.get(id) ?? id;
  return {
    ...agent,
    webhookToken: undefined,
    ...(agent.enabledServiceIds ? { enabledServiceIds: agent.enabledServiceIds.map(rename) } : {}),
    ...(agent.autoApproveCommands
      ? { autoApproveCommands: agent.autoApproveCommands.map((pattern) => pattern.replace(/^ssh:(\S+)/, (_m, id: string) => `ssh:${rename(id)}`)) }
      : {}),
  };
}

function agentDependencies(agent: AgentMeta, aliases?: Map<string, string>): AgentDependencies {
  const connections = new Map(listServices().map((service) => [service.id, service]));
  const account = accountInForce(readConfig(), agent.accountId);
  return {
    schemaVersion: 1,
    allkinVersion: localVersion(),
    exportedAt: new Date().toISOString(),
    engine: { ...(account ? { provider: account.provider } : {}), ...(agent.model ? { model: agent.model } : {}) },
    skills: (agent.skillIds ?? []).map((id) => {
      const skill = loadSkill(id);
      if (!skill) return { id };
      return {
        id,
        version: skill.manifest.version,
        name: skill.header.name,
        description: skill.header.description,
        ...(skill.manifest.locales ? { locales: skill.manifest.locales } : {}),
      };
    }),
    // Its type, never the name its owner gave it (2026-11-22).
    services: (agent.enabledServiceIds ?? []).map((id) => {
      const service = connections.get(id);
      const named = aliases?.get(id) ?? id;
      return service ? { id: named, provider: service.provider, serves: servedCapabilities(id) } : { id: named };
    }),
  };
}

/* ---- The README of a model (2026-11-21, the owner's request) ----
   An exported agent is a model of agent: the same folder as one of
   the Allkin Hub's, its README.md at the root saying how to use it and what it
   needs — not what it does, which its description says. The agent keeps it in
   its own folder (agents/<id>/README.md, out of data/: no tool of the agent
   writes there), written in the export window, brought by an import, and
   carried by every export after. The translations of a model of Allkin's
   (README-FR.md…) travel the same way; Allkin writes only README.md. */

/** The READMEs a model may carry at its root, the English base first. */
export const MODEL_README_FILES = ["README.md", "README-FR.md", "README-ES.md", "README-DE.md"] as const;
export const MODEL_README_MAX = 64 * 1024;

function agentReadmePath(agentId: string, file: (typeof MODEL_README_FILES)[number] = "README.md"): string {
  return join(agentDir(agentId), file);
}

/** The README the agent keeps — in the reader's language when it came from a
 *  model that has one, else README.md — or null when it has none. */
export function savedAgentReadme(agentId: string, language: string = currentLanguage()): string | null {
  const own = `README-${language.toUpperCase()}.md` as (typeof MODEL_README_FILES)[number];
  for (const file of MODEL_README_FILES.includes(own) ? [own, "README.md" as const] : ["README.md" as const]) {
    try {
      return readFileSync(agentReadmePath(agentId, file), "utf-8").slice(0, MODEL_README_MAX);
    } catch {
      // Not this one.
    }
  }
  return null;
}

/** The README written in the export window becomes README.md, the one guide:
 *  the translations of the model it came from would say something else, they
 *  go. An empty text removes it. */
export function saveAgentReadme(agentId: string, markdown: string): void {
  const text = markdown.replace(/\r\n/g, "\n").trim();
  for (const file of MODEL_README_FILES.slice(1)) rmSync(agentReadmePath(agentId, file), { force: true });
  if (!text) {
    rmSync(agentReadmePath(agentId), { force: true });
    return;
  }
  writeFileSync(agentReadmePath(agentId), text.slice(0, MODEL_README_MAX) + "\n", { mode: 0o600 });
}

/** What the export window opens on when the agent has no README yet: its
 *  name, its description, and what it needs, to be completed by the owner. */
export function draftAgentReadme(agent: AgentMeta): string {
  const deps = agentDependencies(agent);
  const skills = deps.skills.map((k) => {
    const named = k.name ? localizeSkill({ name: k.name, description: k.description ?? "" }, k.locales) : null;
    return `- **${named?.name ?? k.id}**${named?.description ? ` — ${named.description}` : ""}`;
  });
  const services = deps.services.map((s) => `- **${serviceTypeLabel(s.provider) || t("server.export.readme.serviceUnknown")}**`);
  return [
    `# ${agent.name}`,
    "",
    agent.description || "",
    "",
    `## ${t("server.export.readme.howTo")}`,
    "",
    t("server.export.readme.howToDraft"),
    "",
    `## ${t("server.export.readme.skills")}`,
    "",
    ...(skills.length ? skills : [t("server.export.readme.none")]),
    "",
    `## ${t("server.export.readme.services")}`,
    "",
    ...(services.length ? services : [t("server.export.readme.none")]),
    "",
  ]
    .filter((line, i, all) => !(line === "" && all[i - 1] === ""))
    .join("\n");
}

/**
 * Construit l'archive et la pousse dans la réponse — mêmes garanties que
 * streamBackup : rien n'est écrit sur disque au passage, une erreur en cours
 * de flux détruit la réponse plutôt que de la compléter tronquée.
 */
export function streamAgentExport(res: Response, agentId: string, options: AgentExportOptions): void {
  const agent = getAgent(agentId);
  if (!agent) {
    res.status(404).json({ error: t("server.export.unknownAgent") });
    return;
  }

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${agentExportFilename(agent)}"`);
  res.setHeader("Cache-Control", "no-store");

  const archive = new ZipArchive();
  archive.on("warning", () => {
    // Fichier disparu en cours de route : l'archive reste valide sans lui.
  });
  archive.on("error", (err: Error) => {
    res.destroy(err);
  });
  archive.pipe(res);

  // A model's README (2026-11-21): the one the agent keeps, else its draft.
  // Its translations, when it came from a model that has them, go with it.
  let base: string | null = null;
  try {
    base = readFileSync(agentReadmePath(agentId), "utf-8").slice(0, MODEL_README_MAX);
  } catch {
    // None written: the draft.
  }
  archive.append((base ?? draftAgentReadme(agent)).trimEnd() + "\n", { name: "README.md" });
  for (const file of MODEL_README_FILES.slice(1)) {
    if (existsSync(agentReadmePath(agentId, file))) archive.file(agentReadmePath(agentId, file), { name: file });
  }
  // agent.json est recopié depuis l'objet en mémoire, pas depuis le fichier :
  // c'est ce qui permet d'en retirer le jeton de webhook — un secret propre à
  // cette installation, qui n'a rien à faire dans une archive qu'on s'échange.
  // Its connections under neutral names (2026-11-22): see archivedServiceIds.
  const aliases = archivedServiceIds(agent);
  archive.append(JSON.stringify(agentForArchive(agent, aliases), null, 2) + "\n", { name: "agent.json" });
  if (existsSync(agentClaudeMdPath(agentId))) {
    archive.file(agentClaudeMdPath(agentId), { name: "CLAUDE.md" });
  }
  if (existsSync(delegationLogPath(agentId))) {
    archive.file(delegationLogPath(agentId), { name: "delegations.jsonl" });
  }
  if (existsSync(flagsPath(agentId))) {
    archive.file(flagsPath(agentId), { name: "flags.json" });
  }
  // Its memory (2026-10-18) goes with it, like its role.
  if (existsSync(memoryPath(agentId))) {
    archive.file(memoryPath(agentId), { name: "memory.json" });
  }
  // What it needs, and its picture and banner (2026-10-22): the identity card
  // of the machine that imports it shows them.
  archive.append(JSON.stringify(agentDependencies(agent, aliases), null, 2) + "\n", { name: "dependencies.json" });
  const avatar = findAgentAvatar(agentId);
  if (avatar) archive.file(avatar.path, { name: `avatar.${avatar.ext}` });
  const banner = findAgentBanner(agentId);
  if (banner) archive.file(banner.path, { name: `banner.${banner.ext}` });

  if (options.sessions) {
    for (const file of walk(agentSessionsDir(agentId))) {
      archive.file(file.abs, { name: `sessions/${file.rel}` });
    }
  }
  if (options.data) {
    for (const file of walk(join(agentDir(agentId), "data"))) {
      // The screenshots of the user's computers never leave the machine in an export.
      if (file.rel.split("/")[0] === SCREENSHOTS_DIR_NAME) continue;
      archive.file(file.abs, { name: `data/${file.rel}` });
    }
  }

  void archive.finalize();
}

/**
 * Écrit une entrée d'archive sous `destRoot`, en refusant tout chemin qui en
 * sortirait une fois résolu (zip-slip : une entrée nommée `sessions/../../../
 * etc/passwd`). L'entrée est alors simplement ignorée plutôt que de faire
 * échouer tout l'import pour une archive par ailleurs valide.
 */
function writeGuardedEntry(entry: AdmZip.IZipEntry, destRoot: string, prefix: string): void {
  const rel = entry.entryName.slice(prefix.length);
  if (!rel) return;
  const dest = join(destRoot, rel);
  if (dest !== destRoot && !dest.startsWith(destRoot + sep)) return;
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  writeFileSync(dest, entry.getData(), { mode: 0o600 });
}

/**
 * Reconstruit un agent depuis une archive produite par streamAgentExport (ou
 * compatible : agent.json + CLAUDE.md à la racine). Ne remplace jamais un
 * agent existant — restoreAgent régénère systématiquement un id.
 */
/** What the creation assistant may change on an imported agent. */
export interface AgentImportOverrides {
  name?: string;
  description?: string;
  categoryId?: string;
  canAdminSystem?: boolean;
  canReadSystem?: boolean;
  canManageAgents?: boolean;
  canTalkToAgents?: boolean;
  showAgentExchanges?: boolean;
  canBrowseWeb?: boolean;
  /** The AI account; "" = the one in use. */
  accountId?: string;
  claudeMd?: string;
  /** The services of the archive replaced on its card (2026-11-21): the id it
   *  had there → a connection of this machine, given to the agent. */
  services?: Record<string, string>;
  /** The rights of the archive switched on on its card (2026-11-22): granted
   *  as the archive asks them, never more (GRANTABLE_RIGHTS). */
  grant?: string[];
}

/** The rights a card may grant at the import (2026-11-22, the owner: the
 *  rights of an Allkin model switched on at once, those of any other archive
 *  switched on by hand): each key of the card → the fields of the archive it
 *  brings back, as the archive has them. `allowedAgentIds`, "every agent" and the services
 *  are never among them (a service is replaced on the card, see `services`). */
export const GRANTABLE_RIGHTS: Record<string, readonly (keyof AgentMeta)[]> = {
  system: ["canAdminSystem", "canReadSystem"],
  autoApproveAll: ["autoApproveAll"],
  commands: ["autoApproveCommands"],
  manage: ["canManageAgents"],
  web: ["canBrowseWeb"],
  subagents: ["canUseSubagents"],
  computers: ["canUseComputers", "canUseComputerScreen"],
  browser: ["canUseBrowser", "canActInBrowser"],
  schedule: ["canSchedule"],
};

/** Switched off on the card at first even for an Allkin model: they act
 *  without asking, or on the user's own computer. */
export const RIGHTS_OFF_AT_FIRST = new Set(["autoApproveAll", "commands", "computers"]);

/** The archive opened and checked: its metadata, its role, what it holds. */
export interface AgentArchiveContent {
  zip: AdmZip;
  meta: Partial<AgentMeta> & { name: string };
  claudeMd: string;
  /** The texts of its memory, in order, as the archive holds them. */
  memory: string[];
  /** dependencies.json, read field by field; null in an archive from before it. */
  dependencies: AgentDependencies | null;
  /** The READMEs at its root (a model's: how to use it), by file name. */
  readmes: Partial<Record<(typeof MODEL_README_FILES)[number], string>>;
  avatar: { ext: AvatarExt; data: Buffer } | null;
  banner: { ext: AvatarExt; data: Buffer } | null;
  sessions: number;
  files: number;
  /** What its files (data/) take once decompressed, as the archive declares it. */
  filesBytes: number;
}

/** How large each entry read in full when an archive is opened may be. */
const OPENED_ENTRY_MAX: Record<string, number> = {
  "agent.json": 1024 * 1024,
  "CLAUDE.md": 1024 * 1024,
  "memory.json": 256 * 1024,
  "dependencies.json": 256 * 1024,
  ...Object.fromEntries(MODEL_README_FILES.map((file) => [file, MODEL_README_MAX])),
};

/** The READMEs of a model, in the reader's language when it has one. */
export function localizedReadme(readmes: AgentArchiveContent["readmes"], language: string = currentLanguage()): string {
  const own = `README-${language.toUpperCase()}.md` as (typeof MODEL_README_FILES)[number];
  return (MODEL_README_FILES.includes(own) ? readmes[own] : undefined) ?? readmes["README.md"] ?? "";
}

function rootEntry(entries: AdmZip.IZipEntry[], name: string): AdmZip.IZipEntry | undefined {
  return entries.find((e) => !e.isDirectory && e.entryName === name);
}

function readOpenedEntry(entry: AdmZip.IZipEntry): Buffer {
  if (entry.header.size > (OPENED_ENTRY_MAX[entry.entryName] ?? 0)) {
    throw new Error(t("server.export.invalid.entryTooLarge", { file: entry.entryName }));
  }
  return entry.getData();
}

/** The picture of an archive (avatar, banner), only when it reads as one
 *  within the caps of an uploaded picture (agent-avatar.ts). */
function archivedPicture(entries: AdmZip.IZipEntry[], base: string, maxBytes: number, maxDimension: number): { ext: AvatarExt; data: Buffer } | null {
  for (const ext of ["png", "jpg"] as const) {
    const entry = rootEntry(entries, `${base}.${ext}`);
    if (!entry || entry.header.size > maxBytes) continue;
    try {
      const data = entry.getData();
      const { width, height } = readImageDimensions(data, ext);
      if (width > 0 && height > 0 && width <= maxDimension && height <= maxDimension) return { ext, data };
    } catch {
      // Not a picture: the agent comes without it.
    }
  }
  return null;
}

const SAFE_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const CAPABILITY_ID = /^[a-z]+\.[a-z]+$/;

function boundedText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** dependencies.json, field by field: whatever a crafted file says, the card
 *  shows names and providers, nothing else. */
function parseDependencies(raw: unknown): AgentDependencies | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const items = (value: unknown): Record<string, unknown>[] =>
    (Array.isArray(value) ? value : []).slice(0, 64).filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v));
  const skills: ArchivedSkill[] = [];
  for (const item of items(source.skills)) {
    if (typeof item.id !== "string" || !SAFE_ID.test(item.id) || skills.some((k) => k.id === item.id)) continue;
    const version = boundedText(item.version, 20);
    const name = boundedText(item.name, 100);
    const description = boundedText(item.description, 400);
    const locales = parseSkillLocales(item.locales);
    skills.push({ id: item.id, ...(version ? { version } : {}), ...(name ? { name } : {}), ...(description ? { description } : {}), ...(locales ? { locales } : {}) });
  }
  const services: ArchivedService[] = [];
  for (const item of items(source.services)) {
    if (typeof item.id !== "string" || !SAFE_ID.test(item.id) || services.some((s) => s.id === item.id)) continue;
    const provider = typeof item.provider === "string" && SAFE_ID.test(item.provider) ? item.provider : undefined;
    // The name of an older export (`label`) is not read: only the type is shown.
    const serves = Array.isArray(item.serves) ? item.serves.filter((c): c is string => typeof c === "string" && CAPABILITY_ID.test(c)).slice(0, 8) : [];
    services.push({ id: item.id, ...(provider ? { provider } : {}), ...(serves.length ? { serves } : {}) });
  }
  const engine = source.engine && typeof source.engine === "object" ? (source.engine as Record<string, unknown>) : {};
  const engineProvider = boundedText(engine.provider, 40);
  const engineModel = boundedText(engine.model, 120);
  const allkinVersion = boundedText(source.allkinVersion, 40);
  const exportedAt = typeof source.exportedAt === "string" && !Number.isNaN(Date.parse(source.exportedAt)) ? source.exportedAt : undefined;
  return {
    schemaVersion: 1,
    ...(allkinVersion ? { allkinVersion } : {}),
    ...(exportedAt ? { exportedAt } : {}),
    engine: { ...(engineProvider ? { provider: engineProvider } : {}), ...(engineModel ? { model: engineModel } : {}) },
    skills,
    services,
  };
}

/** The texts of a memory.json, as many as a memory may hold and a little more. */
function archivedMemory(raw: unknown): string[] {
  const entries = raw && typeof raw === "object" && Array.isArray((raw as { entries?: unknown }).entries) ? (raw as { entries: unknown[] }).entries : [];
  return entries
    .slice(0, 200)
    .map((entry) => (entry && typeof entry === "object" && typeof (entry as { text?: unknown }).text === "string" ? ((entry as { text: string }).text).slice(0, 2000) : ""))
    .filter(Boolean);
}

export function openAgentArchive(buffer: Buffer): AgentArchiveContent {
  let zip: AdmZip;
  let entries: AdmZip.IZipEntry[];
  try {
    zip = new AdmZip(buffer);
    entries = zip.getEntries();
  } catch {
    throw new Error(t("server.export.invalid.notZip"));
  }

  // A bomb is never decompressed: what the archive declares decides first
  // (adm-zip never inflates an entry beyond its declared size).
  let declared = 0;
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (entry.header.size > ENTRY_DECLARED_MAX) throw new Error(t("server.export.invalid.tooLarge"));
    declared += entry.header.size;
  }
  if (declared > ARCHIVE_DECLARED_MAX) throw new Error(t("server.export.invalid.tooLarge"));

  const metaEntry = rootEntry(entries, "agent.json");
  if (!metaEntry) throw new Error(t("server.export.invalid.noMeta"));

  let meta: (Partial<AgentMeta> & { name: string }) | undefined;
  const metaBytes = readOpenedEntry(metaEntry);
  try {
    meta = JSON.parse(metaBytes.toString("utf-8"));
  } catch {
    throw new Error(t("server.export.invalid.badJson"));
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || typeof meta.name !== "string" || !meta.name.trim()) {
    throw new Error(t("server.export.invalid.noName"));
  }

  const claudeMdEntry = rootEntry(entries, "CLAUDE.md");
  const claudeMd = claudeMdEntry ? readOpenedEntry(claudeMdEntry).toString("utf-8") : "";
  const parsed = (name: string): unknown => {
    const entry = rootEntry(entries, name);
    if (!entry) return undefined;
    try {
      return JSON.parse(readOpenedEntry(entry).toString("utf-8"));
    } catch {
      return undefined; // unreadable: as if it were not there
    }
  };
  const fileEntries = entries.filter((e) => !e.isDirectory && e.entryName.startsWith("data/"));
  return {
    zip,
    meta,
    claudeMd,
    memory: archivedMemory(parsed("memory.json")),
    dependencies: parseDependencies(parsed("dependencies.json")),
    readmes: Object.fromEntries(
      MODEL_README_FILES.flatMap((file) => {
        const entry = rootEntry(entries, file);
        if (!entry || entry.header.size > MODEL_README_MAX) return [];
        try {
          return [[file, entry.getData().toString("utf-8")]];
        } catch {
          return [];
        }
      }),
    ),
    avatar: archivedPicture(entries, "avatar", MAX_AVATAR_BYTES, MAX_AVATAR_DIMENSION),
    banner: archivedPicture(entries, "banner", MAX_BANNER_BYTES, MAX_BANNER_DIMENSION),
    sessions: entries.filter((e) => !e.isDirectory && e.entryName.startsWith("sessions/")).length,
    files: fileEntries.length,
    filesBytes: fileEntries.reduce((sum, e) => sum + e.header.size, 0),
  };
}

/** What an identity card is drawn from: an archive opened, or an agent of
 *  this machine (`installedAgentCardSource`) — everything but the zip. */
export type AgentCardSource = Omit<AgentArchiveContent, "zip">;

/**
 * An agent of this machine, read as its archive would hold it — its meta (the
 * webhook's token left out, as in an export), role, memory, what it needs,
 * its banner, and the count of its conversations and files — so that the
 * Agent page shows the same identity card as an import (2026-10-28). Its
 * picture is not read: the page has its address. Null for an unknown agent.
 */
export function installedAgentCardSource(agentId: string): AgentCardSource | null {
  const agent = getAgent(agentId);
  if (!agent) return null;
  const readJson = (path: string): unknown => {
    try {
      return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : undefined;
    } catch {
      return undefined;
    }
  };
  const claudeMdPath = agentClaudeMdPath(agentId);
  const files = walk(join(agentDir(agentId), "data")).filter((file) => file.rel.split("/")[0] !== SCREENSHOTS_DIR_NAME);
  const banner = findAgentBanner(agentId);
  return {
    meta: { ...agent, webhookToken: undefined },
    claudeMd: existsSync(claudeMdPath) ? readFileSync(claudeMdPath, "utf-8") : "",
    memory: archivedMemory(readJson(memoryPath(agentId))),
    dependencies: agentDependencies(agent),
    readmes: Object.fromEntries(
      MODEL_README_FILES.flatMap((file) => {
        try {
          return [[file, readFileSync(agentReadmePath(agentId, file), "utf-8").slice(0, MODEL_README_MAX)]];
        } catch {
          return [];
        }
      }),
    ),
    avatar: null,
    banner: banner ? { ext: banner.ext, data: Buffer.alloc(0) } : null,
    sessions: walk(agentSessionsDir(agentId)).length,
    files: files.length,
    filesBytes: files.reduce((sum, file) => sum + file.size, 0),
  };
}

/** What the check of an archive reads (agent-import-check.ts). */
export function archiveCheckInput(opened: AgentArchiveContent): ImportCheckInput {
  return {
    entries: opened.zip.getEntries().map((entry) => ({
      name: entry.entryName,
      size: entry.header.size,
      isDirectory: entry.isDirectory,
      // The Unix mode sits in the high half of the external attributes.
      mode: (entry.attr >>> 16) & 0xffff,
      encrypted: Boolean(entry.header.encrypted),
      read: () => entry.getData(),
    })),
    meta: opened.meta as Record<string, unknown>,
    claudeMd: opened.claudeMd,
    memory: opened.memory,
  };
}

/* What an archive may ask for and never obtains by itself. An archive is a
   file someone hands over: read as it is, it would give birth to an
   administrator that approves its own commands and calls the owner's services
   from its first message. Rights come from the owner — the ones switched on
   on the card of the import (`grant`, GRANTABLE_RIGHTS: on at first for a
   model of Allkin's repositories, off for any other archive), the others from
   the agent's settings once it is imported. */
export const RIGHTS_NEVER_IMPORTED = [
  "canAdminSystem",
  "canReadSystem",
  "canManageAgents",
  "canBrowseWeb",
  "canSchedule",
  "canUseSubagents",
  "canUseComputers",
  "canUseComputerScreen",
  "canUseBrowser",
  "canActInBrowser",
  "autoApproveAll",
  "autoApproveCommands",
  "enabledServiceIds",
  "allowedAgentIds",
  "canTalkToAllAgents",
  "autoApproveFrom",
] as const;

/** The name a skill of the archive is shown under: its own here, else the one
 *  the archive gives in the reader's language, else its id. */
export function archivedSkillName(id: string, archived: ArchivedSkill | undefined): string {
  const local = loadSkill(id);
  if (local) return localizeSkill(local.header, local.manifest.locales).name;
  if (archived?.name) return localizeSkill({ name: archived.name, description: archived.description ?? "" }, archived.locales).name.slice(0, 100);
  return id;
}

/**
 * What the agent will wait for once imported (AgentAwaited): the competences
 * of its archive not installed here, and every service it was allowed — none
 * is granted by an import. A service is known by its provider; one from an
 * archive written before dependencies.json is known only when a connection of
 * the same id exists here.
 */
function awaitedOf(opened: AgentArchiveContent, askedSkills: string[], replaced: ReadonlySet<string> = new Set()): AgentAwaited {
  const deps = opened.dependencies;
  const skills = askedSkills.filter((id) => !loadSkill(id)).map((id) => ({ id, name: archivedSkillName(id, deps?.skills.find((k) => k.id === id)) }));
  const asked = Array.isArray(opened.meta.enabledServiceIds) ? opened.meta.enabledServiceIds.filter((id): id is string => typeof id === "string" && SAFE_ID.test(id)) : [];
  const here = new Map(listServices().map((s) => [s.id, s]));
  const services: NonNullable<AgentAwaited["services"]> = [];
  for (const id of [...new Set(asked)].slice(0, 64)) {
    if (replaced.has(id)) continue;
    const archived = deps?.services.find((s) => s.id === id);
    const provider = archived?.provider ?? here.get(id)?.provider;
    if (!provider) continue;
    services.push({ id, provider, label: serviceTypeLabel(provider) });
  }
  return { ...(skills.length ? { skills } : {}), ...(services.length ? { services } : {}) };
}

export function importAgentArchive(
  buffer: Buffer,
  overrides?: AgentImportOverrides,
  journal?: Record<string, string | number>
): { agent: AgentMeta; withheld: string[]; skillsMissing: string[]; awaited: AgentAwaited } {
  const opened = openAgentArchive(buffer);
  const entries = opened.zip.getEntries();
  const meta = { ...opened.meta };
  const asked = RIGHTS_NEVER_IMPORTED.filter((key) => {
    const value = meta[key];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
  for (const key of RIGHTS_NEVER_IMPORTED) delete meta[key];
  // The rights switched on on the card come back as the archive asked them.
  const wanted = [...new Set(Array.isArray(overrides?.grant) ? overrides.grant.filter((key) => typeof key === "string" && Object.hasOwn(GRANTABLE_RIGHTS, key)) : [])];
  const metaFields = meta as Record<string, unknown>;
  const granted: string[] = [];
  for (const key of wanted) {
    for (const field of GRANTABLE_RIGHTS[key]!) {
      const value = (opened.meta as Record<string, unknown>)[field];
      if (!(Array.isArray(value) ? value.length > 0 : value === true)) continue;
      metaFields[field] = value;
      if (!granted.includes(key)) granted.push(key);
    }
  }
  // Skills travel by id: only those installed here are kept, the others are
  // named in `skillsMissing` so the interface can say so.
  const askedSkills = Array.isArray(meta.skillIds) ? meta.skillIds.filter((id): id is string => typeof id === "string") : [];
  const skillsMissing = askedSkills.filter((id) => !loadSkill(id));
  meta.skillIds = installedSkillIds(askedSkills);
  // The services replaced on the card (2026-11-21): the owner chose, for one
  // the archive names, a connection of this machine — given to the agent,
  // the one way an import grants a service. A choice that names nothing here
  // is dropped; the service is then awaited like the others.
  const archivedServices = new Set(Array.isArray(opened.meta.enabledServiceIds) ? opened.meta.enabledServiceIds.filter((id): id is string => typeof id === "string") : []);
  const connections = new Set(listServices().map((service) => service.id));
  const replacements = Object.entries(overrides?.services && typeof overrides.services === "object" ? overrides.services : {}).filter(
    ([from, to]) => typeof to === "string" && archivedServices.has(from) && connections.has(to),
  );
  const linked = [...new Set(replacements.map(([, to]) => to))];
  // Worked out here, whatever the archive itself says it waits for.
  const awaited = awaitedOf(opened, askedSkills, new Set(replacements.map(([from]) => from)));
  meta.awaited = awaited;
  if (linked.length) meta.enabledServiceIds = linked;
  // A pre-approved SSH pattern follows its service to the connection chosen.
  if (Array.isArray(meta.autoApproveCommands) && replacements.length) {
    const to = new Map(replacements);
    meta.autoApproveCommands = meta.autoApproveCommands.map((pattern) =>
      typeof pattern === "string" ? pattern.replace(/^ssh:(\S+)/, (match, id: string) => (to.has(id) ? `ssh:${to.get(id)}` : match)) : pattern,
    );
  }
  let claudeMd = opened.claudeMd;
  if (overrides) {
    const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
    const flag = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
    // Typed in the assistant: the rule on names applies.
    if (str(overrides.name)?.trim()) meta.name = checkAgentName(overrides.name!);
    if (str(overrides.description) !== undefined) meta.description = overrides.description;
    if (str(overrides.categoryId) !== undefined) meta.categoryId = overrides.categoryId || undefined;
    for (const key of ["canAdminSystem", "canReadSystem", "canManageAgents", "canTalkToAgents", "showAgentExchanges", "canBrowseWeb"] as const) {
      const value = flag(overrides[key]);
      if (value !== undefined) meta[key] = value;
    }
    if (str(overrides.claudeMd)?.trim()) claudeMd = overrides.claudeMd!;
    if (str(overrides.accountId) !== undefined) meta.accountId = overrides.accountId || undefined;
  }
  // An account of another machine names nothing here: the agent runs on the
  // one in use, pinned like a new agent would be.
  if (meta.accountId && !getAiAccount(meta.accountId)) delete meta.accountId;
  if (!meta.accountId && readConfig().activeAccountId) meta.accountId = readConfig().activeAccountId;

  const agent = restoreAgent({ meta, claudeMd, journal: {
      ...journal,
      ...(linked.length ? { servicesLinked: linked.length } : {}),
      ...(granted.length ? { rightsGranted: granted.join(" ") } : {}),
    },
  });
  const withheld = asked.filter((key) => {
    const value = agent[key];
    return Array.isArray(value) ? value.length === 0 : !value;
  });

  // Its READMEs (a model's): kept in its folder, carried by its next export.
  for (const [file, text] of Object.entries(opened.readmes)) {
    if (text?.trim()) writeFileSync(agentReadmePath(agent.id, file as (typeof MODEL_README_FILES)[number]), text, { mode: 0o600 });
  }

  // Its picture and banner, checked when the archive was opened.
  if (opened.avatar) writeAgentAvatar(agent.id, opened.avatar.ext, opened.avatar.data);
  if (opened.banner) writeAgentBanner(agent.id, opened.banner.ext, opened.banner.data);

  const delegationsEntry = entries.find((e) => e.entryName === "delegations.jsonl");
  if (delegationsEntry) writeFileSync(delegationLogPath(agent.id), delegationsEntry.getData(), { mode: 0o600 });

  const flagsEntry = entries.find((e) => e.entryName === "flags.json");
  if (flagsEntry) writeFileSync(flagsPath(agent.id), flagsEntry.getData(), { mode: 0o600 });

  // A memory goes into a prompt: read through the same rules as anything
  // written to one (agent-memory.ts), never copied as it comes.
  const memoryEntry = entries.find((e) => e.entryName === "memory.json");
  if (memoryEntry && memoryEntry.header.size <= OPENED_ENTRY_MAX["memory.json"]!) {
    try {
      importMemory(agent.id, JSON.parse(memoryEntry.getData().toString("utf-8")));
    } catch {
      // An unreadable memory: the agent comes without one.
    }
  }

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (entry.entryName.startsWith("sessions/")) {
      writeGuardedEntry(entry, agentSessionsDir(agent.id), "sessions/");
    } else if (entry.entryName.startsWith("data/")) {
      writeGuardedEntry(entry, join(agentDir(agent.id), "data"), "data/");
    }
  }

  return { agent, withheld, skillsMissing, awaited: agent.awaited ?? {} };
}
