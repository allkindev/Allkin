/**
 * English dictionary of the server: the reference. One file per domain in
 * ./en/, merged here. Its keys are the type of every other language.
 *
 * Format of a domain file, checked by scripts/check-locales.mjs: one entry
 * per line, written `  "key": "text",` with a JSON string on each side.
 */
import auth from "./en/auth.js";
import http from "./en/http.js";
import stores from "./en/stores.js";
import data from "./en/data.js";
import server from "./en/server.js";
import templates from "./en/templates.js";
import cli from "./en/cli.js";
import workFile from "./en/workFile.js";
import missionForm from "./en/missionForm.js";

const en = {
  ...auth,
  ...http,
  ...stores,
  ...data,
  ...server,
  ...templates,
  ...cli,
  ...workFile,
  ...missionForm,
} as const;

export type MessageKey = keyof typeof en;
export default en as Record<MessageKey, string>;
