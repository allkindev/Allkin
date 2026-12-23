/* ===========================================================================
   The work folder of a conversation (2026-10-30, style A « Pastille »).

   A pill of the send bar, at the left of Effort and Thinking, says where the
   agent works in this conversation: its own folder, or a folder of the server
   the user chose. Its menu shows the folder, Read only | Read and write, the
   last folders used — one list for every agent, kept by the server —, a
   folder of the server (the picker), a file open in a tab (its sub-menu,
   2026-11-20: the work file, web/work-file.js), and the way back to the
   agent's folder. Each change is a line of the thread. The server decides
   (src/work-folder.ts, server/work-file.ts): what is out of reach, and the
   folder's real path.

   Only for an agent of the user's own (never an integration's), and only on
   the conversation's page: hidden while the thread is lent to another window
   (core.borrowChat).

   A folder of the user's computer (2026-12-21): inside Allkin Client, when it
   offers folders, the menu opens the window of the system to choose one. The
   client keeps it as a scope and holds the agent in it; Allkin holds it too
   (src/computer-folder.ts). While it is set the agent reaches nothing else of
   that computer: no path outside, no command, no screen.

   Loaded after app.js, whose helpers it uses.
   =========================================================================== */

/** Phosphor glyphs, light weight. */
const WF_GLYPHS = {
  "folder-simple": "M216,74H130L101.73,52.8a14,14,0,0,0-8.4-2.8H40A14,14,0,0,0,26,64V200a14,14,0,0,0,14,14H216.89A13.12,13.12,0,0,0,230,200.89V88A14,14,0,0,0,216,74Zm2,126.89a1.11,1.11,0,0,1-1.11,1.11H40a2,2,0,0,1-2-2V64a2,2,0,0,1,2-2H93.33a2,2,0,0,1,1.2.4L124.4,84.8A6,6,0,0,0,128,86h88a2,2,0,0,1,2,2Z",
  "folder-simple-lock": "M230,88v16a6,6,0,0,1-12,0V88a2,2,0,0,0-2-2H130.67a14,14,0,0,1-8.4-2.8L94.53,62.4a2,2,0,0,0-1.2-.4H40a2,2,0,0,0-2,2V200a2,2,0,0,0,2,2h72a6,6,0,0,1,0,12H40a14,14,0,0,1-14-14V64A14,14,0,0,1,40,50H93.33a14,14,0,0,1,8.4,2.8l27.74,20.8a2,2,0,0,0,1.2.4H216A14,14,0,0,1,230,88Zm0,80v40a6,6,0,0,1-6,6H152a6,6,0,0,1-6-6V168a6,6,0,0,1,6-6h10v-6a26,26,0,0,1,52,0v6h10A6,6,0,0,1,230,168Zm-56-6h28v-6a14,14,0,0,0-28,0Zm44,12H158v28h60Z",
  "hard-drives": "M208,138H48a14,14,0,0,0-14,14v48a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V152A14,14,0,0,0,208,138Zm2,62a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V152a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM208,42H48A14,14,0,0,0,34,56v48a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V56A14,14,0,0,0,208,42Zm2,62a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V56a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM190,80a10,10,0,1,1-10-10A10,10,0,0,1,190,80Zm0,96a10,10,0,1,1-10-10A10,10,0,0,1,190,176Z",
  "house": "M217.9,110.1l-80-80a14,14,0,0,0-19.8,0l-80,80A13.92,13.92,0,0,0,34,120v96a6,6,0,0,0,6,6h64a6,6,0,0,0,6-6V158h36v58a6,6,0,0,0,6,6h64a6,6,0,0,0,6-6V120A13.92,13.92,0,0,0,217.9,110.1ZM210,210H158V152a6,6,0,0,0-6-6H104a6,6,0,0,0-6,6v58H46V120a2,2,0,0,1,.58-1.42l80-80a2,2,0,0,1,2.84,0l80,80A2,2,0,0,1,210,120Z",
  "eye": "M245.48,125.57c-.34-.78-8.66-19.23-27.24-37.81C201,70.54,171.38,50,128,50S55,70.54,37.76,87.76c-18.58,18.58-26.9,37-27.24,37.81a6,6,0,0,0,0,4.88c.34.77,8.66,19.22,27.24,37.8C55,185.47,84.62,206,128,206s73-20.53,90.24-37.75c18.58-18.58,26.9-37,27.24-37.8A6,6,0,0,0,245.48,125.57ZM128,194c-31.38,0-58.78-11.42-81.45-33.93A134.77,134.77,0,0,1,22.69,128,134.56,134.56,0,0,1,46.55,95.94C69.22,73.42,96.62,62,128,62s58.78,11.42,81.45,33.94A134.56,134.56,0,0,1,233.31,128C226.94,140.21,195,194,128,194Zm0-112a46,46,0,1,0,46,46A46.06,46.06,0,0,0,128,82Zm0,80a34,34,0,1,1,34-34A34,34,0,0,1,128,162Z",
  "pencil-simple": "M225.9,74.78,181.21,30.09a14,14,0,0,0-19.8,0L38.1,153.41a13.94,13.94,0,0,0-4.1,9.9V208a14,14,0,0,0,14,14H92.69a13.94,13.94,0,0,0,9.9-4.1L225.9,94.58a14,14,0,0,0,0-19.8ZM94.1,209.41a2,2,0,0,1-1.41.59H48a2,2,0,0,1-2-2V163.31a2,2,0,0,1,.59-1.41L136,72.48,183.51,120ZM217.41,86.1,192,111.51,144.49,64,169.9,38.58a2,2,0,0,1,2.83,0l44.68,44.69a2,2,0,0,1,0,2.83Z",
  "lock-simple": "M208,82H174V56a46,46,0,0,0-92,0V82H48A14,14,0,0,0,34,96V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V96A14,14,0,0,0,208,82ZM94,56a34,34,0,0,1,68,0V82H94ZM210,208a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V96a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Z",
  "caret-right": "M180.24,132.24l-80,80a6,6,0,0,1-8.48-8.48L167.51,128,91.76,52.24a6,6,0,0,1,8.48-8.48l80,80A6,6,0,0,1,180.24,132.24Z",
  "caret-left": "M164.24,203.76a6,6,0,1,1-8.48,8.48l-80-80a6,6,0,0,1,0-8.48l80-80a6,6,0,0,1,8.48,8.48L88.49,128Z",
  "file-text": "M212.24,83.76l-56-56A6,6,0,0,0,152,26H56A14,14,0,0,0,42,40V216a14,14,0,0,0,14,14H200a14,14,0,0,0,14-14V88A6,6,0,0,0,212.24,83.76ZM158,46.48,193.52,82H158ZM200,218H56a2,2,0,0,1-2-2V40a2,2,0,0,1,2-2h90V88a6,6,0,0,0,6,6h50V216A2,2,0,0,1,200,218Zm-34-82a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,136Zm0,32a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,168Z",
  "files": "M212.24,67.76l-40-40A6,6,0,0,0,168,26H88A14,14,0,0,0,74,40V58H56A14,14,0,0,0,42,72V216a14,14,0,0,0,14,14H168a14,14,0,0,0,14-14V198h18a14,14,0,0,0,14-14V72A6,6,0,0,0,212.24,67.76ZM170,216a2,2,0,0,1-2,2H56a2,2,0,0,1-2-2V72a2,2,0,0,1,2-2h77.51L170,106.49Zm32-32a2,2,0,0,1-2,2H182V104a6,6,0,0,0-1.76-4.24l-40-40A6,6,0,0,0,136,58H86V40a2,2,0,0,1,2-2h77.51L202,74.49Zm-60-32a6,6,0,0,1-6,6H88a6,6,0,0,1,0-12h48A6,6,0,0,1,142,152Zm0,32a6,6,0,0,1-6,6H88a6,6,0,0,1,0-12h48A6,6,0,0,1,142,184Z",
  "x": "M204.24,195.76a6,6,0,1,1-8.48,8.48L128,136.49,60.24,204.24a6,6,0,0,1-8.48-8.48L119.51,128,51.76,60.24a6,6,0,0,1,8.48-8.48L128,119.51l67.76-67.75a6,6,0,0,1,8.48,8.48L136.49,128Z",
};

function wfIcon(name, cls = "icon icon-sm") {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${WF_GLYPHS[name]}"/></g></svg>`;
}

/** The last segment of a path: the folder's name. */
function wfName(path) {
  const parts = String(path ?? "").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "/";
}

/** This PC — { id, name, folders } — when Allkin Client offers its folders:
 *  the page's own, or that of the page that holds this pane. */
function wfComputer() {
  return (PANE_MODE ? paneHost()?.computerHere?.(window) : computerRelay.here) ?? null;
}

/** The glyph of a folder: a computer's, one read only, or one of the server. */
function wfFolderIcon(folder, cls = "icon icon-sm") {
  if (folder?.place === "computer" || folder?.computer) return hubSvg("desktop", `class="${cls}"`);
  return wfIcon(folder?.mode === "read" ? "eye" : "folder-simple", cls);
}

/** True when the conversation shown may have a work folder. */
function wfAvailable() {
  const agent = state.agents?.find((a) => a.id === state.currentAgentId);
  return Boolean(agent && !agent.plugin && !agent.disabled && state.currentSessionId && !chatLoan.owner);
}

/** Draws the pill from state.workFolder, or state.workFile — and the strip
 *  that offers the file beside the conversation (web/work-file.js). */
function renderWorkFolderPill() {
  const anchor = el("work-folder-anchor");
  if (!anchor) return;
  const shown = wfAvailable();
  anchor.classList.toggle("hidden", !shown);
  if (typeof renderGoalStrip === "function") renderGoalStrip();
  if (typeof renderWorkFileStrip === "function") renderWorkFileStrip();
  if (!shown) return;
  const folder = state.workFolder;
  const file = state.workFile;
  const btn = el("work-folder-btn");
  btn.classList.toggle("is-set", Boolean(folder || file));
  if (file) {
    el("work-folder-glyph").innerHTML = wfIcon("file-text", "icon");
    el("work-folder-value").textContent = file.name;
    btn.title = t("chat.workFile.tip", { name: file.name });
    return;
  }
  el("work-folder-glyph").innerHTML = folder ? wfFolderIcon(folder, "icon") : wfIcon("house", "icon");
  el("work-folder-value").textContent = folder ? (folder.name ?? wfName(folder.path)) : t("chat.workFolder.own");
  if (folder?.place === "computer") btn.title = `${t(folder.mode === "read" ? "chat.workFolder.tipRead" : "chat.workFolder.tipWrite", { path: folder.path })} — ${t("chat.workFolder.onComputer", { computer: folder.computer.name })}`;
  else btn.title = folder ? t(folder.mode === "read" ? "chat.workFolder.tipRead" : "chat.workFolder.tipWrite", { path: folder.path }) : t("chat.workFolder.tip");
}

/** The line of the thread a change leaves: the folder chosen, or its removal. */
function appendWorkFolderLine(record, timestamp) {
  const container = el("chat-messages");
  const line = document.createElement("div");
  line.className = "work-folder-line";
  if (timestamp) line.title = new Date(timestamp).toLocaleString(I18n.locale);
  const label = document.createElement("span");
  label.className = "work-folder-line-label";
  label.textContent = t(record ? "chat.workFolder.line.set" : "chat.workFolder.line.cleared");
  line.insertAdjacentHTML("afterbegin", record?.computer ? wfFolderIcon(record) : wfIcon(record ? "folder-simple" : "house"));
  line.appendChild(label);
  if (record) {
    const name = document.createElement("b");
    name.textContent = String(record.path).split(record.computer ? /[\\/]/ : "/").filter(Boolean).at(-1) ?? "/";
    const path = document.createElement("span");
    path.className = "work-folder-line-path";
    path.textContent = record.computer ? `${record.path} — ${t("chat.workFolder.onComputer", { computer: record.computer })}` : record.path;
    const mode = document.createElement("span");
    mode.className = "work-folder-line-mode";
    mode.innerHTML = wfIcon(record.mode === "read" ? "eye" : "pencil-simple");
    mode.append(t(record.mode === "read" ? "chat.workFolder.read" : "chat.workFolder.write"));
    line.append(name, path, mode);
  }
  container.appendChild(line);
  return line;
}

/** Sets (or, with null, removes) the work folder of the session shown:
 *  `computer` ({ id, scope }) for a folder Allkin Client gave. */
async function saveWorkFolder(path, mode, computer = null) {
  const agentId = state.currentAgentId;
  const sessionId = await composerSession();
  const url = `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/work-folder`;
  const result = path === null ? await api(url, { method: "DELETE" }) : await api(url, { method: "PUT", body: JSON.stringify(computer ? { place: "computer", computerId: computer.id, scope: computer.scope, path, mode } : { path, mode }) });
  if (agentId !== state.currentAgentId || sessionId !== state.currentSessionId) return result.workFolder ?? null;
  const before = state.workFolder;
  const fileBefore = state.workFile;
  state.workFolder = result.workFolder ?? null;
  // A folder takes the place of the work file (server/work-file.ts).
  if (state.workFolder) state.workFile = null;
  renderWorkFolderPill();
  if (state.workFolder && fileBefore && typeof appendWorkFileLine === "function") appendWorkFileLine(null, new Date().toISOString());
  if (before || state.workFolder) {
    appendWorkFolderLine(state.workFolder ? { path: state.workFolder.path, mode: state.workFolder.mode, ...(state.workFolder.computer ? { computer: state.workFolder.computer.name } : {}) } : null, new Date().toISOString());
    const container = el("chat-messages");
    container.scrollTop = container.scrollHeight;
  }
  return state.workFolder;
}

/** The last folders used, common to every agent (2026-12-21), but the one of
 *  this conversation: a click gives it back with the access it last had. */
function recentWorkFolderItems(recents, current) {
  const others = recents.filter((recent) => recent.path !== current).slice(0, WF_RECENTS_SHOWN);
  if (others.length === 0) return [];
  const names = others.map((recent) => wfName(recent.path));
  return [
    { title: t("chat.workFolder.recent") },
    ...others.map((recent, i) => ({
      label: names[i],
      iconHtml: wfIcon(recent.mode === "read" ? "eye" : "folder-simple"),
      title: t(recent.mode === "read" ? "chat.workFolder.tipRead" : "chat.workFolder.tipWrite", { path: recent.path }),
      // Two folders of one name: the folder that holds each tells them apart.
      meta: names.filter((name) => name === names[i]).length > 1 ? wfName(recent.path.replace(/\/[^/]+\/?$/, "")) : "",
      onClick: () => void saveWorkFolder(recent.path, recent.mode).catch((err) => showToast(err.message, "error")),
    })),
    "sep",
  ];
}

const WF_RECENTS_SHOWN = 5;
const WF_COMPUTER_RECENTS_SHOWN = 3;

/** The folders of this computer the client still gives this server, but the
 *  one of the conversation. A list that fails is an empty one. */
async function computerFoldersGiven(here, current) {
  if (typeof here?.folders?.list !== "function") return [];
  try {
    const given = await here.folders.list();
    return (Array.isArray(given) ? given : []).filter((f) => f && f.scope && f.path && f.available !== false && f.scope !== current).slice(0, WF_COMPUTER_RECENTS_SHOWN);
  } catch {
    return [];
  }
}

/** Gives the conversation a folder of this computer, as the client gave it. */
function useComputerFolder(here, folder) {
  return saveWorkFolder(folder.path, folder.mode === "write" ? "write" : "read", { id: here.id, scope: folder.scope });
}

/** What the client refuses, in words: a code of the contract, never a text of its own. */
function computerFolderError(err) {
  const known = { "too-wide": "chat.workFolder.pc.tooWide", forbidden: "chat.workFolder.pc.forbidden", "confirm-refused": "chat.workFolder.pc.refused", "scope-gone": "chat.workFolder.pc.gone", protected: "chat.workFolder.pc.protected" };
  // An answer of Allkin's server carries its own sentence.
  if (err?.status) return err.message;
  return t(known[err?.code] ?? "chat.workFolder.pc.failed");
}

/** Opens the window of the system, through the client; nothing when closed. */
async function pickComputerFolder(here) {
  const agent = state.agents?.find((a) => a.id === state.currentAgentId);
  const session = state.currentSessionId;
  try {
    const folder = await here.folders.pick({ agent: { id: agent?.id ?? "", name: agent?.name ?? "" }, mode: "write" });
    // The user went to another conversation meanwhile: the choice was for that one.
    if (folder?.scope && session === state.currentSessionId) await useComputerFolder(here, folder);
  } catch (err) {
    if (err?.code !== "cancelled") showToast(computerFolderError(err), "error");
  }
}

/** The pill's menu: the folder, its mode, the last ones used, another folder,
 *  the way back. */
async function openWorkFolderMenu() {
  const btn = el("work-folder-btn");
  // Read as the menu opens: another agent, another device may have added one.
  const session = state.currentSessionId;
  const closing = btn.getAttribute("aria-expanded") === "true";
  const here = wfComputer();
  const [recents, given] = closing
    ? [[], []]
    : await Promise.all([api("/api/work-folder/recent").then((r) => r.folders ?? [], () => []), computerFoldersGiven(here, state.workFolder?.scope)]);
  if (session !== state.currentSessionId) return;
  const folder = state.workFolder;
  const file = state.workFile;
  const items = [];
  if (file) {
    items.push({ note: { iconHtml: wfIcon("file-text"), title: file.name, text: workFilePlace(file) } }, "sep");
  } else if (folder) {
    const at = folder.place === "computer" ? ` — ${t("chat.workFolder.onComputer", { computer: folder.computer.name })}` : "";
    items.push({ note: { iconHtml: wfFolderIcon(folder), title: folder.name ?? wfName(folder.path), text: `${folder.path}${at}` } }, "sep");
  } else {
    items.push({ note: { iconHtml: wfIcon("house"), title: t("chat.workFolder.own"), text: t("chat.workFolder.ownNote") } }, "sep");
  }
  const canUseComputers = Boolean(state.agents?.find((a) => a.id === state.currentAgentId)?.canUseComputers);
  const ofComputer = (canUseComputers ? given : []).map((f) => ({
    label: f.name || f.path,
    icon: "desktop",
    title: `${t(f.mode === "read" ? "chat.workFolder.tipRead" : "chat.workFolder.tipWrite", { path: f.path })} — ${t("chat.workFolder.onComputer", { computer: here.name })}`,
    meta: here.name,
    onClick: () => void useComputerFolder(here, f).catch((err) => showToast(computerFolderError(err), "error")),
  }));
  const ofServer = recentWorkFolderItems(recents, file || folder?.place === "computer" ? null : folder?.path);
  if (ofServer.length > 0) items.push(...ofServer.slice(0, -1), ...ofComputer, "sep");
  else if (ofComputer.length > 0) items.push({ title: t("chat.workFolder.recent") }, ...ofComputer, "sep");
  items.push({ label: t("chat.workFolder.server"), iconHtml: wfIcon("hard-drives"), onClick: () => openWorkFolderPicker() });
  // Inside Allkin Client, a folder of the PC: for an agent that may use the user's computers.
  if (here) {
    items.push({
      label: t("chat.workFolder.computer"),
      icon: "desktop",
      title: canUseComputers ? t("chat.workFolder.computerNote") : t("chat.workFolder.computerRight"),
      disabled: !canUseComputers,
      onClick: () => void pickComputerFolder(here),
    });
  }
  // The files open in tabs, beside it (web/work-file.js).
  items.push({ label: t("chat.workFile.menu"), iconHtml: wfIcon("files"), submenu: () => workFileMenuItems() });
  if (file) items.push({ label: t("chat.workFolder.back"), iconHtml: wfIcon("house"), onClick: () => chooseWorkFile(null) });
  else if (folder) items.push({ label: t("chat.workFolder.back"), iconHtml: wfIcon("house"), onClick: () => void saveWorkFolder(null).catch((err) => showToast(err.message, "error")) });

  let content = null;
  if (folder) {
    content = document.createElement("div");
    content.className = "work-folder-menu-mode";
    const seg = document.createElement("div");
    seg.className = "seg-switch";
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", t("chat.workFolder.access"));
    for (const mode of ["read", "write"]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `seg-switch-btn${folder.mode === mode ? " active" : ""}`;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(folder.mode === mode));
      b.innerHTML = wfIcon(mode === "read" ? "eye" : "pencil-simple");
      // In an element of its own: a glyph alone would make it an icon button.
      const label = document.createElement("span");
      label.textContent = t(mode === "read" ? "chat.workFolder.read" : "chat.workFolder.write");
      b.append(label);
      // A folder of a computer: its client says yes to writing, so from that computer only.
      const away = folder.place === "computer" && here?.id !== folder.computer.id;
      if (away) {
        b.disabled = true;
        b.title = t("chat.workFolder.pc.away", { computer: folder.computer.name });
      }
      b.addEventListener("click", () => {
        closeHubMenu();
        if (mode === folder.mode) return;
        if (folder.place !== "computer") void saveWorkFolder(folder.path, mode).catch((err) => showToast(err.message, "error"));
        else void here.folders.setMode(folder.scope, mode).then((given) => useComputerFolder(here, given)).catch((err) => showToast(computerFolderError(err), "error"));
      });
      seg.appendChild(b);
    }
    content.append(seg);
    // A folder of a computer alone says what it holds the agent to.
    if (folder.place === "computer") {
      const note = document.createElement("p");
      note.className = "work-folder-menu-note";
      note.textContent = t("chat.workFolder.pc.note");
      content.append(note);
    }
  }
  openHubMenu(btn, items, { content, align: "start" });
  // The folder at the head says where the agent works: no warning's ground.
  el("hub-menu").querySelector(".hub-menu-note")?.classList.add("work-folder-menu-here");
}

/** The picker: the folders of the server, entered one by one; "Work here"
 *  chooses the folder shown. What cannot be chosen says why. */
function openWorkFolderPicker() {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop work-folder-backdrop";
  const modal = document.createElement("div");
  modal.className = "modal work-folder-picker";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");

  const head = document.createElement("div");
  head.className = "modal-head";
  const icon = document.createElement("span");
  icon.className = "modal-icon";
  icon.innerHTML = wfIcon("folder-simple", "icon");
  const title = document.createElement("h2");
  title.className = "modal-title";
  title.id = "work-folder-title";
  title.textContent = t("chat.workFolder.title");
  const meta = document.createElement("span");
  meta.className = "modal-head-meta";
  meta.textContent = state.agents?.find((a) => a.id === state.currentAgentId)?.name ?? "";
  head.append(icon, title, meta, modalCloseButton());
  modal.setAttribute("aria-labelledby", title.id);

  const body = document.createElement("div");
  body.className = "modal-body";
  const bar = document.createElement("div");
  bar.className = "work-folder-bar";
  const up = document.createElement("button");
  up.type = "button";
  up.className = "secondary work-folder-up";
  up.title = t("chat.workFolder.up");
  up.setAttribute("aria-label", t("chat.workFolder.up"));
  up.innerHTML = wfIcon("caret-left");
  const crumbs = document.createElement("div");
  crumbs.className = "work-folder-crumbs";
  bar.append(up, crumbs);
  const list = document.createElement("div");
  list.className = "work-folder-rows";
  list.setAttribute("role", "list");
  const error = document.createElement("p");
  error.className = "field-error hidden";
  error.id = "work-folder-error";
  list.setAttribute("aria-describedby", error.id);

  // A folder of the server alone: the picker shows no other place.
  const current = state.workFolder?.place === "computer" ? null : state.workFolder;
  let mode = current?.mode ?? "write";
  const seg = document.createElement("div");
  seg.className = "seg-switch";
  for (const value of ["read", "write"]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `seg-switch-btn${mode === value ? " active" : ""}`;
    b.textContent = t(value === "read" ? "chat.workFolder.read" : "chat.workFolder.write");
    b.addEventListener("click", () => {
      mode = value;
      for (const other of seg.children) other.classList.toggle("active", other === b);
    });
    seg.appendChild(b);
  }
  const modeRow = pluginOptionRow({ title: t("chat.workFolder.access"), note: t("chat.workFolder.accessNote"), control: seg });
  modeRow.classList.add("work-folder-mode");
  body.append(bar, list, error, modeRow);

  const foot = document.createElement("div");
  foot.className = "modal-foot";
  const aside = document.createElement("span");
  aside.className = "modal-foot-aside work-folder-path";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary";
  cancel.textContent = t("common.cancel");
  const choose = document.createElement("button");
  choose.type = "button";
  choose.textContent = t("chat.workFolder.choose");
  foot.append(aside, cancel, choose);
  modal.append(head, body, foot);
  backdrop.appendChild(modal);
  el("app-screen").appendChild(backdrop);

  let shown = null;
  const showError = (message) => {
    error.textContent = message;
    error.classList.toggle("hidden", !message);
  };
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });
  onModalDismiss(modal, close);
  cancel.addEventListener("click", close);

  async function open(path) {
    showError("");
    let listing;
    try {
      listing = await api(`/api/work-folder/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`);
    } catch (err) {
      showError(err.message);
      return;
    }
    shown = listing;
    aside.textContent = listing.path;
    aside.title = listing.path;
    up.disabled = !listing.parent;
    crumbs.replaceChildren();
    const parts = listing.path.split("/").filter(Boolean);
    const segments = [{ name: "/", path: "/" }, ...parts.map((name, i) => ({ name, path: "/" + parts.slice(0, i + 1).join("/") }))];
    segments.forEach((segment, i) => {
      if (i > 0) crumbs.insertAdjacentHTML("beforeend", wfIcon("caret-right", "icon work-folder-sep"));
      const b = document.createElement("button");
      b.type = "button";
      b.className = `work-folder-crumb${i === segments.length - 1 ? " is-last" : ""}`;
      b.textContent = segment.name;
      b.addEventListener("click", () => void open(segment.path));
      crumbs.appendChild(b);
    });
    list.replaceChildren();
    if (listing.entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "work-folder-empty";
      empty.textContent = t("chat.workFolder.empty");
      list.appendChild(empty);
    }
    for (const entry of listing.entries) {
      const locked = entry.refused === "protected" || entry.refused === "no-read";
      const row = document.createElement("button");
      row.type = "button";
      row.className = `work-folder-row${locked ? " is-locked" : ""}${current?.path === entry.path ? " is-current" : ""}`;
      row.setAttribute("role", "listitem");
      row.disabled = locked;
      row.innerHTML = wfIcon(locked ? "folder-simple-lock" : "folder-simple");
      const name = document.createElement("span");
      name.className = "work-folder-row-name";
      name.textContent = entry.name;
      row.appendChild(name);
      if (locked) {
        const why = document.createElement("span");
        why.className = "work-folder-row-note";
        why.innerHTML = wfIcon("lock-simple");
        why.append(t(entry.refused === "protected" ? "chat.workFolder.protected" : "chat.workFolder.noRead"));
        row.appendChild(why);
      } else {
        row.insertAdjacentHTML("beforeend", wfIcon("caret-right", "icon work-folder-chevron"));
        row.addEventListener("click", () => void open(entry.path));
      }
      list.appendChild(row);
    }
    // The folder shown is the one "Work here" chooses: the server says if it may.
    choose.disabled = Boolean(listing.refused);
    choose.title = listing.refused ? t(`chat.workFolder.refused.${listing.refused}`) : "";
  }

  choose.addEventListener("click", async () => {
    if (!shown) return;
    choose.disabled = true;
    try {
      await saveWorkFolder(shown.path, mode);
      close();
    } catch (err) {
      showError(err.message);
      choose.disabled = false;
    }
  });

  const start = current?.path;
  void open(start ? start.replace(/\/[^/]+\/?$/, "") || "/" : null);
  up.addEventListener("click", () => shown?.parent && void open(shown.parent));
}

el("work-folder-btn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  void openWorkFolderMenu();
});
renderWorkFolderPill();
