/* ===========================================================================
   The work file of a conversation (2026-11-20, the owner's request;
   server/work-file.ts). It takes
   the place of the agent of the page, a floating window removed that day:
   the conversation keeps its own page, and the user gives it ONE file of
   their open tabs to work on —

   · from the work folder's pill, under the send box: its menu's « Travailler
     avec un fichier ouvert », a sub-menu of every file open in a tab, those
     the agent cannot take greyed with why (web/work-folder.js draws it);
   · from the strip over the send box (style B « Bandeau collé au champ »,
     chosen among three): while a split screen
     shows this conversation on one side and a file on the other, the strip
     offers that file — « Travailler dessus », or its cross for "not now".

   Chosen, the file is the session's (the pill says it, the thread keeps a
   line); every message of the send box names it to the model, and the file
   is the agent's until the turn ends: its tab is read only, reloads what the
   agent writes, and offers "Take back" then "Undo the change" (the views of
   files read fileLocksApi below, core.fileLocks).

   Loaded after app.js and web/work-folder.js, whose helpers it uses.
   =========================================================================== */

/** Phosphor glyphs, light weight. */
const WFILE_GLYPHS = {
  file: "M212.24,83.76l-56-56A6,6,0,0,0,152,26H56A14,14,0,0,0,42,40V216a14,14,0,0,0,14,14H200a14,14,0,0,0,14-14V88A6,6,0,0,0,212.24,83.76ZM158,46.48,193.52,82H158ZM200,218H56a2,2,0,0,1-2-2V40a2,2,0,0,1,2-2h90V88a6,6,0,0,0,6,6h50V216A2,2,0,0,1,200,218Zm-34-82a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,136Zm0,32a6,6,0,0,1-6,6H96a6,6,0,0,1,0-12h64A6,6,0,0,1,166,168Z",
  files: "M212.24,67.76l-40-40A6,6,0,0,0,168,26H88A14,14,0,0,0,74,40V58H56A14,14,0,0,0,42,72V216a14,14,0,0,0,14,14H168a14,14,0,0,0,14-14V198h18a14,14,0,0,0,14-14V72A6,6,0,0,0,212.24,67.76ZM170,216a2,2,0,0,1-2,2H56a2,2,0,0,1-2-2V72a2,2,0,0,1,2-2h77.51L170,106.49Zm32-32a2,2,0,0,1-2,2H182V104a6,6,0,0,0-1.76-4.24l-40-40A6,6,0,0,0,136,58H86V40a2,2,0,0,1,2-2h77.51L202,74.49Zm-60-32a6,6,0,0,1-6,6H88a6,6,0,0,1,0-12h48A6,6,0,0,1,142,152Zm0,32a6,6,0,0,1-6,6H88a6,6,0,0,1,0-12h48A6,6,0,0,1,142,184Z",
  pencil: "M225.9,74.78,181.21,30.09a14,14,0,0,0-19.8,0L38.1,153.41a13.94,13.94,0,0,0-4.1,9.9V208a14,14,0,0,0,14,14H92.69a13.94,13.94,0,0,0,9.9-4.1L225.9,94.58a14,14,0,0,0,0-19.8ZM94.1,209.41a2,2,0,0,1-1.41.59H48a2,2,0,0,1-2-2V163.31a2,2,0,0,1,.59-1.41L136,72.48,183.51,120ZM217.41,86.1,192,111.51,144.49,64,169.9,38.58a2,2,0,0,1,2.83,0l44.68,44.69a2,2,0,0,1,0,2.83Z",
  lock: "M208,82H174V56a46,46,0,0,0-92,0V82H48A14,14,0,0,0,34,96V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V96A14,14,0,0,0,208,82ZM94,56a34,34,0,0,1,68,0V82H94ZM210,208a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V96a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Z",
  x: "M204.24,195.76a6,6,0,1,1-8.48,8.48L128,136.49,60.24,204.24a6,6,0,0,1-8.48-8.48L119.51,128,51.76,60.24a6,6,0,0,1,8.48-8.48L128,119.51l67.76-67.75a6,6,0,0,1,8.48,8.48L136.49,128Z",
};

function wfileIcon(name, cls = "icon icon-sm") {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${WFILE_GLYPHS[name]}"/></g></svg>`;
}

const wfileKey = (scope, path) => `${scope}\n${path}`;
const wfileSame = (a, b) => Boolean(a && b && a.scope === b.scope && a.path === b.path);
/** A Word or Excel document is changed by the Office tools, which come with
    their competence (2026-11-14, OFFICE_SKILL_ID in src/agent-rights.ts). */
const WFILE_OFFICE_SKILL = "office-documents";
const wfileIsOffice = (ref) => /\.(docx|xlsx)$/i.test(ref?.path ?? "");

/* ---- The files of the tabs ------------------------------------------------- */

/** The file a tab shows, when its kind says it (registerTabKind's `context`):
 *  { scope, path, name }, or null. */
function fileRefOfTab(tab) {
  if (!tab) return null;
  let ctx = null;
  try {
    ctx = tabKindDef(tab.kind)?.context?.(tab) ?? null;
  } catch {
    ctx = null;
  }
  if (!ctx || typeof ctx.scope !== "string" || typeof ctx.path !== "string" || !ctx.path) return null;
  return { scope: ctx.scope, path: ctx.path, name: ctx.name || ctx.path.split("/").pop() };
}

/** Every file open in a tab of this page, in the bar's order: { tab, ref }
 *  — `ref` null for a file no agent can take (the machine's, an image). */
function localOpenFiles() {
  return state.tabs.filter((tab) => tab.kind === "file" && tab.path).map((tab) => ({ tab: tabDescriptor(tab), ref: fileRefOfTab(tab) }));
}

/** The file the other half of a split screen shows, beside the conversation
 *  this page shows — or null. In a pane, the page that holds it answers. */
function neighbourFileRef() {
  if (PANE_MODE) {
    if (state.view !== "chat") return null;
    try {
      return paneHost()?.leftFile?.(window) ?? null;
    } catch {
      return null;
    }
  }
  if (!visibleChatTab()) return null;
  return fileRefOfTab(shownSplitTab());
}

/** The files open in tabs, as the sub-menu lists them. In a pane, those of
 *  the page that holds it (the pane keeps none of its own). */
function openFileTabs() {
  if (PANE_MODE) {
    try {
      return paneHost()?.openFiles?.(window) ?? [];
    } catch {
      return [];
    }
  }
  return localOpenFiles();
}

/** Why this agent cannot take this file, or "" when it can. */
function workFileRefusal(agent, ref) {
  if (!ref) return "kind";
  if (ref.scope !== SHARE_SCOPE && ref.scope !== agent?.id) return "scope";
  if (wfileIsOffice(ref) && !(agent?.skillIds ?? []).includes(WFILE_OFFICE_SKILL)) return "office";
  return "";
}

/** Where a file lives, in words: the shared folder, an agent's folder. */
function workFilePlace(ref) {
  const dir = ref.path.split("/").slice(0, -1).join("/");
  const root = ref.scope === SHARE_SCOPE ? t("chat.workFile.share") : state.agents.find((a) => a.id === ref.scope)?.name ?? ref.scope;
  return dir ? `${root} / ${dir}` : root;
}

/* ---- Choosing ------------------------------------------------------------------ */

/** The work file of the session shown: set (a ref) or removed (null). */
async function saveWorkFile(ref) {
  const agentId = state.currentAgentId;
  const sessionId = await composerSession();
  const url = `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/work-file`;
  const result = ref ? await api(url, { method: "PUT", body: JSON.stringify({ scope: ref.scope, path: ref.path }) }) : await api(url, { method: "DELETE" });
  if (agentId !== state.currentAgentId || sessionId !== state.currentSessionId) return result.workFile ?? null;
  const before = state.workFile;
  const folderBefore = state.workFolder;
  state.workFile = result.workFile ?? null;
  // A file takes the place of the work folder (server/work-file.ts).
  if (state.workFile) state.workFolder = null;
  renderWorkFolderPill();
  if (state.workFile && folderBefore) appendWorkFolderLine(null, new Date().toISOString());
  if (before || state.workFile) {
    appendWorkFileLine(state.workFile, new Date().toISOString());
    const container = el("chat-messages");
    container.scrollTop = container.scrollHeight;
  }
  return state.workFile;
}

/** Chooses a file, the toast saying why when the server refuses it. */
function chooseWorkFile(ref) {
  void saveWorkFile(ref).catch((err) => showToast(err.message, "error"));
}

/** The entries of the sub-menu « Travailler avec un fichier ouvert »: every
 *  file open in a tab; the one beside the conversation says so; what the
 *  agent cannot take is greyed, with why. */
function workFileMenuItems() {
  const agent = state.agents.find((a) => a.id === state.currentAgentId);
  const files = openFileTabs();
  if (files.length === 0) return [{ label: t("chat.workFile.none"), iconHtml: wfileIcon("files"), disabled: true, onClick: () => {} }];
  const beside = neighbourFileRef();
  const items = [{ title: t("chat.workFile.openTabs") }];
  for (const { tab, ref } of files) {
    // A file no agent takes: the machine's, or not a text nor a document.
    const why = ref ? workFileRefusal(agent, ref) : tab.agentId === "allkin" ? "machine" : "kind";
    const current = wfileSame(ref, state.workFile);
    items.push({
      label: tab.name || tab.path.split("/").pop(),
      description: why ? t(`chat.workFile.refused.${why}`) : workFilePlace(ref),
      tab,
      iconHtml: why ? wfileIcon("lock") : undefined,
      meta: current ? t("chat.workFile.current") : wfileSame(ref, beside) ? t("chat.workFile.beside") : "",
      active: current,
      disabled: Boolean(why),
      onClick: () => {
        if (!current) chooseWorkFile(ref);
      },
    });
    // A refused file shows the padlock, not its kind.
    if (why) delete items[items.length - 1].tab;
  }
  return items;
}

/* ---- The line of the thread ------------------------------------------------------ */

/** The line a change leaves in the thread: the file chosen, or its removal. */
function appendWorkFileLine(record, timestamp) {
  const container = el("chat-messages");
  const line = document.createElement("div");
  line.className = "work-folder-line work-file-line";
  if (timestamp) line.title = new Date(timestamp).toLocaleString(I18n.locale);
  line.insertAdjacentHTML("afterbegin", wfileIcon("file"));
  const label = document.createElement("span");
  label.className = "work-folder-line-label";
  label.textContent = t(record ? "chat.workFile.line.set" : "chat.workFile.line.cleared");
  line.appendChild(label);
  if (record) {
    const name = document.createElement("b");
    name.textContent = record.name || record.path.split("/").pop();
    const where = document.createElement("span");
    where.className = "work-folder-line-path";
    where.textContent = workFilePlace(record);
    line.append(name, where);
  }
  container.appendChild(line);
  return line;
}

/* ---- The strip over the send box (style B) ---------------------------------------- */

/** The file the strip was closed for, per session: "not now" holds while the
 *  same file stays beside the same conversation. */
const workFileDismissed = new Map();

function renderWorkFileStrip() {
  const form = el("chat-form");
  if (!form) return;
  let strip = el("work-file-offer");
  const agent = state.agents?.find((a) => a.id === state.currentAgentId);
  const ref = typeof wfAvailable === "function" && wfAvailable() ? neighbourFileRef() : null;
  // One strip on the box at a time: the goal's comes first (web/goal.js); the
  // file stays in the menu of the work folder's pill.
  const offered =
    ref &&
    !(typeof goalStripShown === "function" && goalStripShown()) &&
    !workFileRefusal(agent, ref) &&
    !wfileSame(ref, state.workFile) &&
    workFileDismissed.get(state.currentSessionId) !== wfileKey(ref.scope, ref.path);
  form.classList.toggle("has-file-offer", Boolean(offered));
  if (!offered) {
    strip?.remove();
    return;
  }
  if (!strip) {
    strip = document.createElement("div");
    strip.id = "work-file-offer";
    strip.className = "work-file-offer";
    strip.setAttribute("role", "status");
    form.querySelector(".chat-composer").before(strip);
  }
  strip.replaceChildren();
  const icon = document.createElement("span");
  icon.className = "work-file-offer-icon";
  fillTabIcon(icon, { kind: "file", agentId: ref.scope, path: ref.path, name: ref.name });
  const text = document.createElement("span");
  text.className = "work-file-offer-text";
  // The name in bold, inside a sentence whose order is the language's own.
  const [before, after] = t("chat.workFile.offer", { name: "\u0000" }).split("\u0000");
  const name = document.createElement("b");
  name.textContent = ref.name;
  name.title = workFilePlace(ref);
  text.append(before ?? "", name, after ?? "");
  const go = document.createElement("button");
  go.type = "button";
  go.className = "work-file-offer-go";
  go.innerHTML = wfileIcon("pencil");
  go.append(t("chat.workFile.offerGo"));
  go.addEventListener("click", () => {
    go.disabled = true;
    void saveWorkFile(ref)
      .catch((err) => showToast(err.message, "error"))
      .finally(() => renderWorkFileStrip());
  });
  const close = document.createElement("button");
  close.type = "button";
  close.className = "work-file-offer-close";
  close.title = t("chat.workFile.offerLater");
  close.setAttribute("aria-label", t("chat.workFile.offerLater"));
  close.innerHTML = wfileIcon("x");
  close.addEventListener("click", () => {
    workFileDismissed.set(state.currentSessionId, wfileKey(ref.scope, ref.path));
    renderWorkFileStrip();
  });
  strip.append(icon, text, go, close);
}

/* ---- Before a message leaves: the file saved ------------------------------------- */

/** Saves what a tab of this page holds not saved yet of this file. */
async function flushLocalFile(ref) {
  const editor = window.Allkin?.capability?.("text-editor");
  for (const tab of state.tabs) {
    if (tab.dirty && wfileSame(fileRefOfTab(tab), ref)) await editor?.flush?.(tab);
  }
}

/** The agent reads the disk: whatever half of the screen edits the work file
 *  saves it first — this page, the pane it holds, the page that holds it. */
async function flushWorkFile(ref) {
  await flushLocalFile(ref);
  try {
    await splitPaneApi()?.flushFile?.(ref);
  } catch {
    // A pane loading: nothing typed in it yet.
  }
  try {
    await paneHost()?.flushFile?.(window, ref);
  } catch {
    // The page that holds this one, gone.
  }
}

let workFileSending = false;
el("chat-form").addEventListener(
  "submit",
  async (e) => {
    if (workFileSending || !state.workFile) return;
    const text = el("chat-input").value.trim();
    if (!text && state.pendingAttachments.length === 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    try {
      await flushWorkFile(state.workFile);
    } catch (err) {
      showToast(err.message, "ko");
      return;
    }
    workFileSending = true;
    try {
      el("chat-form").requestSubmit();
    } finally {
      workFileSending = false;
    }
  },
  true,
);

/* ---- Locks, changes, the watcher ---------------------------------------------------- */

const fileLocks = {
  /** By file: the agent holding it now. */
  locks: new Map(),
  /** The files whose last change by an agent may be undone. */
  undo: new Set(),
  listeners: new Set(),
};

/** The activity socket (app.js): a file locked, freed or changed. */
function workFileOnFileEvent(msg) {
  const key = wfileKey(msg.scope, msg.path);
  if (msg.type === "file_locked") {
    fileLocks.locks.set(key, msg);
    fileLocks.undo.delete(key);
  } else if (msg.type === "file_unlocked") {
    fileLocks.locks.delete(key);
    if (msg.changed) fileLocks.undo.add(key);
  }
  for (const listener of fileLocks.listeners) {
    try {
      listener(msg);
    } catch (err) {
      console.error("[work-file] listener:", err);
    }
  }
}

let workFileWatchedKey = "";
/** The file this page shows, for the server to tell when it changes. */
function watchShownFile(force = false) {
  const ref = fileRefOfTab(TAB_VIEWS.has(state.view) ? activeTab() : null);
  const key = ref ? wfileKey(ref.scope, ref.path) : "";
  if (!force && key === workFileWatchedKey) return;
  const ws = state.activityWs;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  workFileWatchedKey = key;
  ws.send(JSON.stringify({ type: "watch_files", files: ref ? [{ scope: ref.scope, path: ref.path }] : [] }));
}

/** The socket opened again: the locks of now, and the file watched. */
function workFileOnSocketOpen() {
  api("/api/work-file/locks")
    .then(({ locks }) => {
      fileLocks.locks.clear();
      for (const lock of locks ?? []) fileLocks.locks.set(wfileKey(lock.scope, lock.path), lock);
      for (const listener of fileLocks.listeners) listener({ type: "locks_reset" });
    })
    .catch(() => {});
  watchShownFile(true);
}

/** A window shown (app.js, activateTab): its file watched, the strip drawn
 *  again — and the pane told, its neighbour may have changed. */
function workFileOnTabShown() {
  watchShownFile();
  renderWorkFileStrip();
  if (!PANE_MODE) splitPaneApi()?.refresh?.();
}

/* ---- The API the views of files use (Allkin.core.fileLocks) ---------------------------- */

const fileLocksApi = Object.freeze({
  /** The agent holding this file now: { agentId, sessionId, since } or null. */
  lock: (scope, path) => fileLocks.locks.get(wfileKey(scope, path)) ?? null,
  /** The agent's last change of this file may be undone. */
  undoable: (scope, path) => fileLocks.undo.has(wfileKey(scope, path)),
  /** Hears file_locked, file_unlocked, file_changed (and locks_reset). Returns the way to stop. */
  onFileEvent(listener) {
    fileLocks.listeners.add(listener);
    return () => fileLocks.listeners.delete(listener);
  },
  async undo(scope, path) {
    await api("/api/work-file/undo", { method: "POST", body: JSON.stringify({ scope, path }) });
    fileLocks.undo.delete(wfileKey(scope, path));
  },
  /** Stops the agent and gives the file back. */
  async takeBack(scope, path) {
    await api("/api/work-file/release", { method: "POST", body: JSON.stringify({ scope, path }) });
  },
  agentName: (agentId) => state.agents.find((a) => a.id === agentId)?.name ?? agentId,
});

/* ---- The two halves of a split screen, told of each other ---------------------------- */

if (PANE_MODE) {
  // The page that holds this one asks: its left half changed, or it saves.
  Object.assign(window.allkinPane ?? {}, {
    refresh: () => renderWorkFileStrip(),
    flushFile: (ref) => flushLocalFile(ref),
  });
} else {
  Object.assign(window.allkinSplitHost, {
    /** The file shown in the left half, for the conversation in the pane. */
    leftFile(source) {
      if (source !== splitFrame?.contentWindow || !TAB_VIEWS.has(state.view)) return null;
      return fileRefOfTab(activeTab());
    },
    /** The files open in tabs, for the pane's sub-menu. */
    openFiles(source) {
      return source === splitFrame?.contentWindow ? localOpenFiles() : [];
    },
    /** Saves a file a tab of this page edits, for the pane's message. */
    flushFile(source, ref) {
      return source === splitFrame?.contentWindow ? flushLocalFile(ref) : Promise.resolve();
    },
  });
}
