/**
 * Point d'entrée du child process d'un agent (lancé via child_process.fork
 * par le superviseur, un process par agent). Héberge N sessions concurrentes
 * de cet agent et communique avec le parent par IPC (process.send/on).
 */
import { loadExternalServices, loadLocalServices } from "./services-repo.js";
import { readConfig } from "./config.js";
import { accountInForce, configForAccount } from "./ai-accounts.js";
import { getAgent, listAgents, sessionFilePath } from "./agents-store.js";
import { installedSkillIds } from "./skills-store.js";
import { AgentSession } from "./runtime/agent-session.js";
import { reasoningOptions } from "./reasoning.js";
import { createDelegateMcpServer, DELEGATE_GOAL_WAIT_MS, DELEGATE_TIMEOUT_MS, DELEGATE_TOOL_NAME, type DelegateFn } from "./delegate-tool.js";
import {
  createAgentAdminMcpServer,
  CREATE_AGENT_TOOL_NAME,
  UPDATE_AGENT_PROMPT_TOOL_NAME,
  REMOVE_AGENT_TOOL_NAME,
  type AgentLifecycleNotifier,
} from "./agent-admin-tool.js";
import {
  createAgentDataMcpServer,
  DELETE_DATA_FILE_TOOL_NAME,
} from "./agent-data-tool.js";
import { createServiceCallMcpServer, CALL_EXTERNAL_SERVICE_TOOL_NAME } from "./service-call-tool.js";
import { createWorkshopMcpServer, WORKSHOP_SERVER_NAME, WORKSHOP_TOOL_NAMES } from "./workshop-tool.js";
import { listExtraRepos } from "./repos.js";
import {
  ACTION_MANAGE_TOOL_NAMES,
  createScheduleMcpServer,
  createValidateScheduleHook,
  SCHEDULE_LIST_TOOL_NAME,
} from "./schedule-tool.js";
import { createReadSystemMcpServer, READ_SYSTEM_TOOL_NAME } from "./read-system-tool.js";
import { createSshMcpServer, machinePatterns, SSH_SERVER_NAME, sshServiceIds, sshToolNames } from "./ssh-tool.js";
import { createHaMcpServer, HA_SERVER_NAME, HA_TOOL_NAMES, haServiceIds } from "./ha-tool.js";
import { createGmailMcpServer, GMAIL_SERVER_NAME, gmailServiceIds, gmailToolNames } from "./gmail-tool.js";
import { createSkillScriptMcpServer, RUN_SKILL_SCRIPT_TOOL_NAME, SKILL_SCRIPT_SERVER_NAME, skillsWithScripts } from "./skill-script-tool.js";
import { COMPUTER_SCREEN_TOOL_NAMES, COMPUTER_TOOL_NAMES, COMPUTERS_SERVER_NAME, createComputersMcpServer, type ComputerLink, type ComputerRefNames } from "./computers-tool.js";
import { BROWSER_ACT_TOOL_NAMES, BROWSER_READ_TOOL_NAMES, BROWSER_SERVER_NAME, createBrowserMcpServer, type BrowserLink, type BrowserRefNames } from "./browser-tool.js";
import type { BrowserReply } from "./browser/engine.js";
import type { BrowserRequestKind } from "./browser-protocol.js";
import { ensureAgentDataDir } from "./agent-data.js";
import type { ComputerReply } from "./server/computers.js";
import type { ComputerRecord, ComputerRequestKind } from "./computers-protocol.js";
import { createMemoryMcpServer, MEMORY_SERVER_NAME, memoryToolNames } from "./memory-tool.js";
import { createImageGenMcpServer, GENERATE_IMAGE_TOOL_NAME } from "./image-gen-tool.js";
import { createMediaMcpServer, MEDIA_SERVER_NAME, MEDIA_TOOL_NAMES } from "./media-tools.js";
import { createPdfFetchedHook, createPdfMcpServer, PDF_SERVER_NAME, READ_PDF_TOOL_NAME, type PdfToolOptions } from "./pdf-tool.js";
import { createOfficeMcpServer, OFFICE_SERVER_NAME, OFFICE_TOOL_NAMES } from "./office-tool.js";
import { createLibraryMcpServer, LIBRARY_SERVER_NAME, LIBRARY_TOOL_NAMES } from "./library-tool.js";
import { createGoalMcpServer, GOAL_SERVER_NAME, START_GOAL_TOOL_NAME, type StartGoal } from "./goal-tool.js";
import { getComputerFolder, getWorkFolder, workFolderBlocks, workFolderSearchBlocked } from "./work-folder.js";
import type { ComputerFolderAccess } from "./computer-folder.js";
import type { WorkFolderRoot } from "./file-tools-hook.js";
import { resolveCapability } from "./capabilities/index.js";
import { resolveImageGen } from "./image-gen/index.js";
import { ACTIONS_SKILL_ID, LIBRARY_SKILL_ID, OFFICE_SKILL_ID, canUseWorkshop, reachableAgents, resolveRights } from "./agent-rights.js";
import { agentWorkshopRepo } from "./agent-workshop.js";
import { relayJournal } from "./journal.js";
import { followSystemTimeZone } from "./machine-time.js";
import type { ParentToWorkerMessage, WorkerToParentMessage } from "./server/protocol.js";

const agentId = process.argv[2];
if (!agentId) {
  console.error("agent-worker: agentId missing (argv[2]).");
  process.exit(1);
}

function send(message: WorkerToParentMessage): void {
  process.send?.(message);
}

// What this agent's tools log goes to the supervisor, the journal's one writer.
relayJournal((event) => send({ type: "journal", event }));

const config = readConfig();
const sessions = new Map<string, AgentSession>();
const pendingDelegates = new Map<string, { resolve: (text: string) => void; reject: (err: Error) => void }>();
/* Requests to the user's computers (computers-tool.ts), answered by the
   supervisor's computer_reply: it holds the registry and the pages. */
const pendingComputerCalls = new Map<string, (reply: ComputerReply) => void>();
/* Requests to the agent's browser (browser-tool.ts), answered by the
   supervisor's browser_reply: it holds the browsers (browser/engine.ts). */
const pendingBrowserCalls = new Map<string, (reply: BrowserReply) => void>();

function computerRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The supervisor answers every call, in time or by a code: no timer here. */
const computerLink = (sessionId: string): ComputerLink => ({
  list: () =>
    new Promise<ComputerRecord[]>((resolve) => {
      const requestId = computerRequestId();
      pendingComputerCalls.set(requestId, (reply) => resolve(reply.ok && Array.isArray(reply.result) ? (reply.result as ComputerRecord[]) : []));
      send({ type: "computer_list", requestId });
    }),
  call: (computerId: string, kind: ComputerRequestKind, args: Record<string, unknown>) =>
    new Promise<ComputerReply>((resolve) => {
      const requestId = computerRequestId();
      pendingComputerCalls.set(requestId, resolve);
      send({ type: "computer_call", requestId, sessionId, computerId, kind, args });
    }),
});



/* Goals set by the agent (goal-tool.ts), answered by the supervisor's
   goal_reply: the server holds them (server/goals.ts). */
const pendingGoalStarts = new Map<string, (reply: Awaited<ReturnType<StartGoal>>) => void>();

const goalStarter = (sessionId: string): StartGoal => (goal, proof) =>
  new Promise((resolve) => {
    const requestId = computerRequestId();
    pendingGoalStarts.set(requestId, resolve);
    send({ type: "goal_start", requestId, sessionId, goal, ...(proof ? { proof } : {}) });
  });

/** The supervisor answers every call, in time or by a code: no timer here. */
const browserLink = (sessionId: string): BrowserLink => ({
  call: (kind: BrowserRequestKind, args: Record<string, unknown>) =>
    new Promise<BrowserReply>((resolve) => {
      const requestId = computerRequestId();
      pendingBrowserCalls.set(requestId, resolve);
      send({ type: "browser_call", requestId, sessionId, kind, args });
    }),
});

/** La session d'origine voyage avec la demande : c'est elle qui permettra au
 *  superviseur de remonter jusqu'à la conversation utilisateur à afficher. */
const delegateFrom = (sessionId: string): DelegateFn => (targetAgentId, message, delegateDepth, untilDone) => {
  const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingDelegates.delete(requestId);
      reject(new Error("Délai dépassé en attendant la réponse de l'agent délégué."));
    }, untilDone ? DELEGATE_GOAL_WAIT_MS : DELEGATE_TIMEOUT_MS);

    pendingDelegates.set(requestId, {
      resolve: (text) => {
        clearTimeout(timeout);
        resolve(text);
      },
      reject: (err) => {
        clearTimeout(timeout);
        reject(err);
      },
    });

    send({ type: "delegate_request", requestId, sessionId, targetAgentId, message, delegateDepth, ...(untilDone ? { untilDone: true } : {}) });
  });
};

const agentLifecycleNotifier: AgentLifecycleNotifier = {
  notifyCreated: (createdAgentId) => send({ type: "agent_created", agentId: createdAgentId }),
  notifyRemoved: (removedAgentId) => send({ type: "agent_removed", agentId: removedAgentId }),
};

/* Sessions opened for someone else than the owner — another agent
   (delegate_to_agent) or a program (a plugin's task). The owner's automatic
   approval does not follow the agent there: escalation moves the competence,
   never the approval — but for the agents the owner named on this one's page
   (autoApproveFrom, 2026-12-18), asking from a conversation where the user is.
   A command proposed in such a session waits for a human, or is refused when
   there is none. */
const supervisedSessions = new Set<string>();

/* The run of an action is over, and the user writes in its conversation: it is
   theirs from then on. The session opened for the run, with what it lacks,
   closes first; what came meanwhile goes to the one that takes its place. */
const reopening = new Map<string, Extract<ParentToWorkerMessage, { type: "user_message" }>[]>();

function receive(message: Extract<ParentToWorkerMessage, { type: "user_message" }>): void {
  const { sessionId } = message;
  const waiting = reopening.get(sessionId);
  if (waiting) {
    waiting.push(message);
    return;
  }
  const live = sessions.get(sessionId);
  const supervised = message.unattended === true || (message.delegateDepth ?? 0) > 0;
  // At work — a turn, a sub-agent in the background — it is not cut: the message joins it.
  if (live && !supervised && supervisedSessions.has(sessionId) && live.atRest) {
    reopening.set(sessionId, [message]);
    live.close();
    return;
  }
  const session = getOrCreateSession(
    sessionId,
    message.delegateDepth ?? 0,
    message.fresh === true,
    message.unattended === true,
    message.observeTools === true,
    message.approvalFrom
  );
  if (message.observeTools) session.setObserveTools(true);
  session.sendMessage(message.text, message.attachments ?? [], message.logged === true);
}

function getOrCreateSession(
  sessionId: string,
  delegateDepth: number,
  fresh = false,
  unattended = false,
  observeTools = false,
  /** The agent whose delegation carries this agent's automatic approval, as
   *  the supervisor decided (Supervisor.carriesApproval). */
  approvalFrom?: string
): AgentSession {
  let session = sessions.get(sessionId);
  if (session) return session;

  const supervised = delegateDepth > 0 || unattended;
  if (supervised) supervisedSessions.add(sessionId);

  // Services of the repositories (services-repo.ts) live in this process too:
  // read again for every new session, so that one added meanwhile is callable.
  loadLocalServices();
  void loadExternalServices();

  // Droits relus à chaque nouvelle session (pas une fois pour tout le process) :
  // cocher ou décocher un droit dans les réglages web prend ainsi effet dès la
  // session suivante, sans redémarrer le service. Une conversation en cours
  // garde en revanche la boîte à outils avec laquelle elle a démarré.
  const agentMeta = getAgent(agentId);
  const rights = resolveRights(agentMeta);
  // What spares a command its card — the agent's list of approved commands,
  // "approve everything" — is the owner's say for this agent: never in a
  // supervised session — but a delegation from an agent the owner named on
  // this one's page (autoApproveFrom, 2026-12-18), asked from a conversation
  // where the user is. The list is read again here and at every command: an
  // agent taken off it stops carrying the approval at once.
  const carried = (): boolean =>
    delegateDepth === 1 && !unattended && Boolean(approvalFrom) && (getAgent(agentId)?.autoApproveFrom ?? []).includes(approvalFrom!);
  const approvesAhead = !supervised || carried();
  const approvesNow = (): boolean => !supervised || carried();
  const enabledServiceIds = agentMeta?.enabledServiceIds ?? [];
  /* The machines of the SSH services granted (ssh-tool.ts): their own tools,
     in every session — a supervised one too, where only the service's "Act
     without approval" lets a call through, nobody being there for the card. */
  const sshIds = sshServiceIds(enabledServiceIds);
  /* The Home Assistant installations among them (ha-tool.ts): the tools of
     their WebSocket API, in every session — a supervised one too, where a
     read goes and only the service's "Act without approval" lets a change
     through, nobody being there for the card. */
  const haIds = haServiceIds(enabledServiceIds);
  /* The Gmail mailboxes among them (gmail-tool.ts): the tools of a mailbox,
     in every session — a supervised one too, where what waits for the user
     (sending, deleting for good) only goes with the service's "Act without
     approval", nobody being there for the card. */
  const gmailIds = gmailServiceIds(enabledServiceIds);
  // Only the skills still installed: one removed since is not mounted.
  const skillIds = installedSkillIds(agentMeta?.skillIds);
  // The right and the competence "Manage actions": what changes the actions.
  const managesActions = rights.canSchedule && skillIds.includes(ACTIONS_SKILL_ID);
  /* Word and Excel documents (2026-11-14): the competence is the key of the
     Office tools — mounted for every agent until then, they weighed six
     thousand tokens in each conversation of agents that never open one. */
  const usesOffice = skillIds.includes(OFFICE_SKILL_ID);
  /* A library of what the agent is sent (2026-12-20): the competence "File
     memory" is the key of its tools, as for the Office tools. */
  const usesLibrary = skillIds.includes(LIBRARY_SKILL_ID);
  /* The competences that ship scripts (skill-script-tool.ts, 2026-11-01):
     one tool runs them in a closed frame, a card before each run unless the
     user approved the competence — a supervised session too, where only a
     pattern of the agent lets a run through, nobody being there for the card. */
  const scriptSkillIds = skillsWithScripts(skillIds);
  // Le droit ne suffit pas : sans service d'images réglé, pas d'outil.
  const canGenerateImages = rights.canGenerateImages && resolveImageGen() !== null;
  /* The user's computers (2026-10-28): never in a supervised session — a
     delegation, a task run by program, an action — where nobody is in front
     of Allkin to approve, and maybe nobody in front of the PC. */
  const computers = rights.canUseComputers && !supervised ? computerLink(sessionId) : undefined;
  // What the last tree of each computer named, shared by the tools and the card.
  const computerRefNames: ComputerRefNames = new Map();
  /* The browser of the agent (2026-11-04): navigating and reading in every
     session (a watch of a price in an action is the use case), the sequences
     of actions never in a supervised one — nobody is there for the card —
     unless the action's own switch says so (autoApproveAll). */
  const browser = rights.canUseBrowser ? browserLink(sessionId) : undefined;
  /* The Chrome of one of the user's PCs (lot 2, 2026-11-06): `where` may
     name a computer when the session reaches them — the right, and a human
     on both sides (`computers` above). */
  /* The folder of one of those PCs the user confined this conversation to
     (computer-folder.ts, 2026-12-21), read at every call: while it is set,
     nothing else of any PC is reached — its browser neither. */
  const computerFolder: ComputerFolderAccess | undefined = computers ? { current: () => getComputerFolder(agentId, sessionId), approvedWrites: new Set() } : undefined;
  const browserOnComputers = computers
    ? {
        name: async (id: string) => (await computers.list()).find((c) => c.id === id)?.name,
        confined: () => computerFolder?.current()?.name ?? null,
      }
    : undefined;
  const browserActs = Boolean(browser) && rights.canActInBrowser && (!supervised || agentMeta?.autoApproveAll === true);
  // What the last snapshot named, shared by the tools and the card.
  const browserRefs: BrowserRefNames = { names: new Map(), url: "", title: "" };
  // The same rule for the other capabilities (media-tools.ts): granted AND served.
  const mediaCapabilities = new Set([...rights.capabilities].filter((capability) => resolveCapability(capability) !== null));

  // The workshop tools, to check what the agent writes and read the log of
  // what it made: for an integration's agent whose workspace is a repository,
  // and for an agent that holds a workshop competence (agent-workshop.ts,
  // 2026-11-14) — its `workshop/` folder, registered by the server before
  // this worker started.
  const workshopRepo = agentMeta?.plugin
    ? listExtraRepos().find((r) => r.plugin === agentMeta.plugin && r.path)
    : canUseWorkshop(agentMeta)
      ? agentWorkshopRepo(agentId)
      : undefined;

  /* The work folder of the conversation (work-folder.ts), read at every
     call: chosen by the user in a conversation of theirs — never in a
     supervised session, never for a tool's agent. */
  const workFolder =
    supervised || agentMeta?.plugin
      ? undefined
      : (): WorkFolderRoot | null => {
          const folder = getWorkFolder(agentId, sessionId);
          return folder ? { path: folder.path, readOnly: folder.mode === "read", blocks: workFolderBlocks, searchBlocked: workFolderSearchBlocked } : null;
        };

  /* The goal of the conversation (goal-tool.ts, 2026-12-16): where a human
     asks — never in a supervised session, never for a tool's agent. */
  const setsGoals = !supervised && !agentMeta?.plugin;

  /* PDFs (pdf-tool.ts, 2026-12-16): one tool, for every agent; by their
     address too for one that already reaches the web, by a search or a browser. */
  const pdf: PdfToolOptions = {
    agentId,
    sessionPath: sessionFilePath(agentId, sessionId),
    web: rights.canBrowseWeb || rights.canUseBrowser,
    ...(workFolder ? { workFolder } : {}),
    onFiles: (files, timestamp) => send({ type: "files_saved", sessionId, timestamp, files }),
  };

  // Chaque outil est monté ou absent, jamais « monté mais refusé » : c'est ce
  // qui rend les droits vérifiables d'un coup d'œil ici.
  const extraMcpServers = {
    "allkin-data": createAgentDataMcpServer(agentId),
    [PDF_SERVER_NAME]: createPdfMcpServer(pdf),
    ...(setsGoals ? { [GOAL_SERVER_NAME]: createGoalMcpServer(goalStarter(sessionId)) } : {}),
    // Word and Excel documents, read and changed in place: confined like the
    // file tools (2026-10-30), mounted with their competence only (2026-11-14).
    ...(usesOffice ? { [OFFICE_SERVER_NAME]: createOfficeMcpServer(agentId, workFolder) } : {}),
    // The library: any file read once and kept in data/Library/, its
    // recordings transcribed only by the services the agent is granted.
    ...(usesLibrary ? { [LIBRARY_SERVER_NAME]: createLibraryMcpServer({ agentId, capabilities: mediaCapabilities, ...(workFolder ? { workFolder } : {}) }) } : {}),
    ...(workshopRepo ? { [WORKSHOP_SERVER_NAME]: createWorkshopMcpServer(workshopRepo) } : {}),
    ...(rights.canTalkToAgents
      ? {
          "allkin-orchestration": createDelegateMcpServer(
            agentId,
            delegateFrom(sessionId),
            delegateDepth,
            // La même liste que celle affichée dans son prompt : reachableAgents
            // applique canTalkToAgents et allowedAgentIds, ici comme là-bas —
            // resolved, so an agent without the key reaches nobody.
            rights.allowedAgentIds
          ),
        }
      : {}),
    ...(rights.systemAccess === "read" ? { "allkin-read": createReadSystemMcpServer() } : {}),
    ...(computers
      ? {
          [COMPUTERS_SERVER_NAME]: createComputersMcpServer({
            link: computers,
            sessionPath: sessionFilePath(agentId, sessionId),
            agent: { id: agentId, name: agentMeta?.name ?? agentId },
            // The screen (lot 3): the second switch of the right.
            screen: rights.canUseComputerScreen,
            refNames: computerRefNames,
            ...(computerFolder ? { folder: computerFolder } : {}),
            dataDir: ensureAgentDataDir(agentId),
            // Shown in the thread at once, like a command of the machine, or a generated image.
            onExecuted: (record) => send({ type: "command_executed", sessionId, ...record }),
            onImage: (image, timestamp) => {
              send({ type: "image_generated", sessionId, timestamp, image });
              // What the capture costs goes in the turn's usage (the session exists by then).
              if (image.screenshot) session?.noteScreenshot(image.screenshot.width, image.screenshot.height);
            },
          }),
        }
      : {}),
    ...(browser
      ? {
          [BROWSER_SERVER_NAME]: createBrowserMcpServer({
            link: browser,
            sessionPath: sessionFilePath(agentId, sessionId),
            act: browserActs,
            ...(browserOnComputers ? { computers: browserOnComputers } : {}),
            refs: browserRefs,
            dataDir: ensureAgentDataDir(agentId),
            onFiles: (files, timestamp) => send({ type: "files_saved", sessionId, timestamp, files }),
            onExecuted: (record) => send({ type: "command_executed", sessionId, ...record }),
            onImage: (image, timestamp) => {
              send({ type: "image_generated", sessionId, timestamp, image });
              if (image.screenshot) session?.noteScreenshot(image.screenshot.width, image.screenshot.height);
            },
          }),
        }
      : {}),
    /* The memory (2026-10-18): what it keeps between conversations, and a
       search in its own. A fact about the user is only proposed where
       somebody can accept it: not in a supervised session. */
    ...(rights.canRemember
      ? {
          [MEMORY_SERVER_NAME]: createMemoryMcpServer({
            agentId,
            sessionId,
            sessionPath: sessionFilePath(agentId, sessionId),
            canPropose: !supervised,
            onChange: (memory, timestamp) => send({ type: "memory_changed", sessionId, timestamp, memory }),
          }),
        }
      : {}),
    ...(rights.canManageAgents
      ? { "allkin-agent-admin": createAgentAdminMcpServer(agentId, agentLifecycleNotifier) }
      : {}),
    /* Sans ce droit, l'outil n'existe pas — c'est la seule façon d'empêcher
       vraiment un agent de planifier. La consigne de prompt qui le lui
       interdisait, elle, se contournait : il installait `at`. With the right
       alone the list is mounted; creating and deleting an action also need
       the competence "Manage actions" (2026-10-22, canManageActions). */
    ...(rights.canSchedule
      ? {
          "allkin-cron": createScheduleMcpServer(
            agentId,
            // Il ne peut réveiller que les agents qu'il a déjà le droit de
            // solliciter : planifier n'ouvre aucune porte de plus.
            reachableAgents(agentMeta, listAgents().filter((autre) => autre.id !== agentId && !autre.plugin && !autre.disabled)).map((autre) => autre.id),
            managesActions
          ),
        }
      : {}),
    ...(canGenerateImages
      ? {
          "allkin-images": createImageGenMcpServer(agentId, sessionFilePath(agentId, sessionId), (image, timestamp) =>
            send({ type: "image_generated", sessionId, timestamp, image })
          ),
        }
      : {}),
    ...(mediaCapabilities.size > 0
      ? {
          [MEDIA_SERVER_NAME]: createMediaMcpServer(agentId, sessionFilePath(agentId, sessionId), mediaCapabilities, (media, timestamp) =>
            send({ type: "media_generated", sessionId, timestamp, media })
          ),
        }
      : {}),
    ...(scriptSkillIds.length > 0
      ? {
          [SKILL_SCRIPT_SERVER_NAME]: createSkillScriptMcpServer({
            skillIds: () => scriptSkillIds,
            sessionPath: sessionFilePath(agentId, sessionId),
            agentId,
            dataDir: ensureAgentDataDir(agentId),
            onExecuted: (record) => send({ type: "command_executed", sessionId, ...record }),
          }),
        }
      : {}),
    ...(sshIds.length > 0
      ? {
          [SSH_SERVER_NAME]: createSshMcpServer({
            enabledServiceIds: sshIds,
            sessionPath: sessionFilePath(agentId, sessionId),
            agentId,
            readOnly: rights.servicesReadOnly,
            // Shown in the thread at once, like a command of the machine.
            onExecuted: (record) => send({ type: "command_executed", sessionId, ...record }),
          }),
        }
      : {}),
    ...(haIds.length > 0
      ? {
          [HA_SERVER_NAME]: createHaMcpServer({
            enabledServiceIds: haIds,
            sessionPath: sessionFilePath(agentId, sessionId),
            agentId,
            readOnly: rights.servicesReadOnly,
            // A change shown in the thread at once, like a command of a machine.
            onExecuted: (record) => send({ type: "command_executed", sessionId, ...record }),
          }),
        }
      : {}),
    ...(gmailIds.length > 0
      ? {
          [GMAIL_SERVER_NAME]: createGmailMcpServer({
            enabledServiceIds: gmailIds,
            sessionPath: sessionFilePath(agentId, sessionId),
            agentId,
            readOnly: rights.servicesReadOnly,
            // An attachment saved in the agent's folder: its block in the thread at once.
            onFiles: (files, timestamp) => send({ type: "files_saved", sessionId, timestamp, files }),
          }),
        }
      : {}),
    ...(enabledServiceIds.length > 0
      ? {
          "allkin-services": createServiceCallMcpServer(
            enabledServiceIds,
            // Le fichier de la session : c'est là que l'appel laissera sa trace,
            // au même endroit que les commandes shell.
            sessionFilePath(agentId, sessionId),
            rights.servicesReadOnly,
            // Une réponse trop volumineuse pour un tour atterrit dans l'espace
            // de fichiers de cet agent, où il sait déjà chercher.
            agentId
          ),
        }
      : {}),
  };
  const extraAllowedTools = [
    // Reading, writing, editing and searching are the SDK's own tools (see
    // AgentSession.run and file-tools-hook.ts); deleting stays Allkin's, for its bin.
    DELETE_DATA_FILE_TOOL_NAME,
    READ_PDF_TOOL_NAME,
    ...(setsGoals ? [START_GOAL_TOOL_NAME] : []),
    ...(usesOffice ? OFFICE_TOOL_NAMES : []),
    ...(usesLibrary ? LIBRARY_TOOL_NAMES : []),
    ...(rights.canTalkToAgents ? [DELEGATE_TOOL_NAME] : []),
    ...(rights.systemAccess === "read" ? [READ_SYSTEM_TOOL_NAME] : []),
    ...(computers ? [...COMPUTER_TOOL_NAMES, ...(rights.canUseComputerScreen ? COMPUTER_SCREEN_TOOL_NAMES : [])] : []),
    ...(browser ? [...BROWSER_READ_TOOL_NAMES, ...(browserActs ? BROWSER_ACT_TOOL_NAMES : [])] : []),
    ...(rights.canRemember ? memoryToolNames(!supervised) : []),
    ...(rights.canManageAgents ? [CREATE_AGENT_TOOL_NAME, UPDATE_AGENT_PROMPT_TOOL_NAME, REMOVE_AGENT_TOOL_NAME] : []),
    ...(rights.canSchedule ? [SCHEDULE_LIST_TOOL_NAME] : []),
    ...(managesActions ? ACTION_MANAGE_TOOL_NAMES : []),
    ...(enabledServiceIds.length > 0 ? [CALL_EXTERNAL_SERVICE_TOOL_NAME] : []),
    ...(sshIds.length > 0 ? sshToolNames(rights.servicesReadOnly) : []),
    ...(haIds.length > 0 ? HA_TOOL_NAMES : []),
    ...(gmailIds.length > 0 ? gmailToolNames(rights.servicesReadOnly) : []),
    ...(scriptSkillIds.length > 0 ? [RUN_SKILL_SCRIPT_TOOL_NAME] : []),
    ...(canGenerateImages ? [GENERATE_IMAGE_TOOL_NAME] : []),
    ...[...mediaCapabilities].map((capability) => MEDIA_TOOL_NAMES[capability]),
    ...(workshopRepo ? WORKSHOP_TOOL_NAMES : []),
  ];

  session = new AgentSession({
    agentId,
    sessionId,
    // The engine of this agent's account (ai-accounts.ts): the default one
    // unless its page says otherwise.
    config: configForAccount(config, agentMeta?.accountId),
    account: accountInForce(config, agentMeta?.accountId),
    ...(workFolder ? { workFolder } : {}),
    extraMcpServers,
    extraAllowedTools,
    postToolHooks: rights.canBrowseWeb ? [{ matcher: "WebFetch", hooks: [createPdfFetchedHook(pdf)] }] : [],
    canRunCommands: rights.systemAccess === "admin",
    ...(computers ? { computers, computerRefNames, ...(computerFolder ? { computerFolder } : {}) } : {}),
    ...(browserActs ? { browser: { refs: browserRefs } } : {}),
    canManageAgents: rights.canManageAgents,
    canRemember: rights.canRemember,
    canBrowseWeb: rights.canBrowseWeb,
    ...(rights.canUseSubagents ? { subagents: { perMessage: rights.subagentsPerMessage, model: rights.subagentModel || undefined } } : {}),
    // The machine's patterns never include those of an SSH service (`ssh:`).
    autoApproveCommands: approvesAhead ? () => (approvesNow() ? machinePatterns(getAgent(agentId)?.autoApproveCommands ?? []) : []) : () => [],
    ...(sshIds.length > 0
      ? { ssh: { serviceIds: () => sshIds, autoApproveCommands: approvesAhead ? () => (approvesNow() ? getAgent(agentId)?.autoApproveCommands ?? [] : []) : () => [] } }
      : {}),
    ...(haIds.length > 0 ? { homeAssistant: { serviceIds: () => haIds, readOnly: () => rights.servicesReadOnly } } : {}),
    ...(gmailIds.length > 0 ? { gmail: { serviceIds: () => gmailIds, readOnly: () => rights.servicesReadOnly } } : {}),
    // A pattern `skill:<id> *` approves the scripts of one competence ahead — the owner's say, like the others.
    ...(scriptSkillIds.length > 0
      ? { skillScripts: { skillIds: () => scriptSkillIds, autoApproveCommands: approvesAhead ? () => (approvesNow() ? getAgent(agentId)?.autoApproveCommands ?? [] : []) : () => [] } }
      : {}),
    // Une profondeur non nulle ne peut venir que d'un delegate_to_agent : la
    // session a été ouverte pour le compte d'un autre agent.
    origin: delegateDepth > 0 ? "delegation" : "direct",
    model: agentMeta?.model,
    skillIds,
    // Retenu sur l'agent : une session neuve reprend l'état laissé par la
    // précédente, au lieu de repartir sur une validation qu'on croyait levée.
    autoApproveAll: approvesAhead ? (agentMeta?.autoApproveAll ?? false) : false,
    fresh,
    // An audit (server/agent-audit.ts) or a goal (server/goals.ts) watches the
    // tools: see the two events below.
    observeTools,
    ...reasoningOptions(agentMeta?.effort, agentMeta?.thinking),
  });

  session.on("assistant_text", (text) => send({ type: "assistant_text", sessionId, text }));
  session.on("activity", (label, transient) =>
    send({ type: "activity", sessionId, label, ...(transient ? { transient: true } : {}) })
  );
  // In a supervised session the approval never goes beyond the command
  // asked: no "for the session", no "always" — the card offers neither.
  session.on("command_proposal", (proposal) =>
    send({ type: "command_proposal", sessionId, ...proposal, ...(supervised ? { shell: false, forSession: false } : {}) })
  );
  session.on("form_request", (request) => send({ type: "form_request", sessionId, ...request }));
  session.on("tool_call", (call) => send({ type: "tool_call", sessionId, ...call }));
  session.on("tool_result", (result) => send({ type: "tool_result", sessionId, ...result }));
  session.on("tool_activity", (activity) => send({ type: "tool_activity", sessionId, ...activity }));
  session.on("subagent_activity", (activity) => send({ type: "subagent_activity", sessionId, ...activity }));
  session.on("command_executed", (record) => send({ type: "command_executed", sessionId, ...record }));
  session.on("context_compacted", (compact, timestamp) => send({ type: "context_compacted", sessionId, timestamp, compact }));
  session.on("turn_done", (usage, outcome) => send({ type: "turn_done", sessionId, usage, ...(outcome ? { outcome } : {}) }));
  session.on("rate_limit", (info) => {
    // Under the account this session runs on, as its usage is (usage-store.ts).
    const account = accountInForce(config, agentMeta?.accountId);
    if (account?.provider === "anthropic-account") send({ type: "account_limits", accountId: account.id, info });
  });
  session.on("error", (message) => send({ type: "error", sessionId, message }));
  session.on("closed", () => {
    sessions.delete(sessionId);
    supervisedSessions.delete(sessionId);
    const next = reopening.get(sessionId);
    if (next) {
      // Not an end for whoever follows the conversation: its next turn starts now.
      reopening.delete(sessionId);
      for (const message of next) receive(message);
      return;
    }
    send({ type: "closed", sessionId });
  });

  sessions.set(sessionId, session);
  return session;
}

process.on("message", (message: ParentToWorkerMessage) => {
  switch (message.type) {
    case "user_message":
      receive(message);
      break;
    case "observe_tools": {
      sessions.get(message.sessionId)?.setObserveTools(message.on);
      break;
    }
    case "goal_reply": {
      const resolve = pendingGoalStarts.get(message.requestId);
      pendingGoalStarts.delete(message.requestId);
      resolve?.(message.ok ? { ok: true } : { ok: false, code: message.code ?? "unavailable" });
      break;
    }
    case "set_auto_approve": {
      if (!supervisedSessions.has(message.sessionId)) sessions.get(message.sessionId)?.setAutoApprove(message.value);
      /* The setting is the agent's: the server saved it before sending this
         (supervisor.setAutoApprove), the worker writes no right. Every
         session of this agent shares it — this one, those running beside
         it now, the next ones reading it from the agent —, or "auto-approve"
         would mean something different from one window to the next. */
      for (const [id, other] of sessions) {
        if (id !== message.sessionId && !supervisedSessions.has(id)) other.setAutoApprove(message.value);
      }
      break;
    }
    case "set_reasoning": {
      /* The setting is the agent's: the server saved it before sending this
         (supervisor.setReasoning), the worker writes no right. A depth that
         held for the open window only could not be checked — one would think
         one had set something that turns into something else at the next
         message. Every session of this agent takes what was saved: the effort
         and the thinking at its next message, the model at once. */
      const { effort, thinking } = reasoningOptions(message.effort, message.thinking);
      for (const session of sessions.values()) {
        session.setRaisonnement(effort, thinking);
        if (message.model !== undefined) void session.setModele(message.model);
      }
      break;
    }
    case "approval_response": {
      // "Approve for this session": this conversation only, never written on
      // the agent — the next one asks again. The session knows which switch
      // it is (the machine's commands, or a computer's).
      const forSession = message.approved && message.forSession === true && !supervisedSessions.has(message.sessionId);
      sessions.get(message.sessionId)?.respondApproval(message.requestId, message.approved, forSession);
      break;
    }
    case "browser_reply": {
      const resolve = pendingBrowserCalls.get(message.requestId);
      pendingBrowserCalls.delete(message.requestId);
      resolve?.({ ok: message.ok, result: message.result, code: message.code as BrowserReply["code"], message: message.message, downloads: (message as { downloads?: BrowserReply["downloads"] }).downloads });
      break;
    }
    case "computer_reply": {
      const resolve = pendingComputerCalls.get(message.requestId);
      pendingComputerCalls.delete(message.requestId);
      resolve?.({ ok: message.ok, ...(message.result !== undefined ? { result: message.result } : {}), ...(message.code ? { code: message.code } : {}), ...(message.message ? { message: message.message } : {}) } as ComputerReply);
      break;
    }
    case "form_response": {
      sessions.get(message.sessionId)?.respondForm(message.requestId, message.values);
      break;
    }
    case "close_session": {
      sessions.get(message.sessionId)?.close();
      break;
    }
    case "interrupt": {
      sessions.get(message.sessionId)?.interrupt();
      break;
    }
    case "engine_command": {
      // A conversation asleep is taken up again first, like for a message.
      getOrCreateSession(message.sessionId, 0, message.fresh === true).engineCommand(message.command, message.args ?? "");
      break;
    }
    case "context_request": {
      // A conversation asleep is taken up again first: the engine is the one that knows.
      const { requestId, sessionId } = message;
      void (async () => {
        try {
          send({ type: "context_reply", requestId, report: await getOrCreateSession(sessionId, 0).contextUsage() });
        } catch {
          send({ type: "context_reply", requestId });
        }
      })();
      break;
    }
    case "delegate_response": {
      pendingDelegates.get(message.requestId)?.resolve(message.text);
      pendingDelegates.delete(message.requestId);
      break;
    }
    case "delegate_error": {
      pendingDelegates.get(message.requestId)?.reject(new Error(message.message));
      pendingDelegates.delete(message.requestId);
      break;
    }
    case "time_zone_changed": {
      followSystemTimeZone();
      break;
    }
  }
});

/* Stopped by the server (SIGTERM), or left behind by it: a server that dies
   without stopping its workers (killed, out of memory) closes their channel,
   and nothing will ever talk to this one again. Without the second, it lived
   on with PPID 1, its `claude` process with it. */
function shutdown(): void {
  for (const session of sessions.values()) session.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("disconnect", shutdown);

send({ type: "ready" });
