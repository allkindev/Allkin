import { rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { ALLKIN_DIR, allkinDirExists } from "./config.js";
import { brand } from "./ui.js";
import { t } from "./i18n.js";

function randomCode(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export async function runReinit(): Promise<void> {
  if (!allkinDirExists()) {
    console.log(brand.dim(t("cli.reinit.nothing", { dir: ALLKIN_DIR })));
    return;
  }

  console.log(brand.error(`⚠ ${t("cli.reinit.title")}`));
  console.log(t("cli.reinit.explain", { dir: ALLKIN_DIR }));
  console.log(`${t("cli.reinit.irreversible")}\n`);

  const code = randomCode();
  const rl = createInterface({ input: stdin, output: stdout });
  let answer: string;
  try {
    answer = await rl.question(`${t("cli.reinit.confirmPrompt", { code: brand.accent(code) })}\n› `);
  } finally {
    rl.close();
  }

  if (answer.trim() !== code) {
    console.log(brand.error(`\n${t("cli.reinit.wrongCode")}`));
    process.exitCode = 1;
    return;
  }

  rmSync(ALLKIN_DIR, { recursive: true, force: true });
  console.log(brand.success(`\n${t("cli.reinit.done", { dir: ALLKIN_DIR })}`));
}
