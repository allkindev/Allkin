import type { MessageKey } from "./en.js";
import auth from "./es/auth.js";
import http from "./es/http.js";
import stores from "./es/stores.js";
import data from "./es/data.js";
import server from "./es/server.js";
import templates from "./es/templates.js";
import cli from "./es/cli.js";
import workFile from "./es/workFile.js";
import missionForm from "./es/missionForm.js";

const es: Record<MessageKey, string> = {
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
export default es;
