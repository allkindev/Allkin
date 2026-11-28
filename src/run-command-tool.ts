import { lancer } from "./shell-run.js";
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { appendHistoryEvent, type RiskLevel } from "./history.js";

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/**
 * Exécute une commande et rend tout d'un bloc.
 *
 * Le lancement, les deux délais et l'arrêt du groupe de processus vivent
 * désormais dans shell-run.ts, parce qu'un script lancé depuis l'explorateur en
 * a besoin AU FUR ET À MESURE, ce qu'une promesse ne sait pas faire. Cette
 * fonction n'est plus que l'accumulateur : elle empile ce qui passe et le rend
 * à la fin, forme qui convient à un agent — il lit une réponse, pas un flux.
 *
 * Le comportement ne change pas : mêmes délais, mêmes explications ajoutées à
 * stderr quand l'arrêt ne vient pas de la commande elle-même.
 */
export function runShellCommand(command: string, cwd?: string, timeoutMs?: number): Promise<ShellResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    lancer({
      commande: command,
      cwd,
      timeoutMs,
      onSortie: (flux, texte) => {
        if (flux === "out") stdout += texte;
        else stderr += texte;
      },
      onFin: ({ exitCode }) => resolve({ stdout, stderr, exitCode }),
    });
  });
}

const MAX_LOGGED_OUTPUT = 4000;

/** Une commande exécutée, qu'elle ait été validée à la main, par liste blanche
 *  ou par auto-approbation globale — voir CommandExecutedListener. */
export interface CommandExecutedRecord {
  timestamp: string;
  command: string;
  explanation: string;
  riskLevel: RiskLevel;
  output: string;
  exitCode: number | null;
}

export type CommandExecutedListener = (record: CommandExecutedRecord) => void;

/** `cwd`: the agent's data/ folder, where a command starts — unless
 *  `workFolder`, read at each call, names the work folder of the
 *  conversation (work-folder.ts). */
export function createRunCommandTool(sessionPath: string, cwd: string, onExecuted?: CommandExecutedListener, workFolder?: () => string | null) {
  return tool(
    "run_command",
    "Runs a shell command on the system. Calling this tool is how you ask for permission: the user sees " +
      "an approval card (command, explanation, risk level) and the command runs only if they accept. Do not " +
      "ask for permission in the conversation before calling it. " +
      `Starts in your \`data/\` folder (${cwd}) — or in the work folder of the conversation when the user chose one: ` +
      "a relative path stays there, an absolute path goes elsewhere on the machine. " +
      "Always give a clear explanation in plain language and an honest risk level.",
    {
      command: z.string().describe("The exact shell command to run"),
      explanation: z.string().describe("Plain-language explanation of what the command does"),
      risk_level: z
        .enum(["faible", "moyen", "élevé"])
        .describe("Risk level of the command: faible (low), moyen (medium) or élevé (high)"),
    },
    async (args) => {
      const result = await runShellCommand(args.command, workFolder?.() ?? cwd);
      const timestamp = new Date().toISOString();
      const output = (result.stdout + result.stderr).slice(0, MAX_LOGGED_OUTPUT);

      appendHistoryEvent(sessionPath, {
        type: "command",
        timestamp,
        command: args.command,
        explanation: args.explanation,
        risk_level: args.risk_level,
        status: "validated",
        output,
        exitCode: result.exitCode,
      });
      // Diffusion en direct — y compris (et surtout) quand la validation a
      // sauté la question posée à l'humain (liste blanche, auto-approbation) :
      // c'est justement ce cas-là qui doit rester visible sans attendre un
      // rechargement, sans quoi une commande auto-approuvée passerait
      // totalement inaperçue tant que le fil n'est pas rouvert.
      onExecuted?.({ timestamp, command: args.command, explanation: args.explanation, riskLevel: args.risk_level, output, exitCode: result.exitCode });

      return {
        content: [
          {
            type: "text" as const,
            text: `Code de sortie : ${result.exitCode}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
          },
        ],
      };
    }
  );
}

export function createRunCommandMcpServer(sessionPath: string, cwd: string, onExecuted?: CommandExecutedListener, workFolder?: () => string | null) {
  return createSdkMcpServer({
    name: "allkin",
    version: "0.1.0",
    tools: [createRunCommandTool(sessionPath, cwd, onExecuted, workFolder)],
  });
}
