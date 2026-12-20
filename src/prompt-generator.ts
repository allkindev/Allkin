import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { readConfig, resolveApiKeyEnv } from "./config.js";
import { currentLanguage, t } from "./i18n.js";
import { LANGUAGE_NAMES } from "./language.js";

export interface GenerateClaudeMdInput {
  name: string;
  description: string;
  /** Ce que l'utilisateur dicte de vive voix dans l'éditeur de rôle : le métier
   *  voulu, le ton, les interdits, tout ce qu'une étiquette de 100 caractères
   *  ne peut pas porter. C'est la matière principale quand elle est fournie —
   *  la description n'est alors qu'un repère de plus. */
  instructions?: string;
  /** Rôle actuel, quand on retouche un prompt existant plutôt que d'en écrire
   *  un de zéro : le modèle doit amender ce texte, pas le réinventer. */
  current?: string;
}

function buildMetaPrompt(input: GenerateClaudeMdInput): string {
  const { name, description, instructions, current } = input;
  // The role is a text the user reads and edits: it is written in their
  // language, whatever the language of this prompt.
  const language = LANGUAGE_NAMES[currentLanguage()];

  // Two distinct situations, and the model must know which: writing from
  // nothing, or amending a text the user has already approved. In the second
  // case, everything the request does not aim at must survive.
  const base = current?.trim()
    ? `You are amending the CLAUDE.md file below: the system instructions of an AI agent named "${name}".

--- current CLAUDE.md ---
${current.trim()}
--- end of the current CLAUDE.md ---

Apply the request below and keep everything else as it is. Do not rewrite what is not concerned.`
    : `You are writing a CLAUDE.md file: the system instructions of an AI agent named "${name}".`;

  const request = instructions?.trim()
    ? `\n\nRequest of the user, to follow first:\n${instructions.trim()}`
    : "";

  const landmark = description?.trim() ? `\n\nIn one line, the role of this agent: ${description.trim()}` : "";

  // The outline only applies to a file created from nothing: on an amendment,
  // it would force a reorganisation nobody asked for.
  const outline = current?.trim()
    ? ""
    : `

The file must follow this outline. Its headings are given here in English: translate them into ${language}.

# Role
(concrete description of the role of the agent, based on the name and the description above)

# Tone
(expected tone: serious, concise, direct — adapt if the role calls for it)

# Absolute rule
Always use the tool \`run_command\` for any shell command — it is the only way to act on the
system. Every call shows the user an approval card and runs only once they accept: call the tool
directly, without asking for permission in the conversation first. Always fill in \`explanation\` and \`risk_level\` (the values are
\`faible\` for low, \`moyen\` for medium, \`élevé\` for high) with an honest judgement.

# Fields covered
(2 to 4 short sections specific to the role of this agent)

# Expected answer format
(short instructions on the form of the answers)`;

  return `${base}${landmark}${request}${outline}

Write the file in ${language}. Answer only with the final content of the CLAUDE.md file, with no
comment and no code fence, ready to be saved as it is.`;
}

export async function* singleUserMessage(text: string): AsyncGenerator<SDKUserMessage> {
  yield {
    type: "user",
    message: { role: "user", content: text },
    parent_tool_use_id: null,
  };
}

/** Génère un CLAUDE.md via un unique appel modèle, sans outils ni MCP. N'écrit jamais sur disque. */
export async function generateClaudeMd(input: GenerateClaudeMdInput): Promise<string> {
  const config = readConfig();
  let text = "";

  for await (const message of query({
    prompt: singleUserMessage(buildMetaPrompt(input)),
    options: {
      // A text assembled from content nobody typed here: no command of the
      // engine, no file read for an "@path" in it (see engineWouldInterpret).
      verbatimPrompts: true,
      settingSources: [],
      tools: [],
      mcpServers: {},
      allowedTools: [],
      env: await resolveApiKeyEnv(config),
      ...(config.model ? { model: config.model } : {}),
    },
  })) {
    if (message.type === "assistant") {
      for (const block of message.message.content) {
        if (block.type === "text") text += block.text;
      }
    } else if (message.type === "result") {
      if (message.subtype !== "success") {
        throw new Error(t("data.promptGenerator.failed", { reason: message.subtype }));
      }
      break;
    }
  }

  return text.trim();
}
