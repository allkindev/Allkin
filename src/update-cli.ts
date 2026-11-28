/**
 * `allkin update` — the update from a terminal or a scheduled task.
 *
 * The same work as Settings > System (server/updater.ts), followed here by
 * printing the log as it grows. Nothing is asked: the command can run
 * unattended, from a scheduled task. With --check, it only says whether a new
 * version exists.
 *
 * Unlike the web page, this process is not the service: once built, the
 * service is restarted from here, with sudo when the unit is a system one —
 * the terminal can answer the password prompt.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkForUpdate, readUpdateState, startUpdate } from "./server/updater.js";
import { brand } from "./ui.js";
import { t } from "./i18n.js";

const SERVICE_NAME = "allkin";
const UNIT_PATH = `/etc/systemd/system/${SERVICE_NAME}.service`;
const USER_UNIT_PATH = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user", `${SERVICE_NAME}.service`);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function restartService(): void {
  if (!existsSync("/run/systemd/system")) {
    console.log(brand.dim(t("cli.update.restartByHand")));
    return;
  }
  if (existsSync(UNIT_PATH)) {
    console.log(t("cli.update.restartingSystem"));
    const result = spawnSync("sudo", ["systemctl", "restart", SERVICE_NAME], { stdio: "inherit" });
    if (result.status === 0) console.log(brand.success(`✔ ${t("cli.update.restarted")}`));
    else console.log(brand.error(t("cli.update.restartFailed", { command: `sudo systemctl restart ${SERVICE_NAME}` })));
    return;
  }
  if (existsSync(USER_UNIT_PATH)) {
    const result = spawnSync("systemctl", ["--user", "restart", SERVICE_NAME], { stdio: "inherit" });
    if (result.status === 0) console.log(brand.success(`✔ ${t("cli.update.restarted")}`));
    else console.log(brand.error(t("cli.update.restartFailed", { command: `systemctl --user restart ${SERVICE_NAME}` })));
    return;
  }
  console.log(brand.dim(t("cli.update.noService")));
}

export async function runUpdateCli(args: string[]): Promise<void> {
  const checkOnly = args.includes("--check");

  const state = await readUpdateState();
  console.log(t("cli.update.installed", { version: state.version, channel: state.channel === "git" ? t("cli.update.channel.git", { branch: state.branch ?? "?" }) : t("cli.update.channel.release") }));
  if (!state.updatable) {
    console.error(brand.error(state.reason ?? t("server.update.impossible")));
    process.exitCode = 1;
    return;
  }

  console.log(brand.dim(t("cli.update.checking")));
  let checked;
  try {
    checked = await checkForUpdate();
  } catch (error) {
    console.error(brand.error(`✖ ${error instanceof Error ? error.message : String(error)}`));
    process.exitCode = 1;
    return;
  }
  const check = checked.check;
  const engineOnly = Boolean(check && check.upToDate && check.engineVersion);
  if (!check || (check.upToDate && !check.engineVersion)) {
    console.log(brand.success(`✔ ${t("cli.update.upToDate")}`));
    return;
  }
  if (engineOnly) console.log(t("cli.update.engineAvailable", { version: check.engineVersion as string }));
  else console.log(t("cli.update.available", { version: check.version ?? "?" }));
  for (const commit of check.commits) console.log(brand.dim(`  · ${commit.hash}  ${commit.subject}`));
  if (check.notes) console.log(brand.dim(check.notes.split("\n").map((line) => `  ${line}`).join("\n")));
  if (checkOnly) return;
  if (checked.dirty && !engineOnly) {
    console.error(brand.error(checked.reason ?? t("server.update.dirtyShort")));
    process.exitCode = 1;
    return;
  }

  console.log();
  await startUpdate();
  let printed = 0;
  for (;;) {
    const current = await readUpdateState();
    const lines = current.job.log;
    for (const line of lines.slice(printed)) console.log(brand.dim(`  ${line}`));
    printed = lines.length;
    if (current.job.status !== "running") {
      if (current.job.status === "error") {
        console.error(brand.error(`✖ ${current.job.error ?? t("server.update.failed.title")}`));
        process.exitCode = 1;
        return;
      }
      break;
    }
    await sleep(500);
  }
  console.log(brand.success(`✔ ${t("cli.update.done")}`));
  restartService();
}
