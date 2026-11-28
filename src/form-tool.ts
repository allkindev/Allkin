/**
 * A form in the conversation.
 *
 * An agent that needs several precise pieces of information (dates, amounts,
 * a choice in a list) can, rather than ask for them in sentences and extract
 * them again from a free answer, show a form in the conversation window. The
 * tool blocks the turn until the user submits or cancels — exactly like the
 * approval of a command, and by the same path (session -> worker ->
 * supervisor -> client).
 *
 * No right is attached: a form does nothing but ask questions, so it is
 * mounted for every agent. Its texts are for the model: English (2026-10-12).
 */
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const ASK_FORM_TOOL_NAME = "mcp__allkin-forms__ask_form";

export const FORM_FIELD_TYPES = ["text", "textarea", "number", "date", "select", "checkbox"] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export const MAX_FORM_FIELDS = 12;
export const MAX_FIELD_OPTIONS = 20;

export interface FormField {
  /** Key of the answer: the value comes back to the agent under this name. */
  name: string;
  label: string;
  type: FormFieldType;
  required?: boolean;
  placeholder?: string;
  help?: string;
  /** For the type "select" only: the choices offered. */
  options?: string[];
  /** Pre-filled value ("yes"/"true" for a checkbox). */
  default?: string;
}

export interface FormSpec {
  title?: string;
  description?: string;
  submitLabel?: string;
  fields: FormField[];
}

/** Ce que l'utilisateur a saisi, par nom de champ. */
export type FormValues = Record<string, string | number | boolean>;

/** null = form cancelled (Cancel button, turn interrupted, session closed). */
export type FormRequester = (form: FormSpec) => Promise<FormValues | null>;

const fieldSchema = z.object({
  name: z
    .string()
    .describe("Key of the answer, lowercase without spaces (e.g. start_date). The value comes back under this name."),
  label: z.string().describe("Label shown above the field, phrased as a short question, in the user's language."),
  type: z
    .enum(FORM_FIELD_TYPES)
    .optional()
    .describe(
      'Type of the field: "text" (default), "textarea" (long text), "number", "date", "select" (a list of choices, ' +
        'needs options), "checkbox" (yes/no).'
    ),
  required: z.boolean().optional().describe("Required field (default: false)."),
  placeholder: z.string().optional().describe("Example of an entry, shown faintly in the empty field."),
  help: z.string().optional().describe("Short note shown under the field."),
  options: z.array(z.string()).optional().describe('The choices offered, for the type "select" only.'),
  default: z.string().optional().describe('Pre-filled value ("yes" or "no" for a checkbox).'),
});

const NAME_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/;

function normalizeFields(raw: z.infer<typeof fieldSchema>[]): { fields: FormField[] } | { error: string } {
  if (raw.length === 0) return { error: "A form needs at least one field." };
  if (raw.length > MAX_FORM_FIELDS) {
    return {
      error: `Too many fields (${raw.length}, ${MAX_FORM_FIELDS} at most). Split the request into several forms.`,
    };
  }

  const seen = new Set<string>();
  const fields: FormField[] = [];
  for (const field of raw) {
    const name = field.name.trim();
    if (!NAME_PATTERN.test(name)) {
      return { error: `Invalid field name: "${field.name}" (letters, digits, _ and - only, 40 at most).` };
    }
    if (seen.has(name)) return { error: `Two fields share the name "${name}".` };
    seen.add(name);

    const type: FormFieldType = field.type ?? "text";
    const options = field.options?.map((o) => o.trim()).filter(Boolean);
    if (type === "select") {
      if (!options || options.length === 0) {
        return { error: `The field "${name}" is a "select" but has no option.` };
      }
      if (options.length > MAX_FIELD_OPTIONS) {
        return { error: `The field "${name}" offers too many options (${MAX_FIELD_OPTIONS} at most).` };
      }
    }

    fields.push({
      name,
      label: field.label.trim() || name,
      type,
      ...(field.required ? { required: true } : {}),
      ...(field.placeholder ? { placeholder: field.placeholder } : {}),
      ...(field.help ? { help: field.help } : {}),
      ...(type === "select" && options ? { options } : {}),
      ...(field.default !== undefined ? { default: field.default } : {}),
    });
  }
  return { fields };
}

export function createAskFormTool(requestForm: FormRequester) {
  return tool(
    "ask_form",
    "Shows a form to fill in the conversation window and waits for the user's answer. " +
      "Use it as soon as several precise pieces of information are needed (dates, amounts, a choice in a list, " +
      "contact details): it is faster to fill than a written answer, and the values come back already " +
      "structured, with nothing to extract from a sentence. " +
      "For a single open question, an ordinary sentence is better. " +
      "Never ask for a password or a secret in it. The turn waits until the form is submitted, and " +
      "the user may cancel it. Write its texts in the user's language.",
    {
      title: z.string().optional().describe("Title of the form (e.g. \"Billing details\")."),
      description: z
        .string()
        .optional()
        .describe("One or two sentences saying what the information asked for will be used for."),
      submit_label: z.string().optional().describe('Text of the submit button (default: "Send").'),
      fields: z.array(fieldSchema).describe(`The fields of the form (1 to ${MAX_FORM_FIELDS}).`),
    },
    async (args) => {
      const normalized = normalizeFields(args.fields ?? []);
      if ("error" in normalized) {
        return { content: [{ type: "text" as const, text: `Invalid form: ${normalized.error}` }], isError: true };
      }

      const spec: FormSpec = {
        ...(args.title?.trim() ? { title: args.title.trim() } : {}),
        ...(args.description?.trim() ? { description: args.description.trim() } : {}),
        ...(args.submit_label?.trim() ? { submitLabel: args.submit_label.trim() } : {}),
        fields: normalized.fields,
      };

      const values = await requestForm(spec);
      if (values === null) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                "The user cancelled the form without filling it. Do not send it again as it is: ask what they " +
                "prefer to do, or go on with what you already know.",
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Answers of the form (JSON):\n${JSON.stringify(values, null, 2)}`,
          },
        ],
      };
    }
  );
}

export function createAskFormMcpServer(requestForm: FormRequester) {
  return createSdkMcpServer({
    name: "allkin-forms",
    version: "0.1.0",
    tools: [createAskFormTool(requestForm)],
  });
}
