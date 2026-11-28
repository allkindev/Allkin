import chalk from "chalk";
import { t } from "./i18n.js";

/** The help of the command, built when it is printed: the language may have changed. */
function helpText(): string {
  return [
    t("cli.help.intro", { name: chalk.cyan.bold("allkin") }),
    "",
    chalk.bold(t("cli.help.usageTitle")),
    t("cli.help.commands"),
    "",
    chalk.bold(t("cli.help.chatTitle")),
    t("cli.help.chat"),
    "",
    t("cli.help.notes"),
  ].join("\n");
}

export function printHelp(): void {
  console.log(helpText());
}
