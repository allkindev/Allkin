import chalk, { type ChalkInstance } from "chalk";
import boxen from "boxen";
import ora, { type Ora } from "ora";
import { marked } from "marked";
import TerminalRenderer, { markedTerminal } from "marked-terminal";
import type { RiskLevel } from "./history.js";
import type { FormSpec } from "./form-tool.js";
import { t, tn, type MessageKey } from "./i18n.js";

// marked-terminal (untyped package, no .d.ts) renders tight list items (the
// default, no blank line between items) via the raw "text" token instead of
// parsing its inline tokens, so bold/italic/code spans inside list items show
// up as literal markdown syntax. Patch it to parse inline tokens like the
// other renderers already do.
const rendererProto = (TerminalRenderer as unknown as { prototype: Record<string, unknown> }).prototype;
const originalListItemText = rendererProto.text as (token: unknown) => string;
rendererProto.text = function (
  this: { o: { text: (s: string) => string }; parser: { parseInline: (tokens: unknown[]) => string } },
  token: unknown
): string {
  if (typeof token === "object" && token !== null && "tokens" in token && (token as { tokens?: unknown[] }).tokens) {
    return this.o.text(this.parser.parseInline((token as { tokens: unknown[] }).tokens));
  }
  return originalListItemText.call(this, token);
};

marked.use(
  markedTerminal({
    firstHeading: chalk.cyan.bold,
    heading: chalk.cyan.bold,
    strong: chalk.bold,
    em: chalk.italic,
    codespan: chalk.yellow,
    code: chalk.gray,
    blockquote: chalk.gray.italic,
    reflowText: true,
    width: Math.min(process.stdout.columns ?? 100, 100),
  })
);

// marked-terminal hardcodes "* " as its unordered list bullet and uses
// that literal marker internally to detect nesting while rendering, so
// swapping it for a round bullet has to happen once on the fully
// rendered output rather than mid-render (patching the renderer would
// hide the marker from its own nested-list detection).
export function renderMarkdown(text: string): string {
  return String(marked.parse(text))
    .trimEnd()
    .replace(/^(\s*)\* /gm, "$1• ");
}

export const brand = {
  accent: (text: string) => chalk.cyan.bold(text),
  prompt: (text: string) => chalk.green.bold(text),
  dim: (text: string) => chalk.gray(text),
  error: (text: string) => chalk.red.bold(text),
  success: (text: string) => chalk.green(text),
};

// The label is a key, read when the proposal is printed: the language may change.
const RISK_STYLES: Record<RiskLevel, { color: ChalkInstance; label: MessageKey }> = {
  faible: { color: chalk.green, label: "cli.ui.risk.low" },
  moyen: { color: chalk.yellow, label: "cli.ui.risk.medium" },
  élevé: { color: chalk.red, label: "cli.ui.risk.high" },
};

export function printBanner(message: string): void {
  console.log(
    boxen(chalk.cyan.bold(message), {
      padding: { left: 1, right: 1, top: 0, bottom: 0 },
      borderColor: "cyan",
      borderStyle: "round",
    })
  );
}

export function printAssistantMessage(text: string, agentName = t("cli.ui.agentFallback")): void {
  console.log(`\n${chalk.cyan.bold(agentName)} ${chalk.gray("›")}`);
  console.log(renderMarkdown(text));
}

export function printError(message: string): void {
  console.error(`\n${chalk.red.bold("✖")} ${chalk.red(message)}`);
}

export function printCommandProposal(command: string, explanation: string, riskLevel: RiskLevel): void {
  const risk = RISK_STYLES[riskLevel];
  const labels = [t("cli.ui.proposal.command"), t("cli.ui.proposal.why"), t("cli.ui.proposal.risk")];
  // Values start on the same column, whatever the length of the labels in this language.
  const width = Math.max(...labels.map((label) => label.length)) + 3;
  const values = [chalk.yellow(command), explanation, risk.color.bold(t(risk.label))];
  const body = labels
    .map((label, index) => `${chalk.bold(label)}${" ".repeat(width - label.length)}${values[index]}`)
    .join("\n");

  console.log(
    "\n" +
      boxen(body, {
        padding: { left: 1, right: 1, top: 0, bottom: 0 },
        borderColor: riskLevel === "faible" ? "green" : riskLevel === "moyen" ? "yellow" : "red",
        borderStyle: "round",
        title: t("cli.ui.proposal.title"),
        titleAlignment: "left",
      })
  );
}

/**
 * En-tête d'un formulaire dans le terminal. Les champs sont ensuite demandés
 * un par un (voir socket-client.ts) : un terminal ne sait pas afficher une
 * grille de saisie, mais la conversation, elle, reste la même — l'agent reçoit
 * le même objet de réponses que depuis le navigateur.
 */
export function printFormIntro(form: FormSpec): void {
  const lines = [
    form.description ?? t("cli.form.defaultIntro"),
    "",
    chalk.gray(tn("cli.form.fieldCount", form.fields.length)),
  ];
  console.log(
    "\n" +
      boxen(lines.join("\n"), {
        padding: { left: 1, right: 1, top: 0, bottom: 0 },
        borderColor: "cyan",
        borderStyle: "round",
        title: form.title ?? t("cli.form.defaultTitle"),
        titleAlignment: "left",
      })
  );
}

export function promptLabel(): string {
  return chalk.green.bold("›") + " ";
}

export function createThinkingSpinner(agentName = t("cli.ui.agentFallback")): Ora {
  return ora({ text: chalk.gray(t("cli.ui.thinking", { name: agentName })), color: "cyan", spinner: "dots" });
}
