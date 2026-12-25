import { closeAllBrowsers } from "../browser/engine.js";
import { ensureConfig } from "../config.js";
import { listAgents, migrateLegacyLayoutIfNeeded } from "../agents-store.js";
import { migrateCapabilityRights, migrateCapabilitySettings } from "../capability-migration.js";
import { AgentSupervisor } from "./supervisor.js";
import { startUnixSocketServer } from "./unix-socket.js";
import { GoalRunner } from "./goals.js";
import { startHttpServer } from "./http.js";
import { alignAgentFolders } from "../agent-rename.js";
import { retireAgentCommands } from "../retired.js";
import { startAutoBackup } from "./auto-backup.js";
import { startRetention } from "./retention.js";
import { startUpdateWatch } from "./updater.js";
import { startAccountWatch } from "../allkin-account.js";
import { startMachineSync } from "../machine-sync.js";
import { startAllowedPluginServices, stopAllPluginServices } from "./plugin-services.js";
import { archiveLegacyUsage, backfillAccountUsage } from "../usage-store.js";
import { provisionBundledPlugins } from "../bundled-plugins.js";
import { neutraliseInstalledSkills } from "../skills-store.js";
import { errorDetails, flushJournal, logEvent, openJournal } from "../journal.js";
import { localVersion } from "./updater.js";
import { activeProfile, listProfiles, takeAppliedSwitch } from "../profiles.js";
import { resumeActionRuns, startEventActions, watchJournalForActions } from "./actions.js";
import { startMailWatch } from "../mail-watch.js";
import { startHaWatch } from "../ha-watch.js";

const SYSTEM = { kind: "system" } as const;

/**
 * A crash leaves its line before the process goes (systemd starts it again):
 * without these, an exception nobody caught printed its stack and nothing
 * else. Exiting stays what Node would have done.
 */
function logCrashes(): void {
  const crash = (error: unknown) => {
    flushJournal();
    logEvent("system.crashed", { actor: SYSTEM, data: errorDetails(error) });
    console.error(error);
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
}

export async function startServer(): Promise<void> {
  const config = ensureConfig();
  // The journal first: everything after may have something to write there.
  const { previous } = openJournal();
  logCrashes();
  // Before its first line: "Allkin started" may start an action too.
  watchJournalForActions();
  logEvent("system.started", {
    actor: SYSTEM,
    // A run that left no line at its end was killed, or the machine lost power.
    level: previous === "abrupt" ? "warning" : "info",
    data: { version: localVersion(), previous },
  });
  // A change of profile done by this start (cli.ts): the first word of the
  // profile that comes, or why the server started on the one it left.
  const switched = takeAppliedSwitch();
  if (switched) {
    for (const problem of switched.problems) console.error(`[profiles] ${problem.step}: ${problem.error}`);
    if (switched.switched) {
      const left = listProfiles().find((profile) => profile.id === switched.from)?.name ?? switched.from;
      logEvent("profile.switched", { actor: SYSTEM, data: { profile: activeProfile().name, left } });
    }
    if (!switched.switched || switched.problems.length > 0) {
      logEvent("profile.switch.failed", {
        actor: SYSTEM,
        data: { profile: switched.to, steps: switched.problems.map((problem) => problem.step).join(", "), message: switched.problems.map((problem) => problem.error).join(" — ") },
      });
    }
  }
  // The profile in use has a name, written once on a machine of before.
  activeProfile();
  migrateLegacyLayoutIfNeeded();
  // 2026-10-16: the capabilities' settings and rights, folded into the services.
  migrateCapabilitySettings();
  migrateCapabilityRights();

  if (!config.webPasswordHash) {
    console.warn(
      "[serve] No configuration found — open the web interface to set a password and an API key " +
        "(first setup page, shown automatically)."
    );
  }

  // The system command each agent had next to `allkin` is set aside
  // (2026-11-27, retired.ts): the ones still there are taken away.
  retireAgentCommands();
  // Every agent's folder is its name, and no two agents share one (the
  // owner's rule, 2026-11-21): an agent of before is moved, before any
  // worker, any route or any socket reads it (agent-rename.ts).
  alignAgentFolders();

  // Aucun agent n'est démarré ici : un worker coûte ~75 Mo de mémoire résidente
  // et ne sert à rien tant que personne ne lui parle. Le premier message le
  // réveille (AgentSupervisor.ensureAwake), et sa conversation est relue depuis
  // son historique — c'est déjà ce qui se passait après un plantage ou un
  // redéploiement. Le balayage de veille se charge de rendormir ceux qui se
  // taisent. Le démarrage du service en est d'autant plus rapide qu'il n'a plus
  // à forker un process par agent.
  const supervisor = new AgentSupervisor();
  // A stop decided by the user outlives a restart.
  supervisor.setPaused(Boolean(config.emergencyStop));
  const agents = listAgents();
  // No worker is awake yet: the usage files of an earlier version hold inflated
  // figures and are set aside, see usage-store.ts.
  for (const agent of agents) {
    archiveLegacyUsage(agent.id);
    // The days per AI account, for an aggregate written before they existed.
    backfillAccountUsage(agent.id);
  }
  supervisor.startIdleSweep();
  // Backups written by Allkin on the user's schedule (Backup window).
  startAutoBackup();
  // Archived conversations past the chosen retention (off by default).
  startRetention();
  // A new version of Allkin looked for on the user's schedule (off by default).
  startUpdateWatch();
  // The linked Allkin account read again from the site: a subscription that
  // ends there closes its services here.
  startAccountWatch();
  startMachineSync();

  // The tools built into Allkin, before the web server: the first page served
  // already finds the explorer and the editors, network or not (their agents,
  // if any, are set up by syncPluginAgents at the start of the HTTP server).
  provisionBundledPlugins();

  // What the engine reads of the installed competences, before any agent
  // wakes: headers reduced to a name and a description, nothing else in the
  // folder it mounts (skills-store.ts). A skill installed before this check
  // existed, or brought by a restored archive, is cleaned here.
  const skillsPass = neutraliseInstalledSkills();
  for (const id of skillsPass.cleaned) logEvent("skill.header.cleaned", { target: { kind: "skill", id }, data: { at: "start" } });
  if (skillsPass.removed.length > 0) logEvent("skill.header.cleaned", { data: { at: "start", removed: skillsPass.removed } });

  await startUnixSocketServer(supervisor);
  // The goals of the conversations (server/goals.ts): the loop listens first,
  // and takes up the ones under way once everything it needs is there.
  const goals = new GoalRunner(supervisor);
  await startHttpServer(supervisor, goals);
  // The actions on an event may run: what matched since the start goes first.
  startEventActions(supervisor);
  // The mailboxes an action waits on: a mail that arrives is a line of the journal.
  startMailWatch();
  startHaWatch();
  // Après le serveur web : une interface de plugin doit pouvoir être jointe dès
  // que son service répond.
  startAllowedPluginServices();
  // The runs of actions a stop cut are followed again, then their goals go on.
  resumeActionRuns(supervisor);
  goals.start();

  const shutdown = (signal: NodeJS.Signals) => {
    console.log("\n[serve] shutting down...");
    // Written first: a stop that fails halfway is still a stop, not a run
    // that vanished.
    flushJournal();
    logEvent("system.stopped", { actor: SYSTEM, data: { signal } });
    // Before the workers: a goal they were working towards goes on at the next start.
    goals.stop();
    supervisor.stopIdleSweep();
    supervisor.stopAll();
    stopAllPluginServices();
    // The agents' browsers close with the server (browser/engine.ts): a second at most.
    void Promise.race([closeAllBrowsers(), new Promise((r) => setTimeout(r, 1000))]).finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  console.log("[serve] Allkin is ready.");
}
