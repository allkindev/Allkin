import type { MessageKey } from "./en.js";
import auth from "./fr/auth.js";
import http from "./fr/http.js";
import stores from "./fr/stores.js";
import data from "./fr/data.js";
import server from "./fr/server.js";
import templates from "./fr/templates.js";
import cli from "./fr/cli.js";
import workFile from "./fr/workFile.js";
import missionForm from "./fr/missionForm.js";

const fr: Record<MessageKey, string> = {
  ...auth,
  ...http,
  ...stores,
  ...data,
  ...server,
  ...templates,
  ...cli,
  ...workFile,
  ...missionForm,
};
export default fr;
