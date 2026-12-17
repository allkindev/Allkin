#!/usr/bin/env node
import { ensureConfig } from "./config.js";
import { callServiceCli, runAgentOnce, runMissionOnce, runTerminalChat, sendNotification } from "./socket-client.js";
import { runReinit } from "./reinit.js";
import { runServeCli } from "./serve-cli.js";
import { runAgentCli } from "./agent-cli.js";
import { runUpdateCli } from "./update-cli.js";
import { printHelp } from "./help.js";
import { brand } from "./ui.js";
import { t, tn } from "./i18n.js";
import { errorDetails, logEvent } from "./journal.js";
import { AUTO_APPROVE_FLAG, UNTIL_DONE_FLAG } from "./crontab-store.js";
import { agentExists, agentFolderName } from "./agents-store.js";
import { applyPendingSwitch, listProfiles, ProfileError, requestSwitch } from "./profiles.js";

/**
 * The words that name a command of Allkin. Anything else in first place is
 * read as the name of an agent to talk to (2026-11-27: `allkin <agent>
 * ["<message>"]`, in place of the system command each agent had); an agent
 * that bears one of these words is reached with `-a`.
 */
const COMMANDS = new Set(["serve", "profile", "update", "agent", "service", "notify", "run", "mission", "reinit", "help"]);

const AGENT_FLAGS = new Set(["-a", "--agent"]);
const MESSAGE_FLAGS = new Set(["-m", "--message"]);

/** `--agent=dev` as its flag and its value; a flag alone has no value yet. */
function splitFlag(arg: string): { flag: string; value?: string } {
  const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
  return eq === -1 ? { flag: arg } : { flag: arg.slice(0, eq), value: arg.slice(eq + 1) };
}

function isChatFlag(arg: string | undefined): boolean {
  if (arg === undefined) return false;
  const { flag } = splitFlag(arg);
  return AGENT_FLAGS.has(flag) || MESSAGE_FLAGS.has(flag);
}

/**
 * Reads `-a <agent> [-m <message>]`, in any order, the long forms and
 * `--flag=value` too. What follows a flag is its value as it is, whatever it
 * starts with; the words left over join the message. Null when a flag has no
 * value or no agent is named.
 */
function readChatOptions(args: string[]): { agent: string; message: string } | null {
  let agent = "";
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const { flag, value: inline } = splitFlag(args[i]);
    if (!AGENT_FLAGS.has(flag) && !MESSAGE_FLAGS.has(flag)) {
      words.push(args[i]);
      continue;
    }
    const value = inline ?? args[++i];
    if (value === undefined) return null;
    if (AGENT_FLAGS.has(flag)) agent = value.trim();
    else words.push(value);
  }
  return agent ? { agent, message: words.join(" ").trim() } : null;
}

/**
 * Opens the terminal chat with an agent, on a first message when one is given.
 * The agent is named by its folder or by its name as it is written ("Admin
 * VPS" → "admin vps"). Returns false when no agent answers to that name:
 * nothing was started.
 */
async function chatWithAgent(name: string, message: string): Promise<boolean> {
  const agentId = agentExists(name) ? name : agentFolderName(name);
  if (!agentId || !agentExists(agentId)) return false;
  ensureConfig();
  await runTerminalChat(agentId, message || undefined);
  return true;
}

async function runManagement(args: string[]): Promise<void> {
  if (args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
    printHelp();
    return;
  }

  // Talking to an agent, spelled out: allkin -a <agent> [-m "<message>"].
  if (isChatFlag(args[0])) {
    const call = readChatOptions(args);
    if (!call) {
      console.error(brand.error(t("cli.chat.usage")));
      process.exitCode = 1;
      return;
    }
    if (!(await chatWithAgent(call.agent, call.message))) {
      console.error(brand.error(t("cli.chat.unknownAgent", { name: call.agent })));
      process.exitCode = 1;
    }
    return;
  }

  // Talking to an agent, by its name: allkin <agent> ["<message>"].
  if (args[0] !== undefined && !args[0].startsWith("-") && !COMMANDS.has(args[0])) {
    if (!(await chatWithAgent(args[0], args.slice(1).join(" ").trim()))) {
      console.error(brand.error(t("cli.chat.unknown", { name: args[0] })));
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === "reinit" || args[0] === "--reinit") {
    await runReinit();
    return;
  }

  if (args[0] === "serve") {
    // A change of profile asked before the restart: the folders are
    // exchanged here, before anything reads the data folder (profiles.ts).
    if (!args.includes("--install") && !args.includes("--set-password")) applyPendingSwitch();
    ensureConfig();
    await runServeCli(args.slice(1));
    return;
  }

  // The profiles, from a terminal: the way to list them and to ask for
  // another one when the web interface cannot be reached.
  if (args[0] === "profile") {
    ensureConfig();
    runProfileCli(args.slice(1));
    return;
  }

  if (args[0] === "update") {
    ensureConfig();
    await runUpdateCli(args.slice(1));
    return;
  }

  if (args[0] === "agent") {
    ensureConfig();
    await runAgentCli(args.slice(1));
    return;
  }

  // A connected service, from a script: the key stays on the server.
  if (args[0] === "service" && args[1] === "call") {
    ensureConfig();
    await callServiceCli(args.slice(2));
    return;
  }

  // A notification from a script: what a script run by a shortcut uses to say something.
  if (args[0] === "notify") {
    const title = (args[1] ?? "").trim();
    if (!title) {
      console.error(brand.error(t("cli.notify.usage")));
      process.exitCode = 1;
      return;
    }
    ensureConfig();
    await sendNotification(title, args.slice(2).join(" ").trim() || undefined);
    return;
  }

  // Exécution non interactive d'une consigne : la forme qu'une tâche planifiée
  // pose dans la crontab pour réveiller un agent.
  if (args[0] === "run") {
    // The action's own settings, written on its line by the Actions page.
    const { autoApprove, untilDone, rest } = actionSettings(args.slice(1));
    // Its folder, or its name as it is written ("Admin VPS" → "admin vps").
    const agentId = rest[0] && !agentExists(rest[0]) ? agentFolderName(rest[0]) : rest[0];
    const message = rest.slice(1).join(" ").trim();
    if (!agentId || !message) {
      console.error(brand.error(t("cli.run.usage")));
      process.exitCode = 1;
      return;
    }
    ensureConfig();
    await runAgentOnce(agentId, message, autoApprove, untilDone);
    return;
  }

  // A mission sent at an action's time: the line the Actions page writes in
  // the crontab for it (2026-11-05).
  if (args[0] === "mission") {
    const { autoApprove, untilDone, rest } = actionSettings(args.slice(1));
    const missionId = rest[0];
    if (!missionId) {
      console.error(brand.error(t("cli.mission.usage")));
      process.exitCode = 1;
      return;
    }
    ensureConfig();
    await runMissionOnce(missionId, autoApprove, untilDone);
    return;
  }

  printHelp();
}

/** The settings an action's line carries before its agent or its mission. */
function actionSettings(args: string[]): { autoApprove: boolean; untilDone: boolean; rest: string[] } {
  let at = 0;
  const flags = new Set<string>();
  while (args[at] === AUTO_APPROVE_FLAG || args[at] === UNTIL_DONE_FLAG) flags.add(args[at++]!);
  return { autoApprove: flags.has(AUTO_APPROVE_FLAG), untilDone: flags.has(UNTIL_DONE_FLAG), rest: args.slice(at) };
}

function runProfileCli(args: string[]): void {
  if (args[0] === "list" || args.length === 0) {
    for (const profile of listProfiles()) {
      const agents = tn("cli.profile.agents", profile.agents);
      console.log(profile.active ? brand.success(`● ${profile.name} — ${t("cli.profile.inUse")}, ${agents}`) : `○ ${profile.name} — ${agents}`);
    }
    return;
  }
  if (args[0] === "switch" && args[1]) {
    try {
      const { to } = requestSwitch(agentFolderName(args.slice(1).join(" ")));
      console.log(brand.success(t("cli.profile.switchAsked", { name: to.name })));
    } catch (error) {
      console.error(brand.error(error instanceof ProfileError ? error.message : String(error)));
      process.exitCode = 1;
    }
    return;
  }
  console.error(brand.error(t("cli.profile.usage")));
  process.exitCode = 1;
}

async function main(): Promise<void> {
  await runManagement(process.argv.slice(2));
}

main().catch((error) => {
  console.error(t("cli.common.unexpectedError"), error);
  // The server that fails to start says so in its journal (nothing happens in
  // any other command: only the server writes there).
  logEvent("system.crashed", { actor: { kind: "system" }, data: { ...errorDetails(error), phase: "start" } });
  // process.exit(), pas seulement exitCode : si le crash arrive après que le
  // socket Unix (ou tout autre serveur) ait déjà commencé à écouter — par ex.
  // le serveur HTTP qui échoue juste après —, la boucle d'événements reste
  // occupée et le processus ne se terminerait jamais tout seul. Sous systemd
  // (Restart=on-failure), ça laissait tourner un service "actif" en
  // apparence mais sans jamais avoir fini de démarrer.
  process.exit(1);
});
