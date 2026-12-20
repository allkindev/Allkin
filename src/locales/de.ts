import type { MessageKey } from "./en.js";
import auth from "./de/auth.js";
import http from "./de/http.js";
import stores from "./de/stores.js";
import data from "./de/data.js";
import server from "./de/server.js";
import templates from "./de/templates.js";
import cli from "./de/cli.js";
import workFile from "./de/workFile.js";
import missionForm from "./de/missionForm.js";

const de: Record<MessageKey, string> = {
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
export default de;
