import { connect, type Socket } from "node:net";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { SOCKET_PATH } from "./config.js";
import {
  brand,
  createThinkingSpinner,
  printAssistantMessage,
  printBanner,
  printCommandProposal,
  printError,
  printFormIntro,
  promptLabel,
} from "./ui.js";
import type { RiskLevel } from "./history.js";
import type { FormField, FormSpec, FormValues } from "./form-tool.js";
import { t } from "./i18n.js";

const EXIT_COMMANDS = new Set(["/exit", "/quit"]);
const FORM_CANCEL_COMMANDS = new Set(["/annuler", "/cancel"]);

// Yes in the four languages the form can be asked in.
const TRUE_ANSWERS = new Set(["o", "oui", "y", "yes", "s", "si", "sí", "j", "ja", "true", "1"]);

/** Invite d'un champ : libellé, indications de saisie, valeur par défaut. */
function fieldPrompt(field: FormField): string {
  const hints: string[] = [];
  if (field.type === "checkbox") hints.push(t("cli.form.hint.yesNo"));
  else if (field.type === "number") hints.push(t("cli.form.hint.number"));
  else if (field.type === "date") hints.push(t("cli.form.hint.date"));
  if (!field.required) hints.push(t("cli.form.hint.optional"));
  if (field.default) hints.push(t("cli.form.hint.default", { value: field.default }));

  const suffix = hints.length > 0 ? ` ${brand.dim(`(${hints.join(", ")})`)}` : "";
  return `${brand.prompt(field.label)}${suffix} `;
}

/**
 * Saisie d'un formulaire au terminal : un champ après l'autre, avec la même
 * sortie qu'un formulaire web (mêmes clés, mêmes types). Renvoie null si
 * l'utilisateur abandonne — /annuler, ou stdin fermé.
 */
async function askFormFields(
  ask: (question: string) => Promise<string>,
  form: FormSpec
): Promise<FormValues | null> {
  const values: FormValues = {};

  for (const field of form.fields) {
    if (field.help) console.log(brand.dim(`  ${field.help}`));
    if (field.type === "select") {
      (field.options ?? []).forEach((option, index) => console.log(brand.dim(`  ${index + 1}. ${option}`)));
    }

    // Une seule et même boucle pour « obligatoire mais vide » et « saisie
    // invalide » : dans les deux cas, on repose la question.
    for (;;) {
      let raw: string;
      try {
        raw = (await ask(fieldPrompt(field))).trim();
      } catch {
        return null; // stdin fermé : jamais de formulaire à moitié rempli.
      }
      if (FORM_CANCEL_COMMANDS.has(raw.toLowerCase())) return null;
      if (!raw && field.default !== undefined) raw = field.default;

      if (!raw) {
        if (field.required) {
          printError(t("cli.form.required"));
          continue;
        }
        values[field.name] = field.type === "checkbox" ? false : "";
        break;
      }

      if (field.type === "number") {
        const parsed = Number(raw.replace(",", "."));
        if (!Number.isFinite(parsed)) {
          printError(t("cli.form.numberExpected"));
          continue;
        }
        values[field.name] = parsed;
        break;
      }

      if (field.type === "checkbox") {
        values[field.name] = TRUE_ANSWERS.has(raw.toLowerCase());
        break;
      }

      if (field.type === "select") {
        const options = field.options ?? [];
        const byIndex = Number(raw);
        const chosen =
          Number.isInteger(byIndex) && byIndex >= 1 && byIndex <= options.length
            ? options[byIndex - 1]
            : options.find((option) => option.toLowerCase() === raw.toLowerCase());
        if (!chosen) {
          printError(t("cli.form.invalidChoice", { max: options.length }));
          continue;
        }
        values[field.name] = chosen;
        break;
      }

      values[field.name] = raw;
      break;
    }
  }

  return values;
}

export function socketAvailableHint(): string {
  return t("cli.common.serviceNotStarted");
}

function connectSocket(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(SOCKET_PATH);
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

function createLineReader(socket: Socket, onMessage: (msg: Record<string, unknown>) => void): void {
  let buffer = "";
  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf-8");
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      if (!line.trim()) continue;
      try {
        onMessage(JSON.parse(line));
      } catch {
        // ligne corrompue, ignorée
      }
    }
  });
}

function writeLine(socket: Socket, payload: unknown): void {
  socket.write(JSON.stringify(payload) + "\n");
}

/** Envoie une requête et attend le premier message de réponse correspondant à `expectedTypes`. */
export async function socketRequest(
  request: Record<string, unknown>,
  expectedTypes: string[]
): Promise<Record<string, unknown>> {
  const socket = await connectSocket();
  try {
    return await new Promise((resolve, reject) => {
      createLineReader(socket, (msg) => {
        if (typeof msg.type === "string" && (expectedTypes.includes(msg.type) || msg.type === "error")) {
          if (msg.type === "error") reject(new Error(String(msg.message)));
          else resolve(msg);
        }
      });
      socket.once("error", reject);
      writeLine(socket, request);
    });
  } finally {
    socket.end();
  }
}

/**
 * Un tour, sans terminal interactif : c'est ce que lance une tâche planifiée
 * (`allkin run <agent> "<consigne>"`). Le texte de l'agent part sur la sortie
 * standard, ce qui laisse cron l'envoyer par courriel comme n'importe quelle
 * sortie de tâche.
 *
 * Toute proposition de commande est refusée : personne n'est devant l'écran
 * pour valider, et une exécution non validée serait exactement ce que les
 * garde-fous cherchent à empêcher. L'agent en est informé et peut le dire dans
 * sa réponse.
 *
 * The run is announced as unattended, which turns the agent's automatic
 * approval off for it — unless the task carries `autoApprove`, the setting the
 * owner ticks on the task itself: then what the agent is allowed to run
 * without asking, it also runs here.
 *
 * `untilDone`, another setting of the action: the server carries what it asks
 * to its end, over as many turns as it takes, and says when it is over.
 */
/** `allkin notify "<title>" ["<text>"]`: a notification in the interface,
 *  from a script (one a shortcut runs, most often). */
export async function sendNotification(title: string, body?: string): Promise<void> {
  let socket: Socket;
  try {
    socket = await connectSocket();
  } catch {
    console.error(socketAvailableHint());
    process.exitCode = 1;
    return;
  }
  await new Promise<void>((resolve) => {
    createLineReader(socket, (msg) => {
      if (msg.type === "error") {
        console.error(String(msg.message));
        process.exitCode = 1;
      }
      socket.end();
      resolve();
    });
    socket.on("close", () => resolve());
    writeLine(socket, { type: "notify", title, body });
  });
}

/** `allkin service call <service> <METHOD> <path> [--body '<json>'] [--query key=value]…`:
 *  the answer of a connected service on stdout; the key is placed by the
 *  server and never reaches the script. Exit code 1 when the service answers
 *  with an error (its status on stderr). */
export async function callServiceCli(args: string[]): Promise<void> {
  const [service, method, path, ...rest] = args;
  const query: Record<string, string> = {};
  let body: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--body") body = rest[++i];
    else if (rest[i] === "--query") {
      const [key, ...value] = String(rest[++i] ?? "").split("=");
      if (key) query[key] = value.join("=");
    }
  }
  if (!service || !method || !path) {
    console.error(t("cli.service.usage"));
    process.exitCode = 1;
    return;
  }
  let socket: Socket;
  try {
    socket = await connectSocket();
  } catch {
    console.error(socketAvailableHint());
    process.exitCode = 1;
    return;
  }
  await new Promise<void>((resolve) => {
    createLineReader(socket, (msg) => {
      if (msg.type === "service_result") {
        process.stdout.write(String(msg.text ?? ""));
        if (!msg.ok) {
          console.error(`\n[allkin service] HTTP ${String(msg.status)}`);
          process.exitCode = 1;
        }
      } else if (msg.type === "error") {
        console.error(String(msg.message));
        process.exitCode = 1;
      } else return;
      socket.end();
      resolve();
    });
    socket.on("close", () => resolve());
    writeLine(socket, { type: "service_call", service, method, path, query, body });
  });
}

export async function runAgentOnce(agentId: string, message: string, autoApprove = false, untilDone = false): Promise<void> {
  let socket: Socket;
  try {
    socket = await connectSocket();
  } catch {
    console.error(socketAvailableHint());
    process.exitCode = 1;
    return;
  }

  let sessionId: string | undefined;
  let failed = false;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    createLineReader(socket, (msg) => {
      switch (msg.type) {
        case "attached":
          sessionId = String(msg.sessionId);
          // `action`: the server runs it as an action (server/actions.ts); an
          // older one ignores the flag and the refusals below still hold.
          writeLine(socket, { type: "message", agentId, sessionId, text: message, unattended: !autoApprove, action: true, ...(untilDone ? { untilDone } : {}) });
          break;
        case "assistant_text":
          console.log(String(msg.text));
          break;
        case "command_proposal":
          writeLine(socket, {
            type: "approval_response",
            agentId,
            sessionId,
            requestId: msg.requestId,
            approved: false,
          });
          console.error(
            `[allkin run] command refused automatically (non-interactive run): ${String(msg.command)}`
          );
          break;
        case "form_request":
          // Même raison que pour une commande : personne n'est devant l'écran
          // pour remplir quoi que ce soit. L'agent est prévenu et poursuit.
          writeLine(socket, {
            type: "form_response",
            agentId,
            sessionId,
            requestId: msg.requestId,
            values: null,
          });
          console.error("[allkin run] form cancelled automatically (non-interactive run).");
          break;
        case "turn_done":
          // Until it is done, a turn is not the end: the server says it.
          if (!untilDone) finish();
          break;
        case "action_done":
          if (msg.ok !== true) {
            if (msg.error) console.error(String(msg.error));
            failed = true;
          }
          finish();
          break;
        case "session_error":
        case "error":
          console.error(String(msg.message));
          // A turn that failed is tried again: the end comes with action_done.
          if (untilDone && msg.sessionId) break;
          failed = true;
          finish();
          break;
      }
    });

    socket.once("error", (error) => {
      console.error(error.message);
      failed = true;
      finish();
    });
    socket.once("close", finish);

    writeLine(socket, { type: "attach", agentId });
  });

  socket.end();
  if (failed) process.exitCode = 1;
}

/**
 * `allkin mission <id>`: what an action's line in the crontab runs at its
 * time (2026-11-05). The server sends the mission as that action
 * (server/actions.ts) and says when the run ends; nothing is streamed here.
 */
export async function runMissionOnce(missionId: string, autoApprove = false, untilDone = false): Promise<void> {
  let socket: Socket;
  try {
    socket = await connectSocket();
  } catch {
    console.error(socketAvailableHint());
    process.exitCode = 1;
    return;
  }
  let failed = false;
  await new Promise<void>((resolve) => {
    createLineReader(socket, (msg) => {
      if (msg.type === "mission_done") {
        if (msg.ok !== true) {
          if (msg.error) console.error(String(msg.error));
          failed = true;
        }
        resolve();
      } else if (msg.type === "error") {
        console.error(String(msg.message));
        failed = true;
        resolve();
      }
    });
    socket.once("error", (error) => {
      console.error(error.message);
      failed = true;
      resolve();
    });
    socket.once("close", () => resolve());
    writeLine(socket, { type: "mission_action", missionId, autoApprove, ...(untilDone ? { untilDone } : {}) });
  });
  socket.end();
  if (failed) process.exitCode = 1;
}

export async function runTerminalChat(agentId: string, initialMessage?: string): Promise<void> {
  let socket: Socket;
  try {
    socket = await connectSocket();
  } catch {
    console.log(brand.error(socketAvailableHint()));
    process.exitCode = 1;
    return;
  }

  const rl = createInterface({ input: stdin, output: stdout });
  const spinner = createThinkingSpinner();
  let sessionId: string | undefined;
  let agentName = agentId;
  let attachFailed = false;
  let turnDoneResolve: (() => void) | null = null;
  let turnDone = Promise.resolve();

  function armTurnGate(): void {
    turnDone = new Promise((resolve) => {
      turnDoneResolve = resolve;
    });
  }

  createLineReader(socket, async (msg) => {
    switch (msg.type) {
      case "attached":
        sessionId = String(msg.sessionId);
        agentName = typeof msg.name === "string" ? msg.name : agentId;
        break;
      case "assistant_text":
        if (spinner.isSpinning) spinner.stop();
        printAssistantMessage(String(msg.text), agentName);
        break;
      case "command_proposal": {
        if (spinner.isSpinning) spinner.stop();
        const command = String(msg.command);
        const explanation = String(msg.explanation);
        const riskLevel = String(msg.riskLevel) as RiskLevel;
        printCommandProposal(command, explanation, riskLevel);
        let answer = "n";
        try {
          answer = (
            await rl.question(`${brand.prompt(t("cli.chat.approve.question"))} ${brand.dim(t("cli.chat.approve.hint"))} `)
          )
            .trim()
            .toLowerCase();
        } catch {
          // stdin fermé : on refuse par défaut, jamais d'exécution sans validation possible.
        }
        const approved = answer === "y" || answer === "all";
        writeLine(socket, {
          type: "approval_response",
          agentId,
          sessionId,
          requestId: msg.requestId,
          approved,
        });
        if (answer === "all") {
          writeLine(socket, { type: "set_auto_approve", agentId, sessionId, value: true });
        }
        break;
      }
      case "form_request": {
        if (spinner.isSpinning) spinner.stop();
        const form = msg.form as FormSpec;
        printFormIntro(form);
        const values = await askFormFields((question) => rl.question(question), form);
        if (values === null) console.log(brand.dim(t("cli.form.cancelled")));
        writeLine(socket, { type: "form_response", agentId, sessionId, requestId: msg.requestId, values });
        spinner.start(t("cli.ui.thinking", { name: agentName }));
        break;
      }
      case "turn_done":
        if (spinner.isSpinning) spinner.stop();
        turnDoneResolve?.();
        break;
      case "session_error":
        if (spinner.isSpinning) spinner.stop();
        printError(t("cli.chat.sessionError", { message: String(msg.message) }));
        turnDoneResolve?.();
        break;
      case "error":
        if (spinner.isSpinning) spinner.stop();
        printError(String(msg.message));
        attachFailed = true;
        turnDoneResolve?.();
        break;
      case "closed":
        break;
    }
  });

  writeLine(socket, { type: "attach", agentId });
  // Attend la confirmation d'attache (ou une erreur) avant d'envoyer le premier message.
  await new Promise<void>((resolve) => {
    const check = setInterval(() => {
      if (sessionId || attachFailed) {
        clearInterval(check);
        resolve();
      }
    }, 20);
  });

  if (attachFailed) {
    rl.close();
    socket.end();
    process.exitCode = 1;
    return;
  }

  printBanner(t("cli.chat.ready", { name: agentName }));

  let pendingMessage = initialMessage;
  let closed = false;
  socket.on("close", () => {
    closed = true;
  });

  try {
    while (!closed) {
      await turnDone;
      let line: string;
      if (pendingMessage !== undefined) {
        line = pendingMessage;
        pendingMessage = undefined;
        console.log(`\n${promptLabel()}${line}`);
      } else {
        try {
          line = (await rl.question(`\n${promptLabel()}`)).trim();
        } catch {
          // stdin fermé (Ctrl-D, pipe épuisé...) : on quitte proprement.
          break;
        }
      }
      if (!line) continue;
      if (EXIT_COMMANDS.has(line.toLowerCase())) break;

      armTurnGate();
      spinner.start(t("cli.ui.thinking", { name: agentName }));
      writeLine(socket, { type: "message", agentId, sessionId, text: line });
    }
  } finally {
    spinner.stop();
    rl.close();
    socket.end();
  }

  console.log(`\n${brand.dim(t("cli.chat.bye"))}`);
}
