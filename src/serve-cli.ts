import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { spawnSync } from "node:child_process";
import { lstatSync, writeFileSync } from "node:fs";
import { tmpdir, homedir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig, writeConfig } from "./config.js";
import { PASSWORD_RULES, hashSecret, validatePassword } from "./server/auth.js";
import { startServer } from "./server/index.js";
import { brand } from "./ui.js";
import { t } from "./i18n.js";

const SERVICE_NAME = "allkin";

// The answers that mean yes, in the four languages the question can be asked in.
const YES_ANSWERS = new Set(["o", "oui", "y", "yes", "s", "si", "sí", "j", "ja"]);
const UNIT_PATH = `/etc/systemd/system/${SERVICE_NAME}.service`;

async function askYesNo(question: string): Promise<boolean> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await rl.question(`${question} ${t("cli.common.yesNoHint")} `)).trim().toLowerCase();
    return YES_ANSWERS.has(answer);
  } finally {
    rl.close();
  }
}

async function setPassword(): Promise<void> {
  const rl = createInterface({ input: stdin, output: stdout });
  console.log(brand.dim(t("cli.serve.password.notMasked")));
  // Mêmes exigences qu'en ligne (validatePassword, server/auth.ts) : la porte
  // d'entrée est la même, la règle ne peut pas être plus laxiste ici.
  console.log(brand.dim(t("cli.serve.password.rulesIntro")));
  for (const rule of PASSWORD_RULES) console.log(brand.dim(`  · ${rule.label}`));

  let password = "";
  try {
    for (;;) {
      password = await rl.question(`${t("cli.serve.password.prompt")} `);
      const error = validatePassword(password);
      if (!error) break;
      console.log(brand.error(error));
    }
  } finally {
    rl.close();
  }

  const config = readConfig();
  config.webPasswordHash = hashSecret(password);
  // Un mot de passe de première connexion l'emporterait sur celui qu'on vient
  // de poser (voir /api/login) : il disparaît avec.
  delete config.webInitialPassword;
  delete config.webInitialPasswordAt;
  writeConfig(config);
  console.log(brand.success(`✔ ${t("cli.serve.password.updated")}`));
}

/**
 * The systemd unit starts through the `<bindir>/allkin` link when there is
 * one, not through the resolved path of dist/cli.js: the unit then follows
 * the command wherever a reinstallation puts the code, and the server finds
 * the folder of the command the same way it does in a terminal (retired.ts
 * takes the old commands per agent away from it).
 */
function resolveExecStart(): { execStart: string; warning?: string } {
  const invoked = process.argv[1];
  if (invoked) {
    try {
      if (lstatSync(invoked).isSymbolicLink()) {
        return { execStart: invoked };
      }
    } catch {
      // continue vers le repli
    }
  }

  const nodeBin = process.execPath;
  const cliPath = fileURLToPath(new URL("./cli.js", import.meta.url));
  return {
    execStart: `${nodeBin} ${cliPath}`,
    warning: t("cli.serve.install.notGlobal"),
  };
}

function buildUnitContent(execStart: string): string {
  const user = userInfo().username;
  const home = homedir();

  return `[Unit]
Description=${t("cli.serve.install.unitDescription")}
After=network.target

[Service]
Type=simple
User=${user}
WorkingDirectory=${home}
Environment=HOME=${home}
ExecStart=${execStart} serve
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
`;
}

async function installService(skipConfirm: boolean): Promise<void> {
  const { execStart, warning } = resolveExecStart();
  if (warning) console.log(brand.error(`\n⚠ ${warning}`));

  const unitContent = buildUnitContent(execStart);

  console.log(brand.dim(`\n${unitContent}`));
  console.log(t("cli.serve.install.explain", { path: brand.accent(UNIT_PATH), sudo: brand.accent("sudo") }));
  // --yes: used by the install script, which runs this as the allkin user once
  // its own summary has been confirmed: no second confirmation in the middle of
  // a script that is not interactive at this point.
  const confirmed = skipConfirm || (await askYesNo(t("cli.serve.install.confirm")));
  if (!confirmed) {
    console.log(brand.dim(t("cli.serve.install.cancelled")));
    return;
  }

  const tmpFile = join(tmpdir(), `allkin-service-${Date.now()}.unit`);
  writeFileSync(tmpFile, unitContent, { mode: 0o644 });

  const steps: string[][] = [
    ["cp", tmpFile, UNIT_PATH],
    ["chmod", "644", UNIT_PATH],
    ["systemctl", "daemon-reload"],
    ["systemctl", "enable", SERVICE_NAME],
    // restart, pas « enable --now » : sur une réinstallation, --now laissait
    // tourner l'ancien processus — son code et ses sessions en mémoire —, et un
    // cookie de l'installation précédente ouvrait la machine sans rien
    // demander. restart démarre aussi un service arrêté.
    ["systemctl", "restart", SERVICE_NAME],
  ];

  for (const [cmd, ...args] of steps) {
    const result = spawnSync("sudo", [cmd, ...args], { stdio: "inherit" });
    if (result.status !== 0) {
      console.error(brand.error(`\n✖ ${t("cli.serve.install.stepFailed", { command: `sudo ${cmd} ${args.join(" ")}` })}`));
      process.exitCode = 1;
      return;
    }
  }

  console.log(brand.success(`\n✔ ${t("cli.serve.install.done", { service: SERVICE_NAME })}`));
}

export async function runServeCli(args: string[]): Promise<void> {
  if (args.includes("--install")) {
    await installService(args.includes("--yes"));
    return;
  }
  if (args.includes("--set-password")) {
    await setPassword();
    return;
  }
  await startServer();
}
