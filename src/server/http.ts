import { fetchAvatarPicture, listAvatarLibraries } from "../avatars-repo.js";
import { createRequire } from "node:module";
import { migrateRelations } from "../relations-migration.js";
import { ClaudeLoginError, startClaudeLogin, submitClaudeLoginCode } from "./claude-login.js";
import { SHARE_SCOPE } from "../share.js";
import { activeRules, missingRuleSections, removeCustomRules, RULES_OVERRIDE_PATH, saveCustomRules } from "../prompt-templates.js";
import { createServer as createHttpServer , type IncomingMessage } from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { ZipArchive } from "archiver";
import { ArchiveListingError, listArchive } from "../archive-listing.js";
import { ARCHIVE_FORMATS, ArchiveError, createArchive, extractArchive, type ArchiveFormat } from "../agent-archive.js";
import { parse as parseCookie, serialize as serializeCookie } from "cookie";
import { WebSocketServer, type WebSocket } from "ws";
import {
  ALLKIN_DIR,
  CONFIG_PATH,
  FIRST_LOGIN_PASSWORD_PATTERN,
  validateUserName,
  configExists,
  readConfig,
  writeConfig,
  DEFAULT_WEB_HOST,
  DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES,
  DEFAULT_WEB_PORT,
  PLUGINS_DIR,
  UPLOADS_DIR,
  type AllkinConfig, validateLoginName, effectiveLoginName } from "../config.js";
import { messageFiles, stageAttachments } from "../attachments.js";
import {
  archiveSession,
  createAgent,
  duplicateAgent,
  createSession,
  deleteSessionPermanently,
  AGENT_DESCRIPTION_MAX,
  agentMetaPath,
  getAgent,
  isValidId,
  reactivateSession,
  readDelegationRecords,
  readFlags,
  toggleFlag,
  listAgents,
  listSessions,
  renameSession,
  SESSION_TITLE_MAX,
  readAgentClaudeMd,
  removeAgent,
  resolveSessionFilePath,
  updateAgent,
  writeAgentClaudeMd,
  type AgentMeta,
  type CreateAgentInput,
} from "../agents-store.js";
import type { ContextRefusal } from "../context-usage.js";
import { listModels, resetModelCatalog } from "../models-catalog.js";
import { clampSubagents, resolveRights } from "../agent-rights.js";
import {
  addMemory,
  clearMemory,
  forgetMemory,
  isUserScope,
  markMemorySeen,
  memoryCap,
  MemoryError,
  memoryUsed,
  readMemory,
  updateMemory,
  USER_MEMORY_SCOPE,
} from "../agent-memory.js";
import { scheduleMemoryReview } from "../memory-review.js";
import { searchConversations, sessionTitleOf } from "../conversation-search.js";
import { DEFAULT_LANGUAGE, LANGUAGES, isLanguage, resolveLanguage, systemLanguage } from "../language.js";
import { forgetLanguage, languageOfHeader, t, tn, withLanguage, currentLanguage, type MessageKey } from "../i18n.js";
import {
  buildAgentCommand,
  buildMissionCommand,
  createCronJob,
  CrontabError,
  deleteCronJob,
  deleteCronJobs,
  listCronJobs,
  parseAgentCommand,
  parseMissionCommand,
  updateCronJob,
  validateSchedule,
  viewCronJob,
  type CronJob,
} from "../crontab-store.js";
import {
  createEventTrigger,
  deleteEventTriggers,
  getEventTrigger,
  isEventTriggerId,
  isWebhookTrigger,
  isHaTrigger,
  isHaService,
  listEventTriggers,
  newWebhookKey,
  rotateTriggerWebhook,
  TriggerError,
  updateEventTrigger,
  type EventTrigger,
} from "../event-triggers-store.js";
import { actionTriggerTypes } from "../journal-events.js";
import { eventTriggerStatus, forgetEventTrigger, onActionsChanged } from "./actions.js";
import { describeSchedule, nextRuns, oneShotDate } from "../cron-schedule.js";
import { appendHistoryEvent, readHistory } from "../history.js";
import { parseTypedCommand } from "../engine-commands.js";
import { parseGoalCommand, type GoalCommand } from "../goals-store.js";
import type { GoalRefusal } from "../goal-tool.js";
import { GoalError, type GoalRunner } from "./goals.js";
import { CAPABILITY_IDS, capableProviderIds, isCapabilityId, modelChoice, providerFor, resolveCapability, servedCapabilities, type CapabilityId } from "../capabilities/index.js";
import { SpeechError, speechProviderFor } from "../speech/index.js";
import { capableServices, pluginService } from "../service-capabilities.js";
import {
  RESTORE_MAX_BYTES,
  RestoreError,
  applyUpload,
  discardUpload,
  inspectUpload,
  receiveChunk,
  restoreProgress,
  uploadedBytes,
} from "./restore.js";
import {
  ProfileError,
  beginImportedProfile,
  createEmptyProfile,
  deleteProfile,
  duplicateProfile,
  listProfiles,
  pendingSwitch,
  profileJob,
  renameProfile,
  requestSwitch,
} from "../profiles.js";
import {
  createDataDir,
  createUploadDir,
  saveDataUpload,
  statDataEntry,
  DataPathError,
  dataErrorText,
  transferDataEntry,
  deleteDataEntries,
  deleteDataEntryAsync,
  emptyTrash,
  listDataEntries,
  recentDataEntries,
  resolveDataPath,
  TRASH_DIR_NAME,
  trashRelativePath,
  UPLOAD_DIR_NAME,
  writeDataFile,
  adminPlace,
  writeMachineFileAsRoot,
} from "../agent-data.js";
import { adminAvailable, AdminError, adminReadError, adminReadStream, adminRun } from "../allkin-admin.js";
import { isMailbox } from "../mail-watch.js";
import { readHouse } from "../ha-house.js";
import { HaError } from "../ha-websocket.js";
import { syncHaWatchSoon } from "../ha-watch.js";
import {
  createService,
  getService,
  accountOf,
  linkedServices,
  requestedScopes,
  isValidServiceId,
  listServices,
  PROVIDER_PRESETS,
  removeService,
  updateService,
  type CreateServiceInput,
  editService,
  probeService,
  type ServiceConnection,
  liveTestService,
  setServicePaused,
  SSH_HOST_KEY_PATTERN,
} from "../services-store.js";
import { generateEd25519 } from "../ssh-keys.js";
import { sshPublicKeyOf } from "../ssh-transport.js";
import { recordServiceCall, serviceUsage } from "../service-usage.js";
import { createCategory, listCategories, removeCategory, updateCategory } from "../categories-store.js";
import { cpus as osCpus, homedir, hostname as osHostname, loadavg, userInfo } from "node:os";
import { ensurePluginAgent, pluginAgentId, pluginAgentReady, removePluginAgent, syncPluginAgents } from "./plugin-agents.js";
import { compareVersions } from "../plugins-store.js";
import { installedSkillIds, isValidSkillId, listSkills, loadSkill, localizedSkillReadmePath, localizeSkill, SkillError, type LoadedSkill } from "../skills-store.js";
import { emptySkillSync, ensureSkillsInstalled, fetchSkillCatalogue, fetchSkillCatalogueIcon, fetchSkillCatalogueReadme, syncSkillsFromCatalogue, type SkillSync } from "../skills-repo.js";
import { HomeLayoutError, readHomeLayout, resetHomeLayout, writeHomeLayout } from "../home-layout.js";
import { SystemMenuError, readSystemMenu, resetSystemMenu, writeSystemMenu } from "../system-menu.js";
import { testEngine } from "../engine-test.js";
import {
  activateAiAccount,
  configForAccount,
  configForDraft,
  migrateAccounts,
  addAiAccount,
  AiAccountError,
  getAiAccount,
  listAiAccounts,
  recordAccountTest,
  removeAiAccount,
  updateAiAccount,
  upsertProviderAccount,
  dropEmptyAccounts,
} from "../ai-accounts.js";
import { accountStatuses } from "../account-status.js";
import { registerShortcutRoutes } from "./shortcut-routes.js";
import { readMachineAccount, testAccountConnection } from "../anthropic-account.js";
import { clearPluginUpdateNotifications, ignorePluginUpdate, ignoredPluginUpdate, notifyPluginUpdates, recordSkillUpdates, startPluginUpdateWatch } from "../plugin-update-watch.js";
import { listWorkspaces, removeWorkspace, renameWorkspace, saveWorkspace, setWorkspaceAutoSave } from "../workspaces-store.js";
import { forgetOpenTabs, readOpenTabs, writeOpenTabs } from "../open-tabs-store.js";
import { provisionBundledPlugins, reinstallBundledPlugin } from "../bundled-plugins.js";
import {
  addNotification,
  listNotifications,
  markNotificationsRead,
  onNotificationsChanged,
  removeNotifications,
  unreadNotificationCount,
} from "../notifications-store.js";
import {
  avatarExtForMimeType,
  findAgentAvatar,
  findAgentBanner,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_DIMENSION,
  MAX_BANNER_BYTES,
  MAX_BANNER_DIMENSION,
  readImageDimensions,
  removeAgentAvatar,
  removeAgentBanner,
  writeAgentAvatar,
  writeAgentBanner,
  findUserAvatar,
  writeUserAvatar,
  removeUserAvatar,
  type AvatarExt,
  AvatarImageError,
} from "../agent-avatar.js";
import {
  emptyTotals,
  mergeByModel,
  mergeTotals,
  readAgentUsage,
  readSessionUsage,
  readUsageLedger,
  todayKey,
  tokenVolume,
  UNTRACKED_ACCOUNT,
  USAGE_RELIABLE_SINCE,
  usageByEngine,
  usageBySession,
  type AgentUsage,
  type TokenCounters,
  type UsageTotals,
} from "../usage-store.js";
import { generateClaudeMd } from "../prompt-generator.js";
import { markRead, unreadBySession, unreadCount } from "../read-state.js";
import { backupSummary, readLastBackup, streamBackup } from "./backup.js";
import { autoBackupPath, autoBackupStatus, runAutoBackup } from "./auto-backup.js";
import { applyRetention } from "./retention.js";
import {
  exportJournal,
  isJournalId,
  journalMarks,
  JOURNAL_ACTOR_KINDS,
  JOURNAL_CATEGORIES,
  JOURNAL_LEVELS,
  logEvent,
  onJournalEntry,
  plainText,
  pruneJournal,
  readJournal,
  journalTypeCounts,
  summarizeJournal,
  verifyJournal,
  currentActor,
  withActor,
  type JournalActor,
  type JournalLevel,
  type JournalQuery,
  type JournalTarget,
} from "../journal.js";
import { describeUserAgent } from "../user-agent.js";
import { forgetSocket as forgetComputerSocket, getComputer, handleComputerSocketMessage, listComputers, onComputersChanged } from "./computers.js";
import { cleanComputerText } from "../computers-protocol.js";
import { registerBrowserRoutes } from "./browser-routes.js";
import { journalSettingsChange } from "../settings-journal.js";
import { accountState, startLink, pollLink, disconnect as disconnectAllkinAccount, refreshAccount, hasSubscriberAccess, AllkinAccountError } from "../allkin-account.js";
import {
  addMissionFile,
  appendMissionHistory,
  createMission,
  deleteMission,
  ensureMissionFileDir,
  listMissionHistory,
  listMissions,
  migrateNotepad,
  MissionError,
  missionFilePath,
  readMission,
  removeMissionFile,
  removeMissionHistoryEntry,
  clearMissionHistory,
  summarize,
  updateMission,
  type Mission,
  type MissionPatch,
} from "../missions-store.js";
import { formSchemas, MissionFormError, normalizeForm } from "../mission-forms.js";
import { agentExportSummary, archiveCheckInput, importAgentArchive, openAgentArchive, streamAgentExport, type AgentImportOverrides } from "./agent-export.js";
import { checkAgentArchive } from "../agent-import-check.js";
import { registerAgentImportRoutes } from "./agent-import.js";
import { afterMissionSent, missionActions, MissionSendError, prepareMission, removeMissionActions, setMissionBroadcast, stageMissionLegs } from "./missions.js";
import {
  PASSWORD_RULES,
  PIN_LENGTH,
  PIN_RULES,
  hashSecret,
  validatePassword,
  validatePin,
  verifySecret,
} from "./auth.js";
import { PIN_MAX_ATTEMPTS, createAuthStore, idleTimeoutMs } from "./session-store.js";
import { checkPreferences, forgetPreferences, preferences } from "../preferences.js";
import {
  MAX_UPLOAD_BYTES,
  actionWebhookPath,
  ensureWebhookToken,
  registerWebhookRoutes,
  revokeWebhookToken,
  rotateWebhookToken,
  webhookPath,
} from "./webhook.js";
import { createHtmlPreview, PREVIEW_EXTENSIONS, PREVIEW_ROUTE } from "./html-preview.js";
import { registerAgentAuditRoutes } from "./agent-audit.js";
import { createFolderWatches } from "./folder-watch.js";
import { clearWorkFile, createWorkFiles, getWorkFile, setWorkFile, WorkFileError } from "./work-file.js";
import { registerMachineRoutes } from "./machine-routes.js";
import { registerNetworkRoutes } from "./network.js";
import { registerUpdatesRoutes } from "./updates-routes.js";
import { registerSshRoutes } from "./ssh-routes.js";
import { registerSystemRoutes } from "./system-routes.js";
import { registerHomeRoutes } from "./home-routes.js";
import { cpuUsagePercent, diskInfo, memoryInfo, sampleSpecificPids } from "../system-stats.js";
import { lancerScript, arreterScript, ScriptError, type ScriptPret } from "../script-run.js";
import { argsHistory, forgetArgs, rememberArgs, ScriptArgsError, splitArguments } from "../script-args.js";
import { countMessages, countRemainingTasks } from "./home-stats.js";
import { setSystemPassword, systemUserName } from "../system-password.js";
import {
  isNativePlugin,
  isValidPluginId,
  NATIVE_PLUGIN_IDS,
  listPlugins,
  loadPlugin,
  pluginDataDir,
  pluginWebPort,
  PLUGIN_PERMISSIONS,
  PLUGIN_UI_API_VERSION,
  PluginError,
  publicValues,
  savePluginSettings,
  serviceBlockers,
  uiBlockers,
  PLUGIN_UI_FILE_TYPES,
  isSafePluginFilePath,
  type LoadedPlugin,
  localizeManifest,
  localizedReadmePath,
} from "../plugins-store.js";
import {
  pluginServiceStatus,
  readPluginLogTail,
  restartPluginService,
  startPluginService,
  stopAllPluginServices,
  stopPluginService,
} from "./plugin-services.js";
import {
  fetchCatalogueIcon,
  fetchCatalogueReadme,
  fetchCatalogueAgentArchive,
  fetchCatalogueAgentIcon,
  fetchCatalogueAgentReadme,
  fetchPluginCatalogue,
  installPluginFromCatalogue,
  missingDependencies,
  pluginsRepoUrl,
  uninstallPlugin,
  type CatalogueReadStep,
  type InstallStep,
  type PluginCatalogueEntry,
} from "../plugins-repo.js";
import { isPluginWebPath, proxyPluginRequest, proxyPluginUpgrade, resolvePluginTarget } from "./plugin-proxy.js";
import { checkForUpdate, readUpdateState, startUpdate, localVersion } from "./updater.js";
import { PENDING, readValidation } from "../validation-status.js";
import { AllkinFsError, listAllkinEntries, resolveAllkinPath } from "./allkin-fs.js";
import { ensurePrivateDir } from "../private-dir.js";
import { clearWorkFolder, getComputerFolder, getWorkFolder, listWorkFolderChoices, recentWorkFolders, setComputerFolder, setWorkFolder, WorkFolderError } from "../work-folder.js";
import { computerFolderRefusal } from "../computer-folder.js";
import { ALLKIN_SCOPE, allkinLock, allkinReadOnly, allkinRefusal, systemRefusesReading, type AllkinLock } from "../allkin-files.js";
import { readDistributionConfig, requiresActivation, syncsSystemPassword, usesUserApiKey } from "../distribution.js";
import { TERMS_VERSION, acceptsCurrentTerms, pendingTerms, termsAcceptance } from "../terms.js";
import {
  activeProvider,
  PROVIDER_BASE_URLS,
  PROVIDER_IDS,
  usesCompatibleEngine,
  type EngineConfig,
  type ProviderId,
} from "../config.js";
import { retireFormerRepos, retirePageAgent, retirePlugins, retireSystemAgents } from "../retired.js";
import { syncAgentWorkshop, syncAgentWorkshops } from "../agent-workshop.js";
import { addRepo, builtinRepos, isValidRepoId, listExtraRepos, removeAgentRepo, removeRepo, RepoError, repoValidates, type RepoSource } from "../repos.js";
import { buildFastCard, stageArchive } from "./agent-import.js";
import {
  externalServiceDir,
  externalServiceInfo,
  externalServiceReadme,
  loadExternalServices,
  loadLocalServices,
} from "../services-repo.js";
import { isStarterRole, listStarterDefinitions, starterDefinition } from "../starter-roles.js";
import { verifyActivationCode } from "./reference-server.js";

import { pendingAgentId, renameAgentId } from "../agent-rename.js";
import { AgentDisabledError, AgentsPausedError, type AgentActivityStatus, type AgentSupervisor, type ApprovalRemember } from "./supervisor.js";
import type { FormValues } from "../form-tool.js";

const COOKIE_NAME = "allkin_session";
/** Cookie « appareil mémorisé ». Ne donne accès à rien seul : il autorise
 *  uniquement à présenter un code PIN (voir server/session-store.ts). */
const DEVICE_COOKIE_NAME = "allkin_device";
/** Garde-fou sur ce qu'un champ de formulaire peut renvoyer au modèle. */
const MAX_FORM_VALUE_LENGTH = 20_000;
/** Longueur du fil « Activité récente » de l'accueil — voir recentActivity. */
const MAX_ACTIVITY_ENTRIES = 8;
const isCompiled = import.meta.url.endsWith(".js");
const OOXML_DIST_DIR = dirname(createRequire(import.meta.url).resolve("@silurus/ooxml/docx"));
const WEB_DIR = fileURLToPath(new URL(isCompiled ? "../../web" : "../../web", import.meta.url));


/* Langues pour lesquelles une traduction du README peut exister. Le fichier
   sans suffixe est le repli, toujours présent. */
const README_LANGS = new Set(["fr", "es", "de", "en"]);

/** Extensions d'image qu'un README peut afficher, avec leur type MIME. */
const README_IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

interface ClientAttachment {
  id: string;
  filename: string;
  mimeType: string;
}

/** Une ligne du fil « Activité récente » de l'accueil (voir recentActivity). */
interface ActivityEntry {
  agentId: string;
  name: string;
  kind: "error" | "awaiting" | "unread";
  /** ISO 8601, ou null quand l'agent n'a aucune session horodatée. */
  at: string | null;
  /** kind="unread" seulement : nombre de messages non lus. */
  count?: number;
  /** kind="error" seulement : le message d'erreur, affiché en infobulle. */
  message?: string;
}

/**
 * What the pages of Allkin may load and run. Scripts come from Allkin only —
 * none written in the page, no `javascript:` address, no handler in an
 * attribute: a text that slips markup into the page (an agent's message, a
 * README) finds nothing to run it. Styles written in place stay allowed (the
 * interface positions menus that way), pictures and connections stay open (a
 * plugin of the interface shows remote pictures and talks to its service).
 * Only Allkin frames Allkin.
 */
/* Two sites of the distribution are shown inside Allkin, each in its tab
   (web/forum.js): the community's (the forum, `support.communityUrl`) and
   the documentation (`support.docsUrl`, since 2026-11-23). Their origins are
   the only other places a frame may come from. Read once, at start, like the
   rest of the distribution. */
function supportFrameOrigins(): string {
  const { communityUrl, docsUrl } = readDistributionConfig().support;
  const origins = new Set<string>();
  for (const url of [communityUrl, docsUrl]) {
    if (!url) continue;
    try {
      const origin = new URL(url).origin;
      if (/^https?:\/\//.test(origin)) origins.add(origin);
    } catch {
      // Not an address: no frame for it.
    }
  }
  return [...origins].join(" ");
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // WebAssembly compiled from Allkin's own files (the viewer of Office documents), never eval.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss: https:",
  "worker-src 'self' blob:",
  `frame-src 'self' blob: ${supportFrameOrigins()}`.trimEnd(),
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");

/* Not on the web page of a plugin (/plugins/<id>/web/): it is another
   application, proxied, which comes with its own headers. */
/** What an approval card sends beyond yes or no, kept to its two known fields. */
function readApprovalRemember(value: unknown): ApprovalRemember {
  if (!value || typeof value !== "object") return {};
  const { session, pattern } = value as Record<string, unknown>;
  return {
    ...(session === true ? { session: true } : {}),
    ...(typeof pattern === "string" ? { pattern } : {}),
  };
}

function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  if (!isPluginWebPath(req.url)) {
    res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=15552000");
  }
  next();
}

/**
 * Is this request sent by a page of Allkin itself? The session cookie is
 * SameSite=Lax, which stops another *site* — not another page of the same
 * machine (another port, a sibling sub-domain), which a browser treats as the
 * same site. So the origin is checked, for whatever changes something and for
 * every WebSocket.
 *
 * Sec-Fetch-Site is the browser's own answer, and it does not depend on what a
 * proxy did to the Host header — but it is only sent over HTTPS or to
 * localhost. Otherwise Origin is compared with the address the request was
 * sent to, and with ALLKIN_PUBLIC_URL. A request without either header does
 * not come from a browser page (a script, curl): the session decides alone.
 */
function isOwnOrigin(req: IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site === "same-origin" || site === "none") return true;
  if (typeof site === "string") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false; // "null": a sandboxed frame, a local file
  }
  const expected = [req.headers.host, req.headers["x-forwarded-host"]].flat().filter(Boolean);
  const publicUrl = process.env.ALLKIN_PUBLIC_URL?.trim();
  if (publicUrl) {
    try {
      expected.push(new URL(publicUrl).host);
    } catch {
      // A badly written address allows nothing more.
    }
  }
  return expected.includes(host);
}

/** Who asks, for the journal: the owner (or someone signing in) and what the
 *  request says of the device — never more than the address and the names of
 *  the system and the browser. */
function actorOfRequest(req: Request): JournalActor {
  return { kind: "user", ...(req.ip ? { ip: req.ip } : {}), ...describeUserAgent(req.headers["user-agent"] ?? "") };
}

/* The webhook is the one route another origin may post to: it has no session,
   its token is its key. */
function refuseForeignOrigin(req: Request, res: Response, next: NextFunction): void {
  const changes = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
  if (changes && !req.path.startsWith("/api/webhook/") && !isOwnOrigin(req)) {
    logEvent("security.origin.refused", {
      actor: actorOfRequest(req),
      data: {
        method: req.method,
        path: req.path,
        origin: typeof req.headers.origin === "string" ? req.headers.origin : null,
      },
    });
    res.status(403).json({ error: t("http.common.foreignOrigin") });
    return;
  }
  next();
}


/** A pasted secret (key, token), with the whitespace a terminal inserts when a
 *  long line wraps removed. Nothing else is judged: the connection attempt is
 *  the only test of a secret. */
const secretText = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, "") : "");

/* What a browser may open in place when it is sent to a stored file: pictures
   that carry no script, PDF, sound, video and plain text. Everything else —
   HTML and SVG first — is a download. */
const INLINE_SAFE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico",
  ".pdf",
  ".mp3", ".wav", ".ogg", ".oga", ".opus", ".m4a", ".aac", ".flac", ".weba", ".mp4", ".webm", ".mov",
  ".txt", ".log", ".md", ".csv", ".json",
]);

/** What a browser would run as a script, a module, a worker or a stylesheet. */
const SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".css", ".wasm", ".json5", ".jsonp"]);

/** For a picture of a repository served on Allkin's address: opened in a tab,
 *  it is a document without an origin that loads and runs nothing. */
const INERT_DOCUMENT_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

/**
 * Sends a file of an agent or of ~/.allkin. Those files are written by agents
 * and dropped by webhooks, and they are served on Allkin's own origin: an HTML
 * or SVG file opened in place would run its scripts with the owner's session.
 * So the type is never guessed, only harmless types open in the browser, and
 * the rest comes as a download inside a sandbox. A fetch() or an <img> of the
 * interface reads the content either way.
 *
 * dotfiles:"allow" — express would otherwise refuse any path that goes
 * through a hidden folder, and ~/.allkin is one.
 */
function sendStoredFile(res: Response, filePath: string, forceDownload: boolean): void {
  const headers: Record<string, string> = { "X-Content-Type-Options": "nosniff" };
  // A stored script never leaves with the type of a script: the pages' policy
  // lets a page load scripts from Allkin's own address, and a file an agent
  // wrote is at that address. As plain text — with nosniff above — no page
  // can run it, and whoever reads it (the editor, a download) loses nothing.
  if (SCRIPT_EXTENSIONS.has(extname(filePath).toLowerCase())) headers["Content-Type"] = "text/plain; charset=utf-8";
  const done = (error?: Error) => {
    if (error) storedFileFailed(res, error);
  };
  if (forceDownload || !INLINE_SAFE_EXTENSIONS.has(extname(filePath).toLowerCase())) {
    headers["Content-Security-Policy"] = "sandbox; default-src 'none'";
    res.download(filePath, basename(filePath), { dotfiles: "allow", headers }, done);
  } else {
    // Shown in place, in a tab or in a frame of the interface: the policy of
    // the pages has nothing to say about a picture or a PDF, and would stop
    // the browser's own PDF viewer.
    headers["Content-Security-Policy"] = "frame-ancestors 'self'";
    res.sendFile(filePath, { dotfiles: "allow", headers }, done);
  }
}

/** The status of an error of the disk: a path refused by Allkin is 400, a
 *  refusal of the system 403, a missing item 404, anything else `fallback`. */
function fileErrorStatus(error: unknown, fallback: number): number {
  if (error instanceof DataPathError || error instanceof AllkinFsError) return 400;
  const { code, status } = (error ?? {}) as NodeJS.ErrnoException & { status?: unknown };
  // ENOSUDO: sudo refused "Edit as root" (allkin-admin.ts); EROFS: a read-only disk.
  if (code === "EACCES" || code === "EPERM" || code === "ENOSUDO" || code === "EROFS") return 403;
  if (code === "ENOENT" || code === "ENOTDIR") return 404;
  if (code === "EISDIR" || code === "ESPECIAL") return 400;
  return typeof status === "number" && status >= 400 && status < 600 ? status : fallback;
}

/** What an error of the disk says to the user: a refusal of the system and a
 *  missing item in their words, anything else as it came (dataErrorText). */
function fileErrorText(error: unknown): string {
  const { code, status } = (error ?? {}) as NodeJS.ErrnoException & { status?: unknown };
  if (code === "ENOENT" || code === "ENOTDIR" || status === 404) return t("http.files.notFound");
  if (code === "EISDIR") return t("http.files.isFolder");
  return dataErrorText(error);
}

/**
 * A stored file that could not be sent says why — a file the user Allkin runs
 * as may not read is refused (403), not missing — unless its content had
 * started to flow or the browser went away. Never silent: a request left
 * without an answer would load forever.
 */
function storedFileFailed(res: Response, error: NodeJS.ErrnoException): void {
  if (res.headersSent || error.code === "ECONNABORTED" || error.syscall === "write") return;
  // What was set for the file has no place on the error.
  for (const name of ["Content-Disposition", "Content-Security-Policy", "Content-Type", "Content-Length", "Cache-Control", "Last-Modified", "ETag", "Accept-Ranges"]) {
    res.removeHeader(name);
  }
  res.status(fileErrorStatus(error, 500)).json({ error: fileErrorText(error) });
}

/**
 * A file of the machine opened as root ("Edit as root", allkin-admin.ts) that
 * Allkin's user may not read: read through sudo, on the place root sees, and
 * sent as sendStoredFile sends one — harmless types in place, the rest a
 * download in a sandbox —, never kept by the browser.
 */
async function sendFileAsRoot(res: Response, filePath: string, forceDownload: boolean): Promise<void> {
  const place = await adminPlace(filePath);
  const info = await adminRun<{ type: string }>("stat", [place]);
  if (info.type === "dir") throw new AdminError(place, "EISDIR");
  if (info.type !== "file") throw new AdminError(place, "ESPECIAL");
  const inline = !forceDownload && INLINE_SAFE_EXTENSIONS.has(extname(place).toLowerCase());
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", inline ? "frame-ancestors 'self'" : "sandbox; default-src 'none'");
  res.setHeader("Cache-Control", "no-store");
  if (!inline) res.attachment(basename(place));
  res.type(extname(place) || "application/octet-stream");
  await new Promise<void>((done) => {
    const child = adminReadStream(place);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString("utf8");
    });
    child.stdout.pipe(res, { end: false });
    // The browser went away: the read stops with it.
    res.on("close", () => {
      if (child.exitCode === null) child.kill();
    });
    child.on("error", (error) => {
      storedFileFailed(res, new AdminError(error.message, "ENOSUDO"));
      done();
    });
    child.on("close", (status) => {
      if (status === 0) res.end();
      else if (!res.headersSent) storedFileFailed(res, adminReadError(stderr, status));
      else res.destroy();
      done();
    });
  });
}

function resolveAttachmentPath(agentId: string, sessionId: string, attachment: ClientAttachment): string {
  return join(UPLOADS_DIR, agentId, sessionId, attachment.id, basename(attachment.filename));
}

/**
 * Ce qu'un navigateur renvoie pour un formulaire, ramené à des valeurs
 * scalaires bornées. null = annulation. Les clés inattendues passent telles
 * quelles — l'agent saura les ignorer —, mais ni objet ni tableau ne peuvent
 * se glisser dans la réponse remise au modèle.
 */
function sanitizeFormValues(raw: unknown): FormValues | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const values: FormValues = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.length > 64) continue;
    if (typeof value === "string") values[key] = value.slice(0, MAX_FORM_VALUE_LENGTH);
    else if (typeof value === "number" && Number.isFinite(value)) values[key] = value;
    else if (typeof value === "boolean") values[key] = value;
  }
  return values;
}

/**
 * Origine à utiliser pour le redirect_uri OAuth. ALLKIN_PUBLIC_URL (si défini)
 * prime sur l'origine de la requête : nécessaire dès que le serveur est
 * joignable par plusieurs adresses (IP Tailscale vs hostname MagicDNS,
 * reverse proxy TLS...), car le redirect_uri envoyé au fournisseur doit
 * correspondre EXACTEMENT à celui enregistré côté fournisseur, quelle que
 * soit l'URL utilisée par le navigateur pour joindre l'app.
 */
function resolveOAuthRedirectUri(req: Request): string {
  const publicUrl = process.env.ALLKIN_PUBLIC_URL?.trim().replace(/\/+$/, "");
  const origin = publicUrl || `${req.protocol}://${req.get("host")}`;
  return `${origin}/api/services/oauth/callback`;
}

/** The current calendar month, at the machine's time, out of the days kept. */
function monthTotals(byDay: Record<string, UsageTotals>): UsageTotals {
  const month = todayKey().slice(0, 7);
  const totals = emptyTotals();
  for (const [day, dayTotals] of Object.entries(byDay)) if (day.startsWith(month)) mergeTotals(totals, dayTotals);
  return totals;
}

/**
 * What each AI account consumed, every agent together: today, this month and
 * over the days kept (usage-store.ts, `byAccount`). The accounts of the
 * Settings come first, in their order, even one that has not been used yet;
 * then those that are gone, named as their last turn named them; then the
 * turns from before accounts were recorded (`id` UNTRACKED_ACCOUNT, no name).
 * Tokens as Allkin counted them: what the provider itself says of an account
 * is another route (/api/account-status).
 */
function rollUpAccounts(usages: AgentUsage[]) {
  const today = todayKey();
  const month = today.slice(0, 7);
  const rows = new Map<string, { provider: string | null; label: string | null; today: UsageTotals; month: UsageTotals; total: UsageTotals; lastDay: string | null }>();
  const rowOf = (id: string) => {
    let row = rows.get(id);
    if (!row) {
      row = { provider: null, label: null, today: emptyTotals(), month: emptyTotals(), total: emptyTotals(), lastDay: null };
      rows.set(id, row);
    }
    return row;
  };

  for (const usage of usages) {
    for (const [id, account] of Object.entries(usage.byAccount ?? {})) {
      const row = rowOf(id);
      row.provider ??= account.provider;
      row.label ??= account.label;
      for (const [day, dayTotals] of Object.entries(account.byDay)) {
        mergeTotals(row.total, dayTotals);
        if (day.startsWith(month)) mergeTotals(row.month, dayTotals);
        if (day === today) mergeTotals(row.today, dayTotals);
        if (!row.lastDay || day > row.lastDay) row.lastDay = day;
      }
    }
  }

  const current = listAiAccounts();
  const known = new Set(current.map((account) => account.id));
  const gone = [...rows.keys()].filter((id) => !known.has(id) && id !== UNTRACKED_ACCOUNT).sort((a, b) => tokenVolume(rows.get(b)!.total) - tokenVolume(rows.get(a)!.total));
  return [
    ...current.map((account) => ({ id: account.id, provider: account.provider as string, label: account.label, exists: true, active: account.active, ...(account.model ? { model: account.model } : {}), usage: rowOf(account.id) })),
    ...gone.map((id) => ({ id, provider: rows.get(id)!.provider, label: rows.get(id)!.label, exists: false, active: false, usage: rows.get(id)! })),
    ...(rows.has(UNTRACKED_ACCOUNT) ? [{ id: UNTRACKED_ACCOUNT, provider: null, label: null, exists: false, active: false, usage: rows.get(UNTRACKED_ACCOUNT)! }] : []),
  ].map(({ usage, ...account }) => ({ ...account, today: usage.today, month: usage.month, total: usage.total, lastDay: usage.lastDay }));
}

/** Fusionne les comptabilités de plusieurs agents en une seule vue. */
function rollUp(usages: AgentUsage[]) {
  const totals = emptyTotals();
  const byModel: Record<string, TokenCounters> = {};
  const subagents: Record<string, TokenCounters> = {};
  const screens = { count: 0, tokens: 0 };
  const byDay: Record<string, UsageTotals> = {};
  let startedAt: string | null = null;

  for (const usage of usages) {
    mergeTotals(totals, usage.totals);
    mergeByModel(byModel, usage.byModel);
    if (usage.subagents) mergeByModel(subagents, usage.subagents);
    if (usage.screens) {
      screens.count += usage.screens.count;
      screens.tokens += usage.screens.tokens;
    }
    for (const [day, dayTotals] of Object.entries(usage.byDay)) {
      mergeTotals((byDay[day] ??= emptyTotals()), dayTotals);
    }
    if (!startedAt || usage.startedAt < startedAt) startedAt = usage.startedAt;
  }

  return {
    totals,
    byModel,
    subagents,
    screens,
    byDay,
    today: byDay[todayKey()] ?? emptyTotals(),
    month: monthTotals(byDay),
    // null = rien n'a jamais été consommé. L'interface doit alors se taire.
    startedAt,
  };
}

/**
 * Compare deux secrets sans laisser le temps de réponse dire combien de
 * caractères sont justes. Les deux passent par SHA-256 : timingSafeEqual exige
 * des longueurs égales, et la longueur du code n'a pas à fuiter non plus.
 */
/** Identifiant de connexion contre nom de l'utilisateur, casse ignorée —
 *  accents compris (« élodie » = « Élodie »), et quelle que soit la forme
 *  Unicode sous laquelle le clavier a envoyé l'accent. */
function sameLogin(given: string, userName: string): boolean {
  const norm = (value: string) => value.trim().normalize("NFC").toLocaleLowerCase("fr-FR");
  return norm(given).length > 0 && norm(given) === norm(userName);
}

function secretsMatch(candidate: string, expected: string): boolean {
  const a = createHash("sha256").update(candidate, "utf-8").digest();
  const b = createHash("sha256").update(expected, "utf-8").digest();
  return timingSafeEqual(a, b);
}

/**
 * L'identifiant qui ouvre la machine AUJOURD'HUI, réduit à une empreinte : le
 * mot de passe choisi, sinon le mot de passe de première connexion, sinon rien.
 * Sessions et appareils mémorisés y sont rattachés (voir session-store.ts) : ils
 * tombent dès qu'il change — mot de passe modifié, `allkin serve
 * --set-password`, configuration réinitialisée, effacée ou restaurée.
 *
 * Relu à chaque requête authentifiée, donc mis en cache sur l'identité du
 * fichier (inode, taille, date) : une modification, même faite hors d'Allkin,
 * est vue à la requête suivante.
 */
let credentialCache: { key: string; config: AllkinConfig | undefined } | undefined;

function currentConfigCached(): AllkinConfig | undefined {
  let key = "absent";
  try {
    const st = statSync(CONFIG_PATH);
    key = `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    // Pas de config.json : personne n'est authentifié.
  }
  if (credentialCache?.key !== key) {
    let config: AllkinConfig | undefined;
    try {
      config = key === "absent" ? undefined : readConfig();
    } catch {
      config = undefined;
    }
    credentialCache = { key, config };
  }
  return credentialCache.config;
}

function currentCredential(): string | null {
  const config = currentConfigCached();
  // Le mot de passe de première connexion d'abord : en déposer un réinitialise
  // l'accès, et fait donc tomber toutes les sessions ouvertes jusque-là.
  const secret = config?.webInitialPassword
    ? `initial:${config.webInitialPassword}`
    : config?.webPasswordHash
      ? `password:${config.webPasswordHash}`
      : null;
  return secret ? createHash("sha256").update(secret, "utf-8").digest("hex") : null;
}

/**
 * Le serveur tourne sur `dist/` (compilé), mais l'interface est servie
 * directement depuis `web/` : redémarrer après une mise à jour du code sans
 * `npm run build` donne une interface neuve qui appelle des routes que ce
 * serveur ne connaît pas encore (404). On le dit au démarrage, dans le
 * journal, plutôt que de laisser l'interface échouer sans explication.
 */
function warnIfBuildIsStale(): void {
  if (!isCompiled) return;
  try {
    const srcDir = fileURLToPath(new URL("../../src", import.meta.url));
    const built = statSync(fileURLToPath(import.meta.url)).mtimeMs;
    const newer = (readdirSync(srcDir, { recursive: true }) as string[]).filter(
      (file) => file.endsWith(".ts") && statSync(join(srcDir, file)).mtimeMs > built,
    );
    if (newer.length > 0) {
      console.warn(
        `[allkin] The source code is newer than the compiled version (${newer.length} file(s), including src/${newer[0]}): ` +
          "run \"npm run build\" then restart Allkin, otherwise the interface will call routes this server does not know.",
      );
    }
  } catch {
    // Pas de sources à côté (installation sans dépôt) : rien à comparer.
  }
}

export function startHttpServer(supervisor: AgentSupervisor, goals: GoalRunner): Promise<void> {
  warnIfBuildIsStale();
  // What left Allkin on 2026-11-14 (retired.ts): the three system agents
  // and the Forge, taken away from a machine that still holds them.
  retireSystemAgents();
  retirePlugins();
  retirePageAgent();
  retireFormerRepos();
  // Chaque plugin qui y a droit a son agent ; ceux d'un plugin disparu partent.
  syncPluginAgents(supervisor);
  // The workshops of the agents that hold a workshop competence (agent-workshop.ts).
  syncAgentWorkshops();
  // 2026-10-28: the relations empty by default; those in place written down once.
  migrateRelations();
  const config = readConfig();
  const port = config.webPort ?? DEFAULT_WEB_PORT;
  /* A machine nobody owns yet — no password, no first sign-in password either
     (a development clone, an `allkin serve` started by hand) — would give
     itself to the first client of the network that posts /api/setup. Until an
     account exists it only listens on this machine; the next start opens it. */
  const unowned = !config.webPasswordHash && !config.webInitialPassword;
  const host = unowned ? "127.0.0.1" : (config.webHost ?? DEFAULT_WEB_HOST);
  if (unowned && (config.webHost ?? DEFAULT_WEB_HOST) !== "127.0.0.1") {
    console.log(
      "[http] no account yet: listening on this machine only (127.0.0.1) until one is created — restart afterwards to open it to the network."
    );
  }
  const auth = createAuthStore(currentCredential);
  const htmlPreview = createHtmlPreview({
    sessionAlive: (token) => auth.isLiveSession(token),
    foreignAddress: (req, agentId) =>
      logEvent("security.preview.refused", {
        actor: actorOfRequest(req),
        ...(agentId === SHARE_SCOPE ? {} : { target: { kind: "agent" as const, id: agentId, name: getAgent(agentId)?.name } }),
      }),
  });
  // Relu depuis config.json (en cache, voir currentConfigCached) plutôt que
  // gardé dans une variable : une valeur figée au démarrage survivait à une
  // configuration réinitialisée et proposait le déverrouillage par un PIN qui
  // n'existait plus.
  const pinIsConfigured = (): boolean => Boolean(currentConfigCached()?.webPinHash);

  const app = express();
  // Every text written while answering follows the language of the page that
  // asks (see src/i18n.ts). First in line: it must cover every route below.
  app.use((req, _res, next) => {
    const language = languageOfHeader(req.headers["x-allkin-language"]);
    if (language) withLanguage(language, next);
    else next();
  });
  // Whatever a route logs in the journal is signed by whoever asked — the
  // sign-in routes too, which come before the guard of /api.
  app.use("/api", (req, _res, next) => withActor(actorOfRequest(req), next));
  // Allkin se place derrière un proxy TLS local (`tailscale serve`, Caddy) :
  // sans ça, `req.secure` est toujours faux et le cookie ne serait jamais posé
  // en `Secure`. On ne fait confiance qu'à la boucle locale — un en-tête
  // X-Forwarded-Proto venu du réseau ne doit rien décider.
  app.set("trust proxy", "loopback");
  app.disable("x-powered-by");
  // The token of an agent's webhook is a key: no answer carries it, whatever
  // object it is part of. Its address is given by its own route only.
  app.set("json replacer", (key: string, value: unknown) => (key === "webhookToken" ? undefined : value));
  app.use(securityHeaders);
  app.use(refuseForeignOrigin);
  // Avant express.json() et avant le garde de /api : le webhook d'upload reçoit
  // du multipart ou du binaire brut, et s'authentifie par jeton d'URL plutôt
  // que par session (voir server/webhook.ts).
  registerWebhookRoutes(app);
  /* Interfaces web des plugins (voir plugin-proxy.ts). Avant express.json() :
     le corps doit arriver intact au plugin, pas déjà consommé par un parseur.
     Derrière la session comme le reste — mais une page, pas une API : le refus
     est du texte. */
  app.use((req, res, next) => {
    if (!isPluginWebPath(req.url)) {
      next();
      return;
    }
    if (!fullSession(sessionTokenOf(req))) {
      res.status(401).type("text/plain").send(t("http.auth.pluginPage"));
      return;
    }
    const resolved = resolvePluginTarget(req.originalUrl);
    if (!resolved.ok) {
      if (resolved.redirect) res.redirect(resolved.status, resolved.redirect);
      else res.status(resolved.status).type("text/plain").send(resolved.message);
      return;
    }
    proxyPluginRequest(req, res, resolved.target, [COOKIE_NAME, DEVICE_COOKIE_NAME]);
  });
  // 5 Mo au lieu des 100 Ko par défaut : l'éditeur de fichiers du navigateur
  // web renvoie le contenu complet du fichier à chaque enregistrement.
  app.use(express.json({ limit: "5mb" }));
  /* Forms: one route only reads them — the download of an archive goes
     through a <form> POST rather than fetch, so that the browser writes the
     stream to disk instead of loading it in memory. Everywhere else a body is
     JSON: a form, which any page can post without asking, is not read. */
  const formBody = express.urlencoded({ extended: false, limit: "5mb" });
  app.use(express.static(WEB_DIR));
  /* The viewer of Office documents (the text editor's, 2026-10-30):
     @silurus/ooxml, a pinned dependency, served from Allkin — its scripts,
     workers and WebAssembly parsers — rather than copied into the repository
     (15 MB) or fetched from a CDN. */
  app.use("/vendor/ooxml", express.static(OOXML_DIST_DIR, { maxAge: "7d", fallthrough: false }));

  /* A session that still has to choose its password opens nothing but that
     screen: under /api the guard says so (409), and what lives outside /api —
     the web page of a plugin, the WebSockets — asks here. */
  function fullSession(token: string | undefined): boolean {
    const session = auth.verifySession(token);
    return Boolean(session) && !session!.mustChangePassword;
  }

  function sessionTokenOf(req: Request): string | undefined {
    return parseCookie(req.headers.cookie ?? "")[COOKIE_NAME];
  }

  function deviceTokenOf(req: Request): string | undefined {
    return parseCookie(req.headers.cookie ?? "")[DEVICE_COOKIE_NAME];
  }

  /* multer reads the body from stream events, and what runs after it has lost
     the language of the request and its author for the journal
     (AsyncLocalStorage does not follow them). Its middlewares go through here:
     the rest of the route answers in the language of the page, and what it
     logs is signed by whoever asked, like every other route. */
  function keepRequestContext(
    middleware: (req: Request, res: Response, next: NextFunction) => unknown
  ): (req: Request, res: Response, next: NextFunction) => void {
    return (req, res, next) => {
      const language = languageOfHeader(req.headers["x-allkin-language"]);
      const actor = currentActor();
      middleware(req, res, (error?: unknown) => {
        const proceed = () => withActor(actor, () => (error === undefined ? next() : next(error)));
        if (language) withLanguage(language, proceed);
        else proceed();
      });
    };
  }


  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    if (auth.verifySession(sessionTokenOf(req))) {
      next();
      return;
    }
    res.status(401).json({ error: t("http.common.authRequired") });
  }

  // Deux compteurs distincts : se tromper cinq fois de code ne doit pas
  // consommer le droit de se rattraper au mot de passe. Le message est du JSON
  // comme le reste de l'API — sinon le client affiche « Erreur 429 » à la
  // place d'une phrase compréhensible.
  // A function, not a constant: the text follows the language of each request.
  const tooManyRequests = () => ({ error: t("http.auth.tooManyRequests") });
  const loginLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: tooManyRequests,
  });
  const pinLimiter = rateLimit({
    windowMs: 60_000,
    limit: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: tooManyRequests,
  });

  /* --------------------------------------------------------------------------
     Freinage des essais de mot de passe
     --------------------------------------------------------------------------
     After a few wrong secrets in a row, the door stays shut for a time that
     doubles. The count is kept PER ADDRESS (a /64 for IPv6): kept for the whole
     machine, as it first was, it let anyone on the network lock the owner out
     for good — six wrong passwords, then one every quarter of an hour. What an
     attacker spread over many addresses gains is bounded by the limiter above
     and by the password rules; what the owner gains is a door that opens.

     Two guards, so that one never feeds the other: the sign-in screen, and the
     checks asked again inside an open session (current password, current
     code) — where a stolen session would otherwise try the six digits of the
     code as fast as it can.
     ------------------------------------------------------------------------ */
  const PASSWORD_FREE_ATTEMPTS = 5;
  const PASSWORD_LOCK_BASE_MS = 60_000;
  const PASSWORD_LOCK_MAX_MS = 15 * 60_000;
  const GUARD_FORGET_MS = 60 * 60_000;

  function attemptGuard() {
    const entries = new Map<string, { failed: number; lockedUntil: number; last: number }>();
    const keyOf = (req: Request): string => {
      const ip = req.ip ?? "";
      return ip.includes(":") && !ip.startsWith("::ffff:") ? ip.split(":").slice(0, 4).join(":") : ip;
    };
    return {
      /** Seconds left to wait, 0 if the door is open. */
      remaining(req: Request): number {
        const left = (entries.get(keyOf(req))?.lockedUntil ?? 0) - Date.now();
        return left > 0 ? Math.ceil(left / 1000) : 0;
      },
      /** Counts a failure; returns the seconds the address now waits (0: none). */
      fail(req: Request): number {
        const now = Date.now();
        if (entries.size > 5000) {
          for (const [key, entry] of entries) if (now - entry.last > GUARD_FORGET_MS) entries.delete(key);
        }
        const key = keyOf(req);
        const previous = entries.get(key);
        const entry = previous && now - previous.last <= GUARD_FORGET_MS ? previous : { failed: 0, lockedUntil: 0, last: now };
        entry.failed += 1;
        entry.last = now;
        if (entry.failed > PASSWORD_FREE_ATTEMPTS) {
          const factor = 2 ** (entry.failed - PASSWORD_FREE_ATTEMPTS - 1);
          entry.lockedUntil = now + Math.min(PASSWORD_LOCK_BASE_MS * factor, PASSWORD_LOCK_MAX_MS);
        }
        entries.set(key, entry);
        return entry.lockedUntil > now ? Math.ceil((entry.lockedUntil - now) / 1000) : 0;
      },
      reset(req: Request): void {
        entries.delete(keyOf(req));
      },
    };
  }
  const loginGuard = attemptGuard();
  const recheckGuard = attemptGuard();

  /** A secret asked again inside a session. Answers itself when it is wrong or
   *  when the address has to wait; true when the caller may go on. */
  function recheckSecret(req: Request, res: Response, ok: boolean, wrong: string): boolean {
    const waitFor = recheckGuard.remaining(req);
    if (waitFor > 0) {
      logEvent("auth.recheck.failed", { data: { route: req.path, waiting: waitFor } });
      res.status(429).json({ error: t("http.auth.locked", { seconds: waitFor }) });
      return false;
    }
    if (!ok) {
      const locked = recheckGuard.fail(req);
      logEvent("auth.recheck.failed", { data: { route: req.path, ...(locked ? { locked } : {}) } });
      // 403 and not 401: the session is valid, the secret given is not. A 401
      // would send the client back to the sign-in screen.
      res.status(403).json({ error: wrong });
      return false;
    }
    recheckGuard.reset(req);
    return true;
  }

  function setSessionCookie(
    req: Request,
    res: Response,
    deviceId: string | null,
    extra: string[] = [],
    options?: { mustChangePassword?: boolean }
  ): void {
    const token = auth.createSession(deviceId, options);
    res.setHeader("Set-Cookie", [
      serializeCookie(COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: req.secure,
        maxAge: 30 * 24 * 60 * 60,
        path: "/",
      }),
      ...extra,
    ]);
  }

  /** Nom d'appareil lisible, déduit de l'User-Agent : la page « Sécurité »
   *  doit permettre de reconnaître lequel révoquer. */
  function describeDevice(req: Request): string {
    const { os, browser } = describeUserAgent(req.headers["user-agent"] ?? "");
    return `${os ?? t("http.auth.device.unknownOs")} — ${browser ?? t("http.auth.device.unknownBrowser")}`;
  }

  function rememberDeviceCookie(req: Request): string {
    const token = auth.createDevice(describeDevice(req));
    return serializeCookie(DEVICE_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: req.secure,
      maxAge: 365 * 24 * 60 * 60,
      path: "/",
    });
  }

  function clearedDeviceCookie(): string {
    return serializeCookie(DEVICE_COOKIE_NAME, "", { path: "/", maxAge: 0 });
  }

  /** Les règles telles que l'interface les affiche pendant la saisie. Le
   *  serveur reste seul juge (validatePassword/validatePin) — ceci ne sert
   *  qu'à ne pas faire deviner à l'utilisateur ce qu'on attend de lui. */
  app.get("/api/password-policy", (_req: Request, res: Response) => {
    res.json({
      password: PASSWORD_RULES.map(({ id, label }) => ({ id, label })),
      pin: PIN_RULES.map(({ id, label }) => ({ id, label })),
      pinLength: PIN_LENGTH,
    });
  });

  app.post("/api/login", loginLimiter, (req: Request, res: Response) => {
    const waitFor = loginGuard.remaining(req);
    if (waitFor > 0) {
      logEvent("auth.signin.blocked", { data: { seconds: waitFor } });
      res.status(429).json({ error: t("http.auth.locked", { seconds: waitFor }) });
      return;
    }

    const current = readConfig();
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    /* Deux portes, jamais les deux à la fois. Le mot de passe de première
       connexion l'EMPORTE sur celui déjà choisi : sa présence veut dire « cette
       machine attend son propriétaire » — installation neuve, machine livrée,
       ou accès réinitialisé en en déposant un dans config.json. L'ancien mot de
       passe ne vaut alors plus rien, et le nouveau doit être choisi dans la
       foulée. Il se compare tel quel : 6 caractères, majuscules et chiffres,
       sensible à la casse (voir FIRST_LOGIN_PASSWORD_PATTERN). Le compteur
       d'essais vaut pour les deux portes, et c'est lui qui protège un code de
       6 caractères (~2×10⁹ combinaisons) : essais limités, verrouillage
       progressif. */
    const viaCode = Boolean(current.webInitialPassword);
    /* Connexion ordinaire : l'identifiant, puis le mot de passe. L'identifiant
       est le nom de l'utilisateur, casse ignorée (« anto » ouvre le compte de
       « Anto »). Les deux sont vérifiés à chaque fois, et l'échec ne dit jamais
       lequel est faux : sinon l'écran servirait à deviner le nom. Une
       configuration sans nom (antérieure à son obligation) n'exige pas
       d'identifiant. */
    const login = typeof req.body?.login === "string" ? req.body.login : "";
    let accepted: boolean;
    if (viaCode) {
      accepted = FIRST_LOGIN_PASSWORD_PATTERN.test(password) && secretsMatch(password, current.webInitialPassword!);
    } else {
      const expected = effectiveLoginName(current);
      const loginOk = !expected || sameLogin(login, expected);
      const passwordOk = Boolean(current.webPasswordHash) && verifySecret(password, current.webPasswordHash!);
      accepted = loginOk && passwordOk;
    }
    const method = viaCode ? "first_login_password" : "password";
    if (!accepted) {
      const locked = loginGuard.fail(req);
      logEvent("auth.signin.failed", { data: { method } });
      if (locked) logEvent("auth.address.locked", { data: { seconds: locked } });
      res.status(401).json({
        error: viaCode ? t("http.auth.wrongFirstLoginPassword") : t("http.auth.wrongLogin"),
      });
      return;
    }
    loginGuard.reset(req);
    logEvent("auth.signin.succeeded", {
      data: { method, remembered: !viaCode && req.body?.rememberDevice === true && Boolean(current.webPinHash) },
    });

    /* Entré avec le code : la session ne sert qu'à choisir un mot de passe.
       Pas de « se souvenir de cet appareil » — il n'y a rien à mémoriser tant
       que la machine n'a pas de mot de passe. */
    if (viaCode) {
      setSessionCookie(req, res, null, [], { mustChangePassword: true });
      res.json({ ok: true, mustChangePassword: true });
      return;
    }

    // « Se souvenir de cet appareil » n'a de sens qu'avec un PIN : c'est lui
    // qui rouvre la session. Sans PIN encore défini, on ouvre la session
    // normalement et on demande au client d'enchaîner sur sa création.
    const remember = req.body?.rememberDevice === true;
    if (remember && current.webPinHash) {
      const deviceCookie = rememberDeviceCookie(req);
      const device = auth.verifyDevice(parseCookie(deviceCookie)[DEVICE_COOKIE_NAME]);
      setSessionCookie(req, res, device?.id ?? null, [deviceCookie]);
      res.json({ ok: true });
      return;
    }

    setSessionCookie(req, res, null);
    res.json({ ok: true, needsPinSetup: remember && !current.webPinHash });
  });

  /* --------------------------------------------------------------------------
     Déverrouillage par code PIN
     --------------------------------------------------------------------------
     Seule route qui accepte un secret court, et seulement sur un appareil déjà
     mémorisé. Chaque échec est compté sur l'appareil lui-même : au bout de
     PIN_MAX_ATTEMPTS, le jeton d'appareil est détruit et il faut repasser par
     le mot de passe complet. C'est ce qui rend six chiffres défendables.
     ------------------------------------------------------------------------ */
  app.post("/api/pin/unlock", pinLimiter, (req: Request, res: Response) => {
    const deviceToken = deviceTokenOf(req);
    const device = auth.verifyDevice(deviceToken);
    if (!device) {
      logEvent("auth.pin.failed", { data: { reason: "unknown_device" } });
      res.status(401).json({ error: t("http.auth.unknownDevice"), requiresPassword: true });
      res.setHeader("Set-Cookie", clearedDeviceCookie());
      return;
    }

    const current = readConfig();
    const pin = typeof req.body?.pin === "string" ? req.body.pin : "";
    if (!current.webPinHash || !verifySecret(pin, current.webPinHash)) {
      const remaining = auth.registerPinFailure(device.id);
      if (remaining === 0) {
        logEvent("auth.device.forgotten", { data: { reason: "pin" } });
        res.setHeader("Set-Cookie", clearedDeviceCookie());
        res.status(401).json({
          error: t("http.auth.deviceForgotten"),
          requiresPassword: true,
        });
        return;
      }
      logEvent("auth.pin.failed", { data: { remaining } });
      res.status(401).json({ error: tn("http.auth.wrongPin", remaining), remaining });
      return;
    }

    auth.resetPinFailures(device.id);
    setSessionCookie(req, res, device.id);
    logEvent("auth.pin.succeeded");
    res.json({ ok: true });
  });

  /** Verrouillage volontaire : la session tombe, l'appareil reste connu — on
   *  revient donc sur l'écran du PIN, pas sur celui du mot de passe. */
  app.post("/api/lock", (req: Request, res: Response) => {
    if (auth.isLiveSession(sessionTokenOf(req))) logEvent("auth.locked");
    auth.revokeSession(sessionTokenOf(req));
    closeRevokedSockets();
    res.setHeader("Set-Cookie", serializeCookie(COOKIE_NAME, "", { path: "/", maxAge: 0 }));
    res.json({ ok: true });
  });

  app.post("/api/logout", (req: Request, res: Response) => {
    if (auth.isLiveSession(sessionTokenOf(req))) logEvent("auth.signout");
    auth.revokeSession(sessionTokenOf(req));
    // Se déconnecter, contrairement à verrouiller, oublie aussi l'appareil :
    // sinon « Se déconnecter » laisserait la porte du PIN ouverte.
    auth.forgetDevice(deviceTokenOf(req));
    closeRevokedSockets();
    res.setHeader("Set-Cookie", [
      serializeCookie(COOKIE_NAME, "", { path: "/", maxAge: 0 }),
      clearedDeviceCookie(),
    ]);
    res.json({ ok: true });
  });

  /** Trois états possibles, et c'est le serveur qui tranche :
   *  - `authenticated` : session valide, l'application s'affiche ;
   *  - `locked` : appareil mémorisé mais session expirée ou verrouillée —
   *    l'interface demande le PIN ;
   *  - `anonymous` : mot de passe complet. */
  app.get("/api/me", (req: Request, res: Response) => {
    const session = auth.verifySession(sessionTokenOf(req));
    const device = auth.verifyDevice(deviceTokenOf(req));
    const state = session ? "authenticated" : device && pinIsConfigured() ? "locked" : "anonymous";
    res.json({
      state,
      authenticated: Boolean(session),
      // Session ouverte avec le code de livraison : l'interface n'affiche que
      // l'écran de choix du mot de passe (voir /api/settings/password).
      mustChangePassword: session?.mustChangePassword === true,
      // The name of the system account: for the owner only.
      systemUser: session ? systemUserName() : undefined,
      // Le moteur IA a-t-il de quoi tourner ? Sur une machine livrée avec un
      // code de première connexion, l'assistant de configuration initiale ne
      // s'affiche pas : sans ce drapeau, personne ne demanderait jamais la clé.
      needsApiKey: missingApiKey(),
      // Allkin was started without an AI provider (the first setup) and still
      // has none: the page says so before a message leaves for an agent.
      noProvider: session ? startedWithoutProvider() : undefined,
      // Étape des « Premiers pas » restant à franchir (fournisseur, puis agents),
      // null une fois la prise en main terminée. Lu seulement une fois connecté :
      // à un visiteur anonyme, ça ne dirait rien d'utile.
      onboarding: session && configExists() ? onboardingStep(readConfig()) : null,
      // A session opened by the connection code on a machine that has no
      // account yet: the one page of the first setup also asks for the AI
      // provider. False once reset on a configured machine (password only).
      newMachine: session?.mustChangePassword === true ? !(configExists() && readConfig().webPasswordHash) : undefined,
      // Accès réinitialisé : l'écran du compte reprend le nom déjà connu.
      userName: session && configExists() ? (readConfig().userName ?? "") : "",
      // The terms of use in force, when this machine accepted none or an older
      // version (terms.ts): the page asks for them before it opens. Not to a
      // setup session, whose one page asks for them itself.
      termsPending: session && !session.mustChangePassword && configExists() ? pendingTerms(readConfig()) : undefined,
      // The version this machine accepted before, when it is not the one in force.
      termsAccepted: session && !session.mustChangePassword && configExists() && pendingTerms(readConfig()) ? termsAcceptance(readConfig())?.version : undefined,
      hasPin: pinIsConfigured(),
      remembered: Boolean(device),
      idleTimeoutMs: idleTimeoutMs(),
    });
  });

  /* --------------------------------------------------------------------------
     First setup (first start)
     ----------------------------------------------------------------------------
     There is no command-line assistant: a minimal config.json exists from the
     first start of the service (ensureConfig(), config.ts), simply without a
     web password. That absence is what opens the first setup in the browser,
     before the sign-in page.

     Since 2026-11-14 the first setup is ONE page, then the choice of the
     agents — no chain of screens any more:

       1. the connection code proves who is there — the first sign-in password
          shown by install.sh (POST /api/login), the activation code of a
          distributed installation (POST /api/setup/activation), or nothing on
          a machine nobody owns yet, which only listens on itself. Either way
          the browser gets a SETUP SESSION (`mustChangePassword`): it opens
          nothing but the routes of the setup page;
       2. the one page collects everything — name, password, AI provider — and
          POST /api/setup/account records it in one go. Until that request
          succeeds NOTHING is sealed: the connection code stays valid, the
          page may be reloaded, left and come back to;
       3. the models of agents (`onboarding: "agents"` in config.json, read
          again in /api/me), ticked or not: POST /api/onboarding/agents.
     ------------------------------------------------------------------------ */

  type SetupStep = "code" | "account";

  function envKeyDetected(): boolean {
    return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  }

  /** True when this installation has no way to reach a model, so that the
   *  provider screen must be shown: the account in use (ai-accounts.ts) has no
   *  credentials. An Anthropic key (configuration or service environment), a
   *  Claude account (its token, or the account signed in on this machine) or
   *  a compatible engine each count. In gateway mode there is never anything
   *  to enter. Since the accounts, `apiKey` only holds the key of the active
   *  account: testing it alone sent a Claude account back to the onboarding. */
  function missingApiKey(): boolean {
    if (!lacksProvider()) return false;
    // Started without a provider on purpose (the first setup): not asked again.
    return !(configExists() && readConfig().withoutProvider);
  }

  /** True while the machine started without an AI provider still has none. */
  function startedWithoutProvider(): boolean {
    return configExists() && readConfig().withoutProvider === true && lacksProvider();
  }

  function lacksProvider(): boolean {
    if (!usesUserApiKey() || envKeyDetected()) return false;
    const current = configExists() ? readConfig() : undefined;
    if (!current) return true;
    // A compatible engine: its own token counts, not an Anthropic key.
    if (usesCompatibleEngine(current)) return false;
    // A Claude account: its token, or the account signed in on this machine.
    if (current.authMode === "oauth") return !current.oauthToken && !readMachineAccount();
    return !current.apiKey;
  }

  /** What comes BEFORE the setup page: the activation code when one is
   *  needed, then the page itself. */
  function setupSteps(): SetupStep[] {
    const steps: SetupStep[] = [];
    if (requiresActivation()) steps.push("code");
    steps.push("account");
    return steps;
  }

  /* A validated activation code is not replayed: the reference server answers
     once, and hands back a ticket the browser keeps (sessionStorage) and
     presents again with the account. It stays valid until the account is
     created (2026-11-14: no time limit any more — the owner's rule, a
     connection code is good as long as the setup is not finished) and lives
     in memory: a service restarted in the middle asks for the code again. */
  const activationTickets = new Map<string, { token?: string }>();

  function issueActivationTicket(token?: string): string {
    const ticket = randomBytes(24).toString("hex");
    activationTickets.set(ticket, { token });
    return ticket;
  }

  app.get("/api/setup-status", (_req: Request, res: Response) => {
    const current = configExists() ? readConfig() : undefined;
    const { aiProvider } = readDistributionConfig();
    res.json({
      // A first sign-in password dropped by the operator (webInitialPassword)
      // closes the open setup: the machine shows its code screen, and only
      // who received the code goes further. Without that lock, the first
      // comer would configure a delivered machine.
      needsSetup: !current?.webPasswordHash && !current?.webInitialPassword,
      firstLogin: Boolean(current?.webInitialPassword),
      steps: setupSteps(),
      envKeyDetected: envKeyDetected(),
      providerMode: aiProvider.mode,
      languageChosen: isLanguage(current?.language),
      // Public on purpose: the entry screens (login, first steps) are shown
      // before any session exists, and must already speak the right language.
      language: resolveLanguage(current),
      // Public too: lets a desktop client see that several addresses lead to
      // one installation. A random UUID, it says nothing about the machine.
      instanceId: current?.instanceId,
      hostname: osHostname(),
      version: localVersion(),
      // The terms the setup page asks to accept (terms.ts): the page sends
      // this version back with the account.
      termsVersion: TERMS_VERSION,
    });
  });

  /** First step when a reference server is configured: the six-digit code
   *  goes to it, and it alone says whether it is right. */
  app.post("/api/setup/activation", loginLimiter, async (req: Request, res: Response) => {
    const current = configExists() ? readConfig() : undefined;
    if (current?.webInitialPassword) {
      res.status(403).json({ error: t("http.setup.awaitingFirstLogin") });
      return;
    }
    if (current?.webPasswordHash) {
      res.status(403).json({ error: t("http.setup.alreadyConfigured") });
      return;
    }
    if (!requiresActivation()) {
      res.status(400).json({ error: t("http.setup.noActivationNeeded") });
      return;
    }

    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ error: t("http.setup.activationFormat") });
      return;
    }

    const result = await verifyActivationCode(code);
    if (!result.ok) {
      res.status(400).json({ error: result.error ?? t("http.setup.activationRefused") });
      return;
    }
    res.json({ ok: true, ticket: issueActivationTicket(result.token) });
  });

  /**
   * Opens the setup session of a machine that has neither a password nor a
   * first sign-in password: with its activation ticket when the distribution
   * asks for one, with nothing otherwise (such a machine only listens on
   * itself, see startHttpServer). The session opens the setup page and
   * nothing else; it may be asked for again as long as no account exists.
   */
  app.post("/api/setup/begin", loginLimiter, (req: Request, res: Response) => {
    const current = configExists() ? readConfig() : undefined;
    // The server's lock, not only the client's: once a password or a first
    // sign-in password is set, nobody gets a session here without it.
    if (current?.webInitialPassword) {
      res.status(403).json({ error: t("http.setup.awaitingFirstLogin") });
      return;
    }
    if (current?.webPasswordHash) {
      res.status(403).json({ error: t("http.setup.alreadyConfigured") });
      return;
    }
    const ticket = typeof req.body?.ticket === "string" ? req.body.ticket : "";
    if (requiresActivation() && !activationTickets.has(ticket)) {
      // `code`: the interface decides on it, never on the wording.
      res.status(400).json({ error: t("http.setup.activationExpired"), code: "activation-expired" });
      return;
    }
    setSessionCookie(req, res, null, [], { mustChangePassword: true });
    res.json({ ok: true });
  });

  /** The built-in integrations, from Allkin's own copy, with every right
   *  they declare: put in place when the account is created (the step of the
   *  first steps that asked for it left on 2026-11-14 — it was no choice). */
  function installBundledIntegrations(): void {
    try {
      provisionBundledPlugins();
      for (const id of NATIVE_PLUGIN_IDS) {
        const manifest = loadPlugin(id)?.manifest;
        if (manifest) savePluginSettings(id, { grants: manifest.permissions.map((p) => p.id) });
        ensurePluginAgent(id, supervisor);
      }
    } catch (error) {
      // The next start of the server puts them back (bundled-plugins.ts).
      console.error(`[setup] built-in integrations: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * The one page of the first setup, recorded in one go: the name, the
   * password — and, on a machine that has no account yet, the AI provider.
   * Everything is checked before anything is sealed: a refusal leaves the
   * connection code valid and the page as it was. Only a setup session (the
   * connection code, see above) reaches this route.
   *
   * On a machine whose access was reset (a first sign-in password dropped on
   * a configured machine), only the password is chosen again: the provider,
   * the agents and the rest are already there.
   */
  app.post("/api/setup/account", loginLimiter, async (req: Request, res: Response) => {
    const session = auth.verifySession(sessionTokenOf(req));
    if (!session?.mustChangePassword) {
      res.status(session ? 409 : 401).json({ error: session ? t("http.setup.alreadyConfigured") : t("http.common.authRequired") });
      return;
    }
    const current = readConfig();
    const newMachine = !current.webPasswordHash;

    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const passwordError = validatePassword(password);
    if (passwordError) {
      res.status(400).json({ error: passwordError, field: "password" });
      return;
    }
    // Keeping the code received as the password would leave the key on the
    // door: the operator knew it, and it travelled by e-mail.
    if (current.webInitialPassword && secretsMatch(password, current.webInitialPassword)) {
      res.status(400).json({ error: t("http.settings.password.sameAsFirstLogin"), field: "password" });
      return;
    }
    const userName = typeof req.body?.userName === "string" ? req.body.userName.trim() : "";
    const userNameError = validateUserName(userName);
    if (userNameError) {
      res.status(400).json({ error: userNameError, field: "userName" });
      return;
    }

    // The terms of use (terms.ts, 2026-11-20): a new machine is set up only
    // once its owner has accepted the version in force — checked before the
    // provider is tried, so that nothing is done for a page not accepted.
    if (newMachine && !acceptsCurrentTerms(req.body?.terms)) {
      res.status(400).json({ error: t("http.setup.termsRequired"), field: "terms", code: "terms-required" });
      return;
    }

    // The ticket is read without being used up: a refusal further down must
    // not send the user back to the activation code.
    const ticket = typeof req.body?.ticket === "string" ? req.body.ticket : "";
    const needsTicket = newMachine && !current.webInitialPassword && requiresActivation();
    const activation = needsTicket ? activationTickets.get(ticket) : undefined;
    if (needsTicket && !activation) {
      res.status(400).json({ error: t("http.setup.activationExpired"), code: "activation-expired" });
      return;
    }

    // The AI provider, on a new machine whose engine is the user's own: its
    // account is created (ai-accounts.ts) before the password is sealed — a
    // refusal names its field and leaves everything else untouched; an
    // account written and then a failure further down is simply written
    // again at the next try.
    //
    // The connection is tried first (2026-11-15, the owner's request), with
    // what was typed: a provider that does not answer is refused before
    // anything is written (`code` "provider-unreachable"), and the page then
    // offers to start without one — the same request, `withoutProvider`
    // set: the account is created, no AI account with it. An empty key or a
    // wrong address fails that attempt like a refused one.
    const choosesProvider = newMachine && usesUserApiKey();
    const withoutProvider = choosesProvider && req.body?.withoutProvider === true;
    const withProvider = choosesProvider && !withoutProvider;
    if (withProvider) {
      const typed = (req.body?.provider ?? {}) as Record<string, unknown>;
      const provider = typed.provider as ProviderId;
      if (!PROVIDER_IDS.includes(provider)) {
        res.status(400).json({ error: t("http.settings.provider.unknown"), field: "provider" });
        return;
      }
      const field = (value: unknown) => (typeof value === "string" ? value.trim() : "");
      const attempt = await testEngine(
        {
          provider,
          model: field(typed.model) || undefined,
          baseUrl: PROVIDER_BASE_URLS[provider] ?? field(typed.baseUrl),
          apiKey: secretText(typed.apiKey) || undefined,
          // "-" is the way to say "no token" (a local Ollama, ai-accounts.ts).
          token: (field(typed.token) === "-" ? "" : secretText(typed.token)) || undefined,
          oauthToken: secretText(typed.oauthToken) || undefined,
          forgetOauthToken: typed.forgetOauthToken === true,
        },
        current,
      );
      if (!attempt.ok) {
        console.warn(`[setup] connection attempt to ${provider} failed`);
        res.status(422).json({ error: attempt.message, field: "provider", code: "provider-unreachable" });
        return;
      }
      try {
        const { engineChanged } = upsertProviderAccount(req.body.provider ?? {});
        resetModelCatalog();
        logEvent("account.changed", { data: { provider, engine: engineChanged } });
      } catch (error) {
        if (error instanceof AiAccountError) res.status(error.status).json({ error: error.message, field: "provider", ...(error.field ? { code: error.field } : {}) });
        else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
        return;
      }
    }

    // The system account follows only when the distribution asks for it
    // (allkin.config.json, systemPassword.sync); its refusal is said, and
    // does not keep Allkin's own password from being chosen.
    const systemPassword = syncsSystemPassword() ? await setSystemPassword(password) : undefined;
    if (systemPassword && !systemPassword.ok) {
      console.warn(`[auth] password of account ${systemPassword.user} not changed: ${systemPassword.error}`);
    }

    // Read again: the provider's account was written in between.
    const config = readConfig();
    config.webPasswordHash = hashSecret(password);
    config.userName = userName;
    if (isLanguage(req.body?.language)) config.language = req.body.language;
    config.createdAt ??= new Date().toISOString();
    if (newMachine) {
      // Integrated mode: nobody types a key, the sessions go to the
      // distributor's gateway (resolveApiKeyEnv, config.ts).
      if (!usesUserApiKey()) {
        config.authMode = "gateway";
        config.gatewayToken = activation?.token;
      } else {
        config.authMode ??= "env";
      }
      // What is left of the first setup: the choice of the agents.
      config.onboarding = "agents";
      config.termsAccepted = { version: TERMS_VERSION, at: new Date().toISOString(), userName };
      // Started without an AI provider, on the user's say: the provider's
      // page is not put in their way (missingApiKey, /api/me).
      if (withoutProvider) config.withoutProvider = true;
      // The empty account written for the default provider does not stay
      // beside the one chosen — nor alone, when none is.
      if (choosesProvider) dropEmptyAccounts(config, { keepActive: !withoutProvider });
    }
    // The connection code has served: it leaves the disk with its timestamp.
    delete config.webInitialPassword;
    delete config.webInitialPasswordAt;
    if (ticket) activationTickets.delete(ticket);
    writeConfig(config);
    if (newMachine) installBundledIntegrations();
    logEvent("auth.password.changed", {
      level: systemPassword && !systemPassword.ok ? "warning" : "info",
      data: { first: true, systemAccount: systemPassword ? (systemPassword.ok ? "changed" : "failed") : "untouched" },
    });
    if (newMachine) logEvent("auth.setup.completed", { data: { activated: Boolean(activation), terms: TERMS_VERSION, ...(choosesProvider ? { provider: withoutProvider ? "none" : String(req.body?.provider?.provider) } : {}) } });

    // The other sessions fall (someone else may have come in with the code);
    // this one stays, whole from now on.
    const token = sessionTokenOf(req);
    auth.revokeAllSessions(token);
    auth.clearMustChangePassword(token);
    closeRevokedSockets();
    res.json({ ok: true, systemPassword });
  });

  /* As long as the session is a setup session, the machine is not usable:
     only the state, the password policy, the setup itself and signing out go
     through. On a machine that has no account yet, what the provider chooser
     of the setup page calls goes through too (the settings it starts from,
     the models of a provider, the connection attempt, the Claude sign-in):
     who holds the connection code is about to own the machine. Everything
     else answers 409 — the interface then shows the setup page, and an API
     client can do nothing with a half-open session. */
  const MUST_CHANGE_ALLOWED = new Set(["/me", "/logout", "/lock", "/password-policy", "/setup/account"]);
  const SETUP_CHOOSER_ALLOWED = new Set(["GET /settings", "POST /models/preview", "POST /engine/test", "POST /settings/claude-login/start", "POST /settings/claude-login/code"]);
  function setupSessionMay(req: Request): boolean {
    if (MUST_CHANGE_ALLOWED.has(req.path)) return true;
    if (!SETUP_CHOOSER_ALLOWED.has(`${req.method} ${req.path}`)) return false;
    return !(configExists() && readConfig().webPasswordHash);
  }

  /**
   * Essai de connexion au moteur, avant de l'enregistrer.
   *
   * Une vraie requête, la plus petite possible (un jeton de réponse), vers le
   * point d'entrée visé : c'est la seule façon de distinguer une adresse
   * fautive d'un jeton refusé ou d'un modèle qui n'existe pas chez ce
   * fournisseur. Rien n'est écrit : on répond, l'utilisateur décide.
   *
   * Always behind a session: open, it would let anyone make the machine send
   * requests and spend its key. A setup session passes on a machine that has
   * no account yet (the provider is chosen on the setup page, 2026-11-14),
   * never on a configured machine whose access was reset.
   */
  /**
   * The connection attempt (engine-test.ts). `accountId` names a stored
   * account whose secrets serve when none is typed — the browser never holds
   * them. Without it, the secrets of the active engine do (the onboarding
   * chooser). Nothing about the shape of a secret is judged here.
   */
  app.post("/api/engine/test", async (req: Request, res: Response) => {
    const current = configExists() ? readConfig() : undefined;
    const session = auth.verifySession(sessionTokenOf(req));
    if (!session || (session.mustChangePassword && current?.webPasswordHash)) {
      res.status(401).json({ error: t("http.common.authRequired") });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const stored = typeof body.accountId === "string" && body.accountId ? getAiAccount(body.accountId) : undefined;
    const provider: ProviderId = PROVIDER_IDS.includes(body.provider as ProviderId)
      ? (body.provider as ProviderId)
      : (stored?.provider ?? (body.mode === "compatible" ? "custom" : "anthropic"));
    const typed = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const legacyToken = current && activeProvider(current) === provider ? current.engine?.token : current?.providers?.[provider]?.token;
    res.json(
      await testEngine(
        {
          provider,
          model: typed(body.model) || undefined,
          baseUrl: PROVIDER_BASE_URLS[provider] ?? (typed(body.baseUrl) || stored?.baseUrl),
          apiKey: secretText(body.apiKey) || stored?.apiKey || (stored ? undefined : current?.apiKey),
          token: secretText(body.token) || stored?.token || (stored ? undefined : legacyToken),
          oauthToken: secretText(body.oauthToken) || stored?.oauthToken || (stored ? undefined : current?.oauthToken),
          forgetOauthToken: body.forgetOauthToken === true,
        },
        current,
      ),
    );
  });


  app.use("/api", (req, res, next) => {
    const session = auth.verifySession(sessionTokenOf(req));
    if (session?.mustChangePassword && !setupSessionMay(req)) {
      res.status(409).json({
        mustChangePassword: true,
        error: t("http.auth.mustChoosePassword"),
      });
      return;
    }
    if (
      req.path === "/login" ||
      req.path === "/me" ||
      req.path === "/lock" ||
      req.path === "/logout" ||
      req.path === "/setup/begin" ||
      req.path === "/setup/account" ||
      req.path === "/setup/activation" ||
      req.path === "/setup-status" ||
      req.path === "/password-policy" ||
      req.path === "/pin/unlock"
    ) {
      next();
      return;
    }
    requireAuth(req, res, next);
  });

  /** The terms of use accepted again (terms.ts): a machine set up before the
   *  version in force. The page sends the version it showed; another one —
   *  the text changed while the window was open — is refused, and the page
   *  shows the text in force. */
  app.post("/api/terms/accept", (req: Request, res: Response) => {
    if (!acceptsCurrentTerms(req.body?.version)) {
      res.status(409).json({ error: t("http.terms.outdated"), code: "terms-outdated", version: TERMS_VERSION });
      return;
    }
    const current = readConfig();
    const previous = termsAcceptance(current)?.version;
    if (previous !== TERMS_VERSION) {
      writeConfig({ ...current, termsAccepted: { version: TERMS_VERSION, at: new Date().toISOString(), userName: current.userName ?? "" } });
      logEvent("terms.accepted", { data: { version: TERMS_VERSION, ...(previous ? { previous } : {}) } });
    }
    res.json({ ok: true, accepted: termsAcceptance(readConfig()) ?? null });
  });

  /* --------------------------------------------------------------------------
     Gestion du PIN et des appareils (routes authentifiées)
     ------------------------------------------------------------------------ */

  /** Définit ou remplace le code PIN. Remplacer exige le PIN actuel : une
   *  session laissée ouverte ne doit pas suffire à se réattribuer le verrou. */
  app.post("/api/pin", (req: Request, res: Response) => {
    const current = readConfig();
    const pin = typeof req.body?.pin === "string" ? req.body.pin.trim() : "";
    const currentPin = typeof req.body?.currentPin === "string" ? req.body.currentPin.trim() : "";

    if (
      current.webPinHash &&
      !recheckSecret(req, res, verifySecret(currentPin, current.webPinHash), t("http.auth.wrongCurrentPin"))
    ) {
      return;
    }

    const pinError = validatePin(pin);
    if (pinError) {
      res.status(400).json({ error: pinError });
      return;
    }

    const replaced = Boolean(current.webPinHash);
    current.webPinHash = hashSecret(pin);
    writeConfig(current);
    logEvent("auth.pin.set", { data: { replaced } });

    // Poser un PIN depuis un appareil qu'on n'avait pas encore mémorisé n'a
    // d'intérêt que si cet appareil devient justement celui qu'on déverrouille.
    const existing = auth.verifyDevice(deviceTokenOf(req));
    if (existing) {
      res.json({ ok: true });
      return;
    }
    const deviceCookie = rememberDeviceCookie(req);
    const device = auth.verifyDevice(parseCookie(deviceCookie)[DEVICE_COOKIE_NAME]);
    auth.revokeSession(sessionTokenOf(req));
    setSessionCookie(req, res, device?.id ?? null, [deviceCookie]);
    res.json({ ok: true });
  });

  /** Retirer le PIN retire aussi tous les appareils mémorisés : sans code, un
   *  jeton d'appareil ne protégerait plus rien. */
  app.delete("/api/pin", (req: Request, res: Response) => {
    const current = readConfig();
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const passwordOk = Boolean(current.webPasswordHash) && verifySecret(password, current.webPasswordHash!);
    if (!recheckSecret(req, res, passwordOk, t("http.auth.wrongPassword"))) return;
    delete current.webPinHash;
    writeConfig(current);
    logEvent("auth.pin.removed", { data: { devices: auth.deviceCount() } });
    auth.forgetAllDevices(sessionTokenOf(req));
    closeRevokedSockets();
    res.setHeader("Set-Cookie", clearedDeviceCookie());
    res.json({ ok: true });
  });

  app.get("/api/devices", (req: Request, res: Response) => {
    res.json({ devices: auth.listDevices(deviceTokenOf(req)), hasPin: pinIsConfigured() });
  });

  app.delete("/api/devices", (req: Request, res: Response) => {
    logEvent("auth.devices.forgotten", { data: { devices: auth.deviceCount() } });
    auth.forgetAllDevices(sessionTokenOf(req));
    closeRevokedSockets();
    res.setHeader("Set-Cookie", clearedDeviceCookie());
    res.json({ ok: true });
  });

  function requireValidIds(...paramNames: string[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      for (const name of paramNames) {
        const value = req.params[name];
        if (typeof value !== "string" || !isValidId(value)) {
          res.status(400).json({ error: t("http.common.invalidParameter", { name }) });
          return;
        }
      }
      next();
    };
  }

  app.get("/api/agents", (_req: Request, res: Response) => {
    const statuses = supervisor.getAgentStatuses();
    const agents = listAgents().map((agent) => {
      // A plugin's agent wears the icon of its tool, unless a picture was
      // uploaded for it (2026-10-12).
      const plugin = agent.plugin ? loadPlugin(agent.plugin) : null;
      return {
        ...agent,
        unreadCount: unreadCount(agent.id, listSessions(agent.id)),
        status: statuses[agent.id] ?? "idle",
        hasAvatar: findAgentAvatar(agent.id) !== null,
        hasBanner: findAgentBanner(agent.id) !== null,
        pluginIcon: plugin?.icon ? `/api/plugins/${plugin.id}/assets/${plugin.icon}` : null,
      };
    });
    res.json({ agents });
  });

  /* ---- Shortcuts (server/shortcut-routes.ts) ---------------------------------
     The list, its order, a shortcut's picture (the site's icon, or one the
     user framed), the runs of its scripts; each change pushed to the open
     pages (`shortcuts_changed`). */
  const shortcutRoutes = registerShortcutRoutes(app, { broadcast: broadcastActivity });
  /** After a change made elsewhere (an agent renamed): the lists are pushed again. */
  const pushShortcuts = () => shortcutRoutes.push();

  /* ---- Home page layout (see home-layout.ts) --------------------------------
     One layout for every device. A change is pushed to the other open pages
     (`home_layout` on the activity socket); `client` names the page that made
     it, so that it does not apply its own change twice. */
  app.get("/api/home-layout", (_req: Request, res: Response) => {
    res.json({ layout: readHomeLayout() });
  });

  app.put("/api/home-layout", (req: Request, res: Response) => {
    try {
      const layout = writeHomeLayout(req.body?.layout);
      broadcastActivity({ type: "home_layout", layout, client: typeof req.body?.client === "string" ? req.body.client.slice(0, 64) : null });
      res.json({ layout });
    } catch (error) {
      if (error instanceof HomeLayoutError) res.status(400).json({ error: error.message });
      else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/home-layout", (req: Request, res: Response) => {
    resetHomeLayout();
    broadcastActivity({ type: "home_layout", layout: null, client: typeof req.query.client === "string" ? req.query.client.slice(0, 64) : null });
    res.json({ layout: null });
  });

  /* ---- The System menu, as arranged (see system-menu.ts) --------------------
     One order for every device, like the home page's layout; a change is
     pushed to the other open pages (`system_menu` on the activity socket),
     `client` naming the page that made it. */
  app.get("/api/system-menu", (_req: Request, res: Response) => {
    res.json({ menu: readSystemMenu() });
  });

  app.put("/api/system-menu", (req: Request, res: Response) => {
    try {
      const menu = writeSystemMenu(req.body?.menu);
      broadcastActivity({ type: "system_menu", menu, client: typeof req.body?.client === "string" ? req.body.client.slice(0, 64) : null });
      res.json({ menu });
    } catch (error) {
      if (error instanceof SystemMenuError) res.status(400).json({ error: error.message });
      else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/system-menu", (req: Request, res: Response) => {
    resetSystemMenu();
    broadcastActivity({ type: "system_menu", menu: null, client: typeof req.query.client === "string" ? req.query.client.slice(0, 64) : null });
    res.json({ menu: null });
  });

  // The tiles that read beside the overview: the conversations to resume,
  // today's tasks (server/home-routes.ts).
  registerHomeRoutes(app);

  // Home page: the only figures it shows, aggregated here rather than on the
  // client (which would have had to chain one call per agent). Polled every
  // 4 seconds while the home page is open: what is not shown has no place in
  // this answer. None of these counters goes through the model — file reads
  // and dates only.
  app.get("/api/overview", (_req: Request, res: Response) => {
    // "idle" par défaut : un agent dont le worker n'est pas démarré n'est pas
    // occupé, il n'a simplement pas encore été sollicité.
    const statuses = supervisor.getAgentStatuses();
    const agents = listAgents();
    const usages = agents
      .map((agent) => readAgentUsage(agent.id))
      .filter((usage): usage is AgentUsage => usage !== undefined);
    const active = agents.filter((agent) => (statuses[agent.id] ?? "idle") !== "idle").length;

    res.json({
      usage: rollUp(usages),
      userName: readConfig().userName ?? "",
      hasUserAvatar: findUserAvatar() !== null,
      stats: {
        agents: { total: agents.length, active, idle: agents.length - active },
        messages: countMessages(),
        tasks: countRemainingTasks(),
      },
      activity: recentActivity(agents, statuses),
      // The Backup widget: the last archive made, downloaded or automatic,
      // and the schedule. Cheap: no walk of the folders here.
      backup: {
        last: readLastBackup(),
        auto: preferences().autoBackup,
      },
    });
  });

  /**
   * Fil « Activité récente » de l'accueil : les agents qui réclament un geste,
   * et rien d'autre. Trois états seulement, du plus urgent au moins urgent —
   * une erreur à constater, une approbation à donner, des messages à lire. Un
   * agent n'apparaît qu'une fois, sous son état le plus prioritaire.
   */
  function recentActivity(
    agents: ReturnType<typeof listAgents>,
    statuses: Record<string, AgentActivityStatus>
  ): ActivityEntry[] {
    const entries: ActivityEntry[] = [];
    for (const agent of agents) {
      const error = supervisor.getLastError(agent.id);
      if (error) {
        entries.push({ agentId: agent.id, name: agent.name, kind: "error", at: error.at, message: error.message });
        continue;
      }
      if ((statuses[agent.id] ?? "idle") === "awaiting_approval") {
        const since = supervisor.getAwaitingSince(agent.id);
        entries.push({
          agentId: agent.id,
          name: agent.name,
          kind: "awaiting",
          at: new Date(since ?? Date.now()).toISOString(),
        });
        continue;
      }
      const sessions = listSessions(agent.id);
      const unread = unreadCount(agent.id, sessions);
      if (unread > 0) {
        // Le plus récent des `updatedAt` : l'instant du dernier message reçu,
        // sans rouvrir un seul fichier d'historique de plus.
        const at = sessions.reduce((latest, s) => (s.updatedAt > latest ? s.updatedAt : latest), "");
        entries.push({ agentId: agent.id, name: agent.name, kind: "unread", count: unread, at: at || null });
      }
    }
    // Le plus récent d'abord, sans horodatage en dernier. La liste tient dans
    // une carte : au-delà, on ne lit plus, on fait défiler.
    return entries.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")).slice(0, MAX_ACTIVITY_ENTRIES);
  }

  // Consommation détaillée, tous agents confondus : ventilation par modèle,
  // par jour et par agent. Sert la vue « Consommation ».
  app.get("/api/usage", (_req: Request, res: Response) => {
    const perAgent: { agent: { id: string; name: string; kind?: string }; usage: AgentUsage }[] = listAgents()
      .map((agent) => ({ agent, usage: readAgentUsage(agent.id) }))
      .filter((entry): entry is { agent: (typeof entry)["agent"]; usage: AgentUsage } => entry.usage !== undefined);

    res.json({
      ...rollUp(perAgent.map((entry) => entry.usage)),
      // Per AI account: today, this month (2026-11-24).
      accounts: rollUpAccounts(perAgent.map((entry) => entry.usage)),
      // The days before it were counted too high: the page says so.
      reliableSince: USAGE_RELIABLE_SINCE,
      agents: perAgent
        .map(({ agent, usage }) => ({
          id: agent.id,
          name: agent.name,
          ...("kind" in agent && agent.kind ? { kind: agent.kind } : {}),
          totals: usage.totals,
          byModel: usage.byModel,
          subagents: usage.subagents ?? {},
          ...(usage.screens?.count ? { screens: usage.screens } : {}),
          today: usage.byDay[todayKey()] ?? emptyTotals(),
          month: monthTotals(usage.byDay),
        }))
        .sort((a, b) => tokenVolume(b.totals) - tokenVolume(a.totals)),
    });
  });

  // What the providers themselves say of the AI accounts — a balance, what a
  // key spent, a cap (account-status.ts). Served from the last readings; the
  // providers are asked again when those are old, sooner with `refresh=1`
  // (the page's button). Apart from /api/usage, which is polled.
  app.get("/api/account-status", async (req: Request, res: Response) => {
    res.json({ accounts: await accountStatuses({ refresh: req.query.refresh === "1" }) });
  });

  // Detail of one agent: the usage per conversation and the last turns are
  // derived from the ledger usage.jsonl, walked on demand — never in the poll
  // of the home page, which only reads the aggregate.
  app.get("/api/agents/:agentId/usage", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const agent = getAgent(agentId);
    if (!agent) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }

    const usage = readAgentUsage(agentId) ?? null;
    res.json({
      agent,
      usage,
      sessions: usageBySession(agentId),
      recentTurns: readUsageLedger(agentId, 30),
      // The profile's card (2026-10-14): today, and the engines.
      today: usage?.byDay[todayKey()] ?? emptyTotals(),
      engines: usageByEngine(agentId),
    });
  });

  /* ---- The built-in roles ---------------------------------------------------
     The Administrator and the Orchestrator, as the creation assistant offers
     them: name, description, proposed rights, and the role text to start from
     (the user edits it before creating). */
  app.get("/api/agents/starters", (_req: Request, res: Response) => {
    res.json({
      starters: listStarterDefinitions().map((s) => ({
        role: s.role,
        name: s.name,
        description: s.description,
        claudeMd: s.claudeMd,
        rights: s.rights,
      })),
    });
  });

  /** Refus net plutôt que troncature muette : celui qui tape doit savoir
   *  pourquoi son texte ne passe pas. Le store, lui, tronque sans faillir —
   *  c'est le filet des chemins non humains (agent, import d'archive). */
  function descriptionTropLongue(value: unknown): boolean {
    return typeof value === "string" && value.trim().length > AGENT_DESCRIPTION_MAX;
  }
  // A function, not a constant: the text follows the language of each request.
  const erreurDescription = (): string => t("http.agents.descriptionTooLong", { max: AGENT_DESCRIPTION_MAX });

  app.post("/api/agents", (req: Request, res: Response) => {
    if (descriptionTropLongue(req.body?.description)) {
      res.status(400).json({ error: erreurDescription() });
      return;
    }
    // Started from a built-in role (Administrator, Orchestrator): its rights
    // are the defaults, and its role text the fallback — the assistant sends
    // both anyway, edited or not. Absent: a blank base.
    const starter = isStarterRole(req.body?.starter) ? starterDefinition(req.body.starter) : undefined;
    const name = typeof req.body?.name === "string" ? req.body.name : "";
    // Filtré sur les services réellement connus : une case cochée sur un service
    // supprimé entre-temps ne doit pas se figer dans l'agent.json.
    const knownServiceIds = new Set(listServices().map((service) => service.id));
    const knownCategoryIds = new Set(listCategories().map((category) => category.id));
    const knownAgentIds = new Set(listAgents().map((agent) => agent.id));
    // Les droits proposés par le modèle ne servent que de valeur par défaut :
    // dès que le client se prononce, c'est son choix qui compte. Un booléen
    // absent n'est donc pas « false », c'est « pas d'avis ».
    const bool = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
    // What the user chose for every new agent (Settings › Agents); a
    // template may propose more, the wizard decides last.
    const defaults = preferences().newAgentRights;
    const input: CreateAgentInput = {
      name,
      description: typeof req.body?.description === "string" ? req.body.description : undefined,
      ...(typeof req.body?.accountId === "string" && getAiAccount(req.body.accountId) ? { accountId: req.body.accountId } : {}),
      canAdminSystem: bool(req.body?.canAdminSystem, starter?.rights.canAdminSystem ?? false),
      canReadSystem: bool(req.body?.canReadSystem, (starter?.rights.canReadSystem ?? false) || defaults.systemAccess === "read"),
      canManageAgents: bool(req.body?.canManageAgents, starter?.rights.canManageAgents ?? false),
      canTalkToAgents: bool(req.body?.canTalkToAgents, starter?.rights.canTalkToAgents ?? defaults.canTalkToAgents),
      // Absent = none (the default since 2026-10-28): a list opens those it names.
      allowedAgentIds: Array.isArray(req.body?.allowedAgentIds)
        ? req.body.allowedAgentIds.filter((id: unknown): id is string => typeof id === "string" && knownAgentIds.has(id))
        : undefined,
      showAgentExchanges: bool(req.body?.showAgentExchanges, defaults.showAgentExchanges),
      showServiceCalls: bool(req.body?.showServiceCalls, defaults.showServiceCalls),
      canSchedule: bool(req.body?.canSchedule, defaults.canSchedule),
      canBrowseWeb: bool(req.body?.canBrowseWeb, defaults.canBrowseWeb),
      canRemember: bool(req.body?.canRemember, defaults.canRemember),
      servicesReadOnly: bool(req.body?.servicesReadOnly, defaults.servicesReadOnly),
      enabledServiceIds: Array.isArray(req.body?.enabledServiceIds)
        ? req.body.enabledServiceIds.filter((id: unknown): id is string => typeof id === "string" && knownServiceIds.has(id))
        : undefined,
      categoryId:
        typeof req.body?.categoryId === "string" && knownCategoryIds.has(req.body.categoryId)
          ? req.body.categoryId
          : undefined,
      // The role the user wrote (or kept from the built-in role); empty,
      // the built-in role if any, else agents-store lays its generic canvas.
      claudeMd:
        typeof req.body?.claudeMd === "string" && req.body.claudeMd.trim()
          ? req.body.claudeMd
          : starter?.claudeMd,
    };
    try {
      const agent = createAgent(input);
      // The first Orchestrator becomes the one of the settings.
      if (starter?.role === "orchestrator" && input.canManageAgents) {
        const current = readConfig();
        if (!current.orchestratorAgentId || !resolveOrchestrator()) {
          current.orchestratorAgentId = agent.id;
          writeConfig(current);
        }
      }
      supervisor.spawnAgent(agent.id);
      res.status(201).json({ agent });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // A copy of an agent: role, rights, services, category and picture — not its
  // conversations nor its files (see duplicateAgent).
  app.post("/api/agents/:agentId/duplicate", requireValidIds("agentId"), (req: Request, res: Response) => {
    try {
      const agent = duplicateAgent(req.params.agentId as string);
      const avatar = findAgentAvatar(req.params.agentId as string);
      if (avatar) writeAgentAvatar(agent.id, avatar.ext, readFileSync(avatar.path));
      supervisor.spawnAgent(agent.id);
      res.status(201).json({ agent });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Seule voie par laquelle un droit peut changer : une requête authentifiée de
  // l'interface web, donc un humain. D'où allowRightsChange — les outils
  // exposés aux agents appellent le même updateAgent sans cette option, et
  // leurs modifications de droits sont ignorées.
  app.patch("/api/agents/:agentId", requireValidIds("agentId"), async (req: Request, res: Response) => {
    if (descriptionTropLongue(req.body?.description)) {
      res.status(400).json({ error: erreurDescription() });
      return;
    }
    const bool = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
    /* Ce qui décide des OUTILS montés et du prompt. Les outils sont montés à
       l'ouverture du worker : tant qu'il tourne, cocher un droit ne change
       rien — l'agent répond en toute bonne foi qu'il n'a pas l'outil, parce
       qu'il ne l'a effectivement pas. Constaté sur « Peut planifier des
       tâches ».

       On arrête donc le worker quand l'un de ces champs change ; il repart au
       message suivant et reprend la conversation par son identifiant (voir
       isResume, agent-session.ts). Les réglages d'affichage n'y figurent pas :
       ils ne montent aucun outil, et interrompre pour eux coûterait un tour en
       cours pour rien. */
    const CHAMPS_QUI_MONTENT_DES_OUTILS = [
      "canAdminSystem",
      "canReadSystem",
      "canManageAgents",
      "canTalkToAgents",
      "allowedAgentIds",
      "canTalkToAllAgents",
      "canSchedule",
      "canBrowseWeb",
      "canRemember",
      "canUseSubagents",
      "subagentsPerMessage",
      "subagentModel",
      "canUseComputers",
      "canUseComputerScreen",
      "canUseBrowser",
      "canActInBrowser",
      "servicesReadOnly",
      "enabledServiceIds",
      "skillIds",
      "model",
      // The engine itself, chosen when the worker starts (ai-accounts.ts).
      "accountId",
      // Not a tool, but read by the worker when it starts: set from the agent
      // page, it must reach a worker that is already running.
      "autoApproveAll",
      // The same for the delegations that carry it (2026-12-18).
      "autoApproveFrom",
    ] as const;
    const avant = getAgent(req.params.agentId as string);
    /* The window of the model, opened from the profile (2026-12-22): the model,
       the effort and the thinking together and nothing else. Taken as the
       conversation's window does — the live sessions follow, no worker is
       stopped, a turn under way goes on. */
    const asked = Object.keys(req.body ?? {});
    if (avant && asked.length === 3 && ["model", "effort", "thinking"].every((key) => typeof req.body[key] === "string")) {
      supervisor.setReasoning(avant.id, "", req.body.effort, req.body.thinking, req.body.model);
      res.json({ agent: getAgent(avant.id), restarted: false });
      return;
    }
    const accountId: string | null | undefined =
      typeof req.body?.accountId === "string" ? req.body.accountId : req.body?.accountId === null ? null : undefined;
    if (accountId && !getAiAccount(accountId)) {
      res.status(400).json({ error: t("stores.accounts.notFound") });
      return;
    }
    // A competence given here is downloaded on the way when it is not here
    // yet (2026-11-03): the lists show what the repositories offer. One that
    // cannot be brought refuses the change, so that the page never shows a
    // competence the agent does not have.
    const askedSkills: string[] | undefined = Array.isArray(req.body?.skillIds) ? req.body.skillIds.filter((id: unknown) => typeof id === "string") : undefined;
    if (askedSkills) {
      const brought = await ensureSkillsInstalled(askedSkills.filter((id) => !(avant?.skillIds ?? []).includes(id)));
      if (brought.failed.length) {
        res.status(502).json({ error: t("http.agents.skillNotBrought", { id: brought.failed[0]!.id, error: brought.failed[0]!.error }) });
        return;
      }
    }
    try {
      const agent = updateAgent(
        req.params.agentId as string,
        {
          name: typeof req.body?.name === "string" ? req.body.name : undefined,
          description: typeof req.body?.description === "string" ? req.body.description : undefined,
          model: typeof req.body?.model === "string" ? req.body.model : undefined,
          accountId,
          categoryId:
            typeof req.body?.categoryId === "string" || req.body?.categoryId === null
              ? req.body.categoryId
              : undefined,
          canAdminSystem: bool(req.body?.canAdminSystem),
          canReadSystem: bool(req.body?.canReadSystem),
          canManageAgents: bool(req.body?.canManageAgents),
          canTalkToAgents: bool(req.body?.canTalkToAgents),
          canRemember: bool(req.body?.canRemember),
          memoryReview: bool(req.body?.memoryReview),
          // A list is the agents it may call on; null clears it (none, since
          // 2026-10-28);
          // absent ne touche à rien.
          allowedAgentIds: Array.isArray(req.body?.allowedAgentIds)
            ? req.body.allowedAgentIds.filter((id: unknown) => typeof id === "string")
            : req.body?.allowedAgentIds === null
              ? null
              : undefined,
          // Every agent, those created later included: the list is kept beside it.
          canTalkToAllAgents: bool(req.body?.canTalkToAllAgents),
          showAgentExchanges: bool(req.body?.showAgentExchanges),
          showServiceCalls: bool(req.body?.showServiceCalls),
          canSchedule: bool(req.body?.canSchedule),
          canBrowseWeb: bool(req.body?.canBrowseWeb),
          canUseSubagents: bool(req.body?.canUseSubagents),
          subagentsPerMessage: typeof req.body?.subagentsPerMessage === "number" ? clampSubagents(req.body.subagentsPerMessage) : undefined,
          subagentModel: typeof req.body?.subagentModel === "string" ? req.body.subagentModel : undefined,
          canUseComputers: bool(req.body?.canUseComputers),
          canUseComputerScreen: bool(req.body?.canUseComputerScreen),
          canUseBrowser: bool(req.body?.canUseBrowser),
          canActInBrowser: bool(req.body?.canActInBrowser),
          servicesReadOnly: bool(req.body?.servicesReadOnly),
          autoApproveAll: bool(req.body?.autoApproveAll),
          enabledServiceIds: Array.isArray(req.body?.enabledServiceIds)
            ? req.body.enabledServiceIds.filter((id: unknown) => typeof id === "string")
            : undefined,
          autoApproveCommands: Array.isArray(req.body?.autoApproveCommands)
            ? req.body.autoApproveCommands.filter((p: unknown) => typeof p === "string")
            : undefined,
          // The agents whose requests carry its automatic approval: existing
          // agents only, never a tool's agent (it works for its tool alone).
          autoApproveFrom: Array.isArray(req.body?.autoApproveFrom)
            ? req.body.autoApproveFrom.filter((id: unknown): id is string => typeof id === "string" && Boolean(getAgent(id)) && !getAgent(id)?.plugin)
            : undefined,
          // Installed ids only: one that could not be brought here is not kept.
          skillIds: askedSkills ? installedSkillIds(askedSkills) : undefined,
        },
        { allowRightsChange: true }
      );
      const aChange = CHAMPS_QUI_MONTENT_DES_OUTILS.some(
        (cle) => JSON.stringify(avant?.[cle] ?? null) !== JSON.stringify(agent[cle] ?? null)
      );
      // A new name gives a new id: the folder and every reference follow
      // (agent-rename.ts), with the worker stopped while it moves.
      const newId = pendingAgentId(agent.id);
      if (newId) {
        const oldId = agent.id;
        await supervisor.stopAgentAndWait(oldId);
        let renamed: AgentMeta;
        try {
          renamed = renameAgentId(oldId, newId);
        } catch (error) {
          // The folder did not move: the name goes back, so that the name
          // and the folder stay one (2026-11-21).
          console.error(`[rename] ${oldId} → ${newId}: folder not moved: ${error instanceof Error ? error.message : error}`);
          const back = getAgent(oldId);
          if (back && avant) writeFileSync(agentMetaPath(oldId), JSON.stringify({ ...back, name: avant.name }, null, 2) + "\n", { mode: 0o600 });
          res.status(500).json({ error: t("http.agents.renameFailed"), field: "name" });
          return;
        }
        // Written once the id has moved: the filter of the journal follows
        // the agent from one id to the next with this line (journal.ts).
        logEvent("agent.renamed", {
          target: { kind: "agent", id: newId, name: renamed.name },
          data: { oldName: avant?.name ?? oldId, oldId, newId },
        });
        // A message sent during the wait woke a worker under the old id: it
        // goes too, or it would outlive the rename until the idle sweep.
        supervisor.stopAgent(oldId);
        // Its workshop (agent-workshop.ts) moved with its folder: the
        // repository it is follows, under the new id.
        removeAgentRepo(oldId);
        syncAgentWorkshop(renamed);
        goals.moved(oldId);
        broadcastActivity({ type: "agent_renamed", from: oldId, to: newId });
        pushShortcuts();
        res.json({ agent: renamed, restarted: true, renamedFrom: oldId });
        return;
      }
      // A new name under the same id (same letters, or an agent whose id is fixed).
      if (avant && avant.name !== agent.name) {
        logEvent("agent.renamed", { target: { kind: "agent", id: agent.id, name: agent.name }, data: { oldName: avant.name } });
      }
      // A workshop competence given or taken back: its repository appears or
      // leaves at once, not at the agent's next message (agent-workshop.ts).
      syncAgentWorkshop(agent);
      if (aChange) supervisor.stopAgent(agent.id);
      // `restarted`: the interface says so — a right saved at once must not
      // stop a working agent without a word.
      res.json({ agent, restarted: aChange });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/agents/:agentId", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    // Checked before the worker stops: removeAgent would refuse anyway, but
    // the integration's agent would be stopped for nothing.
    const agent = getAgent(agentId);
    if (agent?.plugin) {
      res.status(403).json({
        error: t("http.agents.ownedByPlugin", { name: agent.name, plugin: agent.plugin }),
      });
      return;
    }

    try {
      supervisor.stopAgent(agentId);
      removeAgent(agentId);
      res.json({ ok: true });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /* ---- Avatar d'agent (agent-avatar.ts) ----
     Fichier stocké tel quel (JPG/PNG, sans conversion), plafonné en poids et en
     résolution à l'import. Jamais référencé dans agent.json : sa présence sur
     disque fait foi, comme CLAUDE.md. */
  const imageUpload = (maxBytes: number) =>
    multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: maxBytes },
      fileFilter: (_req, file, cb) => cb(null, avatarExtForMimeType(file.mimetype) !== undefined),
    });
  const avatarUpload = imageUpload(MAX_AVATAR_BYTES);
  // The banner of a profile (2026-10-14): wider, so heavier, than an avatar.
  const bannerUpload = imageUpload(MAX_BANNER_BYTES);

  /* Réception d'une image (agent, utilisateur, bannière) : mêmes contrôles
     pour tous — format, poids, dimensions —, seuls les plafonds et l'endroit
     où l'écrire changent. */
  const receiveImage = (
    upload: multer.Multer,
    caps: { maxBytes: number; maxDimension: number },
    req: Request,
    res: Response,
    write: (ext: AvatarExt, buffer: Buffer) => void,
  ): void => {
    // Appelé à la main (plutôt qu'en middleware direct) pour intercepter une
    // MulterError (taille dépassée, type refusé) et répondre en JSON — sinon
    // Express renvoie sa page d'erreur HTML par défaut.
    keepRequestContext(upload.single("file"))(req, res, (err: unknown) => {
      if (err) {
        const message =
          err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE"
            ? t("http.agents.avatar.tooHeavy", { max: Math.round(caps.maxBytes / (1024 * 1024)) })
            : t("http.agents.avatar.formatRequired");
        res.status(400).json({ error: message });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: t("http.agents.avatar.formatRequired") });
        return;
      }
      const ext = avatarExtForMimeType(req.file.mimetype);
      if (!ext) {
        res.status(400).json({ error: t("http.agents.avatar.formatRequired") });
        return;
      }
      try {
        const { width, height } = readImageDimensions(req.file.buffer, ext);
        if (width > caps.maxDimension || height > caps.maxDimension) {
          res.status(400).json({ error: t("http.agents.avatar.tooLarge", { size: caps.maxDimension }) });
          return;
        }
        write(ext, req.file.buffer);
        res.json({ ok: true });
      } catch (error) {
        res.status(error instanceof AvatarImageError ? 400 : 500).json({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  };
  const receiveAvatar = (req: Request, res: Response, write: (ext: AvatarExt, buffer: Buffer) => void): void =>
    receiveImage(avatarUpload, { maxBytes: MAX_AVATAR_BYTES, maxDimension: MAX_AVATAR_DIMENSION }, req, res, write);

  app.post("/api/agents/:agentId/avatar", requireValidIds("agentId"), (req: Request, res: Response) => {
    receiveAvatar(req, res, (ext, buffer) => writeAgentAvatar(req.params.agentId as string, ext, buffer));
  });

  /* L'image de l'utilisateur : dans le menu Allkin, à côté de son prénom. */
  app.post("/api/user/avatar", (req: Request, res: Response) => {
    receiveAvatar(req, res, (ext, buffer) => writeUserAvatar(ext, buffer));
  });

  app.delete("/api/user/avatar", (_req: Request, res: Response) => {
    removeUserAvatar();
    res.json({ ok: true });
  });

  app.get("/api/user/avatar", (_req: Request, res: Response) => {
    const avatar = findUserAvatar();
    if (!avatar) {
      res.status(404).end();
      return;
    }
    res.sendFile(avatar.path, { dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  app.delete("/api/agents/:agentId/avatar", requireValidIds("agentId"), (req: Request, res: Response) => {
    removeAgentAvatar(req.params.agentId as string);
    res.json({ ok: true });
  });

  app.get("/api/agents/:agentId/avatar", requireValidIds("agentId"), (req: Request, res: Response) => {
    const avatar = findAgentAvatar(req.params.agentId as string);
    if (!avatar) {
      res.status(404).end();
      return;
    }
    res.sendFile(avatar.path, { dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  /* ---- The banner of an agent's profile (agent-avatar.ts, 2026-10-14) ----
     The ground of the profile's head: a JPG/PNG kept as imported, like the
     avatar. Without one, the page draws the default ground. */
  app.post("/api/agents/:agentId/banner", requireValidIds("agentId"), (req: Request, res: Response) => {
    receiveImage(bannerUpload, { maxBytes: MAX_BANNER_BYTES, maxDimension: MAX_BANNER_DIMENSION }, req, res, (ext, buffer) =>
      writeAgentBanner(req.params.agentId as string, ext, buffer),
    );
  });

  app.delete("/api/agents/:agentId/banner", requireValidIds("agentId"), (req: Request, res: Response) => {
    removeAgentBanner(req.params.agentId as string);
    res.json({ ok: true });
  });

  app.get("/api/agents/:agentId/banner", requireValidIds("agentId"), (req: Request, res: Response) => {
    const banner = findAgentBanner(req.params.agentId as string);
    if (!banner) {
      res.status(404).end();
      return;
    }
    res.sendFile(banner.path, { dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  /* ---- Actions (2026-10-22; "Scheduled tasks" until then) ----
     One list, two stores: an action on a schedule lives in the crontab (the
     block Allkin manages, crontab-store.ts), one on an event of the journal in
     event-triggers.json (event-triggers-store.ts); the routes keep their name.
     Every creation, change and deletion is a line of the journal, signed by
     the request. An action whose trigger changes moves from one store to the
     other: created there first, then removed here — and taken back there if
     that fails, so that one stays, never none and never two. */

  const cronAgentOf = (job: CronJob): string | undefined => {
    const mission = parseMissionCommand(job.command);
    return mission ? readMission(mission.missionId)?.agentId || undefined : parseAgentCommand(job.command)?.agentId;
  };
  const missionExists = (id: string): boolean => {
    try {
      return Boolean(readMission(id));
    } catch {
      return false;
    }
  };
  /** What the Actions page shows of the mission an action sends: its title and agent, now. */
  const missionFacts = (id: string): { title?: string; agentId?: string; agentIds?: string[] } => {
    const mission = missionExists(id) ? readMission(id) : null;
    return mission ? { title: mission.title.trim(), ...(mission.agentId ? { agentId: mission.agentId, agentIds: mission.agentIds } : {}) } : {};
  };

  const actionTargetOf = (action: { id: string; label: string }, agentId?: string): JournalTarget => ({
    kind: "task",
    id: action.id,
    name: action.label,
    ...(agentId ? { agentId } : {}),
  });

  function sendActionError(res: Response, error: unknown): void {
    if (error instanceof TriggerError) res.status(error.status).json({ error: error.message, ...(error.field ? { code: error.field } : {}) });
    else if (error instanceof CrontabError) res.status(400).json({ error: error.message, ...(error.field ? { code: error.field } : {}) });
    else res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }

  /** An action on an event as the page shows it: like a scheduled one, plus
   *  what it waits for, whether it runs now and how many lines wait. */
  function viewEventTrigger(trigger: EventTrigger, known: Set<string>) {
    // The key of a webhook's address never leaves with the list (the json
    // replacer drops it too): GET /api/cron/:id/webhook gives the address.
    const { runs: _runs, webhookToken: _token, ...kept } = trigger;
    const kind = isWebhookTrigger(trigger) ? ("webhook" as const) : isHaTrigger(trigger) ? ("ha" as const) : ("event" as const);
    if (trigger.missionId) {
      // A mission's action: its agent is the mission's, read now.
      const mission = missionExists(trigger.missionId) ? readMission(trigger.missionId) : null;
      return {
        ...kept,
        trigger: kind,
        mission: { id: trigger.missionId, exists: Boolean(mission), autoApprove: trigger.autoApprove, untilDone: trigger.untilDone === true, ...missionFacts(trigger.missionId) },
        nextRun: null,
        ...eventTriggerStatus(trigger.id),
        ...(mission ? {} : { expired: "mission-supprimee" as const }),
      };
    }
    return {
      ...kept,
      trigger: kind,
      agent: { id: trigger.agentId, instruction: trigger.instruction, exists: known.has(trigger.agentId), autoApprove: trigger.autoApprove, untilDone: trigger.untilDone === true },
      nextRun: null,
      ...eventTriggerStatus(trigger.id),
      ...(known.has(trigger.agentId) ? {} : { expired: "agent-supprime" as const }),
    };
  }

  /** The fields a change touched, by the names of the page. */
  function cronChanges(before: CronJob, after: CronJob): string[] {
    const changed: string[] = [];
    if (before.label !== after.label) changed.push("label");
    if (before.schedule !== after.schedule) changed.push("schedule");
    if (before.command !== after.command) {
      const wasMission = parseMissionCommand(before.command);
      const isMission = parseMissionCommand(after.command);
      if (wasMission || isMission) {
        if (wasMission?.missionId !== isMission?.missionId) changed.push("mission");
        if (wasMission && isMission && wasMission.autoApprove !== isMission.autoApprove) changed.push("autoApprove");
        if (wasMission && isMission && wasMission.untilDone !== isMission.untilDone) changed.push("untilDone");
        return changed;
      }
      const was = parseAgentCommand(before.command);
      const is = parseAgentCommand(after.command);
      if (was && is) {
        if (was.agentId !== is.agentId) changed.push("agent");
        if (was.instruction !== is.instruction) changed.push("instruction");
        if (was.autoApprove !== is.autoApprove) changed.push("autoApprove");
        if (was.untilDone !== is.untilDone) changed.push("untilDone");
      } else changed.push(is ? "agent" : "command");
    }
    return changed;
  }

  function triggerChanges(before: EventTrigger, after: EventTrigger): string[] {
    const changed: string[] = [];
    if (before.label !== after.label) changed.push("label");
    if (before.missionId !== after.missionId) changed.push("mission");
    else if (before.agentId !== after.agentId) changed.push("agent");
    if (before.instruction !== after.instruction) changed.push("instruction");
    if (before.autoApprove !== after.autoApprove) changed.push("autoApprove");
    if (Boolean(before.untilDone) !== Boolean(after.untilDone)) changed.push("untilDone");
    if (JSON.stringify(before.event) !== JSON.stringify(after.event)) changed.push("event");
    if (Boolean(before.webhookGet) !== Boolean(after.webhookGet)) changed.push("methods");
    if (JSON.stringify(before.ha ?? null) !== JSON.stringify(after.ha ?? null) && !changed.includes("event")) changed.push("event");
    if (before.cooldown !== after.cooldown) changed.push("cooldown");
    if (before.maxPerHour !== after.maxPerHour) changed.push("maxPerHour");
    return changed;
  }

  /** What a line of the journal says of an action of the event store: how it
   *  starts, and the event it waits for when it is one. */
  const triggerFacts = (trigger: EventTrigger): Record<string, string> =>
    isWebhookTrigger(trigger) ? { trigger: "webhook" } : isHaTrigger(trigger) ? { trigger: "ha" } : { trigger: "event", event: trigger.event.type };
  const inEventStore = (body: Record<string, unknown>): boolean => body.trigger === "event" || body.trigger === "webhook" || body.trigger === "ha";

  /** The open pages read the list again: an action changed, or a run started or ended. */
  const pushActions = () => {
    broadcastActivity({ type: "actions_changed" });
    // The devices an action watches follow the actions (ha-watch.ts).
    syncHaWatchSoon();
  };
  onActionsChanged(pushActions);

  app.get("/api/cron", (_req: Request, res: Response) => {
    const known = new Set(listAgents().map((a) => a.id));
    let jobs: unknown[] = [];
    let cronError: string | undefined;
    try {
      jobs = listCronJobs().map((job) => {
        const view = viewCronJob(job, known, new Date(), missionExists);
        return view.mission ? { ...view, mission: { ...view.mission, ...missionFacts(view.mission.id) } } : view;
      });
    } catch (error) {
      // No crontab to read (a machine without cron…): the actions on an event are still there.
      cronError = error instanceof Error ? error.message : String(error);
    }
    res.json({
      jobs: [...jobs, ...listEventTriggers().map((trigger) => viewEventTrigger(trigger, known))],
      // cron runs at the times of the machine: the page says so when the
      // browser lives in another time zone.
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      // What an action may wait for, in the order of the catalogue.
      eventTypes: actionTriggerTypes(),
      ...(cronError ? { error: cronError } : {}),
    });
  });

  /* What a scheduled action runs: an agent woken with a message (the usual
     case, composed here so that nobody has to write the line), or a command
     of the machine — it is the user's. */
  const cronCommandFrom = (body: Record<string, unknown>): string | undefined => {
    // A mission (2026-11-05): it must exist; its agent is read when it leaves.
    if (typeof body.missionId === "string" && body.missionId) {
      if (!missionExists(body.missionId)) throw new CrontabError(t("stores.triggers.missionUnknown"), "missionId");
      return buildMissionCommand(body.missionId, body.autoApprove === true, body.untilDone === true);
    }
    if (typeof body.agentId === "string" && body.agentId) {
      return buildAgentCommand(
        body.agentId,
        typeof body.instruction === "string" ? body.instruction : "",
        body.autoApprove === true,
        body.untilDone === true
      );
    }
    return typeof body.command === "string" ? body.command : undefined;
  };

  function createScheduledAction(body: Record<string, unknown>): CronJob {
    return createCronJob({
      schedule: typeof body.schedule === "string" ? body.schedule : "",
      command: cronCommandFrom(body) ?? "",
      label: typeof body.label === "string" ? body.label : "",
      requestedBy: "utilisateur",
    });
  }

  app.post("/api/cron", (req: Request, res: Response) => {
    const body = req.body ?? {};
    try {
      if (inEventStore(body)) {
        const trigger = createEventTrigger(body, "user");
        logEvent("action.created", { target: actionTargetOf(trigger, trigger.agentId), data: triggerFacts(trigger) });
        res.status(201).json({ job: trigger });
      } else {
        const job = createScheduledAction(body);
        const agentId = cronAgentOf(job);
        logEvent("action.created", { target: actionTargetOf(job, agentId), data: { trigger: "schedule" } });
        res.status(201).json({ job });
      }
      pushActions();
    } catch (error) {
      sendActionError(res, error);
    }
  });

  /* Aperçu d'une fréquence pendant qu'on la règle : la phrase qui la dit et
     les prochaines exécutions, à l'heure de la machine. */
  app.post("/api/cron/preview", (req: Request, res: Response) => {
    const raw = typeof req.body?.schedule === "string" ? req.body.schedule : "";
    try {
      const schedule = validateSchedule(raw);
      const now = new Date();
      const shot = oneShotDate(schedule, now);
      res.json({
        ok: true,
        schedule,
        description: describeSchedule(schedule),
        nextRuns: nextRuns(schedule, 3, now).map((d) => d.toISOString()),
        past: Boolean(shot && shot <= now),
      });
    } catch (error) {
      res.json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Several at once (the finished actions, in one gesture).
  app.post("/api/cron/delete", (req: Request, res: Response) => {
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((id: unknown): id is string => typeof id === "string") : [];
    try {
      const triggers = deleteEventTriggers(ids.filter((id) => isEventTriggerId(id)));
      for (const trigger of triggers) {
        forgetEventTrigger(trigger.id);
        logEvent("action.deleted", { target: actionTargetOf(trigger, trigger.agentId), data: triggerFacts(trigger) });
      }
      const jobs = deleteCronJobs(ids.filter((id) => !isEventTriggerId(id)));
      for (const job of jobs) logEvent("action.deleted", { target: actionTargetOf(job, cronAgentOf(job)), data: { trigger: "schedule" } });
      res.json({ deleted: triggers.length + jobs.length });
      pushActions();
    } catch (error) {
      sendActionError(res, error);
    }
  });

  app.put("/api/cron/:jobId", (req: Request, res: Response) => {
    const id = String(req.params.jobId);
    const body = req.body ?? {};
    try {
      if (isEventTriggerId(id)) {
        if (body.trigger === "schedule") {
          // From an event to a schedule: the new one first.
          const before = listEventTriggers().find((one) => one.id === id);
          if (!before) throw new TriggerError(t("stores.triggers.notFound"), 404);
          const job = createScheduledAction(body);
          try {
            deleteEventTriggers([id]);
          } catch (error) {
            deleteCronJobs([job.id]);
            throw error;
          }
          forgetEventTrigger(id);
          logEvent("action.changed", { target: actionTargetOf(job, cronAgentOf(job)), data: { trigger: "schedule", changed: ["trigger"], previousId: id } });
          res.json({ job });
        } else {
          const { before, after } = updateEventTrigger(id, body);
          forgetEventTrigger(id);
          const changed = triggerChanges(before, after);
          // Moved between an event and a webhook: said as a change of trigger.
          if ((isWebhookTrigger(before) !== isWebhookTrigger(after) || isHaTrigger(before) !== isHaTrigger(after)) && !changed.includes("trigger")) changed.unshift("trigger");
          if (changed.length) logEvent("action.changed", { target: actionTargetOf(after, after.agentId), data: { ...triggerFacts(after), changed } });
          res.json({ job: after });
        }
      } else if (inEventStore(body)) {
        // From a schedule to an event or a webhook: the new one first.
        const before = listCronJobs().find((one) => one.id === id);
        if (!before) throw new CrontabError(t("stores.cron.unknownJob", { id }));
        const trigger = createEventTrigger(body, "user");
        try {
          deleteCronJob(id);
        } catch (error) {
          deleteEventTriggers([trigger.id]);
          throw error;
        }
        logEvent("action.changed", { target: actionTargetOf(trigger, trigger.agentId), data: { ...triggerFacts(trigger), changed: ["trigger"], previousId: id } });
        res.json({ job: trigger });
      } else {
        const before = listCronJobs().find((one) => one.id === id);
        const job = updateCronJob(id, {
          schedule: typeof body.schedule === "string" ? body.schedule : undefined,
          command: cronCommandFrom(body),
          label: typeof body.label === "string" ? body.label : undefined,
        });
        const changed = before ? cronChanges(before, job) : [];
        if (changed.length) logEvent("action.changed", { target: actionTargetOf(job, cronAgentOf(job)), data: { trigger: "schedule", changed } });
        res.json({ job });
      }
      pushActions();
    } catch (error) {
      sendActionError(res, error);
    }
  });

  /* The address of an action on a webhook (2026-11-17): given to the owner
     here and nowhere else — the list never carries its key. POST with
     `rotate` makes a new one: the old address stops working at once. */
  const actionWebhookUrl = (req: Request, token: string): string =>
    `${req.protocol}://${req.get("host") ?? `localhost:${port}`}${actionWebhookPath(token)}`;

  // An address for an action not saved yet (2026-11-18): the owner reads it —
  // and pastes it where it will be called — before creating the action,
  // which takes it then (`webhookKey`). Nothing is kept here: until an action
  // holds it, the address answers like one that never was.
  app.post("/api/cron/webhook-address", (req: Request, res: Response) => {
    res.json({ url: actionWebhookUrl(req, newWebhookKey()) });
  });

  app.get("/api/cron/:jobId/webhook", (req: Request, res: Response) => {
    const trigger = isEventTriggerId(req.params.jobId) ? getEventTrigger(String(req.params.jobId)) : undefined;
    if (!trigger || !isWebhookTrigger(trigger) || !trigger.webhookToken) {
      res.status(404).json({ error: t("stores.triggers.notFound") });
      return;
    }
    res.json({ url: actionWebhookUrl(req, trigger.webhookToken) });
  });

  app.post("/api/cron/:jobId/webhook", (req: Request, res: Response) => {
    try {
      if (!isEventTriggerId(req.params.jobId) || req.body?.rotate !== true) throw new TriggerError(t("stores.triggers.notFound"), 404);
      const trigger = rotateTriggerWebhook(String(req.params.jobId));
      logEvent("action.changed", { target: actionTargetOf(trigger, trigger.agentId), data: { trigger: "webhook", changed: ["address"] } });
      res.json({ url: actionWebhookUrl(req, trigger.webhookToken as string) });
    } catch (error) {
      sendActionError(res, error);
    }
  });

  app.delete("/api/cron/:jobId", (req: Request, res: Response) => {
    const id = String(req.params.jobId);
    try {
      if (isEventTriggerId(id)) {
        const [trigger] = deleteEventTriggers([id]);
        if (!trigger) throw new TriggerError(t("stores.triggers.notFound"), 404);
        forgetEventTrigger(id);
        logEvent("action.deleted", { target: actionTargetOf(trigger, trigger.agentId), data: triggerFacts(trigger) });
        res.json({ job: trigger });
      } else {
        const job = deleteCronJob(id);
        logEvent("action.deleted", { target: actionTargetOf(job, cronAgentOf(job)), data: { trigger: "schedule" } });
        res.json({ job });
      }
      pushActions();
    } catch (error) {
      sendActionError(res, error);
    }
  });

  app.get("/api/agents/:agentId/claude-md", requireValidIds("agentId"), (req: Request, res: Response) => {
    try {
      res.json({ content: readAgentClaudeMd(req.params.agentId as string) });
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.put("/api/agents/:agentId/claude-md", requireValidIds("agentId"), (req: Request, res: Response) => {
    const content = typeof req.body?.content === "string" ? req.body.content : "";
    const owner = getAgent(req.params.agentId as string)?.plugin;
    if (owner) {
      res.status(403).json({ error: t("http.agents.roleOwnedByPlugin", { plugin: owner }) });
      return;
    }
    try {
      const agentId = req.params.agentId as string;
      let before: string | null = null;
      try {
        before = readAgentClaudeMd(agentId);
      } catch {
        // No role yet: whatever is written is a change.
      }
      writeAgentClaudeMd(agentId, content);
      logEvent("agent.role.edited", {
        target: { kind: "agent", id: agentId, name: getAgent(agentId)?.name },
        data: { by: "user", chars: content.length },
      });
      /* The role is read when a session opens (buildSystemPrompt): a worker
         already running kept the old one until it stopped. Stopped now, like
         for a field that mounts tools (the PATCH above): the next message
         resumes the conversation with the new role, and `restarted` tells
         the page, which reloads the session on screen (2026-11-02). */
      const restarted = before !== content;
      if (restarted) supervisor.stopAgent(agentId);
      res.json({ ok: true, restarted });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /**
   * Rédaction d'un CLAUDE.md par le modèle, pour l'éditeur de rôle.
   *
   * Volontairement détachée d'un agent : le même écran sert à écrire le rôle
   * d'un agent qui n'existe pas encore (assistant de création, base vierge) et
   * à retoucher celui d'un agent en place. Rien n'est écrit sur disque — le
   * texte revient à l'éditeur, l'utilisateur le relit, et c'est lui qui
   * enregistre.
   */
  app.post("/api/prompt/generate", async (req: Request, res: Response) => {
    const texte = (value: unknown, max: number): string =>
      typeof value === "string" ? value.slice(0, max) : "";
    try {
      const content = await generateClaudeMd({
        name: texte(req.body?.name, 100),
        description: texte(req.body?.description, AGENT_DESCRIPTION_MAX),
        instructions: texte(req.body?.instructions, 8_000),
        // Le rôle en cours d'édition, pour une retouche plutôt qu'une
        // réécriture. Plafonné large : c'est un fichier, pas un champ.
        current: texte(req.body?.current, 100_000),
      });
      res.json({ content });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // ---- Catégories d'agents (categories-store.ts) ----
  // Managed in the Categories window (sort menu of the agent list, or
  // Settings); chosen when an agent is created and changed from its page (see
  // PATCH /api/agents/:agentId above). A category has a name and an icon.

  app.get("/api/categories", (_req: Request, res: Response) => {
    res.json({ categories: listCategories() });
  });

  app.post("/api/categories", (req: Request, res: Response) => {
    try {
      const category = createCategory(typeof req.body?.name === "string" ? req.body.name : "", req.body?.icon);
      res.status(201).json({ category });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.patch("/api/categories/:categoryId", (req: Request, res: Response) => {
    try {
      const category = updateCategory(req.params.categoryId as string, { name: req.body?.name, icon: req.body?.icon });
      res.json({ category });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/categories/:categoryId", (req: Request, res: Response) => {
    try {
      removeCategory(req.params.categoryId as string);
      res.json({ ok: true });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // ---- Notifications (notifications-store.ts) ----
  // Deux parts : `pending`, ce qui attend l'utilisateur EN CE MOMENT (une
  // commande à valider, un formulaire à remplir, une erreur non suivie d'un
  // nouveau tour) — recalculé à chaque demande depuis le superviseur, jamais
  // stocké ; et `items`, l'historique enregistré.
  app.get("/api/notifications", (_req: Request, res: Response) => {
    const pending: Array<{
      agentId: string;
      name: string;
      kind: "approval" | "form" | "error";
      since: string | null;
      detail: string;
      /** An approval: what answering it from the panel needs. */
      sessionId?: string;
      requestId?: string;
      risk?: string;
    }> = [];
    for (const agent of listAgents()) {
      const since = supervisor.getAwaitingSince(agent.id);
      const at = since ? new Date(since).toISOString() : null;
      for (const p of supervisor.getPendingProposals(agent.id)) {
        pending.push({
          agentId: agent.id,
          name: agent.name,
          kind: "approval",
          since: at,
          detail: p.command,
          sessionId: p.sessionId,
          requestId: p.requestId,
          risk: p.riskLevel,
        });
      }
      for (const f of supervisor.getPendingForms(agent.id)) {
        pending.push({ agentId: agent.id, name: agent.name, kind: "form", since: at, detail: f.form.title ?? t("http.notifications.formFallback") });
      }
      const error = supervisor.getLastError(agent.id);
      if (error) pending.push({ agentId: agent.id, name: agent.name, kind: "error", since: error.at, detail: error.message });
    }
    res.json({ pending, items: listNotifications(), unread: unreadNotificationCount() });
  });

  // { all: true } | { ids: [...] } | { agentId }
  app.post("/api/notifications/read", (req: Request, res: Response) => {
    const body = req.body ?? {};
    const ids = Array.isArray(body.ids) ? body.ids.filter((id: unknown): id is string => typeof id === "string") : undefined;
    const agentId = typeof body.agentId === "string" ? body.agentId : undefined;
    if (!ids && !agentId && body.all !== true) {
      res.status(400).json({ error: t("http.notifications.readTarget") });
      return;
    }
    res.json({ marked: markNotificationsRead({ ids, agentId }), unread: unreadNotificationCount() });
  });

  app.delete("/api/notifications/:id", (req: Request, res: Response) => {
    removeNotifications(req.params.id as string);
    res.json({ ok: true });
  });

  app.delete("/api/notifications", (_req: Request, res: Response) => {
    removeNotifications();
    res.json({ ok: true });
  });

  /* ---- Event log (src/journal.ts) -------------------------------------------
     Read by pages, newest first; exported as written; its chain checked. The
     filters a page sends are lists separated by commas. */
  function journalQueryOf(req: Request, res: Response): JournalQuery | null {
    const list = (name: string): string[] =>
      typeof req.query[name] === "string" ? (req.query[name] as string).split(",").map((item) => item.trim()).filter(Boolean) : [];
    const known = <T extends string>(name: string, values: readonly T[]): T[] | null => {
      const asked = list(name);
      return asked.every((item) => values.includes(item as T)) ? (asked as T[]) : null;
    };
    const time = (name: string): number | undefined | null => {
      const raw = req.query[name];
      if (raw === undefined || raw === "") return undefined;
      const ms = typeof raw === "string" ? Date.parse(raw) : NaN;
      return Number.isFinite(ms) ? ms : null;
    };
    const refuse = (name: string): null => {
      res.status(400).json({ error: t("http.common.invalidParameter", { name }) });
      return null;
    };
    const cats = known("cat", JOURNAL_CATEGORIES);
    if (!cats) return refuse("cat");
    const levels = known("level", JOURNAL_LEVELS);
    if (!levels) return refuse("level");
    const actors = known("actor", JOURNAL_ACTOR_KINDS);
    if (!actors) return refuse("actor");
    const from = time("from");
    if (from === null) return refuse("from");
    const to = time("to");
    if (to === null) return refuse("to");
    const before = typeof req.query.before === "string" && req.query.before ? req.query.before : undefined;
    if (before !== undefined && !isJournalId(before)) return refuse("before");
    const agent = typeof req.query.agent === "string" && req.query.agent ? req.query.agent : undefined;
    if (agent !== undefined && !isValidId(agent)) return refuse("agent");
    const words = typeof req.query.q === "string" ? plainText(req.query.q).trim().split(/\s+/).filter(Boolean).slice(0, 10) : [];
    // For each word, what holds it in the page's language: the types whose
    // sentence does (t), the values whose text does (v).
    const wordHints: Record<string, { types: string[]; values: string[] }> = {};
    if (typeof req.query.qmap === "string" && req.query.qmap) {
      try {
        const map = JSON.parse(req.query.qmap) as unknown;
        const strings = (raw: unknown, max: number): string[] =>
          Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string").slice(0, max) : [];
        if (map && typeof map === "object" && !Array.isArray(map)) {
          for (const [word, hints] of Object.entries(map).slice(0, 10)) {
            if (!hints || typeof hints !== "object") continue;
            const { t: types, v: values } = hints as { t?: unknown; v?: unknown };
            wordHints[plainText(word)] = { types: strings(types, 200), values: strings(values, 50).map(plainText) };
          }
        }
      } catch {
        return refuse("qmap");
      }
    }
    const limit = Number(req.query.limit);
    return {
      cats,
      levels,
      actors,
      types: list("type").slice(0, 100),
      words,
      wordHints,
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      ...(before ? { before } : {}),
      ...(agent ? { agent } : {}),
      ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
    };
  }

  app.get("/api/journal", (req: Request, res: Response) => {
    const query = journalQueryOf(req, res);
    if (query) res.json(readJournal(query));
  });

  // The marks of the System page's timeline: the lines that stand out over a
  // stretch of time, the others counted (journalMarks).
  app.get("/api/journal/marks", (req: Request, res: Response) => {
    const query = journalQueryOf(req, res);
    if (!query) return;
    if (query.from === undefined || query.to === undefined || query.to <= query.from) {
      res.status(400).json({ error: t("http.common.invalidParameter", { name: "from" }) });
      return;
    }
    const buckets = Number(req.query.buckets);
    res.json(journalMarks({ ...query, from: query.from, to: query.to }, Number.isFinite(buckets) && buckets > 0 ? buckets : 96));
  });

  // How many lines of each type over the last days (7 unless asked): what
  // the page of a new action shows beside an event. Counts only.
  app.get("/api/journal/types", (req: Request, res: Response) => {
    const days = Number(req.query.days);
    const span = Number.isFinite(days) && days >= 1 ? Math.min(Math.trunc(days), 31) : 7;
    res.json({ days: span, counts: journalTypeCounts(span) });
  });

  app.get("/api/journal/export", (req: Request, res: Response) => {
    const query = journalQueryOf(req, res);
    if (!query) return;
    const day = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Disposition", `attachment; filename="allkin-journal-${day}.jsonl"`);
    res.type("application/x-ndjson").send(exportJournal(query));
  });

  app.get("/api/journal/integrity", (_req: Request, res: Response) => {
    res.json(verifyJournal());
  });

  // The counts of the page's filters: by category and level, for the levels asked.
  app.get("/api/journal/summary", (req: Request, res: Response) => {
    const levels = typeof req.query.level === "string" && req.query.level ? req.query.level.split(",") : [];
    if (!levels.every((level) => JOURNAL_LEVELS.includes(level as JournalLevel))) {
      res.status(400).json({ error: t("http.common.invalidParameter", { name: "level" }) });
      return;
    }
    res.json(summarizeJournal(levels as JournalLevel[]));
  });

  // ---- Aide : où renvoyer l'utilisateur (allkin.config.json, « support ») ----
  // Un abonné (installation activée par code, moteur fourni par le
  // distributeur, ou compte Allkin lié à un abonnement actif) écrit au support
  // depuis son espace client ; une installation libre, autohébergée, trouve de
  // l'aide auprès de la communauté.
  app.get("/api/support", (_req: Request, res: Response) => {
    const { support } = readDistributionConfig();
    res.json({ ...support, subscriber: hasSubscriberAccess() });
  });

  // ---- Workspaces (workspaces-store.ts) ----
  // Listes d'onglets enregistrées sous un nom : enregistrées et restaurées
  // depuis la liste des fenêtres ouvertes, listées dans le menu Allkin.

  app.get("/api/workspaces", (_req: Request, res: Response) => {
    res.json({ workspaces: listWorkspaces() });
  });

  // PUT et non POST : enregistrer sous un nom existant remplace ce workspace.
  app.put("/api/workspaces", (req: Request, res: Response) => {
    try {
      res.json({ workspace: saveWorkspace(req.body ?? {}) });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.patch("/api/workspaces/:workspaceId", (req: Request, res: Response) => {
    try {
      const id = req.params.workspaceId as string;
      if (req.body?.autoSave !== undefined) setWorkspaceAutoSave(id, req.body.autoSave);
      const workspace =
        req.body?.name !== undefined ? renameWorkspace(id, req.body.name) : listWorkspaces().find((w) => w.id === id);
      if (!workspace) throw new Error(t("http.workspaces.notFound"));
      res.json({ workspace });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/workspaces/:workspaceId", (req: Request, res: Response) => {
    const id = req.params.workspaceId as string;
    removeWorkspace(id);
    // Its open windows go with it (open-tabs-store.ts).
    forgetOpenTabs(id);
    res.json({ ok: true });
  });

  // ---- Open windows (open-tabs-store.ts) ----
  // The tabs open in the interface, saved on their own a second after each
  // change, whether they belong to a workspace or not (2026-10-12), one list
  // per workspace (2026-10-14). The interface compares `updatedAt` with its
  // own copy when it starts.

  // Without a query, the list shown last; `?workspace=<id>`, the windows of
  // that workspace as they were left — what restoring it brings back.
  app.get("/api/open-tabs", (req: Request, res: Response) => {
    const workspace = typeof req.query.workspace === "string" ? req.query.workspace : undefined;
    res.json({ openTabs: readOpenTabs(workspace) });
  });

  app.put("/api/open-tabs", (req: Request, res: Response) => {
    const { updatedAt } = writeOpenTabs(req.body ?? {});
    res.json({ updatedAt });
  });

  // ---- Connecteurs de services externes (services-store.ts) ----

  const pendingOAuthStates = new Map<string, { serviceId: string; createdAt: number }>();
  const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

  function cleanupExpiredOAuthStates(): void {
    const now = Date.now();
    for (const [state, entry] of pendingOAuthStates) {
      if (now - entry.createdAt > OAUTH_STATE_TTL_MS) pendingOAuthStates.delete(state);
    }
  }

  app.get("/api/service-presets", async (req: Request, res: Response) => {
    // Services of the repositories (see services-repo.ts): local folders are
    // read again on every call — one being written changes at any time —,
    // remote ones only when asked (the refresh button of the Add window, a change
    // of the repositories) or when their cache is old.
    if (req.query.refresh === "1") await loadExternalServices({ refresh: true });
    else loadLocalServices();
    // Nothing at all: the catalogues were never read on this machine (a first
    // start, a network that was down). Worth waiting for them once.
    if (Object.keys(PROVIDER_PRESETS).length === 0) await loadExternalServices();
    // Every definition comes from a repository, which says whether Allkin
    // published it.
    const presets = Object.fromEntries(
      Object.entries(PROVIDER_PRESETS).map(([key, preset]) => {
        const from = externalServiceInfo(key);
        return [key, { ...preset, validation: from?.validation ?? PENDING, repo: from?.repo, repoName: from?.repoName }];
      }),
    );
    res.json({ presets, oauthRedirectUri: resolveOAuthRedirectUri(req) });
  });

  /* --------------------------------------------------------------------------
     Repositories: where plugins and services come from (see repos.ts)
     ------------------------------------------------------------------------ */
  const repoSummary = (repo: RepoSource) => ({
    id: repo.id,
    name: repo.name,
    location: repo.url ?? repo.path,
    local: Boolean(repo.path),
    plugin: repo.plugin ?? null,
    // The workshop of an agent (agent-workshop.ts): there while it holds the competence.
    agent: repo.agent ?? null,
    // Allkin's own: neither removed nor edited from here.
    builtin: Boolean(repo.builtin),
    homepage: repo.homepage ?? null,
    // A local folder that went away is worth saying: nothing comes from it.
    missing: repo.path ? !existsSync(repo.path) : false,
  });

  /** Allkin's own first, then the ones added here (Settings › System › Repositories). */
  app.get("/api/repos", (_req: Request, res: Response) => {
    res.json({ repos: [...builtinRepos(), ...listExtraRepos()].map(repoSummary) });
  });

  app.post("/api/repos", async (req: Request, res: Response) => {
    try {
      const repo = addRepo({
        name: typeof req.body?.name === "string" ? req.body.name : undefined,
        location: typeof req.body?.location === "string" ? req.body.location : "",
      });
      await loadExternalServices({ refresh: true });
      res.status(201).json({ repo: repoSummary(repo) });
    } catch (error) {
      res.status(error instanceof RepoError ? error.status : 500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/repos/:repoId", async (req: Request, res: Response) => {
    try {
      removeRepo(String(req.params.repoId));
      await loadExternalServices();
      res.json({ ok: true });
    } catch (error) {
      res.status(error instanceof RepoError ? error.status : 500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /**
   * Aide d'un service : le README de son dossier, dans la langue demandée.
   *
   * Le nom du fournisseur n'est JAMAIS repris tel quel dans un chemin : il doit
   * être une clé du catalogue, ce qui interdit d'emblée toute remontée
   * d'arborescence — un identifiant inventé ne correspond à rien et s'arrête
   * ici. La langue, elle, est comparée à une liste close.
   *
   * Le repli est explicite plutôt que silencieux : la réponse dit quelle langue
   * a réellement été servie, pour que l'interface puisse le signaler au lieu de
   * laisser croire à une traduction qui n'existe pas.
   */
  app.get("/api/service-presets/:provider/readme", async (req: Request, res: Response) => {
    const provider = String(req.params.provider);
    if (!Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, provider)) {
      res.status(404).json({ error: t("http.services.unknown") });
      return;
    }
    const demandee = String(req.query.lang ?? "").toLowerCase();
    const langue = README_LANGS.has(demandee) ? demandee : "";

    // The help lives in the repository the service comes from.
    const found = await externalServiceReadme(provider, langue);
    if (!found) {
      res.status(404).json({ error: t("http.services.noReadme") });
      return;
    }
    // The file without a suffix is the English one, by convention: serving
    // it to an English reader is not a fallback.
    res.json({
      markdown: found.markdown,
      lang: found.base ? (langue === DEFAULT_LANGUAGE ? langue : "") : langue,
      fallback: found.base && langue !== "" && langue !== DEFAULT_LANGUAGE,
    });
  });

  /**
   * Images d'un README. Deux verrous, et pas un de moins : le fournisseur doit
   * être une clé du catalogue, et le nom de fichier ne peut être qu'un nom —
   * ni chemin, ni « .. », ni extension hors de la liste. Sans quoi cette route
   * lirait n'importe quel fichier du dépôt.
   */
  app.get("/api/service-presets/:provider/assets/:file", (req: Request, res: Response) => {
    const provider = String(req.params.provider);
    const fichier = String(req.params.file);
    const extension = fichier.slice(fichier.lastIndexOf(".")).toLowerCase();
    if (
      !Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, provider) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fichier) ||
      fichier.includes("..") ||
      !README_IMAGE_TYPES[extension]
    ) {
      res.status(404).end();
      return;
    }
    // A local repository service keeps its images next to its definition; a
    // remote one has none served from here.
    const dossier = externalServiceDir(provider);
    const chemin = dossier ? join(dossier, fichier) : "";
    if (!chemin || !existsSync(chemin)) {
      res.status(404).end();
      return;
    }
    res.type(README_IMAGE_TYPES[extension]);
    // An SVG opened in a tab is a document of Allkin's origin: it comes from a
    // repository, an agent's workshop among them, and runs nothing here.
    res.setHeader("Content-Security-Policy", INERT_DOCUMENT_POLICY);
    // Une image d'aide ne change qu'à une mise à jour d'Allkin : une heure de
    // cache épargne une requête à chaque ouverture de l'onglet.
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(readFileSync(chemin));
  });

  /* --------------------------------------------------------------------------
     Plugins (voir plugins-store.ts et plugin-services.ts)
     ------------------------------------------------------------------------ */

  function pluginSummary(plugin: LoadedPlugin) {
    // Texts in the language of the page; behaviour fields are the same.
    const manifest = plugin.manifest && localizeManifest(plugin.manifest);
    return {
      id: plugin.id,
      name: manifest?.name ?? plugin.id,
      version: manifest?.version ?? null,
      description: manifest?.description ?? "",
      error: plugin.error ?? null,
      icon: plugin.icon ? `/api/plugins/${plugin.id}/assets/${plugin.icon}` : null,
      hasService: Boolean(manifest?.service),
      hasWeb: Boolean(manifest?.web),
      hasUi: Boolean(manifest?.ui),
      // A built-in tool is Allkin's own code: validated by construction.
      validation: isNativePlugin(plugin.id) ? { ...readValidation(plugin.dir), status: "validated" as const } : readValidation(plugin.dir),
      uiActive: Boolean(manifest?.ui) && uiBlockers(plugin).length === 0,
      provides: manifest?.ui?.provides ?? [],
      // Ids of the plugins it cannot work without.
      requires: manifest?.requires ?? [],
      // A built-in tool: reinstallable, never uninstalled.
      native: isNativePlugin(plugin.id),
      webPath: manifest?.web ? `/plugins/${plugin.id}/web${manifest.web.path}` : null,
      serviceAllowed: plugin.settings.serviceAllowed,
      pendingPermissions: (manifest?.permissions ?? []).filter((p) => !plugin.settings.grants.includes(p.id)).length,
      status: pluginServiceStatus(plugin.id),
      // L'agent dédié, s'il en déclare un : son identifiant une fois créé.
      agent: manifest?.agent
        ? { name: manifest.agent.name, id: getAgent(pluginAgentId(plugin.id))?.plugin === plugin.id ? pluginAgentId(plugin.id) : null }
        : null,
    };
  }

  function pluginDetail(plugin: LoadedPlugin) {
    const manifest = plugin.manifest && localizeManifest(plugin.manifest);
    const { values, secretsSet } = manifest ? publicValues(manifest, plugin.settings) : { values: {}, secretsSet: [] };
    return {
      ...pluginSummary(plugin),
      dir: plugin.dir,
      dataDir: pluginDataDir(plugin.id),
      // A setting of type "service" is a list whose choices are the connected
      // services able to do what it asks: they are filled in here, at the last
      // moment, since services come and go.
      manifest: manifest
        ? {
            ...manifest,
            settings: manifest.settings.map((s) =>
              s.type === "service" && s.capability
                ? { ...s, options: capableServices(s.capability).map((service) => ({ value: service.id, label: service.label })) }
                : s
            ),
          }
        : null,
      permissions: (manifest?.permissions ?? []).map((p) => ({
        id: p.id,
        reason: p.reason ?? "",
        label: PLUGIN_PERMISSIONS[p.id]?.label ?? p.id,
        description: PLUGIN_PERMISSIONS[p.id]?.description ?? t("http.plugins.unknownPermission"),
        risk: PLUGIN_PERMISSIONS[p.id]?.risk ?? "high",
        known: Boolean(PLUGIN_PERMISSIONS[p.id]),
      })),
      grants: plugin.settings.grants,
      values,
      secretsSet,
      webPort: pluginWebPort(plugin) ?? null,
      blockers: manifest?.service ? serviceBlockers(plugin) : [],
      uiBlockers: manifest?.ui ? uiBlockers(plugin) : [],
      log: manifest?.service ? readPluginLogTail(plugin.id) : "",
    };
  }

  /** The installations under way, by plugin. */
  interface InstallTracking {
    controller: AbortController;
    progress: InstallStep & { dependency?: string };
  }
  const installs = new Map<string, InstallTracking>();

  function sendPluginError(res: Response, error: unknown): void {
    if (error instanceof PluginError) res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }

  function requirePlugin(req: Request, res: Response): LoadedPlugin | undefined {
    const id = String(req.params.pluginId ?? "");
    const plugin = isValidPluginId(id) ? loadPlugin(id) : undefined;
    if (!plugin) res.status(404).json({ error: t("http.plugins.notFound") });
    return plugin;
  }

  app.get("/api/plugins", (_req: Request, res: Response) => {
    try {
      res.json({ dir: PLUGINS_DIR, plugins: listPlugins().map(pluginSummary) });
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  /** Le catalogue du dépôt, chaque entrée annotée de ce qui est installé ici. */
  /**
   * The refresh under way, followed by the window of the Refresh button
   * (GET /api/plugin-catalogue/progress): each source read, then the built-in
   * tools installed if any is missing.
   */
  interface CatalogueRefresh {
    steps: CatalogueReadStep[];
    natives: "pending" | "running" | "done";
    installed: string[];
  }
  let catalogueRefresh: CatalogueRefresh | null = null;

  app.get("/api/plugin-catalogue/progress", (_req: Request, res: Response) => {
    res.json(catalogueRefresh ? { active: true, ...catalogueRefresh } : { active: false });
  });

  /** An entry of the catalogue as the Integrations page reads it: its texts in
   *  the user's language, its rights described, what it requires, and where
   *  it stands here. */
  const pluginCatalogueView = (catalogue: Awaited<ReturnType<typeof fetchPluginCatalogue>>, installed: Map<string, ReturnType<typeof listPlugins>[number]>) =>
    ({ files, locales, dir, repoUrl, filesUrl, ...entry }: PluginCatalogueEntry) => {
    const local = installed.get(entry.id);
    const own = locales?.[currentLanguage()];
    return {
      ...entry,
      name: own?.name ?? entry.name,
      description: own?.description ?? entry.description,
      // The languages its texts come in.
      languages: Object.keys(locales ?? {}),
      size: files.reduce((sum, f) => sum + f.size, 0),
      fileCount: files.length,
      // From a folder of this machine: installed as it is, on every "Install".
      local: Boolean(dir),
      icon: entry.icon ? `/api/plugin-catalogue/${entry.id}/icon` : null,
      permissions: entry.permissions.map((p) => ({
        ...p,
        reason: own?.permissions?.[p.id] ?? p.reason,
        label: PLUGIN_PERMISSIONS[p.id]?.label ?? p.id,
        description: PLUGIN_PERMISSIONS[p.id]?.description ?? "",
        risk: PLUGIN_PERMISSIONS[p.id]?.risk ?? "high",
      })),
      installed: Boolean(local),
      native: isNativePlugin(entry.id),
      // What it requires, named, so that the page can say what an
      // installation brings along.
      requires: (entry.requires ?? []).map((required) => {
        const other = catalogue.plugins.find((p) => p.id === required);
        const here = installed.get(required);
        return {
          id: required,
          name: other?.locales?.[currentLanguage()]?.name ?? other?.name ?? (here?.manifest && localizeManifest(here.manifest).name) ?? required,
          installed: Boolean(here),
          // What it adds on the disk when it comes along.
          size: other ? other.files.reduce((sum, f) => sum + f.size, 0) : 0,
        };
      }),
      installedVersion: local?.manifest?.version ?? null,
      // Newer only: an installed plugin may be ahead of the catalogue.
      updateAvailable: Boolean(local?.manifest?.version && compareVersions(entry.version, local.manifest.version) > 0),
      // This very version was set aside with "Ignore".
      updateIgnored: ignoredPluginUpdate(entry.id) === entry.version,
    };
  };

  app.get("/api/plugin-catalogue", async (req: Request, res: Response) => {
    const refresh = req.query.refresh === "1";
    const tracking: CatalogueRefresh | null = refresh ? { steps: [], natives: "pending", installed: [] } : null;
    if (tracking) catalogueRefresh = tracking;
    try {
      const catalogue = await fetchPluginCatalogue({
        refresh,
        onProgress: tracking ? (steps) => (tracking.steps = steps) : undefined,
      });
      if (tracking) {
        // A built-in tool missing here (files removed by hand) comes back
        // from Allkin's own copy, not from the catalogue.
        tracking.natives = "running";
        tracking.installed = provisionBundledPlugins((id) => ensurePluginAgent(id, supervisor));
        tracking.natives = "done";
      }
      // Relu pour la page : c'est aussi l'occasion d'annoncer ce qui est nouveau.
      notifyPluginUpdates(catalogue);
      const installed = new Map(listPlugins().map((p) => [p.id, p]));
      res.json({
        source: catalogue.source,
        fetchedAt: catalogue.fetchedAt,
        repoUrl: catalogue.repoUrl,
        // Sources that did not answer: the page says so.
        failed: catalogue.failed,
        // Built-in tools this refresh had to install again.
        nativesInstalled: tracking?.installed ?? [],
        // Each source as this refresh read it, for its window.
        refreshSteps: tracking?.steps ?? [],
        // A built-in tool is not a tool of the repositories any more
        // (2026-10-12): a catalogue still listing one is ignored.
        plugins: catalogue.plugins.filter((e) => !isNativePlugin(e.id)).map(pluginCatalogueView(catalogue, installed)),
      });
    } catch (error) {
      sendPluginError(res, error);
    } finally {
      if (catalogueRefresh === tracking) catalogueRefresh = null;
    }
  });

  /**
   * The models of agents the repositories offer (the Allkin Hub, and any
   * source that holds an agents/ folder; 2026-11-03): what the "New agent"
   * window lists. An agent is never "installed": it goes through the
   * identity card of an import, which creates a new one each time, granted
   * nothing.
   */
  app.get("/api/agent-catalogue", async (req: Request, res: Response) => {
    // `?refresh=1` reads the repositories again; the Models window follows
    // it on GET /api/agent-catalogue/progress (the same reading as the
    // integrations': one catalogue for everything a repository holds).
    const refresh = req.query.refresh === "1";
    const tracking: CatalogueRefresh | null = refresh ? { steps: [], natives: "done", installed: [] } : null;
    if (tracking) catalogueRefresh = tracking;
    try {
      const catalogue = await fetchPluginCatalogue({
        refresh,
        onProgress: tracking ? (steps) => (tracking.steps = steps) : undefined,
      });
      const language = currentLanguage();
      res.json({
        failed: catalogue.failed,
        refreshSteps: tracking?.steps ?? [],
        agents: catalogue.agents.map(({ files, locales, repoUrl, filesUrl, ...entry }) => {
          const own = locales?.[language];
          return {
            ...entry,
            name: own?.name ?? entry.name,
            description: own?.description ?? entry.description,
            languages: Object.keys(locales ?? {}),
            size: files.reduce((sum, f) => sum + f.size, 0),
            fileCount: files.length,
            icon: entry.icon ? `/api/agent-catalogue/${entry.id}/icon` : null,
          };
        }),
      });
    } catch (error) {
      sendPluginError(res, error);
    } finally {
      if (catalogueRefresh === tracking) catalogueRefresh = null;
    }
  });

  app.get("/api/agent-catalogue/progress", (_req: Request, res: Response) => {
    res.json(catalogueRefresh ? { active: true, ...catalogueRefresh } : { active: false });
  });

  /** A model of agent, fetched and kept aside like an uploaded archive: the
   *  answer is its identity card (see agent-import.ts), and the import goes
   *  on from there — Verify, then Import, with the rights switched on there. */
  app.post("/api/agent-catalogue/:agentId/fetch", async (req: Request, res: Response) => {
    try {
      const { buffer, fileName, entry } = await fetchCatalogueAgentArchive(String(req.params.agentId ?? ""));
      const opened = openAgentArchive(buffer);
      // A model of Allkin's own repositories (signed): its rights are switched
      // on at first on its card (2026-11-22); any other repository's are off.
      const origin = repoValidates(entry.repo) ? "allkin" : "other";
      const token = stageArchive(buffer, fileName, origin);
      res.json(buildFastCard(token, fileName, opened, origin));
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  app.get("/api/agent-catalogue/:agentId/readme", async (req: Request, res: Response) => {
    try {
      res.json(await fetchCatalogueAgentReadme(String(req.params.agentId ?? ""), currentLanguage()));
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  app.get("/api/agent-catalogue/:agentId/icon", async (req: Request, res: Response) => {
    try {
      const icon = await fetchCatalogueAgentIcon(String(req.params.agentId ?? ""));
      if (!icon) {
        res.status(404).end();
        return;
      }
      res.setHeader("Cache-Control", "private, max-age=3600");
      // The picture of a model comes from a repository: shown, never run.
      res.setHeader("Content-Security-Policy", INERT_DOCUMENT_POLICY);
      res.type(icon.type).send(icon.data);
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  /* The gallery of avatars (2026-12-22): the libraries of the repositories,
     their names in the user's language, and their pictures one by one. */
  app.get("/api/avatars", async (_req: Request, res: Response) => {
    try {
      const language = currentLanguage();
      const libraries = await listAvatarLibraries();
      res.json({
        libraries: libraries.map((l) => ({
          id: l.id,
          kind: l.kind,
          name: l.locales[language] ?? l.name,
          items: l.items.map((i) => ({
            id: i.id,
            name: i.locales[language] ?? i.name,
            ground: i.ground ?? null,
            url: `/api/avatars/${l.id}/${i.id}?v=${l.files.find((f) => f.path === i.file)?.sha256.slice(0, 12) ?? ""}`,
          })),
        })),
      });
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  app.get("/api/avatars/:libraryId/:itemId", async (req: Request, res: Response) => {
    try {
      const picture = await fetchAvatarPicture(String(req.params.libraryId), String(req.params.itemId));
      if (!picture) {
        res.status(404).end();
        return;
      }
      res.setHeader("Cache-Control", "private, max-age=86400");
      res.setHeader("Content-Security-Policy", INERT_DOCUMENT_POLICY);
      res.type(picture.type).send(picture.data);
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  app.get("/api/plugin-catalogue/:pluginId/readme", async (req: Request, res: Response) => {
    try {
      res.json({ markdown: await fetchCatalogueReadme(String(req.params.pluginId)) });
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  app.get("/api/plugin-catalogue/:pluginId/icon", async (req: Request, res: Response) => {
    try {
      const icon = await fetchCatalogueIcon(String(req.params.pluginId));
      if (!icon) {
        res.status(404).end();
        return;
      }
      res.type(icon.type);
      if (icon.type === "image/svg+xml") res.setHeader("Content-Security-Policy", "script-src 'none'");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.send(icon.data);
    } catch {
      res.status(404).end();
    }
  });

  /**
   * `reinstall: true` in the body: the plugin already installed is installed
   * again from its repository — catalogue read again, every file downloaded
   * again — whatever its version. Settings and granted rights are kept.
   *
   * Installe ou met à jour depuis le catalogue. Une mise à jour arrête le
   * service, remplace les fichiers, et le relance seulement si plus rien ne
   * l'en empêche — un droit nouveau le laisse arrêté jusqu'à ce qu'on l'accorde.
   *
   * The plugins it requires and that are missing here are installed first
   * (`dependencies` in the answer names them); each arrives like any plugin,
   * with no right granted.
   */
  app.post("/api/plugins/:pluginId/install", async (req: Request, res: Response) => {
    const id = String(req.params.pluginId ?? "");
    if (!isValidPluginId(id)) {
      res.status(400).json({ error: t("http.plugins.invalidId") });
      return;
    }
    // A built-in tool has no catalogue: Reinstall puts Allkin's own copy back,
    // at once (no service to stop, no file to download).
    if (isNativePlugin(id)) {
      try {
        const result = reinstallBundledPlugin(id);
        clearPluginUpdateNotifications(id);
        ensurePluginAgent(id, supervisor, { refreshDescription: true });
        res.json({ ...result, restarted: false, dependencies: [], plugin: pluginDetail(loadPlugin(id)!) });
      } catch (error) {
        sendPluginError(res, error);
      }
      return;
    }
    // Followed by the installation window (GET …/install/progress), stopped by
    // its Cancel button (POST …/install/cancel).
    const tracking: InstallTracking = { controller: new AbortController(), progress: { step: "catalogue", done: 0, total: 0 } };
    installs.set(id, tracking);
    const { signal } = tracking.controller;
    const follow = (dependency?: string) => (step: InstallStep) => {
      tracking.progress = { ...step, ...(dependency ? { dependency } : {}) };
    };
    try {
      const status = pluginServiceStatus(id).state;
      const wasRunning = status === "running" || status === "restarting";
      if (wasRunning) await stopPluginService(id);
      let result: Awaited<ReturnType<typeof installPluginFromCatalogue>>;
      const dependencies: { id: string; name: string; version: string }[] = [];
      try {
        // `repo`: the source to install from, when the caller works in one
        // (a local repository being written in).
        const reinstall = req.body?.reinstall === true;
        if (reinstall && !loadPlugin(id)) throw new PluginError(t("http.plugins.notFound"), 404);
        const repo = isValidRepoId(req.body?.repo) ? req.body.repo : undefined;
        for (const dependency of await missingDependencies(id, repo)) {
          const dependencyName = dependency.locales?.[currentLanguage()]?.name ?? dependency.name;
          const installed = await installPluginFromCatalogue(dependency.id, dependency.repo, {
            onProgress: follow(dependencyName),
            signal,
          });
          ensurePluginAgent(dependency.id, supervisor);
          dependencies.push({
            id: dependency.id,
            name: dependency.locales?.[currentLanguage()]?.name ?? dependency.name,
            version: installed.version,
          });
        }
        result = await installPluginFromCatalogue(id, repo, { fresh: reinstall, onProgress: follow(), signal });
      } catch (error) {
        // Rien n'a été remplacé : l'ancienne version repart comme avant.
        if (wasRunning) {
          try {
            startPluginService(id);
          } catch {
            // Elle ne peut plus démarrer : son état le dira.
          }
        }
        throw error;
      }
      const plugin = loadPlugin(id)!;
      // Installé : l'annonce de mise à jour n'a plus lieu d'être.
      clearPluginUpdateNotifications(id);
      // Nouvelle version : son agent reprend le rôle et la description qu'elle livre.
      ensurePluginAgent(id, supervisor, { refreshDescription: true });
      let restarted = false;
      if (wasRunning && serviceBlockers(plugin).length === 0) {
        startPluginService(id);
        restarted = true;
      }
      res.json({ ...result, restarted, dependencies, plugin: pluginDetail(loadPlugin(id)!) });
    } catch (error) {
      sendPluginError(res, error);
    } finally {
      if (installs.get(id) === tracking) installs.delete(id);
    }
  });

  /** Where the installation of a plugin stands; `active: false` once over. */
  app.get("/api/plugins/:pluginId/install/progress", (req: Request, res: Response) => {
    const tracking = installs.get(String(req.params.pluginId ?? ""));
    res.json(tracking ? { active: true, ...tracking.progress } : { active: false });
  });

  /** Stops an installation before its next file: nothing already in place is
   *  replaced (it is put together in a temporary folder). */
  app.post("/api/plugins/:pluginId/install/cancel", (req: Request, res: Response) => {
    installs.get(String(req.params.pluginId ?? ""))?.controller.abort();
    res.json({ ok: true });
  });

  /** « Ignorer » dans la notification : cette version ne sera plus proposée. */
  app.post("/api/plugins/:pluginId/ignore-update", (req: Request, res: Response) => {
    const id = String(req.params.pluginId ?? "");
    const version = typeof req.body?.version === "string" ? req.body.version : "";
    if (!isValidPluginId(id) || !version || version.length > 40) {
      res.status(400).json({ error: t("http.plugins.invalidVersion") });
      return;
    }
    ignorePluginUpdate(id, version);
    res.json({ ok: true });
  });

  // Vérification régulière du catalogue (au démarrage, puis toutes les 6 h).
  startPluginUpdateWatch((id) => ensurePluginAgent(id, supervisor));
  // The services, all of which come from repositories: the local folders and
  // the copies kept on the disk now, the remote catalogues as soon as they answer.
  loadLocalServices();
  void loadExternalServices();

  app.delete("/api/plugins/:pluginId", async (req: Request, res: Response) => {
    const plugin = requirePlugin(req, res);
    if (!plugin) return;
    try {
      // Refused before anything stops: a built-in tool stays.
      if (isNativePlugin(plugin.id)) throw new PluginError(t("stores.plugins.nativeUninstall"), 403);
      await stopPluginService(plugin.id);
      uninstallPlugin(plugin.id);
      removePluginAgent(plugin.id, supervisor);
      clearPluginUpdateNotifications(plugin.id);
      res.json({ ok: true });
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  app.get("/api/plugins/:pluginId", (req: Request, res: Response) => {
    const plugin = requirePlugin(req, res);
    if (plugin) res.json({ plugin: pluginDetail(plugin) });
  });

  /**
   * Enregistre droits, réglages et autorisation de service, puis met le
   * service en accord avec eux : arrêté s'il n'a plus le droit de tourner,
   * redémarré s'il tournait (sa configuration arrive par l'environnement),
   * démarré s'il vient d'être autorisé et que plus rien ne l'en empêche.
   */
  app.put("/api/plugins/:pluginId/settings", async (req: Request, res: Response) => {
    const before = requirePlugin(req, res);
    if (!before) return;
    try {
      savePluginSettings(before.id, req.body ?? {});
      const after = loadPlugin(before.id)!;
      // Droits accordés à l'instant : l'agent du plugin naît ici.
      ensurePluginAgent(before.id, supervisor);
      const running = pluginServiceStatus(before.id).state !== "stopped" && pluginServiceStatus(before.id).state !== "crashed";
      let serviceAction: "stopped" | "restarted" | "started" | null = null;
      if (after.manifest?.service) {
        const blocked = serviceBlockers(after).length > 0;
        if (running && blocked) {
          await stopPluginService(before.id);
          serviceAction = "stopped";
        } else if (running) {
          await restartPluginService(before.id);
          serviceAction = "restarted";
        } else if (!blocked && !before.settings.serviceAllowed && after.settings.serviceAllowed) {
          startPluginService(before.id);
          serviceAction = "started";
        }
      }
      res.json({ plugin: pluginDetail(loadPlugin(before.id)!), serviceAction });
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  /**
   * Confie une tâche à l'agent du plugin et rend sa réponse, une fois le tour
   * terminé : { prompt } → { text }. C'est la porte par laquelle l'interface
   * d'un plugin fait travailler son agent (voir plugin-agents.ts et
   * supervisor.runTask). La session est jetable, invisible et sans
   * notification. Jusqu'à 5 minutes d'attente.
   */
  app.post("/api/plugins/:pluginId/agent/run", async (req: Request, res: Response) => {
    const plugin = requirePlugin(req, res);
    if (!plugin) return;
    if (!pluginAgentReady(plugin)) {
      res.status(409).json({ error: t("http.plugins.agentNotReady") });
      return;
    }
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      res.status(400).json({ error: t("http.plugins.emptyTask") });
      return;
    }
    if (prompt.length > 200_000) {
      res.status(413).json({ error: t("http.plugins.taskTooLong") });
      return;
    }
    const agentId = ensurePluginAgent(plugin.id, supervisor);
    if (!agentId) {
      res.status(500).json({ error: t("http.plugins.agentNotCreated") });
      return;
    }
    try {
      const result = await supervisor.runTask(agentId, prompt);
      res.json({ text: result.text, usage: result.usage ?? null });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /**
   * Opens one real-time transcription for a plugin: { model?, language? } →
   * { protocol, wsUrl, apiKey, model, language }. The plugin's page then talks
   * to the provider directly, with a key that lives two minutes; the key of the
   * service itself stays here. The service is the one the user chose in the
   * plugin's settings (a setting of type "service", capability "speech").
   * Errors carry a `code` — no_service, refused, unreachable, provider — for a
   * page that words them in its own language.
   */
  app.post("/api/plugins/:pluginId/speech/session", async (req: Request, res: Response) => {
    const plugin = requirePlugin(req, res);
    if (!plugin) return;
    const service = pluginService(plugin, "speech");
    const provider = service && speechProviderFor(service.provider);
    if (!service || !provider) {
      res.status(409).json({ code: "no_service", error: t("http.plugins.speech.noService") });
      return;
    }
    const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
    try {
      const session = await provider.openRealtime(service, text(req.body?.model, 100) || provider.defaultModel, text(req.body?.language, 10) || "auto");
      recordServiceCall(service.id, true);
      res.json(session);
    } catch (error) {
      recordServiceCall(service.id, false);
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[speech] ${plugin.id} → ${service.id}: ${message}`);
      if (error instanceof SpeechError) res.status(502).json({ code: error.code, status: error.status ?? null, error: message });
      else res.status(500).json({ code: "provider", error: message });
    }
  });

  app.post("/api/plugins/:pluginId/service/:action", async (req: Request, res: Response) => {
    const plugin = requirePlugin(req, res);
    if (!plugin) return;
    try {
      const action = String(req.params.action);
      if (action === "start") startPluginService(plugin.id);
      else if (action === "stop") await stopPluginService(plugin.id);
      else if (action === "restart") await restartPluginService(plugin.id);
      else {
        res.status(404).json({ error: t("http.plugins.unknownAction") });
        return;
      }
      res.json({ plugin: pluginDetail(loadPlugin(plugin.id)!) });
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  /**
   * Les plugins d'interface à charger dans la page, dans l'ordre. Seuls ceux à
   * qui rien ne manque y figurent : c'est ici que « fonction absente » se
   * décide. `?v=` porte la version, pour qu'une mise à jour ne soit pas
   * masquée par le cache du navigateur.
   */
  app.get("/api/plugins-ui", (_req: Request, res: Response) => {
    try {
      const plugins = listPlugins()
        .filter((p) => p.manifest?.ui && uiBlockers(p).length === 0)
        .map((p) => {
          const ui = p.manifest!.ui!;
          const url = (file: string) =>
            `/api/plugins/${p.id}/ui/${file}?v=${encodeURIComponent(p.manifest!.version)}`;
          return {
            id: p.id,
            name: p.manifest!.name,
            version: p.manifest!.version,
            // Not checked by Allkin (a source of the user's own): its views say so.
            validated: isNativePlugin(p.id) || readValidation(p.dir).status === "validated",
            provides: ui.provides,
            // Its object icon, worn by its windows and its apps (2026-11-04).
            icon: p.icon ? `/api/plugins/${p.id}/assets/${p.icon}` : null,
            html: ui.html.map(url),
            styles: ui.styles.map(url),
            scripts: ui.scripts.map(url),
          };
        });
      res.json({ apiVersion: PLUGIN_UI_API_VERSION, plugins });
    } catch (error) {
      sendPluginError(res, error);
    }
  });

  /** Fichiers d'un plugin d'interface : chemin sûr, extension connue, et
   *  seulement pour un plugin actif — un plugin dont on a retiré le droit
   *  « interface » ne sert plus rien à la page. */
  app.get(/^\/api\/plugins\/([a-z0-9-]+)\/ui\/(.+)$/, (req: Request, res: Response) => {
    const id = String(req.params[0]);
    const file = String(req.params[1]);
    const plugin = isValidPluginId(id) ? loadPlugin(id) : undefined;
    const ext = file.slice(file.lastIndexOf(".")).toLowerCase();
    if (!plugin?.manifest?.ui || uiBlockers(plugin).length || !isSafePluginFilePath(file) || !PLUGIN_UI_FILE_TYPES[ext]) {
      res.status(404).end();
      return;
    }
    const path = join(plugin.dir, file);
    if (!existsSync(path)) {
      res.status(404).end();
      return;
    }
    res.type(PLUGIN_UI_FILE_TYPES[ext]);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(readFileSync(path));
  });

  app.get("/api/plugins/:pluginId/readme", (req: Request, res: Response) => {
    const plugin = requirePlugin(req, res);
    if (!plugin) return;
    const path = localizedReadmePath(plugin.dir);
    if (!path) {
      res.status(404).json({ error: t("http.plugins.noReadme") });
      return;
    }
    res.json({ markdown: readFileSync(path, "utf-8") });
  });

  /** Vignette et images du README : un simple nom de fichier, à la racine du
   *  plugin, avec une extension d'image — même verrou que pour les services. */
  app.get("/api/plugins/:pluginId/assets/:file", (req: Request, res: Response) => {
    const plugin = requirePlugin(req, res);
    if (!plugin) return;
    const fichier = String(req.params.file);
    const extension = fichier.slice(fichier.lastIndexOf(".")).toLowerCase();
    const chemin = join(plugin.dir, fichier);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fichier) || fichier.includes("..") || !README_IMAGE_TYPES[extension] || !existsSync(chemin)) {
      res.status(404).end();
      return;
    }
    res.type(README_IMAGE_TYPES[extension]);
    // Un SVG de plugin est affiché en <img> : ses scripts n'y tournent pas,
    // mais ouvert directement il ne doit pas en exécuter non plus.
    if (extension === ".svg") res.setHeader("Content-Security-Policy", "script-src 'none'");
    res.setHeader("Cache-Control", "private, max-age=60");
    res.send(readFileSync(chemin));
  });

  /* -------------------------------------------------------------------------
     Skills — "competences" for the user (see skills-store.ts, skills-repo.ts)
     ------------------------------------------------------------------------- */

  function sendSkillError(res: Response, error: unknown): void {
    if (error instanceof SkillError || error instanceof PluginError) res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }

  function requireSkill(req: Request, res: Response): LoadedSkill | undefined {
    const id = String(req.params.skillId ?? "");
    const skill = isValidSkillId(id) ? loadSkill(id) : undefined;
    if (!skill) res.status(404).json({ error: t("stores.skills.notFound") });
    return skill;
  }

  /** An installed skill as the page shows it, with the agents that own it. */
  function skillSummary(skill: LoadedSkill) {
    const owners = listAgents().filter((a) => a.skillIds?.includes(skill.id)).map((a) => a.id);
    return {
      id: skill.id,
      ...localizeSkill(skill.header, skill.manifest.locales),
      version: skill.manifest.version,
      author: skill.manifest.author ?? null,
      homepage: skill.manifest.homepage ?? null,
      icon: skill.manifest.icon ? `/api/skills/${skill.id}/assets/${skill.manifest.icon}` : null,
      category: skill.manifest.category ?? "other",
      drawing: skill.manifest.drawing ?? null,
      validation: skill.validation,
      agentIds: owners,
    };
  }

  app.get("/api/skills", (_req: Request, res: Response) => {
    try {
      res.json({ skills: listSkills().map(skillSummary) });
    } catch (error) {
      sendSkillError(res, error);
    }
  });

  /**
   * The refresh of the competences under way, followed by the window of
   * their Refresh button (GET /api/skill-catalogue/progress): each source
   * read, then every skill of the catalogue brought here.
   */
  interface SkillRefresh {
    steps: CatalogueReadStep[];
    sync: SkillSync;
  }
  let skillRefresh: SkillRefresh | null = null;

  app.get("/api/skill-catalogue/progress", (_req: Request, res: Response) => {
    res.json(skillRefresh ? { active: true, ...skillRefresh } : { active: false });
  });

  /**
   * The catalogue of the competences, each entry annotated with what is here.
   * `?refresh=1` reads the repositories again and then brings the installed
   * skills to the version of the catalogue (a skill is downloaded only when
   * an agent is given it, 2026-11-03); the agents that own a replaced skill
   * are restarted so the new text reaches them.
   */
  app.get("/api/skill-catalogue", async (req: Request, res: Response) => {
    const refresh = req.query.refresh === "1";
    const tracking: SkillRefresh | null = refresh ? { steps: [], sync: emptySkillSync() } : null;
    if (tracking) skillRefresh = tracking;
    try {
      const catalogue = await fetchSkillCatalogue({
        refresh,
        onProgress: tracking ? (steps) => (tracking.steps = steps) : undefined,
      });
      if (tracking) {
        tracking.sync = await syncSkillsFromCatalogue(
          catalogue.skills,
          (sync) => (tracking.sync = sync),
          (id) => {
            for (const agent of listAgents()) if (agent.skillIds?.includes(id)) supervisor.stopAgent(agent.id);
          },
        );
        recordSkillUpdates(tracking.sync.updated);
      }
      const installed = new Map(listSkills().map((k) => [k.id, k]));
      res.json({
        source: catalogue.source,
        fetchedAt: catalogue.fetchedAt,
        failed: catalogue.failed,
        // Each source as this refresh read it, and what it brought here, for its window.
        refreshSteps: tracking?.steps ?? [],
        sync: tracking?.sync ?? null,
        skills: catalogue.skills.map(({ files, locales, dir, repoUrl, filesUrl, ...entry }) => {
          const local = installed.get(entry.id);
          const own = locales?.[currentLanguage()];
          return {
            ...entry,
            name: own?.name ?? entry.name,
            description: own?.description ?? entry.description,
            category: entry.category ?? "other",
            drawing: entry.drawing ?? null,
            size: files.reduce((sum, f) => sum + f.size, 0),
            fileCount: files.length,
            local: Boolean(dir),
            icon: entry.icon ? `/api/skill-catalogue/${entry.id}/icon` : null,
            installed: Boolean(local),
            installedVersion: local?.manifest.version ?? null,
            updateAvailable: Boolean(local && compareVersions(entry.version, local.manifest.version) > 0),
            agentIds: local ? skillSummary(local).agentIds : [],
          };
        }),
      });
    } catch (error) {
      sendSkillError(res, error);
    } finally {
      if (tracking && skillRefresh === tracking) skillRefresh = null;
    }
  });

  app.get("/api/skill-catalogue/:skillId/readme", async (req: Request, res: Response) => {
    try {
      res.json({ markdown: await fetchSkillCatalogueReadme(String(req.params.skillId)) });
    } catch (error) {
      sendSkillError(res, error);
    }
  });

  app.get("/api/skill-catalogue/:skillId/icon", async (req: Request, res: Response) => {
    try {
      const icon = await fetchSkillCatalogueIcon(String(req.params.skillId));
      if (!icon) {
        res.status(404).end();
        return;
      }
      res.type(icon.type);
      if (icon.type === "image/svg+xml") res.setHeader("Content-Security-Policy", "script-src 'none'");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.send(icon.data);
    } catch {
      res.status(404).end();
    }
  });

  // No route installs or removes one skill: giving a competence to an agent
  // (PATCH /api/agents/:id, skillIds) downloads it on the way (2026-11-03),
  // the refresh above updates the installed ones, and nothing is taken away.

  app.get("/api/skills/:skillId", (req: Request, res: Response) => {
    const skill = requireSkill(req, res);
    if (!skill) return;
    res.json({ skill: skillSummary(skill) });
  });

  app.get("/api/skills/:skillId/readme", (req: Request, res: Response) => {
    const skill = requireSkill(req, res);
    if (!skill) return;
    const path = localizedSkillReadmePath(skill.dir);
    if (!path) {
      res.status(404).json({ error: t("http.plugins.noReadme") });
      return;
    }
    res.json({ markdown: readFileSync(path, "utf-8") });
  });

  /** Icon and README images: a plain file name at the root of the skill, same lock as plugins. */
  app.get("/api/skills/:skillId/assets/:file", (req: Request, res: Response) => {
    const skill = requireSkill(req, res);
    if (!skill) return;
    const file = String(req.params.file);
    const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
    const path = join(skill.dir, file);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file) || file.includes("..") || !README_IMAGE_TYPES[extension] || !existsSync(path)) {
      res.status(404).end();
      return;
    }
    res.type(README_IMAGE_TYPES[extension]);
    if (extension === ".svg") res.setHeader("Content-Security-Policy", "script-src 'none'");
    res.setHeader("Cache-Control", "private, max-age=60");
    res.send(readFileSync(path));
  });

  /** An account that is connected: each of its products is tried with its
   *  token, in the background — an API not enabled on the provider's side
   *  shows on its own service, with the provider's words. */
  function probeAccountProducts(accountId: string, only?: (product: ServiceConnection) => boolean): void {
    if (getService(accountId)?.status !== "connected") return;
    for (const product of linkedServices(accountId)) {
      if (only && !only(product)) continue;
      void probeService(product)
        .then((result) => {
          if (getService(product.id)) updateService(product.id, { status: result.ok ? "connected" : "error", lastError: result.ok ? undefined : result.message });
        })
        .catch(() => {});
    }
  }

  app.get("/api/services", (_req: Request, res: Response) => {
    // `serves`: the capabilities the service serves for the agents (its page says so).
    // `mailbox`: a service an action may wait on for mail (mail-watch.ts).
    res.json({ services: listServices().map((service) => ({ ...service, serves: servedCapabilities(service.id), mailbox: isMailbox(service.provider), homeAssistant: isHaService(service.id) })), usage: serviceUsage() });
  });

  /* The devices of a Home Assistant installation, for the page of an action
     "in the house" (ha-house.ts): read now, through the service's own
     connection — nothing kept, nothing written. A failure is a code the page
     words: `auth`, `unreachable`, `timeout`, `config`… */
  app.get("/api/services/:serviceId/house", async (req: Request, res: Response) => {
    try {
      res.json(await readHouse(String(req.params.serviceId), currentLanguage()));
    } catch (error) {
      if (error instanceof HaError) res.status(error.code === "config" ? 400 : 502).json({ error: error.message, code: error.code });
      else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Pause / resume: a route of its own, since PATCH resets the two switches it
  // is not sent (exposeSecret, autoApprove).
  app.post("/api/services/:serviceId/pause", (req: Request, res: Response) => {
    if (typeof req.body?.paused !== "boolean") {
      res.status(400).json({ error: t("http.services.pausedInvalid") });
      return;
    }
    try {
      res.json({ service: setServicePaused(req.params.serviceId as string, req.body.paused) });
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/services", (req: Request, res: Response) => {
    const body = req.body ?? {};
    const input: CreateServiceInput = {
      label: typeof body.label === "string" ? body.label : "",
      provider: typeof body.provider === "string" ? body.provider : "custom",
      /* Trois formes, et pas une de plus : ce qui n'est pas reconnu retombe sur
         OAuth2. Le client n'invente pas ce champ, il recopie le préréglage. */
      authType:
        body.authType === "api_key" ? "api_key" : body.authType === "session" ? "session" : body.authType === "basic" ? "basic" : body.authType === "none" ? "none" : "oauth2",
      clientId: typeof body.clientId === "string" ? body.clientId : undefined,
      clientSecret: typeof body.clientSecret === "string" ? body.clientSecret : undefined,
      authorizeUrl: typeof body.authorizeUrl === "string" ? body.authorizeUrl : undefined,
      tokenUrl: typeof body.tokenUrl === "string" ? body.tokenUrl : undefined,
      scopes: Array.isArray(body.scopes) ? body.scopes.filter((s: unknown) => typeof s === "string") : undefined,
      apiBaseUrl: typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : undefined,
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      pinnedValue: typeof body.pinnedValue === "string" ? body.pinnedValue : undefined,
      agentNotes: typeof body.agentNotes === "string" ? body.agentNotes : undefined,
      // Booléen strict : rien d'autre ne doit pouvoir lever ce garde-fou.
      exposeSecret: body.exposeSecret === true,
      // Idem : lever une validation ne se déduit jamais d'une valeur ambiguë.
      autoApprove: body.autoApprove === true,
      // An SSH service: the fingerprint its test learnt, checked by the store.
      hostKey: typeof body.hostKey === "string" ? body.hostKey : undefined,
      // An account: the products ticked, read by the store against the definitions.
      products: body.products,
      // Placement du secret : seules les trois formes connues passent, tout le
      // reste retombe sur le préréglage du fournisseur (ou l'en-tête).
      secretPlacement:
        body.secretPlacement === "query" || body.secretPlacement === "path" || body.secretPlacement === "header"
          ? body.secretPlacement
          : undefined,
      apiKeyHeader: typeof body.apiKeyHeader === "string" ? body.apiKeyHeader : undefined,
      apiKeyPrefix: typeof body.apiKeyPrefix === "string" ? body.apiKeyPrefix : undefined,
      apiKeySuffix: typeof body.apiKeySuffix === "string" ? body.apiKeySuffix : undefined,
      // En-têtes fixes : uniquement des paires de chaînes, pas d'objet libre.
      extraHeaders:
        body.extraHeaders && typeof body.extraHeaders === "object" && !Array.isArray(body.extraHeaders)
          ? (Object.fromEntries(
              Object.entries(body.extraHeaders as Record<string, unknown>).filter(
                (paire): paire is [string, string] => typeof paire[1] === "string"
              )
            ) as Record<string, string>)
          : undefined,
    };
    try {
      const service = createService(input);
      res.status(201).json({ service });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /**
   * Modification d'un service. Les champs de secret laissés vides gardent la
   * valeur enregistrée : une clé ne ressort jamais d'ici, le formulaire ne peut
   * donc pas la réafficher pour la renvoyer telle quelle.
   */
  /**
   * Éprouve une connexion SANS l'enregistrer.
   *
   * Tester après création laisserait un service cassé derrière chaque essai
   * raté ; on éprouve donc un brouillon en mémoire, et le client n'enregistre
   * que si ça passe. `serviceId` permet de reprendre les secrets déjà stockés
   * quand on modifie sans retaper la clé.
   */
  app.post("/api/services/test", async (req: Request, res: Response) => {
    const body = req.body ?? {};
    const texte = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
    const existant = typeof body.serviceId === "string" ? getService(body.serviceId) : undefined;
    const provider = texte(body.provider) ?? existant?.provider ?? "custom";
    const preset = PROVIDER_PRESETS[provider];

    const brouillon: ServiceConnection = {
      id: existant?.id ?? "brouillon",
      label: texte(body.label) ?? existant?.label ?? t("http.services.draftLabel"),
      provider,
      authType:
        body.authType === "api_key"
          ? "api_key"
          : body.authType === "session"
            ? "session"
            : body.authType === "none"
              ? "none"
              : body.authType === "basic"
                ? "basic"
                : existant?.authType ?? preset?.authType ?? "oauth2",
      createdAt: existant?.createdAt ?? new Date().toISOString(),
      status: "pending",
      apiBaseUrl: texte(body.apiBaseUrl) ?? existant?.apiBaseUrl ?? preset?.apiBaseUrl,
      // Champ vide = on reprend le secret enregistré, comme à la modification.
      apiKey: texte(body.apiKey) ?? existant?.apiKey,
      secretPlacement:
        body.secretPlacement === "query" || body.secretPlacement === "path" || body.secretPlacement === "header"
          ? body.secretPlacement
          : existant?.secretPlacement ?? preset?.secretPlacement,
      apiKeyHeader: texte(body.apiKeyHeader) ?? existant?.apiKeyHeader ?? preset?.apiKeyHeader,
      apiKeyPrefix: texte(body.apiKeyPrefix) ?? existant?.apiKeyPrefix ?? preset?.apiKeyPrefix,
      apiKeySuffix: texte(body.apiKeySuffix) ?? existant?.apiKeySuffix ?? preset?.apiKeySuffix,
      extraHeaders: existant?.extraHeaders ?? preset?.extraHeaders,
      pinnedValue: texte(body.pinnedValue) ?? existant?.pinnedValue,
      accessToken: existant?.accessToken,
      refreshToken: existant?.refreshToken,
      tokenExpiresAt: existant?.tokenExpiresAt,
      tokenUrl: texte(body.tokenUrl) ?? existant?.tokenUrl ?? preset?.tokenUrl,
      authorizeUrl: texte(body.authorizeUrl) ?? existant?.authorizeUrl ?? preset?.authorizeUrl,
      // Propriété du fournisseur, jamais un choix de l'utilisateur : le
      // préréglage en décide, le formulaire ne le propose pas.
      oauthGrant: existant?.oauthGrant ?? preset?.oauthGrant,
      // Propriété du fournisseur, comme oauthGrant : sans elle, la sonde d'un
      // service signé partirait sans signature et récolterait un 401.
      requestSigning: existant?.requestSigning ?? preset?.requestSigning,
      /* Lus dans la requête, comme apiKey juste au-dessus — champ vide = on
         reprend ce qui est enregistré.

         Ils ne l'étaient pas : tant qu'un service OAuth2 non connecté était
         court-circuité avant la sonde, personne n'en avait besoin ici. Depuis
         qu'un service en client_credentials s'éprouve vraiment, les ignorer
         revenait à tester une connexion sans les identifiants qu'on vient de
         saisir — et à conclure qu'ils manquaient. */
      clientId: texte(body.clientId) ?? existant?.clientId,
      clientSecret: texte(body.clientSecret) ?? existant?.clientSecret,
      scopes: Array.isArray(body.scopes)
        ? body.scopes.filter((x: unknown) => typeof x === "string")
        : existant?.scopes,
      /* An SSH service: the fingerprint the page holds — the saved one, or the
         one a first test showed —, checked by the probe. "" (or none on a new
         service) learns it. The secret the page switched away from is not
         tried: a key alone, or a password alone. */
      hostKey:
        typeof body.hostKey === "string"
          ? SSH_HOST_KEY_PATTERN.test(body.hostKey)
            ? body.hostKey
            : undefined
          : existant?.hostKey,
      // A product of an account is tried with the account's token.
      accountId: existant?.accountId,
    };
    if (preset?.ssh && body.sshAuth === "key") delete brouillon.clientSecret;
    if (preset?.ssh && body.sshAuth === "password") delete brouillon.apiKey;

    /* Un service OAuth2 pas encore connecté n'a rien à éprouver : c'est le flux
       d'autorisation lui-même qui fait office de test. On le dit, plutôt que de
       renvoyer un échec qui ferait croire à une erreur de saisie.

       Sauf en « client_credentials » : là il n'y a pas de flux d'autorisation,
       et les identifiants saisis suffisent à demander un jeton. La sonde est
       donc le SEUL moment où l'utilisateur peut apprendre qu'il s'est trompé de
       secret — on la laisse s'exécuter. */
    const parRedirection = (brouillon.oauthGrant ?? "authorization_code") === "authorization_code";
    let jetonPresent = Boolean(brouillon.accessToken);
    try {
      const compte = accountOf(brouillon);
      if (compte) jetonPresent = Boolean(compte.accessToken);
    } catch {
      // A broken link: the probe says so.
      jetonPresent = true;
    }
    if (brouillon.authType === "oauth2" && parRedirection && !jetonPresent) {
      res.json({
        ok: true,
        skipped: true,
        message: t("http.services.oauthTestSkipped"),
      });
      return;
    }

    const resultat = await probeService(brouillon);
    // Le service déjà enregistré retient ce que la sonde a appris : le statut
    // affiché sur la carte doit refléter la dernière vérification.
    if (existant) {
      updateService(existant.id, {
        status: resultat.ok ? "connected" : "error",
        lastError: resultat.ok ? undefined : resultat.message,
      });
    }
    res.json(resultat);
  });

  /**
   * Essai d'envoi sur un service enregistré : il produit un effet visible
   * (Telegram poste vraiment le message). Distinct de /test, qui ne fait que
   * lire — pour un service dont le métier est d'envoyer, seul un envoi prouve
   * que la destination est la bonne.
   */
  app.post("/api/services/:serviceId/live-test", async (req: Request, res: Response) => {
    const service = getService(req.params.serviceId as string);
    if (!service) {
      res.status(404).json({ error: t("http.services.unknown") });
      return;
    }
    const resultat = await liveTestService(service);
    updateService(service.id, {
      status: resultat.ok ? "connected" : "error",
      lastError: resultat.ok ? undefined : resultat.message,
    });
    res.json(resultat);
  });

  app.patch("/api/services/:serviceId", (req: Request, res: Response) => {
    const body = req.body ?? {};
    const texte = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
    const before = isValidServiceId(req.params.serviceId as string) ? getService(req.params.serviceId as string) : undefined;
    try {
      const service = editService(req.params.serviceId as string, {
        label: texte(body.label),
        apiBaseUrl: texte(body.apiBaseUrl),
        clientId: texte(body.clientId),
        clientSecret: texte(body.clientSecret),
        authorizeUrl: texte(body.authorizeUrl),
        tokenUrl: texte(body.tokenUrl),
        apiKey: texte(body.apiKey),
        apiKeyHeader: texte(body.apiKeyHeader),
        apiKeyPrefix: texte(body.apiKeyPrefix),
        apiKeySuffix: texte(body.apiKeySuffix),
        secretPlacement:
          body.secretPlacement === "query" || body.secretPlacement === "path" || body.secretPlacement === "header"
            ? body.secretPlacement
            : undefined,
        scopes: Array.isArray(body.scopes) ? body.scopes.filter((x: unknown) => typeof x === "string") : undefined,
        pinnedValue: texte(body.pinnedValue),
        // Chaîne vide acceptée : c'est ainsi qu'on efface une note.
        agentNotes: typeof body.agentNotes === "string" ? body.agentNotes : undefined,
        // Booléen strict : rien d'autre ne doit pouvoir lever ce garde-fou.
        exposeSecret: body.exposeSecret === true,
        autoApprove: body.autoApprove === true,
        hostKey: typeof body.hostKey === "string" ? body.hostKey : undefined,
        sshAuth: body.sshAuth === "key" || body.sshAuth === "password" ? body.sshAuth : undefined,
        products: body.products,
      });
      // A product ticked on an account that stays connected (its permission
      // was already granted): tried at once, like after a sign-in.
      if (body.products !== undefined) probeAccountProducts(service.id, (product) => product.status === "pending");
      // The machine an agent may reach changed its proof of identity: a line.
      if (before?.hostKey !== service.hostKey) {
        logEvent(service.hostKey ? "ssh.remote.hostkey.trusted" : "ssh.remote.hostkey.forgotten", {
          target: { kind: "service", id: service.id, name: service.label },
          // The head of each fingerprint, as for the machine's own keys.
          data: { ...(service.hostKey ? { fingerprint: service.hostKey.slice(0, 16) } : {}), ...(before?.hostKey ? { previous: before.hostKey.slice(0, 16) } : {}) },
        });
      }
      res.json({ service });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /* An SSH service (services/ssh): a pair of keys for the form. The private
     half goes to the page once, into the form, and is saved with the service
     like a pasted one; nothing is kept here. The public half is the line to
     add to the account's ~/.ssh/authorized_keys on the machine. */
  app.post("/api/services/ssh-keypair", (_req: Request, res: Response) => {
    const pair = generateEd25519(`allkin@${osHostname()}`);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      privateKey: pair.privateKey,
      publicKey: `${pair.publicKey.type} ${pair.publicKey.blob.toString("base64")} ${pair.publicKey.comment}`.trim(),
      fingerprint: pair.fingerprint,
    });
  });

  /** The public half of an SSH service's key, to put on the machine again. */
  app.get("/api/services/:serviceId/ssh-public-key", (req: Request, res: Response) => {
    const serviceId = req.params.serviceId as string;
    const service = isValidServiceId(serviceId) ? getService(serviceId) : undefined;
    if (!service || !PROVIDER_PRESETS[service.provider]?.ssh) {
      res.status(404).json({ error: t("http.services.unknown") });
      return;
    }
    const key = service.apiKey ? sshPublicKeyOf(service.apiKey, `allkin@${osHostname()}`) : null;
    res.json({ publicKey: key?.line ?? null, fingerprint: key?.fingerprint ?? null });
  });

  app.delete("/api/services/:serviceId", (req: Request, res: Response) => {
    const serviceId = req.params.serviceId as string;
    if (!isValidServiceId(serviceId)) {
      res.status(400).json({ error: t("http.common.invalidId") });
      return;
    }
    removeService(serviceId);
    res.json({ ok: true });
  });

  // Démarre le flux OAuth2 : redirige le navigateur vers l'écran de consentement
  // du fournisseur. redirect_uri : par défaut calculé depuis la requête (marche
  // tant que l'accès au serveur se fait toujours via la même URL que celle
  // enregistrée côté fournisseur). Si l'app est jointe par plusieurs
  // adresses (IP Tailscale, hostname MagicDNS, reverse proxy...), ça diverge
  // de ce qui est enregistré chez le fournisseur -> forcer ALLKIN_PUBLIC_URL
  // (ex: https://mon-host.ts.net:9191) pour fixer une origine stable, la
  // même que celle collée dans la console du fournisseur (Google Cloud
  // Console > Identifiants > URI de redirection autorisés). state aléatoire
  // = protection CSRF, vérifié au retour dans /oauth/callback.
  app.get("/api/services/:serviceId/oauth/start", (req: Request, res: Response) => {
    const serviceId = req.params.serviceId as string;
    if (!isValidServiceId(serviceId)) {
      res.status(400).json({ error: t("http.common.invalidId") });
      return;
    }
    // A product is connected by connecting its account.
    const asked = getService(serviceId);
    let service = asked;
    try {
      service = (asked && accountOf(asked)) ?? asked;
    } catch {
      service = undefined;
    }
    if (!service || service.authType !== "oauth2" || !service.authorizeUrl || !service.clientId) {
      console.log(`[oauth] start refused for "${serviceId}": service not found or misconfigured.`);
      res.status(400).json({ error: t("http.oauth.serviceMisconfigured") });
      return;
    }

    cleanupExpiredOAuthStates();
    const state = randomUUID();
    pendingOAuthStates.set(state, { serviceId: service.id, createdAt: Date.now() });

    const redirectUri = resolveOAuthRedirectUri(req);
    const url = new URL(service.authorizeUrl);
    url.searchParams.set("client_id", service.clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("access_type", "offline"); // Google : requis pour obtenir un refresh_token
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", state);
    const scopes = requestedScopes(service);
    if (scopes.length) url.searchParams.set("scope", scopes.join(" "));

    console.log(
      `[oauth] start "${service.label}" (${service.id}, ${service.provider}) — ` +
        `redirect_uri=${redirectUri} scopes=[${scopes.join(", ")}]`
    );
    console.log(`[oauth] -> redirecting to ${service.authorizeUrl}`);

    res.redirect(url.toString());
  });

  // Le fournisseur redirige ici après consentement (ou refus). Toujours dans
  // le même navigateur que celui qui a démarré le flux -> le cookie de session
  // Allkin est présent (SameSite=Lax autorise les navigations top-level).
  app.get("/api/services/oauth/callback", async (req: Request, res: Response) => {
    const { code, state, error: oauthError } = req.query;
    console.log(
      `[oauth] callback received — state=${typeof state === "string" ? state.slice(0, 8) + "…" : state} ` +
        `code=${typeof code === "string" ? "present" : "absent"} error=${oauthError ?? "none"}`
    );
    if (typeof state !== "string" || !pendingOAuthStates.has(state)) {
      console.log(`[oauth] callback refused: state invalid or expired (${pendingOAuthStates.size} pending).`);
      res.status(400).send(t("http.oauth.invalidState"));
      return;
    }
    const { serviceId } = pendingOAuthStates.get(state)!;
    pendingOAuthStates.delete(state);

    const service = getService(serviceId);
    if (!service || !service.tokenUrl || !service.clientId) {
      console.log(`[oauth] callback refused for "${serviceId}": service not found or misconfigured.`);
      res.status(400).send(t("http.oauth.serviceNotFound"));
      return;
    }

    if (oauthError || typeof code !== "string") {
      console.log(`[oauth] "${service.label}" (${serviceId}): authorization refused by the provider — ${oauthError}`);
      updateService(serviceId, { status: "error", lastError: String(oauthError || t("http.oauth.authorizationRefused")) });
      res.redirect("/?servicesError=1");
      return;
    }

    try {
      const redirectUri = resolveOAuthRedirectUri(req);
      console.log(`[oauth] "${service.label}" (${serviceId}): exchanging the code for a token — redirect_uri=${redirectUri}`);
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: service.clientId,
        redirect_uri: redirectUri,
        ...(service.clientSecret ? { client_secret: service.clientSecret } : {}),
      });
      const tokenRes = await fetch(service.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!tokenRes.ok) {
        const text = await tokenRes.text().catch(() => "");
        console.log(`[oauth] "${service.label}" (${serviceId}): exchange failed (${tokenRes.status}) — ${text.slice(0, 300)}`);
        throw new Error(t("http.oauth.exchangeFailed", { status: tokenRes.status, detail: text.slice(0, 300) }));
      }
      const data = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
      };
      updateService(serviceId, {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        tokenExpiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : undefined,
        status: "connected",
        lastError: undefined,
      });
      console.log(
        `[oauth] "${service.label}" (${serviceId}): connected` +
          (data.refresh_token ? " (with refresh_token)." : " (without refresh_token — reconnection required at expiry).")
      );
      probeAccountProducts(serviceId);
      res.redirect("/");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`[oauth] "${service.label}" (${serviceId}): error — ${message}`);
      updateService(serviceId, {
        status: "error",
        lastError: message,
      });
      res.redirect("/?servicesError=1");
    }
  });

  /** What the explorer needs beside a listing of the machine: the mode, where
   *  its bin is, what keeps the folder shown out of reach (the event log:
   *  read, never changed), whether Allkin's user may write in it, and whether
   *  "Edit as root" is possible (`root`, allkin-admin.ts). */
  function allkinListing(path: string): { writable: boolean; bin: string; canWrite: boolean; root: boolean; lock?: AllkinLock } {
    const folder = resolveDataPath(ALLKIN_SCOPE, path, { names: true });
    const lock = allkinLock(folder);
    let canWrite = true;
    try {
      accessSync(folder, fsConstants.W_OK);
    } catch {
      canWrite = false;
    }
    return { writable: preferences().explorerWritable, bin: trashRelativePath(ALLKIN_SCOPE), canWrite, root: adminAvailable(), ...(lock ? { lock } : {}) };
  }

  /** What a page shows of a folder: the answer of the route below, and what
   *  the pages that show it are sent when it changes (folder-watch.ts). */
  function folderListing(agentId: string, path: string) {
    const entries = listDataEntries(agentId, path);
    // The explorer (allkin-files.ts): the mode it is in, its bin, and what
    // keeps the folder shown out of reach — it follows all three.
    const allkin = agentId === ALLKIN_SCOPE ? allkinListing(path) : {};
    // `folder`: where the folder is on the disk, for every scope — the tab
    // of the explorer shows it, and a path is copied from it.
    return { path, folder: resolveDataPath(agentId, path, { names: true }), entries, ...allkin };
  }
  const folderWatches = createFolderWatches(folderListing);

  app.get("/api/agents/:agentId/data", requireValidIds("agentId"), (req: Request, res: Response) => {
    const path = typeof req.query.path === "string" ? req.query.path : "";
    try {
      res.json(folderListing(req.params.agentId as string, path));
    } catch (error) {
      res
        .status(error instanceof DataPathError ? 400 : 404)
        .json({ error: dataErrorText(error) });
    }
  });

  // The profile's card (2026-10-14): what was touched last.
  app.get("/api/agents/:agentId/data/recent", requireValidIds("agentId"), (req: Request, res: Response) => {
    res.json({ entries: recentDataEntries(req.params.agentId as string) });
  });

  // The sub-agents at work and those just ended (2026-10-19): a profile opened meanwhile draws its satellites.
  app.get("/api/agents/:agentId/subagents", requireValidIds("agentId"), (req: Request, res: Response) => {
    res.json({ subagents: supervisor.getSubagents(req.params.agentId as string) });
  });

  app.get("/api/agents/:agentId/data/file", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const path = typeof req.query.path === "string" ? req.query.path : "";
    const forceDownload = req.query.download === "1";
    // "Edit as root" (allkin-admin.ts): a file of the machine, asked for by name.
    const root = req.query.root === "1";
    try {
      const agentId = req.params.agentId as string;
      const filePath = resolveDataPath(agentId, path);
      if (root && (agentId !== ALLKIN_SCOPE || !adminAvailable())) throw new AdminError(path, "ENOSUDO");
      // The machine: what may not be changed from here opens read only in its
      // editor, which says why (allkinReadOnly). Always sent, "none" when it
      // may be changed: a 304 updates the headers the browser kept, and a
      // header left out would leave the old answer in place.
      if (agentId === ALLKIN_SCOPE) res.setHeader("X-Allkin-Read-Only", allkinReadOnly(filePath, { root }) ?? "none");
      if (root && systemRefusesReading(filePath)) await sendFileAsRoot(res, filePath, forceDownload);
      else sendStoredFile(res, filePath, forceDownload);
    } catch (error) {
      res.status(fileErrorStatus(error, 404)).json({ error: fileErrorText(error) });
    }
  });

  /* The preview of an HTML file (server/html-preview.ts): the text editor
     asks for the address of a frame that shows the page in an origin of its
     own; the page and what sits beside it are served from there, without the
     session. */
  app.post("/api/agents/:agentId/data/preview", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const path = typeof req.body?.path === "string" ? req.body.path : "";
    // A page of ~/.allkin would read, through its ticket, everything beside it.
    if (agentId === ALLKIN_SCOPE) {
      res.status(400).json({ error: t("data.allkin.noPreview") });
      return;
    }
    let filePath: string;
    try {
      filePath = resolveDataPath(agentId, path);
    } catch (error) {
      res
        .status(error instanceof DataPathError ? 400 : 404)
        .json({ error: dataErrorText(error) });
      return;
    }
    if (!PREVIEW_EXTENSIONS.has(extname(filePath).toLowerCase())) {
      res.status(400).json({ error: t("http.files.previewPagesOnly") });
      return;
    }
    let isFile = false;
    try {
      isFile = statSync(filePath).isFile();
    } catch {
      // Missing: answered below.
    }
    if (!isFile) {
      res.status(404).json({ error: t("http.files.notFound") });
      return;
    }
    res.json({ url: htmlPreview.issue(agentId, filePath, req.ip ?? "", sessionTokenOf(req) ?? "") });
  });

  app.get(PREVIEW_ROUTE, (req: Request, res: Response) => htmlPreview.serve(req, res));

  // Enregistrement depuis l'éditeur web. Le client sauvegarde au fil de la
  // frappe : la route doit donc rester idempotente et bon marché — elle réécrit
  // le fichier tel quel, sans fusion ni versionnage.
  app.put("/api/agents/:agentId/data/file", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const path = typeof req.query.path === "string" ? req.query.path : "";
    const content = typeof req.body?.content === "string" ? req.body.content : null;
    // "Edit as root" (allkin-admin.ts): saved through sudo where Allkin's user may not write.
    const root = req.query.root === "1";
    if (content === null) {
      res.status(400).json({ error: t("http.files.missingContent") });
      return;
    }
    if (refusedByPageLock(res, req.params.agentId as string, path)) return;
    try {
      const agentId = req.params.agentId as string;
      const filePath = resolveDataPath(agentId, path, { change: "write" });
      if (root && (agentId !== ALLKIN_SCOPE || !adminAvailable())) throw new AdminError(path, "ENOSUDO");
      if (existsSync(filePath) && statSync(filePath).isDirectory()) {
        throw new DataPathError(t("http.files.isFolder"));
      }
      if (root) {
        res.json({ ok: true, modifiedAt: await writeMachineFileAsRoot(path, content) });
        return;
      }
      writeDataFile(agentId, path, content);
      res.json({ ok: true, modifiedAt: statSync(filePath).mtime.toISOString() });
    } catch (error) {
      res.status(fileErrorStatus(error, 500)).json({ error: fileErrorText(error) });
    }
  });

  app.delete("/api/agents/:agentId/data/file", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const path = typeof req.query.path === "string" ? req.query.path : "";
    if (refusedByPageLock(res, req.params.agentId as string, path)) return;
    try {
      await deleteDataEntryAsync(req.params.agentId as string, path);
      res.json({ ok: true });
    } catch (error) {
      res.status(fileErrorStatus(error, 404)).json({ error: fileErrorText(error) });
    }
  });

  /** Ce que pèse un élément, et ce qu'il contient. Appelé à l'ouverture du menu
   *  contextuel : un dossier n'a pas de taille tant que personne ne l'a
   *  parcouru (voir statDataEntry). */
  app.get("/api/agents/:agentId/data/stat", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const chemin = typeof req.query.path === "string" ? req.query.path : "";
    try {
      res.json(await statDataEntry(req.params.agentId as string, chemin));
    } catch (error) {
      res
        .status(error instanceof DataPathError ? 400 : 404)
        .json({ error: dataErrorText(error) });
    }
  });

  /**
   * Exécute un script de data/ et rend sa sortie AU FUR ET À MESURE.
   *
   * Un flux, et non une réponse : un script qui compile ou qui déploie parle
   * pendant des minutes, et attendre la fin pour tout montrer d'un coup revient
   * à ne rien montrer — on ne saurait pas s'il travaille ou s'il est planté.
   *
   * Le format est du NDJSON, une ligne par événement : `start` d'abord (qui
   * porte l'identifiant nécessaire pour arrêter), puis autant de `out`/`err`
   * que nécessaire, puis `end`. Le navigateur lit ça avec un simple lecteur de
   * flux — pas de WebSocket à ouvrir pour une fenêtre qui vit trente secondes,
   * pas de second vocabulaire de messages à tenir à jour.
   *
   * COUPER LA CONNEXION ARRÊTE LE SCRIPT. La fenêtre d'exécution est le seul
   * endroit d'où on peut le suivre et l'interrompre ; la fermer en laissant le
   * processus vivre produirait un orphelin que plus rien ne peut ni montrer ni
   * tuer. L'interface le dit sur le bouton.
   */
  app.post("/api/agents/:agentId/data/run", requireValidIds("agentId"), (req: Request, res: Response) => {
    const chemin = typeof req.body?.path === "string" ? req.body.path : "";
    // A script runs as an agent, from its folder: the shared folder is no
    // agent's, nor is ~/.allkin.
    if (req.params.agentId === SHARE_SCOPE || req.params.agentId === ALLKIN_SCOPE) {
      res.status(400).json({ error: t(req.params.agentId === SHARE_SCOPE ? "http.files.shareNoRun" : "data.allkin.noRun") });
      return;
    }

    const ligne = (objet: unknown) => {
      if (!res.writableEnded) res.write(JSON.stringify(objet) + "\n");
    };

    /* The arguments: one line, cut here by no shell (script-args.ts). A line
       that cannot be cut is refused with its code — the window shows the
       reason under its field, and nothing has started. */
    const argsLine = typeof req.body?.args === "string" ? req.body.args : "";
    let args: string[];
    try {
      args = splitArguments(argsLine);
    } catch (error) {
      if (!(error instanceof ScriptArgsError)) throw error;
      res.status(400).json({ error: error.message, code: "script-args" });
      return;
    }

    let pret: ScriptPret;
    try {
      /* Le lancement est demandé AVANT d'écrire quoi que ce soit : tant qu'aucun
         octet n'est parti, un refus peut encore être un vrai code HTTP, que le
         client traite comme n'importe quelle erreur d'API. Une fois le flux
         commencé, il ne reste que le corps pour se plaindre. */
      pret = lancerScript({
        agentId: req.params.agentId as string,
        chemin,
        args,
        onSortie: (flux, texte) => ligne({ type: flux, texte }),
        onFin: (fin) => {
          ligne({ type: "end", ...fin });
          if (!res.writableEnded) res.end();
        },
      });
    } catch (error) {
      const statut = error instanceof DataPathError ? 400 : error instanceof ScriptError ? 404 : 500;
      res.status(statut).json({ error: dataErrorText(error) });
      return;
    }

    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    // Un proxy qui tamponnerait rendrait le direct inutile — c'est tout l'objet
    // de cette route. Nginx lit le second, les autres le premier.
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    // The line that just started heads the history of its script.
    rememberArgs(req.params.agentId as string, chemin, argsLine);
    ligne({ type: "start", runId: pret.runId, argv: pret.argv, cwd: pret.cwd, utilisateur: pret.utilisateur, nom: pret.nom });

    res.on("close", () => {
      // Fin normale : le processus est déjà terminé, arreterScript ne trouve
      // plus rien et ne fait rien. Fermeture prématurée : il meurt ici.
      if (!res.writableEnded) arreterScript(pret.runId);
    });
  });

  /** The arguments already used for a script, the last line first: what the
   *  run window shows when it opens (script-args.ts). */
  app.get("/api/agents/:agentId/data/run/history", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const path = typeof req.query.path === "string" ? req.query.path : "";
    if (agentId === SHARE_SCOPE || agentId === ALLKIN_SCOPE || !path) {
      res.json({ history: [] });
      return;
    }
    res.json({ history: argsHistory(agentId, path) });
  });

  /** Takes one line out of that history — the user's own gesture, from the window. */
  app.delete("/api/agents/:agentId/data/run/history", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const path = typeof req.body?.path === "string" ? req.body.path : "";
    const args = typeof req.body?.args === "string" ? req.body.args : "";
    if (agentId === SHARE_SCOPE || agentId === ALLKIN_SCOPE || !path) {
      res.json({ ok: false, history: [] });
      return;
    }
    try {
      const ok = forgetArgs(agentId, path, args);
      res.json({ ok, history: argsHistory(agentId, path) });
    } catch (error) {
      res.status(500).json({ error: dataErrorText(error) });
    }
  });

  /** Arrêt demandé depuis la fenêtre d'exécution. Le flux se ferme tout seul
   *  ensuite, par le chemin normal — il n'y a pas deux façons de finir. */
  app.post("/api/agents/:agentId/data/run/:runId/stop", requireValidIds("agentId"), (req: Request, res: Response) => {
    const runId = String(req.params.runId ?? "");
    res.json({ ok: arreterScript(runId) });
  });

  app.post("/api/agents/:agentId/data/mkdir", requireValidIds("agentId"), (req: Request, res: Response) => {
    const path = typeof req.body?.path === "string" ? req.body.path : "";
    try {
      createDataDir(req.params.agentId as string, path);
      res.status(201).json({ ok: true });
    } catch (error) {
      res.status(error instanceof DataPathError ? 400 : 500).json({ error: dataErrorText(error) });
    }
  });

  /**
   * Dépôt de fichiers dans data/, un par requête.
   *
   * UN FICHIER PAR REQUÊTE, ET C'EST VOULU. Un dossier glissé depuis
   * l'explorateur du système peut en contenir des centaines : les envoyer en un
   * seul bloc obligerait à tout garder en mémoire des deux côtés, et un seul
   * fichier fautif ferait échouer l'ensemble. Ici, chaque fichier réussit ou
   * échoue seul, la progression est exacte, et un dépôt interrompu laisse ce
   * qui était déjà passé.
   *
   * Le chemin de destination est relatif et peut porter des dossiers : c'est
   * ainsi que l'arborescence d'origine est reconstruite (voir saveDataUpload).
   */
  const dataUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES },
  });
  app.post(
    "/api/agents/:agentId/data/upload",
    requireValidIds("agentId"),
    keepRequestContext(dataUpload.single("file")),
    (req: Request, res: Response) => {
      const file = (req as Request & { file?: { buffer: Buffer; originalname: string } }).file;
      if (!file) {
        res.status(400).json({ error: t("http.common.noFile") });
        return;
      }
      // Le chemin vient du champ `path` ; à défaut, le nom du fichier seul —
      // c'est le cas d'un fichier déposé hors de tout dossier.
      const chemin = typeof req.body?.path === "string" && req.body.path.trim() ? req.body.path : file.originalname;
      try {
        const ecrit = saveDataUpload(req.params.agentId as string, chemin, file.buffer);
        res.status(201).json({ path: ecrit });
      } catch (error) {
        res
          .status(error instanceof DataPathError ? 400 : 500)
          .json({ error: dataErrorText(error) });
      }
    }
  );

  /**
   * Création d'un dossier déposé. Distincte de /data/mkdir, qui refuse un
   * dossier déjà présent : un dépôt recrée les mêmes dossiers plusieurs fois,
   * et une erreur au deuxième passage n'aiderait personne.
   */
  app.post("/api/agents/:agentId/data/upload-dir", requireValidIds("agentId"), (req: Request, res: Response) => {
    const chemin = typeof req.body?.path === "string" ? req.body.path : "";
    try {
      res.status(201).json({ path: createUploadDir(req.params.agentId as string, chemin) });
    } catch (error) {
      res
        .status(error instanceof DataPathError ? 400 : 500)
        .json({ error: dataErrorText(error) });
    }
  });

  // Une seule route pour copier et déplacer : même validation (source/
  // destination), seul le geste final (cpSync vs renameSync) diffère.
  function handleDataCopyOrMove(mode: "copy" | "move") {
    return async (req: Request, res: Response) => {
      const from = typeof req.body?.from === "string" ? req.body.from : "";
      const to = typeof req.body?.to === "string" ? req.body.to : "";
      // `fromAgent`: the item comes from another folder — an agent's, or the
      // shared one (SHARE_SCOPE). Without it, both paths are in this folder.
      const fromAgent = typeof req.body?.fromAgent === "string" ? req.body.fromAgent : (req.params.agentId as string);
      if (!isValidId(fromAgent)) {
        res.status(400).json({ error: t("http.common.invalidParameter", { name: "fromAgent" }) });
        return;
      }
      if (mode === "move" && refusedByPageLock(res, fromAgent, from)) return;
      if (refusedByPageLock(res, req.params.agentId as string, to)) return;
      try {
        await transferDataEntry(fromAgent, from, req.params.agentId as string, to, mode);
        res.json({ ok: true });
      } catch (error) {
        res.status(error instanceof DataPathError ? 400 : 500).json({ error: dataErrorText(error) });
      }
    };
  }
  app.post("/api/agents/:agentId/data/copy", requireValidIds("agentId"), handleDataCopyOrMove("copy"));
  app.post("/api/agents/:agentId/data/move", requireValidIds("agentId"), handleDataCopyOrMove("move"));

  // Vide la corbeille d'un coup. Distinct de delete-many, qui passerait par
  // deleteDataEntry élément par élément : ici, tout part définitivement.
  app.post("/api/agents/:agentId/data/trash/empty", requireValidIds("agentId"), (req: Request, res: Response) => {
    try {
      res.json({ ok: true, removed: emptyTrash(req.params.agentId as string) });
    } catch (error) {
      res.status(500).json({ error: dataErrorText(error) });
    }
  });

  /* --------------------------------------------------------------------------
     Webhook d'upload (côté réglages)
     --------------------------------------------------------------------------
     La route publique qui reçoit les fichiers est montée bien plus haut, avant
     l'authentification (server/webhook.ts). Ces trois-ci sont l'inverse : elles
     ne reçoivent aucun fichier, elles ne font que montrer, remplacer ou retirer
     l'URL — et exigent donc une session, comme le reste de l'API.
     ------------------------------------------------------------------------ */

  /** URL absolue à copier dans le service tiers. Construite à partir de l'hôte
   *  demandé : Allkin est joint tantôt en local, tantôt via un proxy TLS, et
   *  personne ne configure une adresse publique quelque part pour ça. */
  function webhookUrl(req: Request, token: string): string {
    return `${req.protocol}://${req.get("host") ?? `localhost:${port}`}${webhookPath(token)}`;
  }

  function respondWithWebhook(req: Request, res: Response, token: string | undefined): void {
    res.json({
      enabled: Boolean(token),
      url: token ? webhookUrl(req, token) : null,
      folder: `${UPLOAD_DIR_NAME}/`,
      maxBytes: MAX_UPLOAD_BYTES,
    });
  }

  app.get("/api/agents/:agentId/webhook", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agent = getAgent(req.params.agentId as string);
    if (!agent) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    // Consulté sans créer : tant que l'utilisateur n'a pas activé le webhook,
    // l'agent n'a pas d'URL — donc pas de porte ouverte qu'il ignore.
    respondWithWebhook(req, res, agent.webhookToken);
  });

  /** Active le webhook, ou en régénère l'URL si elle a fuité. Une seule route
   *  pour les deux : côté serveur c'est le même geste — poser un jeton neuf —
   *  la seule différence étant qu'il y en avait un avant, ou pas. */
  app.post("/api/agents/:agentId/webhook", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    if (!getAgent(agentId)) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    const token = req.body?.rotate === true ? rotateWebhookToken(agentId) : ensureWebhookToken(agentId);
    respondWithWebhook(req, res, token);
  });

  app.delete("/api/agents/:agentId/webhook", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    if (!getAgent(agentId)) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    revokeWebhookToken(agentId);
    respondWithWebhook(req, res, undefined);
  });

  app.post("/api/agents/:agentId/data/delete-many", requireValidIds("agentId"), async (req: Request, res: Response) => {
    // Une chaîne seule est acceptée comme une liste d'un élément : les deux
    // formes arrivent selon l'encodage de la requête.
    const brut = req.body?.paths;
    const paths = (Array.isArray(brut) ? brut : typeof brut === "string" ? [brut] : []).filter(
      (p: unknown): p is string => typeof p === "string"
    );
    if (paths.length === 0) {
      res.status(400).json({ error: t("http.files.nothingToDelete") });
      return;
    }
    for (const path of paths) if (refusedByPageLock(res, req.params.agentId as string, path)) return;
    res.json(await deleteDataEntries(req.params.agentId as string, paths));
  });

  /** Formats proposés à la création. La liste vient du serveur : l'interface
   *  n'a pas à savoir ce qu'il sait produire. */
  app.get("/api/archive-formats", (_req: Request, res: Response) => {
    res.json({ formats: ARCHIVE_FORMATS });
  });

  /** Archive des éléments DANS data/ — à ne pas confondre avec /data/zip, qui
   *  fabrique un flux à télécharger et n'écrit rien. */
  app.post("/api/agents/:agentId/data/archive", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const brut = req.body?.paths;
    const paths = (Array.isArray(brut) ? brut : typeof brut === "string" ? [brut] : []).filter(
      (p: unknown): p is string => typeof p === "string"
    );
    const destination = typeof req.body?.destination === "string" ? req.body.destination : "";
    const format = typeof req.body?.format === "string" ? req.body.format : "zip";
    try {
      const chemin = await createArchive(req.params.agentId as string, paths, destination, format as ArchiveFormat);
      res.status(201).json({ path: chemin });
    } catch (error) {
      const attendu = error instanceof ArchiveError || error instanceof DataPathError;
      res.status(attendu ? 400 : 500).json({ error: dataErrorText(error) });
    }
  });

  /** Extrait une archive dans un dossier voisin portant son nom. */
  app.post("/api/agents/:agentId/data/extract", requireValidIds("agentId"), async (req: Request, res: Response) => {
    const chemin = typeof req.body?.path === "string" ? req.body.path : "";
    try {
      res.json(await extractArchive(req.params.agentId as string, chemin));
    } catch (error) {
      const attendu = error instanceof ArchiveError || error instanceof DataPathError;
      res.status(attendu ? 400 : 500).json({ error: dataErrorText(error) });
    }
  });

  // ZIP à la volée des éléments cochés (fichiers et/ou dossiers) — même patron
  // que l'export d'agent (agent-export.ts) : rien n'est écrit sur disque,
  // l'archive est construite directement dans le flux de réponse.
  app.post("/api/agents/:agentId/data/zip", requireValidIds("agentId"), formBody, (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    /* Le navigateur poste un FORMULAIRE (voir telechargerZip) : un champ
       `paths` unique y rend une chaîne, plusieurs rendent un tableau.
       Télécharger un seul dossier échouait faute de cette normalisation. */
    const brutZip = req.body?.paths;
    const paths = (Array.isArray(brutZip) ? brutZip : typeof brutZip === "string" ? [brutZip] : []).filter(
      (p: unknown): p is string => typeof p === "string"
    );
    if (paths.length === 0) {
      res.status(400).json({ error: t("http.files.nothingToDownload") });
      return;
    }
    let resolved: { abs: string; name: string; isDir: boolean }[];
    try {
      resolved = paths.map((path: string) => {
        // Taken whole: in the explorer, never a folder that holds a secret (allkin-files.ts).
        const abs = resolveDataPath(agentId, path, { whole: true });
        if (!existsSync(abs)) throw new DataPathError(t("http.files.pathNotFound", { path }));
        return { abs, name: basename(abs), isDir: statSync(abs).isDirectory() };
      });
    } catch (error) {
      res.status(error instanceof DataPathError ? 400 : 500).json({ error: dataErrorText(error) });
      return;
    }

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${t("http.files.zipName")}"`);
    res.setHeader("Cache-Control", "no-store");

    const archive = new ZipArchive();
    archive.on("warning", () => {
      // Élément disparu en cours de route : l'archive reste valide sans lui.
    });
    archive.on("error", (err: Error) => res.destroy(err));
    archive.pipe(res);
    for (const entry of resolved) {
      if (entry.isDir) archive.directory(entry.abs, entry.name);
      else archive.file(entry.abs, { name: entry.name });
    }
    void archive.finalize();
  });

  // Vue d'ensemble de l'historique d'un agent : ses sessions (méta seulement —
  // le contenu de chacune se charge à la demande via la route .../history
  // ci-dessous, une fois sélectionnée dans la page Historique), ses
  // délégations et ses réponses marquées, en un seul appel.
  app.get("/api/agents/:agentId/history", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const agent = getAgent(agentId);
    if (!agent) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }

    res.json({
      agent,
      sessions: listSessions(agentId),
      delegations: readDelegationRecords(agentId),
      flags: readFlags(agentId),
    });
  });

  // Fil de la session active d'un agent — et seulement elle : les sessions
  // archivées ne s'y mélangent plus (voir le bouton Sessions et la page
  // Historique pour les retrouver). `sessionId` est aussi la session à
  // utiliser pour composer un nouveau message ; une toute neuve est créée si
  // l'agent n'a encore aucune conversation active.
  //
  // `?sessionId=` (2026-10-13): the session the conversation window showed
  // when it was left — it comes back to it, as long as it is still active.
  // Several can be (a mission's new conversation, a terminal attached): the
  // latest one is only the answer when none is asked for.
  app.get("/api/agents/:agentId/feed", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const agent = getAgent(agentId);
    if (!agent) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }

    const sessionId = activeSessionFor(agentId, req.query.sessionId) ?? createSession(agentId);

    const events: Array<{ sessionId: string; type: string; timestamp?: string } & Record<string, unknown>> = [];
    for (const event of readHistory(resolveSessionFilePath(agentId, sessionId))) {
      events.push({ ...event, sessionId });
    }
    for (const record of readSessionUsage(agentId, sessionId)) {
      events.push({
        sessionId,
        type: "turn_usage",
        timestamp: record.ts,
        durationMs: record.durationMs,
        models: record.models,
        ...(record.subagents ? { subagents: record.subagents } : {}),
        ...(record.screens ? { screens: record.screens } : {}),
        ...(record.context ? { context: record.context } : {}),
      });
    }
    events.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));

    // Propositions de commande encore en attente de validation : jamais
    // écrites dans l'historique (elles sont éphémères), donc absentes des
    // `events` ci-dessus. Sans ça, rouvrir le fil après en avoir changé
    // ferait disparaître une demande d'approbation toujours active côté agent.
    // Those of the session shown only (2026-11-02): with several sessions of
    // one agent open side by side, a card drawn in every thread would be
    // answered from the wrong one. What waits in another session is on the
    // System page's "To handle" and in the bell.
    const pendingApprovals = supervisor.getPendingProposals(agentId).filter((proposal) => proposal.sessionId === sessionId);
    // Idem pour les formulaires encore à remplir : l'agent attend toujours,
    // le fil doit les redessiner.
    const pendingForms = supervisor.getPendingForms(agentId).filter((request) => request.sessionId === sessionId);

    // Turns in flight: a conversation opened in the middle of one draws its
    // work indicator from this — since when, and what the agent did so far.
    const work = supervisor.getWork(agentId);

    // The work folder of the session (work-folder.ts) or its work file
    // (server/work-file.ts): the composer's pill.
    const workFolder = conversationFolder(agent, sessionId);
    const workFile = agent.plugin ? null : getWorkFile(agentId, sessionId);

    res.json({ agent, sessionId, events, pendingApprovals, pendingForms, work, workFolder, workFile, goal: goals.view(agentId, sessionId), now: Date.now() });
  });

  /** The active session `asked` names, else the agent's latest active one, else null. */
  function activeSessionFor(agentId: string, asked: unknown): string | null {
    const active = listSessions(agentId).filter((session) => session.status === "active");
    return active.find((session) => session.id === asked)?.id ?? active[0]?.id ?? null;
  }

  /**
   * A brand-new conversation, as the "+" of the conversation makes it: a new
   * session beside the agent's others (2026-11-02: several run side by side,
   * nothing is archived any more) — unless the session left (`previous`) is
   * still blank, then it simply serves.
   */
  function freshSession(agentId: string, previous: string | null): string {
    if (previous && readHistory(resolveSessionFilePath(agentId, previous)).length === 0) return previous;
    return createSession(agentId);
  }

  /** A conversation just archived or compacted: the review of the agent's
   *  memory reads it, in the background (memory-review.ts); a profile shown
   *  hears of what it changed. */
  function reviewArchived(agentId: string, sessionId: string): void {
    scheduleMemoryReview(agentId, sessionId, () => broadcastActivity({ type: "agent_memory", agentId }));
  }

  /**
   * A message to the agent's conversation, sent by the page rather than typed
   * in the composer: the button of a tool that directs the agent (a plugin's
   * workbench), or the box of the agent's profile. Same path as a mission —
   * the active session (the one the page shows, `sessionId`, when it is still
   * active), the message broadcast to the conversations open on this agent.
   * `newSession: true` starts a new conversation first (the profile), the one
   * the page showed being archived.
   */
  app.post("/api/agents/:agentId/message", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    if (!getAgent(agentId)) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text || text.length > 200_000) {
      res.status(400).json({ error: t("http.agents.messageRequired") });
      return;
    }
    if (supervisor.isPaused()) {
      res.status(409).json({ error: new AgentsPausedError().message, code: "agents-paused" });
      return;
    }
    if (getAgent(agentId)?.disabled) {
      res.status(409).json({ error: new AgentDisabledError(agentId).message, code: "agent-disabled" });
      return;
    }
    const shown = activeSessionFor(agentId, req.body?.sessionId);
    const sessionId = req.body?.newSession === true ? freshSession(agentId, shown) : (shown ?? createSession(agentId));
    supervisor.sendUserMessage(agentId, sessionId, text);
    broadcastToAgent(agentId, { type: "user_message", sessionId, text });
    res.status(201).json({ sessionId });
  });

  /* The audit of an agent (2026-10-15, server/agent-audit.ts): a session that
     probes its rights, judged by the server from the tool calls it observes. */
  registerAgentAuditRoutes(app, { supervisor, requireValidIds, broadcastActivity, broadcastToAgent });

  /* The work file of a conversation (2026-11-20, server/work-file.ts): the
     lock of a file while an agent works on it, its undo, and the watcher of
     the files the pages show. */
  const workFiles = createWorkFiles({ supervisor, broadcastActivity: (payload) => broadcastActivity(payload) });
  workFiles.registerRoutes(app);
  // A goal's turns work on the file of the conversation as the user's do.
  goals.workFile = { start: workFiles.startTurn, abort: workFiles.abortTurn };
  /** A route about to change a file an agent works on: refused (409). */
  function refusedByPageLock(res: Response, scope: string, path: string): boolean {
    try {
      workFiles.assertUnlocked(resolveDataPath(scope, path, { entry: true }));
      return false;
    } catch (error) {
      if (!(error instanceof WorkFileError)) return false;
      res.status(error.status).json({ error: error.message, code: error.code });
      return true;
    }
  }

  app.post("/api/agents/:agentId/read", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const timestamp = typeof req.body?.timestamp === "string" ? req.body.timestamp : new Date().toISOString();
    // The session read, when the page names it: it gets its own mark, and
    // the agent's other sessions keep what waits in them.
    const sessionId = typeof req.body?.sessionId === "string" && isValidId(req.body.sessionId) ? req.body.sessionId : undefined;
    markRead(agentId, timestamp, sessionId);
    res.json({ ok: true });
  });

  app.get("/api/agents/:agentId/flags", requireValidIds("agentId"), (req: Request, res: Response) => {
    res.json({ flags: readFlags(req.params.agentId as string) });
  });

  // Bascule : le même appel pose ou retire le drapeau. L'appelant n'a pas à
  // savoir dans quel état il se trouve.
  app.post("/api/agents/:agentId/flags", requireValidIds("agentId"), (req: Request, res: Response) => {
    const { sessionId, messageTimestamp, excerpt } = req.body ?? {};
    if (typeof sessionId !== "string" || !isValidId(sessionId) || typeof messageTimestamp !== "string") {
      res.status(400).json({ error: t("http.agents.flags.missingFields") });
      return;
    }
    const result = toggleFlag(
      req.params.agentId as string,
      sessionId,
      messageTimestamp,
      typeof excerpt === "string" ? excerpt : ""
    );
    res.json(result);
  });

  // Each session with whether a turn of hers is in flight (2026-11-02): the
  // Sessions menu and window say which ones work while several run.
  /** The sessions of an agent and where each one stands: the agent at work in
   *  it, how many replies wait to be read (2026-11-09: the green dot of its
   *  row), and whether a cleanup must leave it — an active one at work, with a
   *  reply not read or a goal under way. */
  function sessionsWithState(agentId: string) {
    const working = new Set(supervisor.getWork(agentId).map((work) => work.sessionId));
    const sessions = listSessions(agentId);
    const unread = unreadBySession(agentId, sessions);
    return sessions.map((session) => {
      const state = { working: working.has(session.id), unread: unread.get(session.id) ?? 0 };
      const held = session.status === "active" && (state.working || state.unread > 0 || goals.isOpen(agentId, session.id));
      return { ...session, ...state, held };
    });
  }

  app.get("/api/agents/:agentId/sessions", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    res.json({ sessions: sessionsWithState(agentId) });
  });

  // Answers a command waiting for approval from outside its conversation (the
  // notifications panel). Same effect as the buttons of the conversation, and
  // only for a proposal still waiting: a stale click does nothing.
  app.post("/api/agents/:agentId/approval", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const { sessionId, requestId, approved, remember } = req.body ?? {};
    if (typeof sessionId !== "string" || typeof requestId !== "string" || typeof approved !== "boolean") {
      res.status(400).json({ error: t("http.approval.invalid") });
      return;
    }
    if (!supervisor.respondApproval(agentId, sessionId, requestId, approved, readApprovalRemember(remember))) {
      res.status(409).json({ error: t("http.approval.gone"), code: "approval-gone" });
      return;
    }
    res.json({ ok: true });
  });

  /* ---- The work folder of a conversation (work-folder.ts) ----
     Chosen by the user from the conversation's pill: the choice is the grant,
     no right is asked (the owner's decision, 2026-10-30). Never for a tool's
     agent. Each change is a line of the thread and of the journal. */
  function workFolderRefused(res: Response, error: unknown): void {
    const code = error instanceof WorkFolderError ? error.code : "not-found";
    res.status(400).json({ error: t(`http.workFolder.${code}` as MessageKey), code });
  }
  function workFolderSession(req: Request, res: Response): { agentId: string; sessionId: string } | null {
    const agentId = req.params.agentId as string;
    const sessionId = req.params.sessionId as string;
    const agent = getAgent(agentId);
    if (!agent) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return null;
    }
    if (agent.plugin) {
      res.status(403).json({ error: t("http.workFolder.pluginAgent"), code: "plugin-agent" });
      return null;
    }
    if (!listSessions(agentId).some((session) => session.id === sessionId && session.status === "active")) {
      res.status(404).json({ error: t("http.agents.sessions.unknown") });
      return null;
    }
    return { agentId, sessionId };
  }

  /* A folder of one of the user's computers (computer-folder.ts, 2026-12-21):
     chosen in the window of their system by Allkin Client, which gives its
     `scope`. What the page says is checked for what can be — the right of the
     agent, a computer reachable that serves folders, a folder that is not a
     whole disk —; that the scope is real, the client says at each use. */
  function setConversationComputerFolder(at: { agentId: string; sessionId: string }, body: Record<string, unknown>, res: Response): void {
    const refuse = (status: number, code: "computerRight" | "computerUnreachable" | "not-absolute" | "too-wide" | "protected" | "not-found") =>
      res.status(status).json({ error: t(`http.workFolder.${code}` as MessageKey), code });
    if (!resolveRights(getAgent(at.agentId)).canUseComputers) return void refuse(403, "computerRight");
    const computer = typeof body.computerId === "string" ? getComputer(body.computerId) : undefined;
    if (!computer?.capabilities.folders) return void refuse(409, "computerUnreachable");
    const scope = typeof body.scope === "string" && /^[A-Za-z0-9_-]{16,200}$/.test(body.scope) ? body.scope : "";
    const path = cleanComputerText(body.path, 1_000);
    if (!scope || !path || path !== body.path) return void refuse(400, "not-found");
    const refusal = computerFolderRefusal(path, computer.os);
    if (refusal) return void refuse(400, refusal);
    const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
    const folder = setComputerFolder(at.agentId, at.sessionId, { computer: { id: computer.id, name: computer.name }, scope, name, path, mode: body.mode === "write" ? "write" : "read" });
    appendHistoryEvent(resolveSessionFilePath(at.agentId, at.sessionId), {
      type: "work_folder",
      timestamp: folder.setAt,
      workFolder: { path: folder.path, mode: folder.mode, computer: computer.name },
    });
    dropWorkFile(at.agentId, at.sessionId);
    logEvent("session.folder.set", {
      target: { kind: "session", id: at.sessionId, agentId: at.agentId },
      data: { path: folder.path, mode: folder.mode, computer: computer.name },
    });
    res.json({ workFolder: folder });
  }
  /** The work folder of a conversation, of this machine or of a computer:
   *  the second only while the agent may use the user's computers. */
  function conversationFolder(agent: AgentMeta, sessionId: string) {
    if (agent.plugin) return null;
    return getWorkFolder(agent.id, sessionId) ?? (resolveRights(agent).canUseComputers ? getComputerFolder(agent.id, sessionId) : null);
  }

  app.get("/api/agents/:agentId/sessions/:sessionId/work-folder", requireValidIds("agentId", "sessionId"), (req: Request, res: Response) => {
    const at = workFolderSession(req, res);
    if (!at) return;
    res.json({ workFolder: conversationFolder(getAgent(at.agentId)!, at.sessionId) });
  });

  app.put("/api/agents/:agentId/sessions/:sessionId/work-folder", requireValidIds("agentId", "sessionId"), (req: Request, res: Response) => {
    const at = workFolderSession(req, res);
    if (!at) return;
    const { path, mode } = req.body ?? {};
    if (req.body?.place === "computer") {
      setConversationComputerFolder(at, req.body as Record<string, unknown>, res);
      return;
    }
    let folder;
    try {
      folder = setWorkFolder(at.agentId, at.sessionId, typeof path === "string" ? path : "", mode === "read" ? "read" : "write");
    } catch (error) {
      workFolderRefused(res, error);
      return;
    }
    appendHistoryEvent(resolveSessionFilePath(at.agentId, at.sessionId), {
      type: "work_folder",
      timestamp: folder.setAt,
      workFolder: { path: folder.path, mode: folder.mode },
    });
    dropWorkFile(at.agentId, at.sessionId);
    logEvent("session.folder.set", {
      target: { kind: "session", id: at.sessionId, agentId: at.agentId },
      data: { path: folder.path, mode: folder.mode },
    });
    res.json({ workFolder: folder });
  });

  app.delete("/api/agents/:agentId/sessions/:sessionId/work-folder", requireValidIds("agentId", "sessionId"), (req: Request, res: Response) => {
    const at = workFolderSession(req, res);
    if (!at) return;
    if (clearWorkFolder(at.agentId, at.sessionId)) {
      appendHistoryEvent(resolveSessionFilePath(at.agentId, at.sessionId), { type: "work_folder", timestamp: new Date().toISOString(), workFolder: null });
      logEvent("session.folder.cleared", { target: { kind: "session", id: at.sessionId, agentId: at.agentId } });
    }
    res.json({ workFolder: null });
  });

  /* ---- The work file of a conversation (server/work-file.ts) ----
     One file of the user's open tabs, chosen from the pill's menu or from
     the strip over the send box in a split screen: a file the agent reaches
     already — no right is widened. It takes the place of the work folder, and
     the work folder takes its place. Each change is a line of the thread and
     of the journal. */
  function dropWorkFile(agentId: string, sessionId: string): void {
    if (!clearWorkFile(agentId, sessionId)) return;
    appendHistoryEvent(resolveSessionFilePath(agentId, sessionId), { type: "work_file", timestamp: new Date().toISOString(), workFile: null });
    logEvent("session.file.cleared", { target: { kind: "session", id: sessionId, agentId } });
  }

  app.get("/api/agents/:agentId/sessions/:sessionId/work-file", requireValidIds("agentId", "sessionId"), (req: Request, res: Response) => {
    const at = workFolderSession(req, res);
    if (!at) return;
    res.json({ workFile: getWorkFile(at.agentId, at.sessionId) });
  });

  app.put("/api/agents/:agentId/sessions/:sessionId/work-file", requireValidIds("agentId", "sessionId"), (req: Request, res: Response) => {
    const at = workFolderSession(req, res);
    if (!at) return;
    let file;
    try {
      file = setWorkFile(at.agentId, at.sessionId, workFiles.refOf(req.body));
    } catch (error) {
      workFiles.sendError(res, error);
      return;
    }
    if (clearWorkFolder(at.agentId, at.sessionId)) {
      appendHistoryEvent(resolveSessionFilePath(at.agentId, at.sessionId), { type: "work_folder", timestamp: file.setAt, workFolder: null });
      logEvent("session.folder.cleared", { target: { kind: "session", id: at.sessionId, agentId: at.agentId } });
    }
    appendHistoryEvent(resolveSessionFilePath(at.agentId, at.sessionId), {
      type: "work_file",
      timestamp: file.setAt,
      workFile: { scope: file.scope, path: file.path, name: file.name },
    });
    logEvent("session.file.set", {
      target: { kind: "session", id: at.sessionId, agentId: at.agentId },
      data: { scope: file.scope, path: file.path },
    });
    res.json({ workFile: file });
  });

  app.delete("/api/agents/:agentId/sessions/:sessionId/work-file", requireValidIds("agentId", "sessionId"), (req: Request, res: Response) => {
    const at = workFolderSession(req, res);
    if (!at) return;
    dropWorkFile(at.agentId, at.sessionId);
    res.json({ workFile: null });
  });

  // The last folders used, whichever agent they were given to.
  app.get("/api/work-folder/recent", (_req: Request, res: Response) => {
    res.json({ folders: recentWorkFolders().map(({ path, mode }) => ({ path, mode })) });
  });

  // The folders of the server the picker shows: their names only, and why
  // one cannot be chosen. Starts in the home of Allkin's user.
  app.get("/api/work-folder/browse", (req: Request, res: Response) => {
    const asked = typeof req.query.path === "string" && req.query.path ? req.query.path : homedir();
    try {
      res.json(listWorkFolderChoices(asked));
    } catch (error) {
      workFolderRefused(res, error);
    }
  });

  app.post("/api/agents/:agentId/sessions", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agent = getAgent(req.params.agentId as string);
    if (agent?.disabled) {
      res.status(409).json({ error: t("http.agents.disabled", { name: agent.name }), code: "agent-disabled" });
      return;
    }
    const sessionId = createSession(req.params.agentId as string);
    res.status(201).json({ sessionId });
  });

  // Archives a session: cuts its live memory on the worker's side, then moves
  // its file into the history (agents-store.ts, archiveSession). Nothing is
  // lost — the conversation stays readable from the History page, and can be
  // resumed through the route below — but it composes no message until it is
  // explicitly reactivated. "Archive" in the Sessions window triggers it; the
  // agent's other sessions are untouched.
  app.delete(
    "/api/agents/:agentId/sessions/:sessionId",
    requireValidIds("agentId", "sessionId"),
    (req: Request, res: Response) => {
      const agentId = req.params.agentId as string;
      const sessionId = req.params.sessionId as string;
      const active = listSessions(agentId).some((session) => session.id === sessionId && session.status === "active");
      goals.forget(agentId, sessionId);
      supervisor.closeSession(agentId, sessionId);
      archiveSession(agentId, sessionId);
      reviewArchived(agentId, sessionId);
      if (active) logEvent("session.archived", { target: { kind: "session", id: sessionId, agentId } });
      res.json({ ok: true });
    }
  );

  // Names a session (2026-11-09), from the right click on its row under its
  // agent: the name is a line of the session's own file (renameSession). An
  // empty one gives it back the name taken from its first message.
  app.patch(
    "/api/agents/:agentId/sessions/:sessionId",
    requireValidIds("agentId", "sessionId"),
    (req: Request, res: Response) => {
      const agentId = req.params.agentId as string;
      const sessionId = req.params.sessionId as string;
      const title = typeof req.body?.title === "string" ? req.body.title.replace(/\s+/g, " ").trim() : null;
      if (title === null || title.length > SESSION_TITLE_MAX) {
        res.status(400).json({ error: t("http.common.invalidParameter", { name: "title" }) });
        return;
      }
      if (!renameSession(agentId, sessionId, title)) {
        res.status(404).json({ error: t("http.agents.sessions.unknown") });
        return;
      }
      logEvent("session.renamed", { target: { kind: "session", id: sessionId, agentId }, data: { title } });
      res.json({ title: listSessions(agentId).find((session) => session.id === sessionId)?.title ?? title });
    }
  );

  // Suppression définitive — à distinguer de la route DELETE ci-dessus, qui
  // ne fait qu'archiver : celle-ci efface le fichier de session (actif ou
  // archivé) et purge les drapeaux qui le référencent. Utilisée depuis la
  // page Historique, avec confirmation côté web. Irréversible.
  app.delete(
    "/api/agents/:agentId/sessions/:sessionId/permanent",
    requireValidIds("agentId", "sessionId"),
    (req: Request, res: Response) => {
      const agentId = req.params.agentId as string;
      const sessionId = req.params.sessionId as string;
      const known = listSessions(agentId).some((session) => session.id === sessionId);
      goals.forget(agentId, sessionId);
      supervisor.closeSession(agentId, sessionId);
      deleteSessionPermanently(agentId, sessionId);
      if (known) logEvent("session.deleted", { target: { kind: "session", id: sessionId, agentId } });
      res.json({ ok: true });
    }
  );

  // Deletes several sessions for good, in one go (the "Cleanup" of the
  // Sessions window): each named with the date its list showed. An archived
  // one goes unless it was resumed since; an active one only while nothing
  // holds it (sessionsWithState). One that spoke since the list was read
  // stays. Answers what was deleted.
  app.post("/api/agents/:agentId/sessions/cleanup", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    const asked: unknown = req.body?.sessions;
    const valid = (s: unknown): s is { id: string; status: string; updatedAt: string } => {
      const { id, status, updatedAt } = (s ?? {}) as Record<string, unknown>;
      return typeof id === "string" && isValidId(id) && (status === "active" || status === "closed") && typeof updatedAt === "string";
    };
    if (!Array.isArray(asked) || !asked.every(valid)) {
      res.status(400).json({ error: t("http.common.invalidParameter", { name: "sessions" }) });
      return;
    }
    const wanted = new Map(asked.map((s) => [s.id, s]));
    const deleted = sessionsWithState(agentId)
      .filter((session) => {
        const seen = wanted.get(session.id);
        return seen !== undefined && !session.held && seen.status === session.status && seen.updatedAt === session.updatedAt;
      })
      .map((session) => session.id);
    for (const sessionId of deleted) {
      goals.forget(agentId, sessionId);
      supervisor.closeSession(agentId, sessionId);
      deleteSessionPermanently(agentId, sessionId);
      logEvent("session.deleted", { target: { kind: "session", id: sessionId, agentId } });
    }
    res.json({ deleted });
  });

  // Resumes an archived session: it comes back out of the history beside the
  // agent's other active sessions, which stay as they are (2026-11-02: several
  // sessions of one agent run side by side, as in Claude Code; until then the
  // current one was archived first). The next message it receives triggers a
  // resume() on the SDK's side (AgentSession finding it non-empty): its memory
  // picks up exactly where it stopped.
  app.post(
    "/api/agents/:agentId/sessions/:sessionId/resume",
    requireValidIds("agentId", "sessionId"),
    (req: Request, res: Response) => {
      const agentId = req.params.agentId as string;
      const sessionId = req.params.sessionId as string;

      const sessions = listSessions(agentId);
      const target = sessions.find((s) => s.id === sessionId);
      if (!target) {
        res.status(404).json({ error: t("http.agents.sessions.unknown") });
        return;
      }

      reactivateSession(agentId, sessionId);
      res.json({ sessionId });
    }
  );

  /* Compacts a conversation in place, as Claude Code's `/compact` does (the
     owner, 2026-11-18): the engine summarises what it holds, the session goes
     on from that summary, its thread stays whole. The answer only says the
     request left (202) — it waits behind a turn under way —; what came of it
     reaches the pages like any turn: the line "Context" of the thread
     (context_compacted), or the engine's own message saying why not. Until
     that day the button summarised Allkin's own log, archived the session
     and opened another (session-compact.ts). */
  app.post(
    "/api/agents/:agentId/sessions/:sessionId/compact",
    requireValidIds("agentId", "sessionId"),
    (req: Request, res: Response) => {
      const agentId = req.params.agentId as string;
      const sessionId = req.params.sessionId as string;
      const target = listSessions(agentId).find((s) => s.id === sessionId);
      if (!target) {
        res.status(404).json({ error: t("http.agents.sessions.unknown") });
        return;
      }
      if (target.status !== "active") {
        res.status(409).json({ error: t("http.agents.sessions.compactNotActive") });
        return;
      }
      if (supervisor.isPaused()) {
        res.status(409).json({ error: new AgentsPausedError().message, code: "agents-paused" });
        return;
      }
      if (getAgent(agentId)?.disabled) {
        res.status(409).json({ error: new AgentDisabledError(agentId).message, code: "agent-disabled" });
        return;
      }
      // Nothing said yet: nothing to summarise, and no model call for it.
      const said = readHistory(resolveSessionFilePath(agentId, sessionId)).some((e) => e.type === "user_message" || e.type === "assistant_message");
      if (!said) {
        res.status(400).json({ error: t("data.compact.nothing"), code: "nothing-to-compact" });
        return;
      }
      supervisor.sendEngineCommand(agentId, sessionId, "compact");
      res.status(202).json({ sessionId });
    }
  );

  /* What fills the model's context in a conversation (2026-12-18,
     context-usage.ts): the window of the band's gauge. Read from the engine,
     which calls no model for it; counted by category when the provider has
     a token-count API, estimated otherwise. Reading only: no line in the
     journal. `report` null with its `reason` (a code) when nothing came. */
  app.get(
    "/api/agents/:agentId/sessions/:sessionId/context",
    requireValidIds("agentId", "sessionId"),
    async (req: Request, res: Response) => {
      const agentId = req.params.agentId as string;
      const sessionId = req.params.sessionId as string;
      const target = listSessions(agentId).find((s) => s.id === sessionId);
      if (!target) {
        res.status(404).json({ error: t("http.agents.sessions.unknown") });
        return;
      }
      const none = (reason: ContextRefusal) => res.json({ report: null, reason });
      // An archived conversation has no engine to ask, and is not woken for it.
      if (target.status !== "active") return void none("unavailable");
      if (supervisor.isPaused()) return void none("paused");
      if (getAgent(agentId)?.disabled) return void none("disabled");
      try {
        const report = await supervisor.contextUsage(agentId, sessionId);
        if (report) res.json({ report });
        else none("unavailable");
      } catch {
        none("unavailable");
      }
    }
  );

  /* ---- Memory (2026-10-18, agent-memory.ts) ----
     An agent's memory, and what every agent knows about the user (scope
     "user", /api/user-memory): read, written and corrected by the user in
     the memory window. Every answer is the whole memory as the window draws
     it; a refusal comes back with its code and its message, shown under the
     field. A change shows from the agent's next conversation. */
  const MEMORY_ENTRY_ID = /^m\d{1,9}$/;

  function memoryFailure(res: Response, error: unknown): void {
    if (error instanceof MemoryError) {
      res.status(error.code === "unknown" ? 404 : 400).json({ error: t(`data.memory.${error.code}` as MessageKey, error.vars), code: error.code });
      return;
    }
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }

  /** The memory as the window draws it: newest first, each line with the
   *  conversation it came from (its title, or null when it is gone). */
  function memoryView(scope: string) {
    const file = readMemory(scope);
    const titles = new Map<string, string | null>();
    const titleOf = (agentId: string, sessionId: string): string | null => {
      const key = `${agentId}/${sessionId}`;
      if (!titles.has(key)) titles.set(key, sessionTitleOf(agentId, sessionId));
      return titles.get(key) ?? null;
    };
    const entries = file.entries
      .slice()
      .reverse()
      .map((entry) => {
        const owner = isUserScope(scope) ? entry.agentId : scope;
        return {
          ...entry,
          ...(owner && entry.sessionId ? { sessionTitle: titleOf(owner, entry.sessionId) } : {}),
          ...(isUserScope(scope) && entry.agentId ? { agentName: getAgent(entry.agentId)?.name ?? entry.agentId } : {}),
        };
      });
    const base = { scope, cap: memoryCap(scope), used: memoryUsed(file), seenAt: file.seenAt ?? null, entries };
    if (isUserScope(scope)) return base;
    const rights = resolveRights(getAgent(scope));
    return { ...base, enabled: rights.canRemember, review: rights.memoryReview };
  }

  /** The same six routes for an agent's memory and for the shared one. */
  function memoryRoutes(path: string, guards: Array<(req: Request, res: Response, next: NextFunction) => void>, scopeOf: (req: Request) => string): void {
    const known = (req: Request, res: Response): string | null => {
      const scope = scopeOf(req);
      if (!isUserScope(scope) && !getAgent(scope)) {
        res.status(404).json({ error: t("http.agents.unknown") });
        return null;
      }
      return scope;
    };
    const changed = (scope: string) => broadcastActivity(isUserScope(scope) ? { type: "user_memory" } : { type: "agent_memory", agentId: scope });
    const entryId = (req: Request, res: Response): string | null => {
      const id = String(req.params.entryId ?? "");
      if (!MEMORY_ENTRY_ID.test(id)) {
        res.status(400).json({ error: t("data.memory.unknown"), code: "unknown" });
        return null;
      }
      return id;
    };
    app.get(path, ...guards, (req: Request, res: Response) => {
      const scope = known(req, res);
      if (scope) res.json(memoryView(scope));
    });
    app.post(path, ...guards, (req: Request, res: Response) => {
      const scope = known(req, res);
      if (!scope) return;
      try {
        const { entry } = addMemory(scope, typeof req.body?.text === "string" ? req.body.text : "", { by: "user" });
        changed(scope);
        res.status(201).json({ entry, memory: memoryView(scope) });
      } catch (error) {
        memoryFailure(res, error);
      }
    });
    app.post(`${path}/seen`, ...guards, (req: Request, res: Response) => {
      const scope = known(req, res);
      if (!scope) return;
      markMemorySeen(scope);
      res.json({ ok: true });
    });
    app.patch(`${path}/:entryId`, ...guards, (req: Request, res: Response) => {
      const scope = known(req, res);
      const id = scope ? entryId(req, res) : null;
      if (!scope || !id) return;
      try {
        const { entry } = updateMemory(scope, id, typeof req.body?.text === "string" ? req.body.text : "", "user");
        changed(scope);
        res.json({ entry, memory: memoryView(scope) });
      } catch (error) {
        memoryFailure(res, error);
      }
    });
    app.delete(`${path}/:entryId`, ...guards, (req: Request, res: Response) => {
      const scope = known(req, res);
      const id = scope ? entryId(req, res) : null;
      if (!scope || !id) return;
      try {
        forgetMemory(scope, id);
        changed(scope);
        res.json({ memory: memoryView(scope) });
      } catch (error) {
        memoryFailure(res, error);
      }
    });
    app.delete(path, ...guards, (req: Request, res: Response) => {
      const scope = known(req, res);
      if (!scope) return;
      clearMemory(scope);
      changed(scope);
      res.json({ memory: memoryView(scope) });
    });
  }

  memoryRoutes("/api/agents/:agentId/memory", [requireValidIds("agentId")], (req) => req.params.agentId as string);
  memoryRoutes("/api/user-memory", [], () => USER_MEMORY_SCOPE);

  /* A search across the conversations (conversation-search.ts): of one agent
     (the History page) or of every agent (the quick switcher). The files are
     read at each search: nothing to keep in step. */
  app.get("/api/search/conversations", (req: Request, res: Response) => {
    const query = typeof req.query.q === "string" ? req.query.q.slice(0, 200) : "";
    const agentId = typeof req.query.agentId === "string" ? req.query.agentId : "";
    if (agentId && (!isValidId(agentId) || !getAgent(agentId))) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    const count = (value: unknown, fallback: number, max: number) => Math.min(max, Math.max(1, Math.floor(Number(value)) || fallback));
    const agents = agentId ? [agentId] : listAgents().map((agent) => agent.id);
    const result = searchConversations(query, {
      agentIds: agents,
      maxGroups: count(req.query.groups, 50, 200),
      hitsPerGroup: count(req.query.hits, 3, 20),
      excerpt: 160,
    });
    res.json({
      query,
      total: result.total,
      truncated: result.truncated,
      groups: result.groups.map((group) => ({ ...group, agentName: getAgent(group.agentId)?.name ?? group.agentId })),
    });
  });

  app.get(
    "/api/agents/:agentId/sessions/:sessionId/history",
    requireValidIds("agentId", "sessionId"),
    (req: Request, res: Response) => {
      const agentId = req.params.agentId as string;
      const sessionId = req.params.sessionId as string;

      // The usage of the turns is not copied into the history: it lives in
      // the usage ledger, and is only injected back here, on replay. A single
      // source of truth, and nothing to migrate in the existing .jsonl files.
      const events: Array<{ timestamp?: string }> = [
        ...readHistory(resolveSessionFilePath(agentId, sessionId)),
        ...readSessionUsage(agentId, sessionId).map((record) => ({
          type: "turn_usage",
          timestamp: record.ts,
          durationMs: record.durationMs,
          models: record.models,
          // The shares the line under an answer shows: sub-tasks, screenshots.
          ...(record.subagents ? { subagents: record.subagents } : {}),
          ...(record.screens ? { screens: record.screens } : {}),
          // How full the context was after the turn: the band's gauge.
          ...(record.context ? { context: record.context } : {}),
        })),
      ].sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));

      res.json({ events });
    }
  );

  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        const agentId = String(req.body.agentId ?? "");
        const sessionId = String(req.body.sessionId ?? "");
        if (!isValidId(agentId) || !isValidId(sessionId)) {
          cb(new Error(t("http.agents.uploads.invalidIds")), "");
          return;
        }
        const uploadId = randomUUID();
        (req as Request & { uploadId?: string }).uploadId = uploadId;
        const dir = join(UPLOADS_DIR, agentId, sessionId, uploadId);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        cb(null, dir);
      },
      filename: (_req, file, cb) => {
        cb(null, basename(file.originalname));
      },
    }),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  app.post("/api/uploads", keepRequestContext(upload.single("file")), (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: t("http.common.noFile") });
      return;
    }
    res.status(201).json({
      id: (req as Request & { uploadId?: string }).uploadId,
      filename: req.file.filename,
      mimeType: req.file.mimetype,
      size: req.file.size,
    });
  });

  // ---- The explorer of the machine, read only ----
  // Opened from the home page. See server/allkin-fs.ts: nothing is written
  // through these routes, and what is out of reach is listed, never served.
  // The private folder (~/private, private-dir.ts) is there from the start:
  // the Folders bubble of the tab bar opens it here.
  try {
    ensurePrivateDir();
  } catch (error) {
    console.warn(`[files] private folder: ${error instanceof Error ? error.message : error}`);
  }
  app.get("/api/allkin/fs", (req: Request, res: Response) => {
    try {
      const absolute = resolveAllkinPath(typeof req.query.path === "string" ? req.query.path : "");
      // `path`: the absolute path, which the interface keeps. `writable`: the
      // explorer is in normal mode — this read-only view gives way.
      res.json({ path: absolute, entries: listAllkinEntries(absolute), writable: preferences().explorerWritable });
    } catch (error) {
      res.status(fileErrorStatus(error, 500)).json({ error: fileErrorText(error) });
    }
  });

  app.get("/api/allkin/fs/file", (req: Request, res: Response) => {
    const path = typeof req.query.path === "string" ? req.query.path : "";
    try {
      const filePath = resolveAllkinPath(path);
      // A secret, a file of the system, a socket: listed, never served.
      const refused = allkinRefusal(filePath);
      if (refused) {
        res.status(403).json({ error: refused });
        return;
      }
      if (statSync(filePath).isDirectory()) {
        res.status(400).json({ error: t("http.files.isFolder") });
        return;
      }
      sendStoredFile(res, filePath, req.query.download === "1");
    } catch (error) {
      res.status(fileErrorStatus(error, 500)).json({ error: fileErrorText(error) });
    }
  });

  /**
   * What an archive holds, without extracting it: names and sizes
   * (archive-listing.ts). Three more places below, for the preview of an
   * attached file: an agent's folder, a mission's sheet, a file sent to the
   * server and not to the agent yet.
   */
  const archiveRefused = (res: Response, error: unknown): void => {
    if (error instanceof ArchiveListingError) res.status(error.status).json({ error: error.message });
    else res.status(fileErrorStatus(error, 500)).json({ error: fileErrorText(error) });
  };

  app.get("/api/agents/:agentId/data/archive", requireValidIds("agentId"), async (req: Request, res: Response) => {
    try {
      res.json(await listArchive(resolveDataPath(req.params.agentId as string, typeof req.query.path === "string" ? req.query.path : "")));
    } catch (error) {
      archiveRefused(res, error);
    }
  });

  app.get("/api/missions/:missionId/files/:fileId/archive", async (req: Request, res: Response) => {
    try {
      const mission = readMission(req.params.missionId as string);
      const file = mission?.files.find((f) => f.id === req.params.fileId);
      if (!mission || !file) {
        res.status(404).json({ error: t("http.files.notFound") });
        return;
      }
      res.json(await listArchive(missionFilePath(mission.id, file)));
    } catch (error) {
      archiveRefused(res, error);
    }
  });

  app.get("/api/uploads/:agentId/:sessionId/:uploadId/archive", requireValidIds("agentId", "sessionId", "uploadId"), async (req: Request, res: Response) => {
    try {
      const { agentId, sessionId, uploadId } = req.params as Record<string, string>;
      // One file per upload, in a folder of its own.
      const dir = join(UPLOADS_DIR, agentId as string, sessionId as string, uploadId as string);
      const [name] = readdirSync(dir);
      if (!name) {
        res.status(404).json({ error: t("http.files.notFound") });
        return;
      }
      res.json(await listArchive(join(dir, name)));
    } catch (error) {
      archiveRefused(res, error);
    }
  });

  app.get("/api/allkin/fs/archive", async (req: Request, res: Response) => {
    const path = typeof req.query.path === "string" ? req.query.path : "";
    try {
      const filePath = resolveAllkinPath(path);
      // A secret, a file of the system, a socket: listed, never served.
      const refused = allkinRefusal(filePath);
      if (refused) {
        res.status(403).json({ error: refused });
        return;
      }
      if (statSync(filePath).isDirectory()) {
        res.status(400).json({ error: t("http.files.isFolder") });
        return;
      }
      // A refusal of the system, before tar says it in its own words.
      accessSync(filePath, fsConstants.R_OK);
      res.json(await listArchive(filePath));
    } catch (error) {
      archiveRefused(res, error);
    }
  });

  // ---- Réglages globaux ----
  // Ce qui vaut pour toute l'installation, par opposition à la configuration
  // d'un agent : modèle par défaut et port de l'interface web. La clé API n'est
  // jamais renvoyée — seulement le fait qu'elle existe.
  // Les modèles proposables, demandés au CLI plutôt que codés en dur : la
  // liste dépend du compte (Fable n'apparaît qu'avec des crédits) et bouge à
  // chaque génération de modèles. Réponse mémorisée côté serveur — voir
  // listModels() dans models-catalog.ts.
  app.get("/api/models", async (req: Request, res: Response) => {
    // `?agent=<id>`: the catalogue of that agent's account; `?account=<id>`:
    // of that account; neither: of the account in use.
    const agentId = typeof req.query.agent === "string" ? req.query.agent : "";
    const accountId = typeof req.query.account === "string" ? req.query.account : agentId ? (getAgent(agentId)?.accountId ?? "") : "";
    res.json(await listModels(configForAccount(migrateAccounts(readConfig()), accountId || undefined)));
  });

  // The models of an account being written (its window, the first steps):
  // the provider and the address typed, the secrets typed or, failing them,
  // those of the stored account `accountId` — the browser never holds them.
  app.post("/api/models/preview", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = migrateAccounts(readConfig());
    const stored = typeof body.accountId === "string" && body.accountId ? getAiAccount(body.accountId) : undefined;
    const provider = PROVIDER_IDS.includes(body.provider as ProviderId) ? (body.provider as ProviderId) : (stored?.provider ?? "anthropic");
    const same = stored?.provider === provider ? stored : undefined;
    const baseUrl = PROVIDER_BASE_URLS[provider] ?? ((typeof body.baseUrl === "string" ? body.baseUrl.trim() : "") || same?.baseUrl || "");
    const compatible = provider !== "anthropic" && provider !== "anthropic-account";
    if (compatible && !baseUrl) {
      res.json({ models: [], provider, source: "compatible", freeform: true });
      return;
    }
    // A new account with no key typed reads with the key of the machine, as its test does.
    const apiKey = secretText(body.apiKey) || same?.apiKey || (stored ? "" : (current.apiKey ?? ""));
    const oauthToken = secretText(body.oauthToken) || same?.oauthToken || "";
    const token = secretText(body.token) || same?.token || "";
    const draft = {
      provider,
      ...(baseUrl ? { baseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(oauthToken ? { oauthToken } : {}),
      ...(token ? { token } : {}),
    };
    res.json(await listModels(configForDraft(current, draft)));
  });

  /**
   * L'agent orchestrateur : celui à qui l'interface propose de confier la
   * rédaction du prompt d'un agent tout neuf. Il n'a rien d'un rôle spécial —
   * c'est simplement un agent qui a le droit « gestion des agents », et donc
   * l'outil pour reprompter les autres.
   *
   * Résolu à chaque lecture plutôt que nettoyé à l'écriture : l'agent désigné
   * peut être supprimé, ou perdre ce droit, sans que personne ne repasse par
   * les réglages. Un id qui ne vérifie plus la condition se lit donc comme
   * « aucun », et l'interface cesse de proposer ce qui ne marcherait pas.
   */
  const resolveOrchestrator = (): AgentMeta | undefined => {
    const id = readConfig().orchestratorAgentId;
    if (!id) return undefined;
    const agent = getAgent(id);
    return agent?.canManageAgents ? agent : undefined;
  };

  /* ---- The capabilities of the services (2026-10-14; set on the services'
     pages since 2026-10-16, the Models page is gone) ----
     For each capability (src/capabilities/): the service that serves it for
     every agent, and its model — one service per capability. Only the
     connected services whose provider has the capability are offered. */
  const capabilityState = (capability: CapabilityId) => {
    const choice = modelChoice(capability);
    const services = listServices()
      .map((service) => ({ service, provider: providerFor(capability, service.provider) }))
      .filter((entry) => entry.provider)
      .map(({ service, provider }) => ({
        id: service.id,
        label: service.label,
        provider: service.provider,
        status: service.status,
        defaultModel: provider!.defaultModel,
        models: provider!.models,
        ...("voices" in provider! && provider!.voices ? { voices: provider!.voices, defaultVoice: provider!.defaultVoice } : {}),
      }));
    const active = resolveCapability(capability);
    return {
      id: capability,
      serviceId: choice?.serviceId ?? "",
      // The service really serving: the one chosen, when connected and not paused.
      activeServiceId: active?.service.id ?? "",
      model: choice?.model ?? "",
      ready: active !== null,
      // The providers of the catalogue that have it.
      providers: capableProviderIds(capability),
      services,
    };
  };
  app.get("/api/capabilities", (_req: Request, res: Response) => {
    res.json({ capabilities: CAPABILITY_IDS.map(capabilityState) });
  });

  /* The service that serves a capability, and its model; `serviceId` empty
     switches the capability off for every agent. One service per capability:
     switched on from a service's page, it leaves the one that had it. */
  app.put("/api/capabilities/:capability", (req: Request, res: Response) => {
    const capability = req.params.capability;
    if (!isCapabilityId(capability)) {
      res.status(404).json({ error: t("http.capabilities.unknown") });
      return;
    }
    const serviceId = typeof req.body?.serviceId === "string" ? req.body.serviceId.trim() : "";
    const model = typeof req.body?.model === "string" ? req.body.model.trim().slice(0, 200) : "";
    const current = readConfig();
    const models = { ...(current.models ?? {}) };
    if (!serviceId) {
      delete models[capability];
      if (capability === "image.generate") delete current.imageGen;
    } else {
      const service = getService(serviceId);
      if (!service || !providerFor(capability, service.provider)) {
        res.status(400).json({ error: t("http.capabilities.unsupportedService") });
        return;
      }
      models[capability] = { serviceId, ...(model ? { model } : {}) };
      if (capability === "image.generate") delete current.imageGen;
    }
    current.models = models;
    writeConfig(current);
    res.json(capabilityState(capability));
  });

  /* What the user says at the microphone of the send box, in words
     (2026-12-21): by the service in force for "speech.transcribe", whichever
     agent the conversation is with — the user speaks, no agent acts. The
     sound is neither kept nor logged here. */
  const speechUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
  app.post("/api/speech/transcribe", keepRequestContext(speechUpload.single("file")), async (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: t("http.common.noFile") });
      return;
    }
    const gen = resolveCapability("speech.transcribe");
    if (!gen) {
      res.status(409).json({ error: t("http.capabilities.notConfigured"), code: "no-transcription" });
      return;
    }
    try {
      const { text } = await gen.provider.transcribe(gen.service, gen.model, {
        file: { bytes: req.file.buffer, filename: basename(req.file.originalname), mime: req.file.mimetype },
        oneSpeaker: true,
      });
      res.json({ text: text.trim() });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /* A try: an image or a speech, given to the browser without being saved
     anywhere. It uses one generation of the service — the price of a real
     proof. The other capabilities need an input and are not tried here. */
  app.post("/api/capabilities/:capability/test", async (req: Request, res: Response) => {
    const capability = req.params.capability;
    const started = Date.now();
    try {
      if (capability === "image.generate") {
        const gen = resolveCapability(capability);
        if (!gen) throw new Error(t("http.capabilities.notConfigured"));
        const prompt =
          typeof req.body?.prompt === "string" && req.body.prompt.trim()
            ? req.body.prompt.trim().slice(0, 500)
            : "A small red fox sitting in a snowy forest at dawn, soft light, watercolor";
        const image = await gen.provider.generate(gen.service, gen.model, { prompt, shape: "square" });
        const mime = image.ext === "jpg" ? "image/jpeg" : `image/${image.ext}`;
        res.json({ ok: true, model: gen.model, durationMs: Date.now() - started, dataUrl: `data:${mime};base64,${image.bytes.toString("base64")}` });
        return;
      }
      if (capability === "speech.tts") {
        const gen = resolveCapability(capability);
        if (!gen) throw new Error(t("http.capabilities.notConfigured"));
        const text = typeof req.body?.text === "string" && req.body.text.trim() ? req.body.text.trim().slice(0, 300) : "Hello! This is the voice your agents will speak with.";
        const audio = await gen.provider.speak(gen.service, gen.model, { text, language: "en" });
        const mime = audio.ext === "mp3" ? "audio/mpeg" : `audio/${audio.ext}`;
        res.json({ ok: true, model: gen.model, durationMs: Date.now() - started, dataUrl: `data:${mime};base64,${audio.bytes.toString("base64")}` });
        return;
      }
      res.status(400).json({ error: t("http.capabilities.noTest") });
    } catch (error) {
      res.json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/settings", (_req: Request, res: Response) => {
    const current = readConfig();
    const orchestrator = resolveOrchestrator();
    res.json({
      userName: current.userName ?? "",
      loginName: effectiveLoginName(current),
      hasUserAvatar: findUserAvatar() !== null,
      // The language in force, and whether it was chosen or taken from the
      // system: the interface shows "system language" as such.
      language: resolveLanguage(current),
      languageChosen: isLanguage(current.language),
      systemLanguage: systemLanguage(),
      model: current.model ?? "",
      webPort: current.webPort ?? DEFAULT_WEB_PORT,
      webHost: current.webHost ?? DEFAULT_WEB_HOST,
      // What the server really listens on: it differs from the two above
      // until the next restart.
      listening: { port, host },
      authMode: current.authMode,
      hasApiKey: Boolean(current.apiKey),
      // Compte claude.ai connecté sur la machine par `claude login`, s'il y en
      // a un : le fournisseur « Compte Anthropic » peut alors se passer de jeton.
      machineAccount: readMachineAccount(),
      // The linked Allkin account (allkin-account.ts) for Settings › Account and security:
      // its state from the config, never the token — only that there is one.
      allkinAccount: accountState(),
      // The terms of use (Settings › System › About): the version in force and
      // the acceptance kept, if any — a machine set up before 2026-11-20 has none.
      terms: { version: TERMS_VERSION, accepted: termsAcceptance(current) ?? null },
      // Le moteur de l'instance. Le jeton ne ressort jamais, seulement le fait
      // qu'il y en a un.
      engine: {
        mode: current.engine?.mode ?? "anthropic",
        baseUrl: current.engine?.baseUrl ?? "",
        hasToken: Boolean(current.engine?.token),
      },
      // Le fournisseur actif, et ce que chacun a de mémorisé — sans ses secrets,
      // seulement le fait qu'il en a. Le fournisseur actif reprend l'adresse et
      // le modèle réellement en service, même sur une configuration écrite
      // avant que les fournisseurs aient chacun leurs réglages.
      provider: activeProvider(current),
      providers: Object.fromEntries(
        PROVIDER_IDS.map((id) => {
          const saved = current.providers?.[id] ?? {};
          const active = activeProvider(current) === id;
          return [
            id,
            {
              baseUrl: saved.baseUrl ?? (active ? (current.engine?.baseUrl ?? "") : ""),
              model: saved.model ?? (active ? (current.model ?? "") : ""),
              hasToken:
                id === "anthropic"
                  ? Boolean(current.apiKey)
                  : id === "anthropic-account"
                    ? Boolean(current.oauthToken)
                    : Boolean(saved.token ?? (active && current.engine?.token)),
            },
          ];
        }),
      ),
      accounts: listAiAccounts(),
      providerChoice: usesUserApiKey(),
      envKeyDetected: envKeyDetected(),
      // Changer de fournisseur redémarre Allkin — seulement possible sous
      // systemd, qui le relance (voir POST /api/settings/provider).
      canRestart: Boolean(process.env.INVOCATION_ID),
      // Pour l'affichage seulement (Paramètres > Sécurité) : le réglage vit dans
      // allkin.config.json, l'interface ne peut pas le changer.
      systemPasswordSync: syncsSystemPassword(),
      createdAt: current.createdAt,
      orchestratorAgentId: orchestrator?.id ?? "",
      orchestratorAgentName: orchestrator?.name ?? "",
      agentIdleTimeoutMinutes: current.agentIdleTimeoutMinutes ?? DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES,
      preferences: preferences(),
      // Le pied du menu Allkin les affiche en permanence (nom de la machine,
      // version) : ils voyagent donc avec les réglages, déjà chargés au
      // démarrage, plutôt que d'attendre l'état de mise à jour — qui, lui,
      // interroge git.
      version: localVersion(),
      hostname: osHostname(),
      // De quoi peupler le sélecteur sans un second appel — et de quoi dire
      // pourquoi il est vide quand aucun agent n'a le droit requis.
      orchestratorCandidates: listAgents()
        .filter((agent) => agent.canManageAgents && !agent.disabled)
        .map((agent) => ({ id: agent.id, name: agent.name })),
    });
  });

  /**
   * Choix du fournisseur IA — pour toute l'instance, agents compris.
   *
   * Quatre fournisseurs (voir ProviderId) ; chacun garde ses propres réglages
   * dans `providers`, qu'il soit actif ou non : revenir à un fournisseur déjà
   * configuré ne fait rien retaper. Un jeton (ou la clé Anthropic) laissé vide
   * reprend celui déjà enregistré pour CE fournisseur — le navigateur ne le
   * reçoit jamais, il ne peut donc pas le renvoyer.
   *
   * Pendant les « Premiers pas », le choix fait simplement avancer la prise en
   * main : aucun agent ne tourne encore. Ensuite, depuis les Paramètres, Allkin
   * redémarre — tout ce qui a lu l'ancien moteur (agents, catalogue de modèles)
   * repart ainsi du même état. Hors systemd, un redémarrage tuerait le service
   * sans le relancer : on se contente alors d'éteindre les agents, et la
   * réponse le dit (`restarting: false`).
   */
  /* Signing in with a Claude account (see claude-login.ts): `start` gives the
     address of the sign-in page, `code` hands the code that page shows to
     `claude setup-token`, which turns it into the account token. */
  app.post("/api/settings/claude-login/start", async (_req: Request, res: Response) => {
    try {
      res.json(await startClaudeLogin());
    } catch (error) {
      const code = error instanceof ClaudeLoginError ? error.code : "noUrl";
      res.status(400).json({ error: t(`http.settings.claudeLogin.${code}`) });
    }
  });

  app.post("/api/settings/claude-login/code", async (req: Request, res: Response) => {
    const id = typeof req.body?.id === "string" ? req.body.id : "";
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!code) {
      res.status(400).json({ error: t("http.settings.claudeLogin.noCode") });
      return;
    }
    try {
      const token = await submitClaudeLoginCode(id, code);
      // Tried at once, as the agents will use it: a token read wrong, or
      // refused, is said now — not at the first message of an agent. The
      // token goes to the page either way, never lost: it lands in the field.
      const check = await testAccountConnection({ ...readConfig(), oauthToken: undefined }, token, undefined);
      res.json({ ok: true, token, verified: check.ok, message: check.message });
    } catch (error) {
      const reason = error instanceof ClaudeLoginError ? error.code : "refused";
      res.status(400).json({ error: t(`http.settings.claudeLogin.${reason}`) });
    }
  });

  /**
   * The engine changed (another account, or the active one edited): the
   * running agents must leave it. Under systemd Allkin restarts — leaving in
   * error is the only way to be started again without sudo (updater.ts) —
   * elsewhere the agents are only stopped, and the answer says so. During the
   * onboarding nothing runs yet: no restart. The answer leaves first.
   */
  function applyEngineChange(res: Response, provider: string, engineChanged: boolean, extra: Record<string, unknown> = {}): void {
    const current = readConfig();
    resetModelCatalog();
    // The first setup is not over (the agents are not chosen yet): nothing
    // runs, nothing to restart.
    if (current.onboarding) {
      supervisor.stopAll();
      res.json({ ok: true, provider, restarting: false, ...extra });
      return;
    }
    if (!engineChanged) {
      res.json({ ok: true, provider, restarting: false, modelOnly: true, ...extra });
      return;
    }
    const restarting = Boolean(process.env.INVOCATION_ID);
    res.json({ ok: true, provider, restarting, ...extra });
    if (restarting) {
      console.log(`[serve] AI engine changed (${provider}): restarting Allkin.`);
      setTimeout(() => {
        logEvent("system.restarting", { actor: { kind: "system" }, data: { reason: "engine" } });
        supervisor.stopAll();
        process.exit(1);
      }, 800);
    } else {
      supervisor.stopAll();
    }
  }

  function sendAccountError(res: Response, error: unknown): void {
    if (error instanceof AiAccountError) res.status(error.status).json({ error: error.message, ...(error.field ? { code: error.field } : {}) });
    else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }

  /** The onboarding chooser (one provider, picked once): its account is
   *  created or updated, and becomes the one in use. */
  app.post("/api/settings/provider", (req: Request, res: Response) => {
    if (!usesUserApiKey()) {
      res.status(400).json({ error: t("http.settings.provider.gateway") });
      return;
    }
    const provider = req.body?.provider as ProviderId;
    if (!PROVIDER_IDS.includes(provider)) {
      res.status(400).json({ error: t("http.settings.provider.unknown") });
      return;
    }
    try {
      const { engineChanged } = upsertProviderAccount(req.body ?? {});
      logEvent("account.changed", { data: { provider, engine: engineChanged } });
      applyEngineChange(res, provider, engineChanged);
    } catch (error) {
      sendAccountError(res, error);
    }
  });

  /* ---- AI accounts (see ai-accounts.ts): the list of Settings › AI provider. ---- */
  app.get("/api/accounts", (_req: Request, res: Response) => {
    res.json({ accounts: listAiAccounts(), providerChoice: usesUserApiKey(), machineAccount: readMachineAccount(), envKeyDetected: envKeyDetected(), canRestart: Boolean(process.env.INVOCATION_ID) });
  });

  app.post("/api/accounts", (req: Request, res: Response) => {
    try {
      const account = addAiAccount(req.body ?? {});
      logEvent("account.added", { data: { label: account.label, provider: account.provider, active: Boolean(account.active) } });
      // The very first account is the engine from now on.
      if (account.active) applyEngineChange(res, account.provider, true, { account });
      else res.json({ ok: true, account, restarting: false });
    } catch (error) {
      sendAccountError(res, error);
    }
  });

  app.put("/api/accounts/:accountId", (req: Request, res: Response) => {
    try {
      const { account, engineChanged, accountChanged } = updateAiAccount(String(req.params.accountId), req.body ?? {});
      logEvent("account.changed", { data: { label: account.label, provider: account.provider, access: accountChanged } });
      if (account.active) {
        applyEngineChange(res, account.provider, engineChanged, { account });
        return;
      }
      // Not the default, but the engine of the agents pinned to it: their
      // workers restart on it at their next message, and its catalogue is read again.
      if (accountChanged) {
        resetModelCatalog();
        for (const agent of listAgents()) if (agent.accountId === account.id) supervisor.stopAgent(agent.id);
      }
      res.json({ ok: true, account, restarting: false });
    } catch (error) {
      sendAccountError(res, error);
    }
  });

  app.delete("/api/accounts/:accountId", (req: Request, res: Response) => {
    try {
      const users = listAgents().filter((agent) => agent.accountId === String(req.params.accountId)).length;
      if (users > 0) {
        res.status(409).json({ error: t("http.accounts.inUse", { count: users }) });
        return;
      }
      const removed = getAiAccount(String(req.params.accountId));
      removeAiAccount(String(req.params.accountId));
      logEvent("account.removed", { data: { label: removed?.label ?? String(req.params.accountId), provider: removed?.provider ?? null } });
      res.json({ ok: true });
    } catch (error) {
      sendAccountError(res, error);
    }
  });

  app.post("/api/accounts/:accountId/activate", (req: Request, res: Response) => {
    try {
      const { account, engineChanged } = activateAiAccount(String(req.params.accountId));
      logEvent("account.activated", { data: { label: account.label, provider: account.provider } });
      applyEngineChange(res, account.provider, engineChanged, { account });
    } catch (error) {
      sendAccountError(res, error);
    }
  });

  /** Tries a stored account with its own secrets; the verdict is kept on it. */
  app.post("/api/accounts/:accountId/test", async (req: Request, res: Response) => {
    const stored = getAiAccount(String(req.params.accountId));
    if (!stored) {
      res.status(404).json({ error: t("stores.accounts.notFound") });
      return;
    }
    const result = await testEngine(
      { provider: stored.provider, model: stored.model, baseUrl: stored.baseUrl, apiKey: stored.apiKey, token: stored.token, oauthToken: stored.oauthToken },
      readConfig(),
    );
    recordAccountTest(stored.id, result.ok, result.message);
    res.json(result);
  });

  /* ---- Linked Allkin account (allkin-account.ts): Settings › Account and security. A
     device-authorization flow — the password and the second factor stay on
     the site; Allkin only shows a code, then stores an opaque token. ---- */
  const sendAllkinAccountError = (res: Response, error: unknown): void => {
    const code = error instanceof AllkinAccountError ? error.code : "unreachable";
    const key =
      code === "unconfigured" ? "server.allkinAccount.unconfigured" :
      code === "refused" ? "server.allkinAccount.refused" :
      code === "unavailable" ? "server.allkinAccount.unavailable" :
      "server.allkinAccount.unreachable";
    res.status(code === "unconfigured" ? 400 : 502).json({ error: t(key), code });
  };

  app.post("/api/allkin-account/link/start", async (_req: Request, res: Response) => {
    try {
      res.json(await startLink());
    } catch (error) {
      sendAllkinAccountError(res, error);
    }
  });

  app.post("/api/allkin-account/link/poll", async (_req: Request, res: Response) => {
    try {
      const result = await pollLink();
      if (result.status === "approved") {
        logEvent("allkinAccount.linked", { data: { plan: result.account?.plan ?? null, status: result.account?.status ?? null } });
      } else if (result.status === "access_denied") {
        logEvent("allkinAccount.failed", { data: { reason: "denied" } });
      }
      res.json(result);
    } catch (error) {
      sendAllkinAccountError(res, error);
    }
  });

  app.post("/api/allkin-account/disconnect", async (_req: Request, res: Response) => {
    try {
      const account = await disconnectAllkinAccount();
      logEvent("allkinAccount.unlinked", {});
      res.json({ ok: true, allkinAccount: account });
    } catch (error) {
      sendAllkinAccountError(res, error);
    }
  });

  app.post("/api/allkin-account/refresh", async (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, allkinAccount: await refreshAccount() });
    } catch (error) {
      sendAllkinAccountError(res, error);
    }
  });

  /**
   * Second and last page of the first setup (2026-11-14): the models of
   * agents the repositories offer, ticked or not. Nothing is imposed any
   * more — the three system agents installed without being asked are gone —:
   * each model ticked is fetched and imported like from the Models window,
   * a new agent each time, GRANTED NOTHING (its rights are given on its
   * page, by the user). An empty choice is a choice: the setup ends too.
   *
   * A model that cannot be brought (no network, a repository down) does not
   * keep the others from being created nor the setup from ending: the answer
   * names it, and the Models window offers it again later.
   */
  app.post("/api/onboarding/agents", async (req: Request, res: Response) => {
    if (onboardingStep(readConfig()) !== "agents") {
      res.status(409).json({ error: t("http.setup.onboardingDone") });
      return;
    }
    const wanted: string[] = Array.isArray(req.body?.ids) ? [...new Set((req.body.ids as unknown[]).filter((id): id is string => typeof id === "string"))].slice(0, 50) : [];
    const created: { id: string; name: string }[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const modelId of wanted) {
      try {
        const { buffer } = await fetchCatalogueAgentArchive(modelId);
        const report = checkAgentArchive(archiveCheckInput(openAgentArchive(buffer)));
        const { agent } = importAgentArchive(buffer, undefined, {
          check: report.verdict,
          findings: report.counts.danger + report.counts.warning,
        });
        supervisor.spawnAgent(agent.id);
        created.push({ id: agent.id, name: agent.name });
      } catch (error) {
        failed.push({ id: modelId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const current = readConfig();
    delete current.onboarding;
    writeConfig(current);
    res.json({ ok: true, created, failed });
  });

  app.put("/api/settings", (req: Request, res: Response) => {
    const current = readConfig();
    // What was in force, for the journal's line (settings-journal.ts).
    const before = readConfig();
    const { userName, loginName, model, webPort, webHost, orchestratorAgentId, agentIdleTimeoutMinutes, language } = req.body ?? {};

    // Where the web server listens: every interface, or this machine only
    // (behind a local proxy). Read at startup: applies at the next restart.
    if (webHost !== undefined) {
      if (webHost !== "0.0.0.0" && webHost !== "127.0.0.1") {
        res.status(400).json({ error: t("http.settings.invalidHost") });
        return;
      }
      if (webHost === DEFAULT_WEB_HOST) delete current.webHost;
      else current.webHost = webHost;
    }

    // Plain choices (src/preferences.ts): checked by their own table, merged
    // over what is stored.
    if (req.body?.preferences !== undefined) {
      const checked = checkPreferences(req.body.preferences);
      if ("refused" in checked) {
        res.status(400).json({ error: t("http.settings.preferenceRefused", { name: checked.refused }) });
        return;
      }
      current.preferences = { ...current.preferences, ...checked.values };
    }

    // Empty = follow the system language again. Read at each new agent
    // session: a change reaches the agents at their next conversation.
    if (language !== undefined) {
      if (language === "" || language === null) {
        delete current.language;
        forgetLanguage();
      } else if (isLanguage(language)) {
        current.language = language;
        forgetLanguage();
      } else {
        res.status(400).json({ error: t("http.settings.unknownLanguage", { languages: LANGUAGES.join(", ") }) });
        return;
      }
    }

    // Nom de l'utilisateur : réglage obligatoire (l'interface le réclame au
    // premier démarrage), donc jamais effaçable une fois posé — un nom vide
    // renverrait l'utilisateur sur la modale de configuration.
    if (userName !== undefined) {
      const trimmed = typeof userName === "string" ? userName.trim() : "";
      const userNameError = validateUserName(trimmed);
      if (userNameError) {
        res.status(400).json({ error: userNameError });
        return;
      }
      // Before the login existed, the name WAS the login. Changing the name
      // must not change what opens the door: the login is frozen to the name
      // that worked so far, and can then be changed on its own.
      if (current.loginName === undefined && current.userName && trimmed !== current.userName) {
        current.loginName = current.userName;
      }
      current.userName = trimmed;
    }

    if (loginName !== undefined) {
      const trimmed = typeof loginName === "string" ? loginName.trim() : "";
      const loginNameError = validateLoginName(trimmed);
      if (loginNameError) {
        res.status(400).json({ error: loginNameError });
        return;
      }
      current.loginName = trimmed;
    }

    if (model !== undefined) {
      if (typeof model !== "string") {
        res.status(400).json({ error: t("http.settings.invalidModel") });
        return;
      }
      const trimmed = model.trim();
      // Vide = pas de réglage : on retire la clé plutôt que d'écrire "", pour
      // que le modèle par défaut du SDK reprenne la main.
      if (trimmed) current.model = trimmed;
      else delete current.model;
      // Le modèle appartient au fournisseur actif : il le retrouvera tel quel
      // si l'on part ailleurs puis qu'on revient.
      const provider = activeProvider(current);
      const saved = { ...current.providers?.[provider] };
      if (trimmed) saved.model = trimmed;
      else delete saved.model;
      current.providers = { ...current.providers, [provider]: saved };
    }

    if (webPort !== undefined) {
      const port = Number(webPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        res.status(400).json({ error: t("http.settings.invalidPort") });
        return;
      }
      current.webPort = port;
    }

    // Le droit de gestion des agents est vérifié ici, pas seulement à la
    // lecture : refuser tout de suite dit à l'utilisateur pourquoi son choix ne
    // tient pas, là où un enregistrement silencieusement inopérant le laisserait
    // croire que c'est réglé.
    if (orchestratorAgentId !== undefined) {
      const id = typeof orchestratorAgentId === "string" ? orchestratorAgentId.trim() : "";
      if (!id) {
        delete current.orchestratorAgentId;
      } else {
        const agent = getAgent(id);
        if (!agent) {
          res.status(400).json({ error: t("http.agents.unknown") });
          return;
        }
        if (!agent.canManageAgents) {
          res.status(400).json({
            error: t("http.settings.orchestratorLacksRight", { name: agent.name }),
          });
          return;
        }
        current.orchestratorAgentId = id;
      }
    }

    // Contrairement au port et au modèle, celui-ci est relu à chaque balayage :
    // le changer prend effet dans la minute, sans redémarrer le service.
    if (agentIdleTimeoutMinutes !== undefined) {
      const minutes = Number(agentIdleTimeoutMinutes);
      if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) {
        res.status(400).json({ error: t("http.settings.idleTimeout") });
        return;
      }
      current.agentIdleTimeoutMinutes = Math.round(minutes);
    }

    writeConfig(current);
    forgetPreferences();
    journalSettingsChange(before, current);
    // A retention just chosen applies now, as the confirmation said.
    if (req.body?.preferences?.keepArchivedDays) applyRetention();
    if (req.body?.preferences?.journalKeepDays !== undefined) pruneJournal(preferences().journalKeepDays);
    // Le port et le modèle ne sont lus qu'au démarrage (du serveur, d'une
    // session) : le client doit le dire à l'utilisateur, pas faire croire à un
    // effet immédiat.
    const orchestrator = resolveOrchestrator();
    res.json({
      ok: true,
      userName: current.userName ?? "",
      language: resolveLanguage(current),
      languageChosen: isLanguage(current.language),
      systemLanguage: systemLanguage(),
      model: current.model ?? "",
      webPort: current.webPort ?? DEFAULT_WEB_PORT,
      webHost: current.webHost ?? DEFAULT_WEB_HOST,
      listening: { port, host },
      orchestratorAgentId: orchestrator?.id ?? "",
      orchestratorAgentName: orchestrator?.name ?? "",
      agentIdleTimeoutMinutes: current.agentIdleTimeoutMinutes ?? DEFAULT_AGENT_IDLE_TIMEOUT_MINUTES,
      preferences: preferences(),
    });
  });

  /**
   * Change of the interface's password — and, in the same gesture, of the
   * password of the system account that runs Allkin when the distribution
   * asks for it: an Allkin machine has one password, and its owner alone
   * holds it (system-password.ts). The current password is required.
   *
   * The FIRST choice — a session opened by the connection code — is not made
   * here any more (2026-11-14): it belongs to the one page of the first
   * setup, POST /api/setup/account, which seals the code.
   */
  app.post("/api/settings/password", async (req: Request, res: Response) => {
    const current = readConfig();
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof newPassword !== "string" || typeof currentPassword !== "string") {
      res.status(400).json({ error: t("http.settings.password.bothRequired") });
      return;
    }
    const currentOk = Boolean(current.webPasswordHash) && verifySecret(currentPassword, current.webPasswordHash!);
    if (!recheckSecret(req, res, currentOk, t("http.settings.password.wrongCurrent"))) return;
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    /* The system account first: when it refuses, it is said, but Allkin's own
       password is changed all the same — on a machine where the service runs
       under an ordinary account without sudo, no change would be possible. */
    const systemPassword = syncsSystemPassword() ? await setSystemPassword(newPassword) : undefined;
    if (systemPassword && !systemPassword.ok) {
      console.warn(`[auth] password of account ${systemPassword.user} not changed: ${systemPassword.error}`);
    }

    current.webPasswordHash = hashSecret(newPassword);
    writeConfig(current);
    logEvent("auth.password.changed", {
      level: systemPassword && !systemPassword.ok ? "warning" : "info",
      data: { first: false, systemAccount: systemPassword ? (systemPassword.ok ? "changed" : "failed") : "untouched" },
    });

    // Les sessions ouvertes ailleurs (autre navigateur, téléphone volé) sont la
    // raison même d'un changement de mot de passe : elles tombent toutes, celle
    // en cours comprise — et les appareils mémorisés avec, sans quoi un
    // téléphone perdu garderait sa porte d'entrée au PIN.
    auth.revokeAllSessions();
    auth.forgetAllDevices();
    closeRevokedSockets();
    res.setHeader("Set-Cookie", [
      serializeCookie(COOKIE_NAME, "", { path: "/", maxAge: 0 }),
      clearedDeviceCookie(),
    ]);
    res.json({ ok: true, systemPassword });
  });

  // ---- Sauvegarde ----
  // Le poids de chaque section, pour que la page de sauvegarde annonce ce que
  // pèsera l'archive avant qu'on la demande.
  app.get("/api/backup/summary", (_req: Request, res: Response) => {
    res.json({
      ...backupSummary(),
      // De quoi écrire la marche à suivre manuelle (au-delà de 2 Go) avec les
      // vraies valeurs de cette machine : compte, dossier, service.
      manual: {
        maxBytes: RESTORE_MAX_BYTES,
        user: userInfo().username,
        hostname: osHostname(),
        allkinDir: ALLKIN_DIR,
        home: homedir(),
        systemd: Boolean(process.env.INVOCATION_ID),
      },
      // Archives written by Allkin on its schedule (auto-backup.ts).
      auto: autoBackupStatus(),
    });
  });

  /* ---- Restauration (archives de 2 Go au plus) ----
     Réception par morceaux, examen, puis application — voir restore.ts. */
  app.get("/api/restore/status", (_req: Request, res: Response) => {
    res.json({ uploaded: uploadedBytes(), progress: restoreProgress() });
  });

  app.post("/api/restore/upload", async (req: Request, res: Response) => {
    try {
      const received = await receiveChunk(req, Number(req.query.offset), Number(req.query.total));
      res.json({ received });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/restore/upload", (_req: Request, res: Response) => {
    discardUpload();
    res.json({ ok: true });
  });

  app.post("/api/restore/inspect", async (_req: Request, res: Response) => {
    try {
      res.json(await inspectUpload());
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /* `config`: the groups of the archive's config.json to take — none unless
     ticked in the review (config-groups.ts). `profile`: a name — the archive
     then fills a new profile instead of this one: nothing is stopped, nothing
     replaced, Allkin does not restart. */
  app.post("/api/restore/apply", (req: Request, res: Response) => {
    const config: unknown[] = Array.isArray(req.body?.config) ? req.body.config : [];
    if (typeof req.body?.profile === "string") {
      try {
        if (restoreProgress().state === "running") throw new RestoreError(t("server.restore.alreadyRunning"));
        const imported = beginImportedProfile(req.body.profile);
        try {
          applyUpload(
            () => {},
            () => {
              const profile = imported.done();
              logEvent("profile.created", { data: { profile: profile.name, source: "archive" } });
            },
            { config, into: imported.dataDir, onFailed: imported.failed },
          );
        } catch (error) {
          imported.failed(error instanceof Error ? error.message : String(error));
          throw error;
        }
        res.json({ ok: true, restarting: false, profile: req.body.profile });
      } catch (error) {
        sendProfileError(res, error);
      }
      return;
    }
    const restarting = Boolean(process.env.INVOCATION_ID);
    try {
      if (profileJob()?.state === "running") throw new RestoreError(t("server.profiles.busy"));
      applyUpload(
        () => {
          supervisor.stopAll();
          // An archive brings the integrations too: their services must not
          // run on files being replaced. They start again with Allkin.
          stopAllPluginServices();
        },
        () => {
          if (!restarting) return;
          console.log("[serve] backup restored: restarting Allkin.");
          // Même mécanique que le changement de fournisseur : sous systemd,
          // sortir en erreur fait relancer le service.
          setTimeout(() => {
            logEvent("system.restarting", { actor: { kind: "system" }, data: { reason: "restore" } });
            process.exit(1);
          }, 1500);
        },
        { config },
      );
      res.json({ ok: true, restarting });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /* ---- Profiles (profiles.ts) -------------------------------------------------
     Whole data folders: the one in use is ~/.allkin, the others rest beside
     it. Only a human manages them — no tool of an agent reaches these routes. */
  const sendProfileError = (res: Response, error: unknown): void => {
    if (error instanceof ProfileError) {
      res.status(error.code === "not-found" ? 404 : 400).json({ error: error.message, code: error.code, ...(error.field ? { field: error.field } : {}) });
      return;
    }
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  };

  app.get("/api/profiles", (_req: Request, res: Response) => {
    res.json({
      profiles: listProfiles(),
      job: profileJob(),
      pending: pendingSwitch(),
      // Switching restarts Allkin: only a service comes back by itself.
      canSwitch: Boolean(process.env.INVOCATION_ID),
    });
  });

  // A new profile: empty, or — `from` — the copy of another one (followed by
  // the `job` of GET /api/profiles).
  app.post("/api/profiles", (req: Request, res: Response) => {
    try {
      if (restoreProgress().state === "running") throw new ProfileError("busy", t("server.profiles.restoreBusy"));
      if (typeof req.body?.from === "string") {
        duplicateProfile(req.body.from, req.body?.name, (profile, source) => {
          logEvent("profile.created", { data: { profile: profile.name, source: "copy", original: source.name } });
        });
        res.status(202).json({ job: profileJob() });
        return;
      }
      const profile = createEmptyProfile(req.body?.name);
      logEvent("profile.created", { data: { profile: profile.name, source: "empty" } });
      res.status(201).json({ profile });
    } catch (error) {
      sendProfileError(res, error);
    }
  });

  app.patch("/api/profiles/:id", (req: Request, res: Response) => {
    try {
      const { profile, previous } = renameProfile(String(req.params.id), req.body?.name);
      if (previous !== profile.name) logEvent("profile.renamed", { data: { profile: profile.name, oldName: previous } });
      res.json({ profile });
    } catch (error) {
      sendProfileError(res, error);
    }
  });

  app.delete("/api/profiles/:id", (req: Request, res: Response) => {
    try {
      const profile = deleteProfile(String(req.params.id));
      logEvent("profile.deleted", { data: { profile: profile.name, agents: profile.agents } });
      res.json({ ok: true });
    } catch (error) {
      sendProfileError(res, error);
    }
  });

  /* The folders are exchanged by the server that starts next (cli.ts): this
     one writes the request, stops what writes in the data folder and leaves. */
  app.post("/api/profiles/:id/switch", (req: Request, res: Response) => {
    try {
      if (!process.env.INVOCATION_ID) throw new ProfileError("busy", t("server.profiles.notService"));
      if (restoreProgress().state === "running") throw new ProfileError("busy", t("server.profiles.restoreBusy"));
      const { from, to } = requestSwitch(String(req.params.id));
      logEvent("profile.switching", { data: { profile: to.name, left: from.name } });
      res.json({ ok: true, restarting: true });
      setTimeout(() => {
        console.log(`[serve] profile "${to.name}" asked: restarting Allkin.`);
        logEvent("system.restarting", { actor: { kind: "system" }, data: { reason: "profile" } });
        supervisor.stopAll();
        stopAllPluginServices();
        process.exit(1);
      }, 1500);
    } catch (error) {
      sendProfileError(res, error);
    }
  });

  // L'archive elle-même, assemblée et envoyée en flux. Déclenchée par une
  // navigation du navigateur (et non par fetch) : l'authentification passe par
  // le cookie de session, comme pour le téléchargement d'un fichier d'agent.
  app.get("/api/backup", (req: Request, res: Response) => {
    const part = ["core", "data", "uploads"].includes(String(req.query.part)) ? (String(req.query.part) as "core" | "data" | "uploads") : "all";
    streamBackup(res, {
      data: req.query.data !== "0",
      uploads: req.query.uploads === "1",
      secrets: req.query.secrets === "1",
      part,
    });
  });

  // An automatic backup, now ("Back up now" in the Backup window).
  app.post("/api/backup/auto/run", async (_req: Request, res: Response) => {
    try {
      const file = await runAutoBackup();
      res.json({ file, auto: autoBackupStatus() });
    } catch (error) {
      res.status(500).json({ error: t("http.backup.autoFailed", { message: error instanceof Error ? error.message : String(error) }) });
    }
  });

  // One kept archive, downloaded: to take it off the machine, or to restore it
  // through the usual restore of the page.
  app.get("/api/backup/auto/:name", (req: Request, res: Response) => {
    const path = autoBackupPath(String(req.params.name));
    if (!path) {
      res.status(404).json({ error: t("http.backup.autoNotFound") });
      return;
    }
    // The folder is hidden (~/.allkin-backups): Express refuses such paths
    // unless told. The name was checked against the archive pattern above.
    res.download(path, String(req.params.name), { dotfiles: "allow" });
  });

  /* ---- Missions -------------------------------------------------------------
     Des fiches de rédaction, partagées par tous les appareils (voir
     missions-store.ts), puis confiées à un agent. `origin` est l'identifiant
     de l'onglet qui a écrit : il repart dans la diffusion pour que l'auteur
     reconnaisse son propre écho et ne se fasse pas réécrire sous les doigts. */

  migrateNotepad();

  const missionError = (res: Response, error: unknown) => {
    if (error instanceof MissionError) {
      const field = (error as MissionError & { field?: string }).field;
      res.status(error.status).json({ error: error.message, ...(field ? { field } : {}) });
    }
    else res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  };
  const missionPatch = (body: unknown): MissionPatch => {
    const b = (body ?? {}) as Record<string, unknown>;
    const patch: MissionPatch = {};
    if (typeof b.title === "string") patch.title = b.title;
    if (typeof b.content === "string") patch.content = b.content;
    if (Array.isArray(b.agentIds)) {
      if (!b.agentIds.every((id) => typeof id === "string" && isValidId(id))) throw new MissionError(t("http.missions.invalidAgentId"));
      patch.agentIds = b.agentIds as string[];
    } else if (typeof b.agentId === "string") {
      if (b.agentId && !isValidId(b.agentId)) throw new MissionError(t("http.missions.invalidAgentId"));
      patch.agentId = b.agentId;
    }
    if (typeof b.newConversation === "boolean") patch.newConversation = b.newConversation;
    if (typeof b.permanent === "boolean") patch.permanent = b.permanent;
    // A form (mission-forms.ts): checked whole, refused under its field.
    if (b.form === null) patch.form = null;
    else if (b.form !== undefined) {
      try {
        patch.form = normalizeForm(b.form, { strict: true });
      } catch (error) {
        if (error instanceof MissionFormError) throw Object.assign(new MissionError(error.message), { field: error.field });
        throw error;
      }
    }
    return patch;
  };
  setMissionBroadcast({ activity: broadcastActivity, agent: broadcastToAgent });
  const broadcastMission = (mission: Mission, req?: Request) =>
    broadcastActivity({ type: "mission_updated", mission, summary: summarize(mission), origin: req ? originOf(req) : undefined });

  /* The forms a mission may be written with (mission-forms.ts): their words,
     their choices, and the SSH services a form may name. */
  app.get("/api/mission-forms", (_req: Request, res: Response) => {
    res.json(formSchemas());
  });

  /* Each mission with the actions that send it (its card shows a clock). */
  app.get("/api/missions", (_req: Request, res: Response) => {
    const actions = missionActions();
    res.json({ missions: listMissions().map((summary) => ({ ...summary, actions: actions.get(summary.id) ?? [] })) });
  });

  app.post("/api/missions", (req: Request, res: Response) => {
    try {
      const mission = createMission(missionPatch(req.body));
      broadcastMission(mission, req);
      res.status(201).json(mission);
    } catch (error) {
      missionError(res, error);
    }
  });

  // Avant /:missionId : « history » n'est pas un identifiant de fiche.
  /* Where the conversation a mission opened stands, for the most recent ones:
     at work, waiting for the user, or idle with the agent's last words. */
  const MISSION_STATE_COUNT = 30;
  const conversationState = (agentId: string, sessionId: string) => {
    const state = supervisor.sessionState(agentId, sessionId);
    let reply = "";
    try {
      const events = readHistory(resolveSessionFilePath(agentId, sessionId), 200);
      for (let i = events.length - 1; i >= 0; i--) {
        if (events[i]!.type === "assistant_message" && events[i]!.text?.trim()) {
          reply = events[i]!.text!.replace(/\s+/g, " ").trim().slice(0, 240);
          break;
        }
      }
    } catch {
      // A conversation deleted since: no words to show.
    }
    return { state, ...(reply ? { reply } : {}) };
  };

  app.get("/api/missions/history", (req: Request, res: Response) => {
    const limit = Number(req.query.limit);
    const entries = listMissionHistory(Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100);
    res.json({
      entries: entries.map((entry, index) => {
        if (index >= MISSION_STATE_COUNT) return entry;
        if (entry.recipients) {
          // Sent to several agents: where each one's conversation stands.
          return {
            ...entry,
            recipients: entry.recipients.map((r) => (getAgent(r.agentId) ? { ...r, conversation: conversationState(r.agentId, r.sessionId) } : r)),
          };
        }
        return entry.sessionId && getAgent(entry.agentId) ? { ...entry, conversation: conversationState(entry.agentId, entry.sessionId) } : entry;
      }),
    });
  });

  app.delete("/api/missions/history/:entryId", (req: Request, res: Response) => {
    if (!removeMissionHistoryEntry(req.params.entryId as string)) {
      res.status(404).json({ error: t("http.missions.notInHistory") });
      return;
    }
    broadcastActivity({ type: "mission_history_removed", id: req.params.entryId });
    res.json({ ok: true });
  });

  // The whole history at once (2026-12-21): the sheets to send, the permanent
  // missions and the agents' conversations are not touched.
  app.delete("/api/missions/history", (_req: Request, res: Response) => {
    const count = clearMissionHistory();
    if (count) {
      logEvent("mission.history.cleared", { data: { count } });
      broadcastActivity({ type: "mission_history_cleared" });
    }
    res.json({ ok: true, count });
  });

  app.get("/api/missions/:missionId", (req: Request, res: Response) => {
    try {
      const mission = readMission(req.params.missionId as string);
      if (!mission) {
        res.status(404).json({ error: t("http.missions.gone") });
        return;
      }
      res.json(mission);
    } catch (error) {
      missionError(res, error);
    }
  });

  app.put("/api/missions/:missionId", (req: Request, res: Response) => {
    try {
      const mission = updateMission(req.params.missionId as string, missionPatch(req.body));
      broadcastMission(mission, req);
      res.json(mission);
    } catch (error) {
      missionError(res, error);
    }
  });

  /* Its actions go with it: they would send nothing any more. */
  app.delete("/api/missions/:missionId", (req: Request, res: Response) => {
    try {
      const missionId = req.params.missionId as string;
      const mission = readMission(missionId);
      if (!mission || !deleteMission(missionId)) {
        res.status(404).json({ error: t("http.missions.gone") });
        return;
      }
      const actions = removeMissionActions(missionId, "deleted");
      logEvent("mission.deleted", {
        target: { kind: "mission", id: missionId, name: mission.title.trim() || missionId, ...(mission.agentId ? { agentId: mission.agentId } : {}) },
        data: { actions },
      });
      broadcastActivity({ type: "mission_deleted", id: missionId });
      res.json({ ok: true });
    } catch (error) {
      missionError(res, error);
    }
  });

  /* Fichiers joints : ils attendent dans le dossier de la fiche, parce qu'au
     moment où on les dépose, on ne sait pas toujours à quel agent la mission
     ira. L'envoi les déplace vers le dossier de la conversation. */
  const missionFileUpload = multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        try {
          const id = randomUUID();
          (req as Request & { missionFileId?: string }).missionFileId = id;
          cb(null, ensureMissionFileDir(req.params.missionId as string, id));
        } catch (error) {
          cb(error as Error, "");
        }
      },
      filename: (_req, file, cb) => cb(null, basename(file.originalname)),
    }),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  app.post("/api/missions/:missionId/files", keepRequestContext(missionFileUpload.single("file")), (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: t("http.common.noFile") });
      return;
    }
    try {
      const mission = addMissionFile(req.params.missionId as string, {
        id: (req as Request & { missionFileId?: string }).missionFileId as string,
        filename: basename(req.file.originalname),
        mimeType: req.file.mimetype || "application/octet-stream",
        size: req.file.size,
      });
      broadcastMission(mission, req);
      res.status(201).json(mission);
    } catch (error) {
      missionError(res, error);
    }
  });

  /* A file waiting on a sheet, for its preview (2026-12-21): sent as any
     stored file is — only harmless types in place, the rest as a download. */
  app.get("/api/missions/:missionId/files/:fileId", (req: Request, res: Response) => {
    try {
      const mission = readMission(req.params.missionId as string);
      const file = mission?.files.find((f) => f.id === req.params.fileId);
      if (!mission || !file) {
        res.status(404).json({ error: t("http.files.notFound") });
        return;
      }
      sendStoredFile(res, missionFilePath(mission.id, file), req.query.download === "1");
    } catch (error) {
      missionError(res, error);
    }
  });

  app.delete("/api/missions/:missionId/files/:fileId", (req: Request, res: Response) => {
    try {
      const mission = removeMissionFile(req.params.missionId as string, req.params.fileId as string);
      broadcastMission(mission, req);
      res.json(mission);
    } catch (error) {
      missionError(res, error);
    }
  });

  /**
   * Confie la mission à son agent (server/missions.ts) : elle part dans
   * l'historique, ou reste si elle est permanente.
   *
   * Le client renvoie ses derniers champs : ça referme la course entre la
   * dernière frappe et l'enregistrement automatique — ce qui part, ce qui est
   * archivé et ce qui était stocké sont un seul et même texte.
   */
  app.post("/api/missions/:missionId/send", (req: Request, res: Response) => {
    const missionId = req.params.missionId as string;
    let mission: Mission;
    try {
      const patch = missionPatch(req.body);
      mission = Object.keys(patch).length ? updateMission(missionId, patch) : (readMission(missionId) as Mission);
      if (!mission) throw new MissionError(t("http.missions.gone"), 404);
    } catch (error) {
      missionError(res, error);
      return;
    }
    let prepared: ReturnType<typeof prepareMission>;
    try {
      prepared = prepareMission(mission);
    } catch (error) {
      if (error instanceof MissionSendError) {
        res.status(error.status).json({
          error: error.message,
          ...(error.code === "agent-disabled" || error.code?.startsWith("form-") ? { code: error.code } : {}),
          ...(error.field ? { field: error.field } : {}),
        });
      } else missionError(res, error);
      return;
    }
    // Checked before the files move: a refused mission stays as it was.
    if (supervisor.isPaused()) {
      res.status(409).json({ error: new AgentsPausedError().message, code: "agents-paused" });
      return;
    }

    // Every agent at once, each in its conversation: a new one, or its active one.
    const legs = stageMissionLegs(mission, prepared, (agentId) =>
      mission.newConversation
        ? createSession(agentId)
        : (listSessions(agentId).find((session) => session.status === "active")?.id ?? createSession(agentId))
    );
    for (const leg of legs) supervisor.sendUserMessage(leg.agent.id, leg.sessionId, prepared.text, leg.attachments);
    const { entry, mission: kept } = afterMissionSent(mission, prepared, legs);
    res.status(201).json({
      ...(entry ? { entry } : {}),
      ...(kept ? { mission: kept } : {}),
      sessionId: legs[0]!.sessionId,
      sessions: legs.map((leg) => ({ agentId: leg.agent.id, sessionId: leg.sessionId })),
    });
  });

  // ---- System ----
  /* The System page (2026-10-20, server/system-routes.ts): the machine's
     card and the window "System information", the processes, the last hour.
     The live figures come on the activity socket, further down. The date and
     time of the machine too (Settings › System). */
  registerSystemRoutes(app, { listening: { host, port }, timeZoneChanged: () => supervisor.followTimeZone() });

  /* The Network window (2026-10-17, server/network.ts): the machine's name and
     addresses, whether Allkin answers from the Internet, Tailscale, and the
     firewall (2026-10-21), whose trial closes the idle connections. */
  registerNetworkRoutes(app, { listening: { host, port }, closeIdleConnections: () => httpServer.closeIdleConnections() });

  /* Settings › Network and SSH (2026-10-21, server/ssh-routes.ts): the machine's SSH
     server, and the keys allowed to sign in as Allkin's user. */
  registerSshRoutes(app, { listening: { host, port } });
  registerMachineRoutes(app, { stopAll: () => supervisor.stopAll() });

  // ---- Mise à jour (Paramètres > Système) ----
  // Trois routes seulement : l'état (version installée, dernier résultat de
  // vérification, mise à jour en cours), la vérification (qui va interroger
  // GitHub, donc lente et jamais automatique), et le lancement. L'avancement se
  // suit en relisant l'état — une mise à jour dure bien plus longtemps qu'une
  // requête HTTP raisonnable.
  app.get("/api/system/update", async (_req: Request, res: Response) => {
    try {
      res.json(await readUpdateState());
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/system/update/check", async (_req: Request, res: Response) => {
    try {
      res.json(await checkForUpdate());
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/system/update/install", async (_req: Request, res: Response) => {
    try {
      res.json(await startUpdate());
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /* The Updates window of the tab bar (2026-12-22, server/updates-routes.ts). */
  registerUpdatesRoutes(app, {
    agentsAtWork: () => Object.values(supervisor.getAgentStatuses()).filter((status) => status !== "idle").length,
  });

  // ---- Export / import d'un agent ----
  // Contrairement à la sauvegarde globale, l'export porte sur un seul agent
  // et sait se réimporter : il crée toujours un nouvel agent, jamais en
  // écrasant un agent existant (voir restoreAgent, agents-store.ts).
  app.get("/api/agents/:agentId/export/summary", requireValidIds("agentId"), (req: Request, res: Response) => {
    const agentId = req.params.agentId as string;
    if (!getAgent(agentId)) {
      res.status(404).json({ error: t("http.agents.unknown") });
      return;
    }
    res.json(agentExportSummary(agentId));
  });

  app.get("/api/agents/:agentId/export", requireValidIds("agentId"), (req: Request, res: Response) => {
    streamAgentExport(res, req.params.agentId as string, {
      sessions: req.query.sessions !== "0",
      data: req.query.data !== "0",
    });
  });

  // Mémoire plutôt que disque : l'archive importée est petite (un agent, pas
  // toute l'installation) et sa lecture par adm-zip a de toute façon besoin
  // d'un Buffer complet.
  const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

  // The identity card of an archive (2026-10-22): its file kept aside, its
  // card, its check, then its import — see agent-import.ts.
  registerAgentImportRoutes(app, { supervisor, upload: keepRequestContext(importUpload.single("file")), requireValidIds });

  // The import in one go, without a card: what a page older than the card sends.
  app.post("/api/agents/import", keepRequestContext(importUpload.single("file")), (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: t("http.common.noFile") });
      return;
    }
    // The assistant's edits (name, description, rights, role): a JSON field
    // next to the file. Absent, the archive is imported without any right:
    // `withheld` names what it asked for, for the interface to say so.
    let overrides: AgentImportOverrides | undefined;
    if (typeof req.body?.overrides === "string") {
      try {
        overrides = JSON.parse(req.body.overrides);
      } catch {
        res.status(400).json({ error: t("http.agents.import.badOverrides") });
        return;
      }
    }
    if (descriptionTropLongue(overrides?.description)) {
      res.status(400).json({ error: erreurDescription() });
      return;
    }
    try {
      const { agent, withheld, skillsMissing } = importAgentArchive(req.file.buffer, overrides);
      supervisor.spawnAgent(agent.id);
      res.status(201).json({ agent, withheld, skillsMissing });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  /* Last in line: what no route caught. Without it Express answers with its
     own page — the stack and the paths of the installation with it, to anyone
     who posts a body that is not JSON. */
  app.use((err: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = typeof err.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(`[http] ${err.stack ?? err.message}`);
    res.status(status).json({ error: t(status === 500 ? "http.common.serverError" : "http.common.badRequest") });
  });

  const httpServer = createHttpServer(app);
  const wss = new WebSocketServer({ noServer: true });
  /* A socket whose peer breaks the protocol — a frame that is not masked, an
     unknown opcode, a text that is not UTF-8 — emits "error", and an "error"
     nobody listens to is an exception nobody catches: one such frame, sent by
     a page with a session or mangled by a proxy on the way, stopped the
     server and every agent with it. Every socket accepted here, whichever
     route accepts it (conversation, activity, live view of a browser), gets
     its listener before anything else; ws closes the connection itself. */
  const acceptUpgrade = wss.handleUpgrade.bind(wss);
  wss.handleUpgrade = ((req, socket, head, done) =>
    acceptUpgrade(req, socket, head, (ws, request) => {
      ws.on("error", (error) => console.error(`[ws] connection closed on a protocol error: ${error instanceof Error ? error.message : String(error)}`));
      done(ws, request);
    })) as typeof wss.handleUpgrade;

  // Un agent peut avoir plusieurs sessions vivantes en parallèle (la
  // conversation ouverte dans le navigateur, plus tout ce que déclenchent le
  // terminal ou une tâche planifiée) : la diffusion se fait donc par agent,
  // pas par session — sinon un client attaché à sa propre session ne verrait
  // jamais ce qui se passe ailleurs sur le même agent. Chaque message porte
  // déjà son sessionId d'origine, ce qui laisse le client filtrer ce qui
  // touche sa propre frappe (indicateur « en cours », bouton d'envoi) de ce
  // qui n'est qu'à afficher.
  const wsClients = new Map<string, Set<WebSocket>>(); // agentId -> sockets

  /* Un WebSocket n'est authentifié qu'à l'ouverture : sans ça, verrouiller
     l'interface ou révoquer un appareil laisserait le flux continuer à couler
     dans un onglet resté ouvert. On retient donc le jeton de session sur
     chaque socket, et on ferme celles dont le jeton n'est plus valable. */
  const socketTokens = new WeakMap<WebSocket, string>();

  function closeRevokedSockets(): void {
    const check = (ws: WebSocket) => {
      if (auth.isLiveSession(socketTokens.get(ws))) return;
      // 4001 : code applicatif « session terminée ». Le client s'en sert pour
      // repasser sur l'écran de verrouillage plutôt que de tenter une
      // reconnexion en boucle.
      ws.close(4001, "session revoked");
    };
    for (const sockets of wsClients.values()) sockets.forEach(check);
    activityClients.forEach(check);
  }

  // Canal global, un socket par onglet ouvert : sert uniquement à tenir les
  // pastilles « non lu » de la sidebar à jour en direct, y compris pour les
  // agents que l'onglet n'a pas ouverts.
  const activityClients = new Set<WebSocket>();

  /** Diffuse à tous les onglets ouverts, quel que soit l'agent qu'ils affichent. */
  function broadcastActivity(payload: unknown): void {
    const raw = JSON.stringify(payload);
    for (const ws of activityClients) {
      if (ws.readyState === ws.OPEN) ws.send(raw);
    }
  }

  /** Diffuse aux seuls onglets attachés à la conversation de cet agent. */
  /* ---- Rules imposed on agents (prompts/agent-rules.md) ----------------------
     Read and edited from Settings › System. Saving writes the user's copy
     (~/.allkin/agent-rules.md), which an update of Allkin never overwrites;
     removing it goes back to the shipped text. A copy that lacks a section
     the code needs is refused: agents would not start any more. */
  const RULES_MAX_BYTES = 256 * 1024;

  /* ---- The user's computers (server/computers.ts, 2026-10-28) --------------
     Reachable now: the pages Allkin Client shows on this server whose client
     lets agents act, declared on their activity socket. Nothing is stored:
     the list is what is connected. */
  app.get("/api/computers", (_req: Request, res: Response) => {
    res.json({ computers: listComputers() });
  });

  /* ---- The browser of the agent (browser/engine.ts, 2026-11-04) -----------
     Settings › Browser and computers and the live view of the integration "Browser". */
  const browserRoutes = registerBrowserRoutes(app, { requireValidIds, broadcastActivity, wss, verifySession: (token) => Boolean(auth.verifySession(token)) });

  app.get("/api/agent-rules", (_req: Request, res: Response) => {
    const { text, custom } = activeRules();
    res.json({ text, custom, path: custom ? RULES_OVERRIDE_PATH : null });
  });

  app.put("/api/agent-rules", (req: Request, res: Response) => {
    const text = req.body?.text;
    if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > RULES_MAX_BYTES) {
      res.status(400).json({ error: t("http.rules.invalid") });
      return;
    }
    const missing = missingRuleSections(text);
    if (missing.length) {
      res.status(400).json({ error: t("http.rules.missingSections", { sections: missing.join(", ") }), missing });
      return;
    }
    saveCustomRules(text);
    logEvent("agents.rules.changed", { data: { custom: true, chars: text.length } });
    res.json({ ...activeRules(), path: RULES_OVERRIDE_PATH });
  });

  app.delete("/api/agent-rules", (_req: Request, res: Response) => {
    removeCustomRules();
    logEvent("agents.rules.changed", { data: { custom: false } });
    res.json({ ...activeRules(), path: null });
  });

  /* ---- Emergency stop ------------------------------------------------------
     One gesture stops every agent, turns in progress included, and keeps them
     stopped — across a restart too — until the user resumes. Every open tab
     learns it at once. */
  function emergencyState() {
    const since = readConfig().emergencyStop?.since ?? null;
    return { paused: supervisor.isPaused(), since };
  }

  app.get("/api/emergency-stop", (_req: Request, res: Response) => {
    res.json(emergencyState());
  });

  app.post("/api/emergency-stop", (req: Request, res: Response) => {
    const paused = req.body?.paused === true;
    // The journal says it when the stop starts or ends, not at a repeated click.
    if (paused !== supervisor.isPaused()) logEvent(paused ? "system.emergency.on" : "system.emergency.off");
    const current = readConfig();
    if (paused) {
      current.emergencyStop = { since: new Date().toISOString() };
      writeConfig(current);
      supervisor.pauseAll();
      console.error("[supervisor] emergency stop: every agent stopped.");
    } else {
      delete current.emergencyStop;
      writeConfig(current);
      supervisor.resumeAll();
      console.error("[supervisor] emergency stop lifted.");
    }
    const state = emergencyState();
    broadcastActivity({ type: "emergency_stop", ...state });
    res.json(state);
  });

  function broadcastToAgent(agentId: string, payload: unknown): void {
    const sockets = wsClients.get(agentId);
    if (!sockets) return;
    const raw = JSON.stringify(payload);
    for (const ws of sockets) {
      if (ws.readyState === ws.OPEN) ws.send(raw);
    }
  }

  /**
   * A /goal typed in a conversation. What it changes comes back to every page
   * as a line of the thread (the loop's `goal` event); what it cannot do, or
   * where the goal stands, goes to the page that asked, as a code.
   */
  function runGoalCommand(agentId: string, sessionId: string, command: GoalCommand, typed: string, answer: (payload: unknown) => void): void {
    const say = (code?: "none" | GoalRefusal) => {
      const message = goals.message(agentId, sessionId);
      answer({ ...message, say: code ?? (message.goal ? "status" : "none") });
    };
    try {
      if (command.op === "set") goals.set(agentId, sessionId, command.goal, typed);
      else if (command.op === "status") say();
      else if (command.op === "pause") goals.pauseByUser(agentId, sessionId) || say();
      else if (command.op === "resume") goals.resume(agentId, sessionId) || say();
      else goals.clear(agentId, sessionId) || say();
    } catch (error) {
      if (error instanceof GoalError) say(error.code);
      // Emergency stop in force, agent switched off: the page shows why.
      else answer({ type: "error", agentId, sessionId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** A button of the goal's strip (web/goal.js): what /goal does, with nothing
   *  written in the conversation as the user's words. */
  function pressGoalButton(agentId: string, sessionId: string, op: unknown, answer: (payload: unknown) => void): void {
    if (op === "seen") goals.markSeen(agentId, sessionId);
    else if (op === "pause" || op === "resume" || op === "clear") runGoalCommand(agentId, sessionId, { op }, "", answer);
  }

  /** L'onglet à l'origine d'une écriture, pour qu'il ignore son propre écho. */
  function originOf(req: Request): string | undefined {
    const header = req.get("X-Allkin-Client");
    return header && header.length <= 64 ? header : undefined;
  }

  // Vocabulaire des messages live (WorkerToParentMessage / AgentExchangeMessage,
  // protocol.ts) — "assistant_text", pas "assistant_message" (celui-ci n'existe
  // que dans le journal disque, history.ts).
  const NOTABLE_TYPES = new Set(["assistant_text", "agent_exchange"]);

  // ---- Notifications nées des agents ----
  // Le dernier texte de chaque session, pour résumer la réponse quand le tour
  // se termine : une notification par TOUR, pas par bloc de texte (un tour en
  // compte souvent plusieurs, entrecoupés d'outils).
  const lastReplyText = new Map<string, string>();
  const agentName = (agentId: string) => getAgent(agentId)?.name ?? agentId;
  const snippet = (text: string, max = 160) => {
    const flat = text.replace(/[`*_#>]+/g, "").replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  };

  supervisor.on("event", (e) => {
    const m = e.message;
    if (m.type === "assistant_text") {
      lastReplyText.set(e.sessionId, m.text);
    } else if (m.type === "turn_done") {
      const text = lastReplyText.get(e.sessionId);
      lastReplyText.delete(e.sessionId);
      // A goal under way: the loop says its end, not every turn (server/goals.ts).
      if (text && !goals.isRunning(e.agentId, e.sessionId)) {
        addNotification({
          kind: "reply",
          level: "info",
          title: t("http.notifications.replied", { agent: agentName(e.agentId) }),
          body: snippet(text),
          agentId: e.agentId,
          target: { view: "chat", agentId: e.agentId },
          key: `reply:${e.agentId}`,
        });
      }
    } else if (m.type === "error") {
      lastReplyText.delete(e.sessionId);
      // Tried again: the user hears of it when the loop gives up.
      if (goals.isRunning(e.agentId, e.sessionId)) return;
      addNotification({
        kind: "error",
        level: "error",
        title: t("http.notifications.failed", { agent: agentName(e.agentId) }),
        body: snippet(m.message, 220),
        agentId: e.agentId,
        target: { view: "chat", agentId: e.agentId },
        key: `error:${e.agentId}`,
      });
    } else if (m.type === "closed") {
      lastReplyText.delete(e.sessionId);
    } else if (m.type === "context_compacted" && m.compact.trigger === "manual") {
      // Compacted at the user's request: what was said so far is reviewed for
      // the agent's memory, as it was when the button archived the session.
      reviewArchived(e.agentId, e.sessionId);
    }
  });

  supervisor.on("gave_up", ({ agentId }: { agentId: string }) => {
    addNotification({
      kind: "agent_down",
      level: "error",
      title: t("http.notifications.stopped.title", { agent: agentName(agentId) }),
      body: t("http.notifications.stopped.body"),
      agentId,
      target: { view: "chat", agentId },
      key: `down:${agentId}`,
    });
  });

  // Every line of the journal goes to the open pages as it is written.
  onJournalEntry((entry) => broadcastActivity({ type: "journal", entry }));

  // The computers reachable now, to every page (Settings › Browser and computers follows).
  onComputersChanged(() => broadcastActivity({ type: "computers_changed", computers: listComputers() }));

  // Toute notification ajoutée, lue ou effacée est poussée aux onglets
  // ouverts, qui mettent à jour leur cloche sans sonder.
  onNotificationsChanged((notification) => {
    if (activityClients.size === 0) return;
    const payload = JSON.stringify({ type: "notifications", notification, unread: unreadNotificationCount() });
    for (const ws of activityClients) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
    }
  });

  supervisor.on("event", (e) => {
    // The tool events of an audit are for its runner (server/agent-audit.ts),
    // not for the conversation.
    if (e.message.type === "tool_call" || e.message.type === "tool_result") return;
    // Which tool a session uses right now (2026-10-16): for the profile's
    // tree, on the global channel — the conversation has its activity label.
    if (e.message.type === "tool_activity") {
      if (activityClients.size === 0) return;
      const { phase, toolUseId, tool, item } = e.message;
      const payload = JSON.stringify({ type: "agent_tool", agentId: e.agentId, sessionId: e.sessionId, phase, toolUseId, tool, ...(item ? { item } : {}) });
      for (const ws of activityClients) {
        if (ws.readyState === ws.OPEN) ws.send(payload);
      }
      return;
    }
    // A sub-agent starting, at work, ending (2026-10-19): the satellites of the profile, same channel.
    if (e.message.type === "subagent_activity") {
      if (activityClients.size === 0) return;
      const { type: _type, ...activity } = e.message;
      const payload = JSON.stringify({ type: "agent_subagent", agentId: e.agentId, ...activity });
      for (const ws of activityClients) {
        if (ws.readyState === ws.OPEN) ws.send(payload);
      }
      return;
    }
    const sockets = wsClients.get(e.agentId);
    if (sockets) {
      const payload = JSON.stringify(e.message);
      for (const ws of sockets) {
        if (ws.readyState === ws.OPEN) ws.send(payload);
      }
    }

    if (NOTABLE_TYPES.has(e.message.type) && activityClients.size > 0) {
      const payload = JSON.stringify({ type: "activity", agentId: e.agentId, sessionId: e.sessionId });
      for (const ws of activityClients) {
        if (ws.readyState === ws.OPEN) ws.send(payload);
      }
    }
  });

  // Statut (idle/working/awaiting_approval) diffusé en direct sur le même
  // canal que les pastilles non-lues : sans ça, la sidebar ne reflète l'état
  // d'un agent qu'au chargement de la page ou à la prochaine action locale.
  supervisor.on("status", (s) => {
    if (activityClients.size === 0) return;
    const payload = JSON.stringify({ type: "agent_status", agentId: s.agentId, status: s.status });
    for (const ws of activityClients) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
    }
  });

  // ---- Système : diffusion temps réel sur le même canal global ----
  // Un seul minuteur, quel que soit le nombre d'onglets ouverts (un relevé de
  // CPU/RAM/disque + un `ps` ciblé, diffusés à tout le monde), plutôt qu'un
  // sondage indépendant par client. Démarre à la première connexion, s'arrête
  // à la dernière : pas de relevé en boucle quand personne ne regarde.
  const SYSTEM_STATS_INTERVAL_MS = 2000;
  let systemStatsTimer: ReturnType<typeof setInterval> | null = null;

  async function sampleAndBroadcastSystemStats(): Promise<void> {
    if (activityClients.size === 0) return; // le minuteur a pu s'arrêter pendant un relevé en cours
    const agents = listAgents();
    const statuses = supervisor.getAgentStatuses();
    const agentPids = agents.map((agent) => ({ agent, pid: supervisor.getAgentPid(agent.id) }));
    const pidsToSample = [
      process.pid,
      ...agentPids.map(({ pid }) => pid).filter((pid): pid is number => pid !== undefined),
    ];

    const [cpu, pidStats] = await Promise.all([cpuUsagePercent(), sampleSpecificPids(pidsToSample)]);
    const serverStats = pidStats.get(process.pid);

    const payload = JSON.stringify({
      type: "system_stats",
      cpu: { percent: cpu, load: loadavg(), cores: osCpus().length },
      mem: memoryInfo(),
      disk: diskInfo(),
      allkin: {
        server: serverStats
          ? { pid: process.pid, cpu: serverStats.cpu, mem: serverStats.mem, etimeSeconds: serverStats.etimeSeconds }
          : null,
        agents: agentPids.map(({ agent, pid }) => {
          const stats = pid !== undefined ? pidStats.get(pid) : undefined;
          return {
            id: agent.id,
            name: agent.name,
            pid: pid ?? null,
            status: statuses[agent.id] ?? "idle",
            cpu: stats?.cpu ?? 0,
            mem: stats?.mem ?? 0,
            etimeSeconds: stats?.etimeSeconds ?? null,
          };
        }),
      },
    });
    for (const ws of activityClients) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
    }
  }

  function ensureSystemStatsTimer(): void {
    if (systemStatsTimer) return;
    void sampleAndBroadcastSystemStats(); // première valeur tout de suite, pas dans 2 s
    systemStatsTimer = setInterval(() => void sampleAndBroadcastSystemStats(), SYSTEM_STATS_INTERVAL_MS);
  }

  function maybeStopSystemStatsTimer(): void {
    if (activityClients.size > 0 || !systemStatsTimer) return;
    clearInterval(systemStatsTimer);
    systemStatsTimer = null;
  }

  httpServer.on("upgrade", (req, socket, head) => {
    // A WebSocket is not bound by the same-origin rule: any page can open one,
    // and the browser joins the cookie. Only a page of Allkin gets through.
    if (!isOwnOrigin(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    if (isPluginWebPath(req.url)) {
      const token = parseCookie(req.headers.cookie ?? "")[COOKIE_NAME];
      const resolved = fullSession(token) ? resolvePluginTarget(req.url!) : null;
      if (!resolved?.ok) {
        socket.write(`HTTP/1.1 ${resolved ? resolved.status : 401} Refused\r\n\r\n`);
        socket.destroy();
        return;
      }
      proxyPluginUpgrade(req, socket, head, resolved.target, [COOKIE_NAME, DEVICE_COOKIE_NAME]);
      return;
    }
    if (!req.url?.startsWith("/ws")) {
      socket.destroy();
      return;
    }
    const cookies = parseCookie(req.headers.cookie ?? "");
    const sessionToken = cookies[COOKIE_NAME];
    if (!fullSession(sessionToken)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    const url = new URL(req.url, "http://localhost");

    if (url.pathname === "/ws/activity") {
      // Who the page is: what signs a computer's connection in the journal.
      const forwardedActivity = typeof req.headers["x-forwarded-for"] === "string" ? req.headers["x-forwarded-for"].split(",")[0].trim() : "";
      const remoteActivity = req.socket.remoteAddress ?? "";
      const loopbackActivity = remoteActivity === "127.0.0.1" || remoteActivity === "::1" || remoteActivity === "::ffff:127.0.0.1";
      const activityActor: JournalActor = {
        kind: "user",
        ...((loopbackActivity && forwardedActivity) || remoteActivity ? { ip: loopbackActivity && forwardedActivity ? forwardedActivity : remoteActivity.replace(/^::ffff:/, "") } : {}),
        ...describeUserAgent(req.headers["user-agent"] ?? ""),
      };
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (sessionToken) socketTokens.set(ws, sessionToken);
        activityClients.add(ws);
        ensureSystemStatsTimer();
        ws.on("close", () => {
          activityClients.delete(ws);
          // A computer this page declared: gone with it (a reload gets a grace).
          forgetComputerSocket(ws, true);
          // The files it watched.
          workFiles.forgetSocket(ws);
          folderWatches.forgetSocket(ws);
          maybeStopSystemStatsTimer();
        });
        /* What a page says on this channel: only the computers (a hello, a
           result, a goodbye) — the session checked again at each message,
           as on the conversation socket; a page whose session went is cut. */
        ws.on("message", (raw: Buffer) => {
          let msg: Record<string, unknown> | undefined;
          try {
            msg = JSON.parse(raw.toString("utf-8"));
          } catch {
            msg = undefined;
          }
          /* The page's heartbeat (web/connection.js, 2026-12-07): answered at
             once, with the number it carries. It is sent by a timer, not by
             a person: the session is checked WITHOUT refreshing its activity
             (isLiveSession, never verifySession), or a page left open would
             never lock itself. */
          if (msg && typeof msg === "object" && msg.type === "net_ping") {
            if (!auth.isLiveSession(socketTokens.get(ws))) {
              ws.close(4001, "session revoked");
              return;
            }
            if (typeof msg.id === "number" && Number.isSafeInteger(msg.id) && ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ type: "net_pong", id: msg.id }));
            }
            return;
          }
          if (!auth.verifySession(socketTokens.get(ws))) {
            ws.close(4001, "session revoked");
            return;
          }
          if (!msg || typeof msg !== "object") return;
          try {
            withActor(activityActor, () => workFiles.handleSocketMessage(ws, msg) || folderWatches.handleSocketMessage(ws, msg) || handleComputerSocketMessage(ws, msg));
          } catch (error) {
            console.error(`[ws] activity message ignored: ${error instanceof Error ? error.message : error}`);
          }
        });
      });
      return;
    }

    // The live view of an agent's browser (server/browser-routes.ts).
    if (browserRoutes.handleUpgrade(req, socket, head, sessionToken)) return;

    const agentId = url.searchParams.get("agentId") ?? "";
    const sessionId = url.searchParams.get("sessionId") ?? "";
    if (!isValidId(agentId) || !isValidId(sessionId)) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    // What a message of this socket does is signed, in the journal, by the
    // device that opened it (the address as the API reads it: behind a proxy
    // of this machine, the one it forwards).
    const forwarded = typeof req.headers["x-forwarded-for"] === "string" ? req.headers["x-forwarded-for"].split(",")[0].trim() : "";
    const remote = req.socket.remoteAddress ?? "";
    const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    const socketActor: JournalActor = {
      kind: "user",
      ...((loopback && forwarded) || remote ? { ip: loopback && forwarded ? forwarded : remote.replace(/^::ffff:/, "") } : {}),
      ...describeUserAgent(req.headers["user-agent"] ?? ""),
    };

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (sessionToken) socketTokens.set(ws, sessionToken);
      if (!wsClients.has(agentId)) wsClients.set(agentId, new Set());
      wsClients.get(agentId)!.add(ws);

      ws.on("close", () => {
        wsClients.get(agentId)?.delete(ws);
      });

      ws.on("message", (raw: Buffer) => {
        // Le socket a été authentifié à l'ouverture, pas pour l'éternité : on
        // revérifie à chaque message, sinon un onglet resté ouvert continuerait
        // d'agir après un verrouillage ou l'expiration de la session. Ce
        // passage rafraîchit aussi l'horodatage d'activité — utiliser Allkin,
        // c'est rester actif.
        if (!auth.verifySession(socketTokens.get(ws))) {
          ws.close(4001, "session revoked");
          return;
        }
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw.toString("utf-8"));
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object") return;
        // One badly shaped message must not take the server down with it: an
        // exception thrown from this listener is nobody's to catch.
        try {
          withActor(socketActor, () => handleSocketMessage(msg));
        } catch (error) {
          console.error(`[ws] message ignored: ${error instanceof Error ? error.message : error}`);
        }
      });

      const handleSocketMessage = (msg: Record<string, unknown>): void => {
        // One socket per agent (2026-11-02): the page moves between the
        // agent's sessions without reopening it, so each message names its
        // session; the socket's own is the fallback (older pages).
        const targetSessionId = typeof msg.sessionId === "string" && isValidId(msg.sessionId) ? msg.sessionId : sessionId;

        if (msg.type === "goal_button") {
          pressGoalButton(agentId, targetSessionId, msg.op, (payload) => ws.send(JSON.stringify(payload)));
          return;
        }
        if (msg.type === "message" && typeof msg.text === "string") {
          const sessionId = targetSessionId;
          const attachments = Array.isArray(msg.attachments) ? (msg.attachments as ClientAttachment[]) : [];
          // Sent with the goal's button lit: the words are the goal itself,
          // whatever they begin with, its files with them.
          const asGoal = msg.goal === "set" || msg.goal === "change" ? msg.goal : null;
          /* A command typed in the send box (2026-11-18, engine-commands.ts):
             /compact or /context, alone in a message without files. This is
             the one place a typed text becomes a command — a human wrote it,
             in a conversation —; the server writes the engine's command
             itself, and anything else goes on as a message. */
          /* The goal of the conversation (2026-12-16, goals-store.ts): /goal
             is read here too, for the same reason — and by Allkin alone, the
             engine never hears of it. */
          const aimed = attachments.length === 0 && !asGoal ? parseGoalCommand(msg.text) : null;
          if (aimed) {
            runGoalCommand(agentId, sessionId, aimed, msg.text.trim(), (payload) => ws.send(JSON.stringify(payload)));
            return;
          }
          const typed = attachments.length === 0 && !asGoal ? parseTypedCommand(msg.text) : null;
          if (typed) {
            try {
              supervisor.sendEngineCommand(agentId, sessionId, typed.command, typed.args, msg.text.trim());
            } catch (error) {
              // Emergency stop in force, agent switched off: the page shows why.
              ws.send(JSON.stringify({ type: "error", agentId, sessionId, message: error instanceof Error ? error.message : String(error) }));
            }
            return;
          }
          // Each one copied into the agent's Upload/ as well (attachments.ts):
          // what the model sees, its tools must reach.
          const resolved = stageAttachments(
            agentId,
            attachments
              .filter((a) => isValidId(a.id))
              .map((a) => ({
                path: resolveAttachmentPath(agentId, sessionId, a),
                filename: basename(a.filename),
                mimeType: a.mimeType,
              }))
          );
          if (asGoal) {
            try {
              const text = msg.text.trim();
              if (!text) return;
              if (asGoal === "change") goals.change(agentId, sessionId, text, msg.text, resolved);
              else goals.set(agentId, sessionId, text, msg.text, resolved);
              const files = messageFiles(resolved);
              if (files.length) ws.send(JSON.stringify({ type: "message_files", agentId, sessionId, files }));
            } catch (error) {
              if (error instanceof GoalError) ws.send(JSON.stringify({ ...goals.message(agentId, sessionId), say: error.code }));
              else ws.send(JSON.stringify({ type: "error", agentId, sessionId, message: error instanceof Error ? error.message : String(error) }));
            }
            return;
          }
          // The work file of the session (server/work-file.ts): the model reads
          // its context before the words, and the file is the agent's until the
          // turn ends. Typed in the send box only: a human is there.
          let modelText: string | undefined;
          let fileTurn = false;
          if (!getAgent(agentId)?.plugin) {
            try {
              const block = workFiles.startTurn(agentId, sessionId);
              if (block) {
                modelText = `${block}\n\n${msg.text}`;
                fileTurn = true;
              }
            } catch (error) {
              ws.send(JSON.stringify({ type: "error", agentId, sessionId, message: error instanceof Error ? error.message : String(error) }));
              return;
            }
          }
          try {
            supervisor.sendUserMessage(agentId, sessionId, msg.text, resolved, undefined, false, false, modelText);
            // The page that sent it draws the files on its message: their
            // copies in Upload/ are named only now (reserveUploadPath).
            const files = messageFiles(resolved);
            if (files.length) ws.send(JSON.stringify({ type: "message_files", agentId, sessionId, files }));
          } catch (error) {
            if (fileTurn) workFiles.abortTurn(sessionId);
            // Emergency stop in force: the page shows why nothing answers.
            ws.send(JSON.stringify({ type: "error", agentId, sessionId, message: error instanceof Error ? error.message : String(error) }));
          }
        } else if (msg.type === "approval_response" && typeof msg.requestId === "string") {
          supervisor.respondApproval(
            agentId,
            targetSessionId,
            msg.requestId,
            Boolean(msg.approved),
            readApprovalRemember(msg.remember)
          );
        } else if (msg.type === "form_response" && typeof msg.requestId === "string") {
          supervisor.respondForm(agentId, targetSessionId, msg.requestId, sanitizeFormValues(msg.values));
        } else if (msg.type === "set_auto_approve") {
          supervisor.setAutoApprove(agentId, targetSessionId, Boolean(msg.value));
        } else if (msg.type === "set_reasoning") {
          /* Strings only, anything else left as it is: the server saves them
             (supervisor.setReasoning), and the store keeps only the
             vocabulary the worker takes (reasoning.ts). */
          supervisor.setReasoning(
            agentId,
            targetSessionId,
            typeof msg.effort === "string" ? msg.effort : undefined,
            typeof msg.thinking === "string" ? msg.thinking : undefined,
            typeof msg.model === "string" ? msg.model : undefined
          );
        } else if (msg.type === "interrupt") {
          supervisor.interrupt(agentId, targetSessionId);
        }
      };
    });
  });

  return new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => {
      console.log(`[http] web interface on http://${host}:${port}`);
      resolve();
    });
  });
}

/** The step of the first steps a config.json names, an older "agents" step
 *  (the starter agents, gone on 2026-11-01) read as the tools' step. */
/** What is left of the first setup: the choice of the agents, or nothing. A
 *  machine stopped on a step of the older chain of screens ("provider",
 *  "tools") resumes there too — its account exists. */
function onboardingStep(config: ReturnType<typeof readConfig>): "agents" | null {
  return config.onboarding ? "agents" : null;
}
