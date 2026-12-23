/* ===========================================================================
   Shortcuts (2026-10-16): what the user keeps one click away, on every
   device — server: src/shortcuts-store.ts, one list in ~/.allkin/shortcuts.json.

   A shortcut is a web link (opened in a new tab of the browser), an element
   of Allkin (a window of the tab bar: a conversation, a page, a tool, a file —
   kept as the descriptor of a tab) or a script an agent left in its data/
   folder or in the shared folder (run by the server, its output followed
   live in a window; same runner as the file explorer's).

   Shown in three places, from one list: the Shortcuts section of the
   sidebar's Home panel, the Shortcuts widget of the home page, and the
   Shortcuts page (tab kind "shortcuts"), where they are added, edited and
   removed. Their order is made in the sidebar's list alone, by dragging a row
   (2026-11-23). A window of the tab bar joins the list from its own
   menu (right-click or long press: see tabMenuItems in app.js). A change
   made on another device arrives through the activity socket
   (`shortcuts_changed`).

   Until 2026-10-15 the favourites lived in the browser (localStorage, per
   device) and could only be windows: what a browser still holds is moved to
   the server the first time this script sees it (migrateLegacyFavorites).

   Loaded after app.js and home-widgets.js, whose functions it uses.
   =========================================================================== */

const SHORTCUTS_ICON =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="ph-light" transform="scale(0.09375)" fill="#f59e0b" stroke="none"><path d="M237.28,97.87A14.18,14.18,0,0,0,224.76,88l-60.25-4.87-23.22-56.2a14.37,14.37,0,0,0-26.58,0L91.49,83.11,31.24,88a14.18,14.18,0,0,0-12.52,9.89A14.43,14.43,0,0,0,23,113.32L69,152.93l-14,59.25a14.4,14.4,0,0,0,5.59,15,14.1,14.1,0,0,0,15.91.6L128,196.12l51.58,31.71a14.1,14.1,0,0,0,15.91-.6,14.4,14.4,0,0,0,5.59-15l-14-59.25L233,113.32A14.43,14.43,0,0,0,237.28,97.87Zm-12.14,6.37-48.69,42a6,6,0,0,0-1.92,5.92l14.88,62.79a2.35,2.35,0,0,1-.95,2.57,2.24,2.24,0,0,1-2.6.1L131.14,184a6,6,0,0,0-6.28,0L70.14,217.61a2.24,2.24,0,0,1-2.6-.1,2.35,2.35,0,0,1-1-2.57l14.88-62.79a6,6,0,0,0-1.92-5.92l-48.69-42a2.37,2.37,0,0,1-.73-2.65,2.28,2.28,0,0,1,2.07-1.65l63.92-5.16a6,6,0,0,0,5.06-3.69l24.63-59.6a2.35,2.35,0,0,1,4.38,0l24.63,59.6a6,6,0,0,0,5.06,3.69l63.92,5.16a2.28,2.28,0,0,1,2.07,1.65A2.37,2.37,0,0,1,225.14,104.24Z"/></g><g class="ph-duo" transform="scale(0.09375)" fill="#f59e0b" stroke="none"><path d="M234.29,114.85l-45,38.83L203,211.75a16.4,16.4,0,0,1-24.5,17.82L128,198.49,77.47,229.57A16.4,16.4,0,0,1,53,211.75l13.76-58.07-45-38.83A16.46,16.46,0,0,1,31.08,86l59-4.76,22.76-55.08a16.36,16.36,0,0,1,30.27,0l22.75,55.08,59,4.76a16.46,16.46,0,0,1,9.37,28.86Z" opacity="0.2"/><path d="M239.18,97.26A16.38,16.38,0,0,0,224.92,86l-59-4.76L143.14,26.15a16.36,16.36,0,0,0-30.27,0L90.11,81.23,31.08,86a16.46,16.46,0,0,0-9.37,28.86l45,38.83L53,211.75a16.38,16.38,0,0,0,24.5,17.82L128,198.49l50.53,31.08A16.4,16.4,0,0,0,203,211.75l-13.76-58.07,45-38.83A16.43,16.43,0,0,0,239.18,97.26Zm-15.34,5.47-48.7,42a8,8,0,0,0-2.56,7.91l14.88,62.8a.37.37,0,0,1-.17.48c-.18.14-.23.11-.38,0l-54.72-33.65a8,8,0,0,0-8.38,0L69.09,215.94c-.15.09-.19.12-.38,0a.37.37,0,0,1-.17-.48l14.88-62.8a8,8,0,0,0-2.56-7.91l-48.7-42c-.12-.1-.23-.19-.13-.5s.18-.27.33-.29l63.92-5.16A8,8,0,0,0,103,91.86l24.62-59.61c.08-.17.11-.25.35-.25s.27.08.35.25L153,91.86a8,8,0,0,0,6.75,4.92l63.92,5.16c.15,0,.24,0,.33.29S224,102.63,223.84,102.73Z"/></g></svg>';

const LEGACY_FAVORITES_KEY = "allkin.favorites.v1";
const SHORTCUT_KINDS = ["link", "tab", "script"];
/* The sections of the page (2026-10-28, asked by the owner: « Dans Allkin »
   mixed everything): what a shortcut leads to — a site, a conversation, an
   agent's page, a file or a folder, a tool, a page of Allkin, a script. */
const SHORTCUT_SECTIONS = ["link", "conversation", "agent", "files", "tool", "page", "script"];
const SHORTCUT_FOLDER_KINDS = new Set(["files", "explorer"]);
const SHORTCUT_FILE_KINDS = new Set(["file", "viewer", "image-editor"]);
/** The windows that are pages of Allkin itself; any other kind (a tool's page,
 *  a window a tool registers) is a tool. "journal" is the page merged into
 *  System on 2026-10-26. */
const SHORTCUT_PAGE_KINDS = new Set(["overview", "services", "cron", "action", "usage", "help", "system", "plugins", "skills", "shortcuts", "missions", "mission", "journal"]);
/** How much of a script the editor shows before one saves. */
const SCRIPT_PREVIEW_MAX = 6000;

const shortcutsState = {
  /** The list, in the order the user keeps (GET /api/shortcuts). */
  list: [],
  loaded: false,
  error: "",
  /** The request in flight, so that two callers share it. */
  loading: null,
  query: "",
  /** The scripts the folders hold, read once per editor opened. */
  scripts: null,
  /** The run window open, if any. */
  run: null,
};

function openShortcutsView() {
  openTab(null, "shortcuts");
}

window.Allkin.registerTabKind("shortcuts", {
  panels: ["shortcuts-view"],
  icon: SHORTCUTS_ICON,
  label: () => t("nav.shortcuts"),
  scroller: () => el("shortcuts-view"),
  activate: () => {
    renderShortcutsPage();
    void loadShortcuts();
  },
});

/* ---- Loading ---- */

/** Reads the list; the three places that show it are drawn again. */
function loadShortcuts() {
  if (shortcutsState.loading) return shortcutsState.loading;
  shortcutsState.loading = (async () => {
    try {
      const { shortcuts } = await api("/api/shortcuts");
      shortcutsState.list = shortcuts;
      shortcutsState.loaded = true;
      shortcutsState.error = "";
      await migrateLegacyFavorites();
    } catch (err) {
      shortcutsState.error = err.message;
    } finally {
      shortcutsState.loading = null;
    }
    renderShortcutsEverywhere();
  })();
  return shortcutsState.loading;
}

/** The favourites a browser kept before 2026-10-16 join the server's list,
 *  once: each window not there yet is added, then the browser forgets them.
 *  Kept for a later visit when the server cannot be reached meanwhile. */
async function migrateLegacyFavorites() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(LEGACY_FAVORITES_KEY) ?? "null");
  } catch {
    return;
  }
  if (!Array.isArray(saved)) return;
  for (const entry of saved) {
    if (!entry || typeof entry.kind !== "string") continue;
    const tab = { agentId: entry.agentId ?? null, kind: entry.kind, path: entry.path ?? null, name: typeof entry.name === "string" ? entry.name : "" };
    if (tabShortcutOf(tab)) continue;
    try {
      const { shortcut } = await api("/api/shortcuts", {
        method: "POST",
        body: JSON.stringify({ kind: "tab", name: typeof entry.label === "string" ? entry.label : "", tab }),
      });
      rememberShortcut(shortcut);
    } catch (err) {
      // Refused (already there, a window the server does not take): dropped.
      // No answer at all: the browser keeps them for the next visit.
      if (err.status) continue;
      return;
    }
  }
  try {
    localStorage.removeItem(LEGACY_FAVORITES_KEY);
  } catch {
    // Storage unavailable: nothing to forget.
  }
}

/* ---- What a shortcut is ---- */

const shortcutTabKey = (tab) => `${tab.agentId ?? ""}|${tab.kind}|${tab.path ?? ""}`;

/** The shortcut of this window, if any (the descriptor of a tab). */
function tabShortcutOf(tab) {
  const key = shortcutTabKey(tab);
  return shortcutsState.list.find((s) => s.kind === "tab" && s.tab && shortcutTabKey(s.tab) === key) ?? null;
}

/** The shortcut that runs this script, if any. */
function scriptShortcutOf(agentId, path) {
  return shortcutsState.list.find((s) => s.kind === "script" && s.script && s.script.agentId === agentId && s.script.path === path) ?? null;
}

/** A window that carries a place in a folder: its path says where. */
const tabKindHasFilePath = (kind) => kind !== "plugin-web" && (TAB_KINDS_BY_PATH.has(kind) || kind === "files" || kind === "explorer");

const shortcutBasename = (path) => String(path ?? "").split("/").filter(Boolean).pop() ?? "";

/** The name of the folder a script is in: an agent's, or the shared one. */
function shortcutScopeName(agentId) {
  if (agentId === SHARE_SCOPE) return t("shortcuts.share");
  return state.agents.find((a) => a.id === agentId)?.name ?? agentId;
}

/** The label shown: the user's, else what the thing is called. */
function shortcutLabel(s) {
  if (s.name) return s.name;
  if (s.kind === "tab" && s.tab) return tabLabel(s.tab);
  if (s.kind === "script" && s.script) return shortcutBasename(s.script.path);
  return s.url ?? "";
}

/** The second line: where it leads. */
function shortcutDetail(s) {
  if (s.kind === "link") return s.url ?? "";
  if (s.kind === "script" && s.script) return `${shortcutScopeName(s.script.agentId)} · ${s.script.path}`;
  if (s.kind === "tab" && s.tab) {
    const agent = s.tab.agentId && s.tab.agentId !== SHARE_SCOPE ? state.agents.find((a) => a.id === s.tab.agentId) : null;
    const parts = [];
    if (agent && !AGENT_FACE_KINDS.has(s.tab.kind)) parts.push(agent.name);
    else if (s.tab.agentId === SHARE_SCOPE) parts.push(t("shortcuts.share"));
    else if (s.tab.agentId === ALLKIN_SCOPE) parts.push(t("tabs.group.explorer"));
    parts.push(s.tab.path && tabKindHasFilePath(s.tab.kind) ? s.tab.path : tabLabel(s.tab));
    return parts.join(" · ");
  }
  return "";
}

/** Why a shortcut cannot be used now: its agent is gone, its tool is not
 *  installed. Empty when it can. */
function shortcutProblem(s) {
  if (s.kind === "tab" && s.tab) {
    if (!TAB_VIEWS.has(s.tab.kind)) return t("shortcuts.toolGone");
    if (!tabAgentExists(s.tab.agentId)) return t("shortcuts.agentGone");
  }
  if (s.kind === "script" && s.script && !tabAgentExists(s.script.agentId)) return t("shortcuts.agentGone");
  return "";
}

/** The host of a link, without "www.": what its tile says under its name. */
function shortcutHost(s) {
  try {
    return new URL(s.url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The address of a shortcut's picture — the one the user framed, else its
 *  site's icon (src/shortcut-pictures.ts) —, or "" when it has none. The stamp
 *  changes with the picture: the address never serves two pictures. */
function shortcutPictureUrl(s) {
  const stamp = s.picture || (typeof s.favicon === "string" ? s.favicon : "");
  return stamp ? `/api/shortcuts/${encodeURIComponent(s.id)}/picture?v=${encodeURIComponent(stamp)}` : "";
}

/** The icon of a shortcut, on a tile as in a list (2026-10-22, the Mosaïque):
 *  its picture — chosen and framed, or its site's icon —, else a letter on
 *  the hue of its site for a link, the window's icon or its agent's picture
 *  for an element of Allkin, a terminal for a script. */
function renderShortcutIcon(icon, s) {
  icon.classList.remove("is-avatar", "is-letter", "sc-pic-picture", "sc-pic-letter", "sc-pic-glyph", "sc-pic-script", "is-favicon", "is-small");
  icon.style.backgroundImage = "";
  icon.style.backgroundColor = "";
  icon.style.removeProperty("--avatar-color");
  icon.replaceChildren();
  const url = shortcutPictureUrl(s);
  if (url) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    // A picture that does not come gives way to the icon of its kind.
    img.addEventListener("error", () => renderShortcutIcon(icon, { ...s, picture: undefined, favicon: false }), { once: true });
    // A site's icon sits on a light ground; a small one (16 or 32 px) is
    // shown at its scale rather than blown up.
    const favicon = !s.picture;
    if (favicon) img.addEventListener("load", () => icon.classList.toggle("is-small", img.naturalWidth < 64), { once: true });
    img.src = url;
    icon.classList.add("sc-pic-picture");
    icon.classList.toggle("is-favicon", favicon);
    icon.appendChild(img);
    return;
  }
  if (s.kind === "tab" && s.tab) {
    const agent = AGENT_FACE_KINDS.has(s.tab.kind) && state.agents.find((a) => a.id === s.tab.agentId);
    if (agent) {
      renderTabRowAvatar(icon, agent);
      return;
    }
    // A constant of app.js / a tool, never something a user typed.
    icon.classList.add("sc-pic-glyph");
    icon.innerHTML = TAB_ICONS[s.tab.kind] ?? SHORTCUTS_ICON;
    return;
  }
  if (s.kind === "link") {
    icon.classList.add("sc-pic-letter");
    icon.style.setProperty("--avatar-color", `hsl(${avatarHue(shortcutHost(s) || s.id)}, 62%, 52%)`);
    icon.textContent = (shortcutLabel(s) || shortcutHost(s) || "?").trim().charAt(0).toUpperCase();
    return;
  }
  icon.classList.add("sc-pic-script");
  icon.innerHTML = categoryIconSvg({ icon: "terminal-window" }, "icon icon-sm");
}

/** How a script last went, for its tile and its row: `state` is ok, bad, run
 *  (running now) or idle (never run, or stopped). */
function shortcutRunState(s) {
  if (s.kind !== "script") return null;
  if (s.running) return { state: "run", text: t("shortcuts.runs.now") };
  const run = s.lastRun;
  if (!run) return { state: "idle", text: t("shortcuts.runs.never") };
  const when = formatRelativeTime(run.at);
  if (run.outcome === "ok") return { state: "ok", text: t("shortcuts.runs.ok", { when }) };
  if (run.outcome === "stopped") return { state: "idle", text: t("shortcuts.runs.stopped", { when }) };
  return {
    state: "bad",
    text: run.exitCode === null || run.exitCode === undefined ? t("shortcuts.runs.failed", { when }) : t("shortcuts.runs.failedCode", { when, code: run.exitCode }),
  };
}

/** The line under a tile's name: where a link leads, what an element is,
 *  how a script last went — or why the shortcut cannot be used now. */
function shortcutTileSub(s) {
  const problem = shortcutProblem(s);
  if (problem) return problem;
  if (s.kind === "link") return shortcutHost(s) || s.url || "";
  if (s.kind === "script") return shortcutRunState(s).text;
  const detail = shortcutDetail(s);
  if (detail && detail !== shortcutLabel(s)) return detail;
  // What the window is, when its name says it all already.
  const kind = s.tab?.kind;
  if (kind === "chat") return t("shortcuts.sub.conversation");
  if (kind === "history") return t("shortcuts.sub.history");
  if (kind === "profile") return t("shortcuts.sub.profile");
  return shortcutSection(s) === "tool" ? t("shortcuts.sub.tool") : t("shortcuts.sub.page");
}

/* ---- The arrangement (2026-10-22) ----
   One preference for the page, the sidebar and the home page alike
   (`shortcutsView` in src/preferences.ts): grouped by section or in one set,
   in the user's own order or by name. That order is made in the sidebar's
   list, a row dragged into place, and nowhere else (2026-11-23, the owner:
   the page is never arranged by hand).
   `group: "kind"` is the value saved for « by section » since the first
   sections, which were the three kinds. */
const SHORTCUTS_VIEW_DEFAULT = { group: "kind", sort: "custom" };

/** The section of a shortcut: one of SHORTCUT_SECTIONS. */
function shortcutSection(s) {
  if (s.kind !== "tab") return s.kind;
  const kind = s.tab?.kind;
  if (kind === "chat" || kind === "history") return "conversation";
  if (kind === "profile") return "agent";
  if (SHORTCUT_FOLDER_KINDS.has(kind) || SHORTCUT_FILE_KINDS.has(kind)) return "files";
  return SHORTCUT_PAGE_KINDS.has(kind) ? "page" : "tool";
}

function shortcutsView() {
  return { ...SHORTCUTS_VIEW_DEFAULT, ...(currentPreferences.shortcutsView ?? {}) };
}

/** The shortcuts as the arrangement puts them: [{ section, items }], one
 *  group per section that has some (section null for one set). */
function arrangedShortcuts(list = shortcutsState.list) {
  const view = shortcutsView();
  const items = view.sort === "name" ? [...list].sort((a, b) => shortcutLabel(a).localeCompare(shortcutLabel(b), I18n.locale, { sensitivity: "base" })) : [...list];
  if (view.group !== "kind") return items.length ? [{ section: null, items }] : [];
  return SHORTCUT_SECTIONS.map((section) => ({ section, items: items.filter((s) => shortcutSection(s) === section) })).filter((group) => group.items.length);
}

/** The shortcuts in the order they are shown. */
function shortcutsInOrder() {
  return arrangedShortcuts().flatMap((group) => group.items);
}

/** Saves the arrangement: drawn at once, kept on the server for every device. */
async function saveShortcutsView(patch) {
  const view = { ...shortcutsView(), ...patch };
  currentPreferences = { ...currentPreferences, shortcutsView: view };
  renderShortcutsEverywhere();
  try {
    const saved = await api("/api/settings", { method: "PUT", body: JSON.stringify({ preferences: { shortcutsView: view } }) });
    renderPreferences(saved.preferences);
  } catch (err) {
    showToast(t("common.notSaved", { error: err.message }), "ko");
    void loadPreferences();
  }
}

/** The menu "Organize" of the page's bar: how to group, how to order. */
function openShortcutsOrganizeMenu(anchor, event = null) {
  event?.stopPropagation();
  const view = shortcutsView();
  const choice = (label, on, patch) => ({ label, active: on, onClick: () => void saveShortcutsView(patch) });
  openHubMenu(
    anchor,
    [
      choice(t("shortcuts.organize.byKind"), view.group === "kind", { group: "kind" }),
      choice(t("shortcuts.organize.together"), view.group === "none", { group: "none" }),
      "sep",
      choice(t("shortcuts.organize.custom"), view.sort === "custom", { sort: "custom" }),
      choice(t("shortcuts.organize.name"), view.sort === "name", { sort: "name" }),
    ],
    { choice: true, label: t("shortcuts.organize") },
  );
}

/** What a click does: the page in a new tab, the window, the script. */
function activateShortcut(s) {
  if (shortcutProblem(s)) return;
  if (s.kind === "link") {
    window.open(s.url, "_blank", "noopener,noreferrer");
    return;
  }
  if (s.kind === "tab" && s.tab) {
    // A window one of a kind (the Files tab of an agent, the explorer of
    // ~/.allkin) is reused where it is: the shortcut's place is put on it
    // first, and its activation reads it there.
    const open = findTab(s.tab.agentId, s.tab.kind, s.tab.path);
    const moved = open && !TAB_KINDS_BY_PATH.has(s.tab.kind) && s.tab.path !== null && (open.path ?? null) !== s.tab.path;
    if (moved) {
      open.path = s.tab.path;
      open.name = s.tab.name;
    }
    // Activating a window runs its `activate` even when it is already in front.
    openTab(s.tab.agentId, s.tab.kind, { path: s.tab.path, name: s.tab.name });
    return;
  }
  // A script that runs already shows that run — its output, Stop — rather
  // than starting another one.
  if (s.kind === "script") {
    if (s.running) void openShortcutRuns(s);
    else openShortcutRun(s);
  }
}

const shortcutActionLabel = (s) => (s.kind === "script" ? t("shortcuts.run") : t("shortcuts.open"));

/** The menu of a shortcut, wherever it is shown. `order`: the sidebar's list
 *  alone, where the order is made — Move before / Move after are what a
 *  finger and the keyboard have in place of the drag. */
function shortcutMenuItems(s, { order = false } = {}) {
  // Moving is in the order shown, inside the group of the shortcut — and only
  // while the user's own order is the one shown.
  const group = arrangedShortcuts().find((g) => g.items.includes(s))?.items ?? [];
  const index = group.indexOf(s);
  const movable = order && shortcutsView().sort === "custom";
  return [
    { label: shortcutActionLabel(s), icon: s.kind === "script" ? "play" : "open", disabled: Boolean(shortcutProblem(s)), onClick: () => activateShortcut(s) },
    s.kind === "script" ? { label: t("shortcuts.runs.open"), icon: "history", onClick: () => void openShortcutRuns(s) } : null,
    { label: t("shortcuts.edit"), icon: "edit", onClick: () => openShortcutEditor(s) },
    s.kind === "link" ? { label: t("shortcuts.favicon.reload"), icon: "restart", onClick: () => void reloadShortcutFavicon(s) } : null,
    s.kind === "tab" && s.tab && !shortcutProblem(s) ? workspaceMenuItem(s.tab) : null,
    movable ? "sep" : null,
    movable ? { label: t("shortcuts.before"), icon: "up", disabled: index <= 0, onClick: () => void moveShortcut(s, -1) } : null,
    movable ? { label: t("shortcuts.after"), icon: "down", disabled: index < 0 || index >= group.length - 1, onClick: () => void moveShortcut(s, 1) } : null,
    "sep",
    { label: t("shortcuts.remove"), icon: "trash", danger: true, onClick: () => void removeShortcut(s) },
  ];
}

/** Looks for the site's icon again: the list comes back with it. */
async function reloadShortcutFavicon(s) {
  try {
    await api(`/api/shortcuts/${encodeURIComponent(s.id)}/favicon`, { method: "POST" });
    showToast(t("shortcuts.favicon.looking"));
  } catch (err) {
    showToast(err.message, "ko");
  }
}

/* ---- Changes ---- */

/** Keeps a shortcut the server answered with: in place of the one of the
 *  same id, or at the end. The server pushes the whole list before it
 *  answers (`shortcuts_changed`), so the shortcut may be there already. */
function rememberShortcut(shortcut) {
  const index = shortcutsState.list.findIndex((s) => s.id === shortcut.id);
  if (index >= 0) shortcutsState.list[index] = shortcut;
  else shortcutsState.list.push(shortcut);
  shortcutsState.loaded = true;
}

/** The list as the server last gave it: what every change answers with, and
 *  what another device's change pushes (`shortcuts_changed`). */
function applyShortcuts(shortcuts) {
  shortcutsState.list = shortcuts;
  shortcutsState.loaded = true;
  renderShortcutsEverywhere();
}

function handleShortcutsPush(msg) {
  if (Array.isArray(msg.shortcuts)) applyShortcuts(msg.shortcuts);
}

/** Adds the window to the shortcuts, or takes it out: what the menu of a
 *  tab, of an agent, of a window of the Workspace panel, of a file of the
 *  explorer calls. `name`: a label of its own (a folder, whose window is
 *  named after the agent); empty follows the window's. */
async function toggleTabShortcut(tab, { name = "" } = {}) {
  const existing = tabShortcutOf(tab);
  try {
    if (existing) {
      await api(`/api/shortcuts/${encodeURIComponent(existing.id)}`, { method: "DELETE" });
      shortcutsState.list = shortcutsState.list.filter((s) => s.id !== existing.id);
      showToast(t("shortcuts.removed", { name: shortcutLabel(existing) }));
    } else {
      const { shortcut } = await api("/api/shortcuts", {
        method: "POST",
        body: JSON.stringify({ kind: "tab", name, tab: { agentId: tab.agentId ?? null, kind: tab.kind, path: tab.path ?? null, name: tab.name ?? "" } }),
      });
      rememberShortcut(shortcut);
      showToast(t("shortcuts.added", { name: shortcutLabel(shortcut) }));
    }
  } catch (err) {
    showToast(err.message, "ko");
  }
  renderShortcutsEverywhere();
}

/** Adds a shortcut that runs this script (a file of an agent's folder or of
 *  the shared one), or takes it out: what the explorer's menu calls. */
async function toggleScriptShortcut(agentId, path, name = "") {
  const existing = scriptShortcutOf(agentId, path);
  try {
    if (existing) {
      await api(`/api/shortcuts/${encodeURIComponent(existing.id)}`, { method: "DELETE" });
      shortcutsState.list = shortcutsState.list.filter((s) => s.id !== existing.id);
      showToast(t("shortcuts.removed", { name: shortcutLabel(existing) }));
    } else {
      const { shortcut } = await api("/api/shortcuts", {
        method: "POST",
        body: JSON.stringify({ kind: "script", name: name || shortcutBasename(path), script: { agentId, path } }),
      });
      rememberShortcut(shortcut);
      showToast(t("shortcuts.added", { name: shortcutLabel(shortcut) }));
    }
  } catch (err) {
    showToast(err.message, "ko");
  }
  renderShortcutsEverywhere();
}

async function removeShortcut(s) {
  const ok = await appConfirm({
    title: t("shortcuts.remove.title", { name: shortcutLabel(s) }),
    text: t("shortcuts.remove.text"),
    okLabel: t("common.remove"),
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/shortcuts/${encodeURIComponent(s.id)}`, { method: "DELETE" });
    shortcutsState.list = shortcutsState.list.filter((other) => other.id !== s.id);
    showToast(t("shortcuts.removed", { name: shortcutLabel(s) }));
  } catch (err) {
    showToast(err.message, "ko");
  }
  renderShortcutsEverywhere();
}

/** One place earlier or later, among the shortcuts of its group as shown. */
async function moveShortcut(s, delta) {
  const group = arrangedShortcuts().find((g) => g.items.includes(s))?.items ?? [];
  const neighbor = group[group.indexOf(s) + delta];
  if (neighbor) await placeShortcut(s.id, neighbor.id, delta > 0);
}

/** Puts a shortcut before (or after) another one in the user's own order:
 *  drawn at once, then kept by the server, which pushes the list. */
async function placeShortcut(id, targetId, after) {
  if (id === targetId) return;
  const ids = shortcutsState.list.map((other) => other.id).filter((other) => other !== id);
  const at = ids.indexOf(targetId);
  if (at < 0) return;
  ids.splice(after ? at + 1 : at, 0, id);
  const byId = new Map(shortcutsState.list.map((other) => [other.id, other]));
  shortcutsState.list = ids.map((other) => byId.get(other)).filter(Boolean);
  renderShortcutsEverywhere();
  try {
    const { shortcuts } = await api("/api/shortcuts/order", { method: "PUT", body: JSON.stringify({ ids }) });
    applyShortcuts(shortcuts);
  } catch (err) {
    showToast(err.message, "ko");
    void loadShortcuts();
  }
}

/** An agent renamed takes a new id: the list in memory follows at once (the
 *  server's copy is moved by agent-rename.ts and pushed afterwards). */
function migrateRenamedAgentInShortcuts(from, to) {
  for (const s of shortcutsState.list) {
    if (s.tab?.agentId === from) s.tab.agentId = to;
    if (s.script?.agentId === from) s.script.agentId = to;
  }
}

/* ---- The three places ---- */

function renderShortcutsEverywhere() {
  renderSidebarShortcuts();
  renderHomeShortcuts();
  if (state.view === "shortcuts") renderShortcutsPage();
}

/** Opens the menu of a shortcut where it is, from a right click or a long press. */
function bindShortcutMenu(node, s, options = {}) {
  const menu = (at) => openHubMenu(node, shortcutMenuItems(s, options), { at });
  node.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    menu({ x: e.clientX, y: e.clientY });
  });
  bindLongPress(node, (touch) => menu({ x: touch.clientX, y: touch.clientY }));
}

/** The dot of a script that runs, last succeeded or last failed. */
function shortcutDot(s) {
  const run = shortcutRunState(s);
  if (!run || run.state === "idle") return null;
  const dot = document.createElement("span");
  dot.className = `sc-dot is-${run.state}`;
  dot.title = run.text;
  return dot;
}

/** The Shortcuts section of the sidebar's Home panel: rows one clicks, in the
 *  arrangement of the page, with the same icons — and, arranged by section,
 *  the name of each section above its rows (2026-11-23, the owner: a row is
 *  dragged inside its section, which must then be seen). */
function renderSidebarShortcuts() {
  const list = el("sm-shortcuts");
  if (!list) return;
  // The rows are built again: a drag under way has lost its row.
  cancelSidebarShortcutDrag();
  list.replaceChildren();
  el("sm-shortcuts-empty").classList.toggle("hidden", shortcutsState.list.length > 0);
  // Dragging follows the user's own order: not while sorted by name.
  const draggable = shortcutsView().sort === "custom" && shortcutsState.list.length > 1;
  const groups = arrangedShortcuts();
  // Under a section's name, its rows are set in.
  list.classList.toggle("is-sectioned", groups.some((group) => group.section));
  for (const group of groups) {
    if (group.section) {
      const head = document.createElement("div");
      head.className = "sm-sub-label";
      head.textContent = t(`shortcuts.section.${group.section}`);
      list.appendChild(head);
    }
    for (const s of group.items) list.appendChild(sidebarShortcutRow(s, draggable));
  }
}

/** One row of the sidebar's list: the icon, the name, the dot of a script. */
function sidebarShortcutRow(s, draggable) {
  const row = document.createElement("div");
  row.className = "tab-row";
  row.dataset.shortcutId = s.id;
  const main = document.createElement("button");
  main.type = "button";
  main.className = "tab-row-main";
  const icon = document.createElement("span");
  icon.className = "tab-row-icon sc-pic";
  renderShortcutIcon(icon, s);
  const name = document.createElement("span");
  name.className = "tab-row-name";
  name.textContent = shortcutLabel(s);
  main.append(icon, name);
  const dot = shortcutDot(s);
  if (dot) main.appendChild(dot);
  const problem = shortcutProblem(s);
  main.title = problem || shortcutDetail(s) || shortcutLabel(s);
  main.disabled = Boolean(problem);
  main.addEventListener("click", () => {
    // The click that ends a drag opens nothing.
    if (row.dataset.dragged) return;
    activateShortcut(s);
  });
  bindShortcutMenu(row, s, { order: true });
  if (draggable) bindSidebarShortcutDrag(row, s);
  row.appendChild(main);
  return row;
}

/* ---- The order: dragged in the sidebar's list, nowhere else (2026-11-23) ----
   Press a row and move it up or down: past a few pixels the row follows the
   pointer and its neighbours slide aside (a transform — the list is not
   touched during the drag, like the tabs of the header); released, the list
   takes the order shown (`PUT /api/shortcuts/order`). Grouped by section, a
   shortcut moves among those of its own section, under the section's name. Not with a finger, which scrolls the list and has the row's menu
   (Move before, Move after); not while the list is sorted by name. */
let sidebarShortcutDrag = null;

function bindSidebarShortcutDrag(row, s) {
  row.classList.add("is-sortable");
  row.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.pointerType === "touch" || sidebarShortcutDrag) return;
    const drag = { row, id: s.id, pointerId: e.pointerId, startY: e.clientY, moved: false, target: -1, others: [] };
    // Followed on the document: a quick move leaves a row before the drag starts.
    drag.onMove = (ev) => moveSidebarShortcutDrag(drag, ev);
    drag.onEnd = (ev) => {
      if (ev.pointerId === drag.pointerId) endSidebarShortcutDrag(true);
    };
    document.addEventListener("pointermove", drag.onMove);
    document.addEventListener("pointerup", drag.onEnd);
    document.addEventListener("pointercancel", drag.onEnd);
    sidebarShortcutDrag = drag;
  });
}

function moveSidebarShortcutDrag(drag, e) {
  if (drag !== sidebarShortcutDrag || e.pointerId !== drag.pointerId) return;
  const list = el("sm-shortcuts");
  if (!drag.moved) {
    if (Math.abs(e.clientY - drag.startY) < 6) return;
    const dragged = shortcutsState.list.find((other) => other.id === drag.id);
    if (!dragged || !list?.contains(drag.row)) return endSidebarShortcutDrag(false);
    drag.moved = true;
    closeHubMenu();
    // The rows it may move among, as laid out at the start: the reference for
    // the whole drag.
    const section = shortcutsView().group === "kind" ? shortcutSection(dragged) : null;
    const byId = new Map(shortcutsState.list.map((other) => [other.id, other]));
    const group = [...list.querySelectorAll(".tab-row")].filter((node) => {
      const other = byId.get(node.dataset.shortcutId);
      return other && (section === null || shortcutSection(other) === section);
    });
    const box = drag.row.getBoundingClientRect();
    drag.height = box.height;
    drag.top = box.top;
    drag.grab = drag.startY - box.top;
    drag.others = group.filter((node) => node !== drag.row).map((node) => ({ node, box: node.getBoundingClientRect() }));
    drag.position = drag.others.filter((o) => o.box.top < box.top).length;
    drag.target = drag.position;
    drag.bounds = { top: group[0].getBoundingClientRect().top, bottom: group[group.length - 1].getBoundingClientRect().bottom };
    drag.row.classList.add("is-dragging");
    list.classList.add("is-reordering");
  }
  e.preventDefault();
  const wanted = Math.min(Math.max(e.clientY - drag.grab, drag.bounds.top), drag.bounds.bottom - drag.height);
  drag.row.style.transform = `translateY(${wanted - drag.top}px)`;
  // Where the row would land: the nearest place of its group, whose rows are
  // of one height and touch (counting the middles of the others stopped one
  // place short of the last, where the row is held by the group's foot).
  const target = Math.min(Math.max(Math.round((wanted - drag.bounds.top) / drag.height), 0), drag.others.length);
  if (target === drag.target) return;
  drag.target = target;
  // The rows between the old and the new place slide by the height of the
  // dragged one, the others stay.
  drag.others.forEach((other, i) => {
    let shift = 0;
    if (i >= target && i < drag.position) shift = drag.height;
    else if (i < target && i >= drag.position) shift = -drag.height;
    other.node.style.transform = shift ? `translateY(${shift}px)` : "";
  });
}

/** Ends the drag: `commit` keeps the order shown, else everything goes back. */
function endSidebarShortcutDrag(commit) {
  const drag = sidebarShortcutDrag;
  if (!drag) return;
  sidebarShortcutDrag = null;
  document.removeEventListener("pointermove", drag.onMove);
  document.removeEventListener("pointerup", drag.onEnd);
  document.removeEventListener("pointercancel", drag.onEnd);
  if (!drag.moved) return;
  drag.row.classList.remove("is-dragging");
  drag.row.style.transform = "";
  for (const other of drag.others) other.node.style.transform = "";
  el("sm-shortcuts")?.classList.remove("is-reordering");
  // The click that follows the release, when it lands on the row itself.
  drag.row.dataset.dragged = "1";
  setTimeout(() => delete drag.row.dataset.dragged, 0);
  if (!commit || drag.target === drag.position || !drag.others.length) return;
  const last = drag.target >= drag.others.length;
  const neighbour = drag.others[last ? drag.others.length - 1 : drag.target].node.dataset.shortcutId;
  void placeShortcut(drag.id, neighbour, last);
}

function cancelSidebarShortcutDrag() {
  endSidebarShortcutDrag(false);
}

/** The Shortcuts widget of the home page: small tiles, in the arrangement of
 *  the page. Drawn again at each probe of the home page: a shortcut added
 *  from another window must be there on return. */
function renderHomeShortcuts() {
  const list = el("home-shortcut-list");
  if (!list) return;
  list.replaceChildren();
  el("home-shortcut-empty").classList.toggle("hidden", shortcutsState.list.length > 0);
  for (const s of shortcutsInOrder()) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "home-shortcut";
    const icon = document.createElement("span");
    icon.className = "sc-pic";
    renderShortcutIcon(icon, s);
    const label = document.createElement("span");
    label.className = "home-shortcut-label";
    label.textContent = shortcutLabel(s);
    button.append(icon, label);
    const dot = shortcutDot(s);
    if (dot) button.appendChild(dot);
    const problem = shortcutProblem(s);
    button.title = problem || shortcutTileSub(s) || shortcutLabel(s);
    button.disabled = Boolean(problem);
    button.addEventListener("click", () => activateShortcut(s));
    bindShortcutMenu(button, s);
    list.appendChild(button);
  }
}

/* ---- The page: tiles (2026-12-22) ----
   The drawing of the Missions, Services and Integrations pages (bands of
   pills from 2026-11-18 to then): the title, the count, the search,
   "Organize" and "Add" in the head, then a section per kind of thing — one
   without a name when they are together —, each shortcut a tile: its icon, its
   name and one line, where it leads or how a script last went, behind its
   dot. **The page is never arranged by hand** (2026-11-23): no tile is
   dragged, no menu moves one — the order is the one made in the sidebar's
   list. The right click or a long press gives the menu of a tile, **the
   pencil at its right end opens its editor**. */

function renderShortcutsPage() {
  const container = el("shortcuts-list");
  if (!container) return;
  const errorEl = el("shortcuts-error");
  errorEl.textContent = shortcutsState.error;
  errorEl.classList.toggle("hidden", !shortcutsState.error);
  const total = shortcutsState.list.length;
  el("shortcuts-count").innerHTML = shortcutsState.loaded ? tn("shortcuts.count", total, { count: `<b>${total}</b>` }) : "";
  if (!shortcutsState.loaded) {
    if (!shortcutsState.error) hubSkeletons(container, 3);
    return;
  }
  const query = shortcutsState.query.trim();
  const shown = shortcutsState.list.filter((s) =>
    hubMatches(query, shortcutLabel(s), shortcutDetail(s), t(`shortcuts.kind.${s.kind}`), t(`shortcuts.section.${shortcutSection(s)}`)),
  );
  container.replaceChildren();
  if (shown.length === 0) {
    container.appendChild(
      hubEmpty({
        icon: SHORTCUTS_ICON,
        title: shortcutsState.list.length ? t("shortcuts.empty.filtered") : t("shortcuts.empty.title"),
        text: shortcutsState.list.length ? "" : t("shortcuts.empty.text"),
        action: shortcutsState.list.length ? null : { label: t("shortcuts.new"), onClick: (e) => openNewShortcutMenu(el("shortcut-new-btn"), e) },
      }),
    );
    return;
  }
  for (const group of arrangedShortcuts(shown)) {
    const section = document.createElement("section");
    if (group.section) section.appendChild(pageSectionHead(t(`shortcuts.section.${group.section}`)));
    const grid = document.createElement("div");
    grid.className = "page-tiles";
    for (const s of group.items) grid.appendChild(buildShortcutTile(s));
    section.appendChild(grid);
    container.appendChild(section);
  }
}

/** One shortcut: its icon, its name and one line; a click opens or runs it,
 *  the pencil at its end opens its editor. */
function buildShortcutTile(s) {
  const problem = shortcutProblem(s);
  const label = shortcutLabel(s);
  const tile = document.createElement("div");
  tile.className = "page-tile";
  tile.tabIndex = 0;
  tile.setAttribute("role", "button");
  tile.setAttribute("aria-label", `${shortcutActionLabel(s)} — ${label}`);
  tile.dataset.shortcutId = s.id;
  tile.classList.toggle("is-dimmed", Boolean(problem));
  tile.title = [...new Set([label, problem, shortcutDetail(s), shortcutTileSub(s)].filter(Boolean))].join("\n");
  const icon = document.createElement("span");
  icon.className = "page-tile-pic sc-pic";
  renderShortcutIcon(icon, s);
  const text = document.createElement("span");
  text.className = "page-tile-text";
  const name = document.createElement("span");
  name.className = "page-tile-title";
  name.textContent = label;
  const sub = document.createElement("span");
  sub.className = "page-tile-sub";
  const dot = problem ? null : shortcutDot(s);
  if (dot) sub.appendChild(dot);
  sub.append(shortcutTileSub(s));
  text.append(name, sub);
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "page-tile-edit";
  edit.title = t("common.edit");
  edit.setAttribute("aria-label", `${t("common.edit")} — ${label}`);
  edit.innerHTML = hubSvg("edit");
  // The pencil is not the tile: its click opens the editor, never the shortcut.
  edit.addEventListener("click", (e) => {
    e.stopPropagation();
    closeHubMenu();
    openShortcutEditor(s);
  });
  tile.append(icon, text, edit);
  bindShortcutMenu(tile, s);
  bindTileOpen(tile, () => {
    // A menu left open would stay over the page: the click stops here.
    closeHubMenu();
    activateShortcut(s);
  });
  return tile;
}

/** "New shortcut": which kind. The click that opens it must not reach the
 *  document, which would take it for a click beside the menu and close it. */
function openNewShortcutMenu(anchor, event = null) {
  event?.stopPropagation();
  openHubMenu(anchor, [
    { label: t("shortcuts.new.link"), iconHtml: categoryIconSvg({ icon: "globe" }, "icon icon-sm"), onClick: () => openShortcutEditor({ kind: "link" }) },
    { label: t("shortcuts.new.tab"), iconHtml: TAB_ICONS.overview, onClick: () => openShortcutEditor({ kind: "tab" }) },
    { label: t("shortcuts.new.script"), iconHtml: categoryIconSvg({ icon: "terminal-window" }, "icon icon-sm"), onClick: () => openShortcutEditor({ kind: "script" }) },
  ]);
}

/* ---- The editor: one window ---- */

/** The elements of Allkin the editor offers: the pages, the tools, the
 *  conversations. Any other window (a file, a profile) joins the shortcuts
 *  from its own menu. */
function shortcutTabChoices() {
  const choices = [];
  const page = (kind, label) => choices.push({ label, meta: t("switcher.page"), tab: { agentId: null, kind, path: null, name: "" } });
  page("overview", t("nav.home"));
  page("services", t("nav.services"));
  page("cron", t("nav.cron"));
  page("usage", t("usage.title"));
  page("system", t("nav.system"));
  page("plugins", t("nav.plugins"));
  page("skills", t("nav.skills"));
  page("shortcuts", t("nav.shortcuts"));
  page("journal", t("nav.journal"));
  page("help", t("nav.help"));
  for (const app of [...sidebarCoreApps(), ...PLUGIN_APPS]) {
    if (app.tab) choices.push({ label: app.name, meta: t("switcher.tool"), tab: app.tab });
  }
  for (const agent of state.agents) {
    if (agent.plugin || agent.disabled) continue;
    choices.push({ label: agent.name, meta: t("switcher.agent"), tab: { agentId: agent.id, kind: "chat", path: null, name: "" } });
  }
  return choices.filter((choice) => TAB_VIEWS.has(choice.tab.kind));
}

/** The scripts the folders hold, read once per editor and kept while it is open. */
async function shortcutScriptCandidates() {
  if (!shortcutsState.scripts) {
    try {
      const { scripts } = await api("/api/shortcuts/scripts");
      shortcutsState.scripts = scripts;
    } catch {
      shortcutsState.scripts = [];
    }
  }
  return shortcutsState.scripts;
}

/** A framed picture, brought to the size of an icon: a tile shows it at
 *  52px at most, twice that on a sharp screen. */
async function shrinkShortcutPicture(file, size = 192) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, size, size);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error(t("image.unreadable"));
  return new File([blob], "picture.png", { type: "image/png" });
}

/** Sends a framed picture: the shortcut comes back wearing it. */
async function uploadShortcutPicture(id, file) {
  const res = await fetch(`/api/shortcuts/${encodeURIComponent(id)}/picture`, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t("common.errorStatus", { status: res.status }));
  return data.shortcut;
}

/** Creates (`{ kind }`) or edits (`{ id, … }`) a shortcut, in the one window
 *  of "Modals: one window": rows of fields, Cancel and Save in the foot. A
 *  refused field is said under it (code = field). */
function openShortcutEditor(existing) {
  const editing = Boolean(existing?.id);
  const kind = existing.kind;
  if (!SHORTCUT_KINDS.includes(kind)) return;
  shortcutsState.scripts = null;

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop sc-editor-backdrop";
  const form = document.createElement("form");
  form.className = "modal modal-wide sc-editor";
  form.setAttribute("role", "dialog");
  form.setAttribute("aria-modal", "true");
  form.noValidate = true;
  const head = document.createElement("div");
  head.className = "modal-head";
  const title = document.createElement("h2");
  title.className = "modal-title";
  title.id = "sc-editor-title";
  title.textContent = editing ? t("shortcuts.editor.edit") : t("shortcuts.editor.new");
  const meta = document.createElement("span");
  meta.className = "modal-head-meta";
  meta.textContent = t(`shortcuts.kind.${kind}`);
  head.append(title, meta, modalCloseButton());
  form.setAttribute("aria-labelledby", title.id);
  const body = document.createElement("div");
  body.className = "modal-body sc-form";
  const foot = document.createElement("div");
  foot.className = "modal-foot";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary modal-cancel";
  cancel.textContent = t("common.cancel");
  const save = document.createElement("button");
  save.type = "submit";
  save.textContent = t("common.save");
  foot.append(cancel, save);
  form.append(head, body, foot);
  backdrop.appendChild(form);

  const fields = {};
  const field = (name, control, title, note) => {
    control.id = `sc-field-${name}`;
    fields[name] = control;
    body.appendChild(pluginOptionRow({ title, note, control, forId: control.id }));
    return control;
  };

  // Name — for a window, empty follows its own name.
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.maxLength = 80;
  nameInput.autocomplete = "off";
  nameInput.value = existing.name ?? "";
  field("name", nameInput, t("shortcuts.field.name"), kind === "tab" ? t("shortcuts.field.name.tab.note") : "");

  if (kind === "link") {
    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.autocomplete = "off";
    urlInput.spellcheck = false;
    urlInput.placeholder = "https://";
    urlInput.value = existing.url ?? "";
    field("url", urlInput, t("shortcuts.field.url"), t("shortcuts.field.url.note"));
  }

  if (kind === "tab") {
    const select = document.createElement("select");
    const choices = shortcutTabChoices();
    const currentKey = existing.tab ? shortcutTabKey(existing.tab) : "";
    // The window edited may be one the list does not offer (a file): kept as it is.
    if (editing && existing.tab && !choices.some((c) => shortcutTabKey(c.tab) === currentKey)) {
      choices.unshift({ label: tabLabel(existing.tab), meta: t("switcher.window"), tab: existing.tab });
    }
    if (!editing) {
      const none = document.createElement("option");
      none.value = "";
      none.textContent = t("shortcuts.field.tab.pick");
      select.appendChild(none);
    }
    for (const choice of choices) {
      const option = document.createElement("option");
      option.value = shortcutTabKey(choice.tab);
      option.textContent = `${choice.label} — ${choice.meta}`;
      select.appendChild(option);
    }
    select.value = currentKey;
    select._choices = choices;
    nameInput.placeholder = existing.tab ? tabLabel(existing.tab) : "";
    select.addEventListener("change", () => {
      const choice = choices.find((c) => shortcutTabKey(c.tab) === select.value);
      nameInput.placeholder = choice ? choice.label : "";
    });
    field("tab", select, t("shortcuts.field.tab"), t("shortcuts.field.tab.note"));
  }

  let preview = null;
  if (kind === "script") {
    const scope = document.createElement("select");
    const share = document.createElement("option");
    share.value = SHARE_SCOPE;
    share.textContent = t("shortcuts.share");
    scope.appendChild(share);
    for (const agent of state.agents) {
      const option = document.createElement("option");
      option.value = agent.id;
      option.textContent = agent.name;
      scope.appendChild(option);
    }
    scope.value = existing.script?.agentId ?? SHARE_SCOPE;
    if (scope.value !== (existing.script?.agentId ?? SHARE_SCOPE)) scope.value = SHARE_SCOPE;
    field("agentId", scope, t("shortcuts.field.folder"), t("shortcuts.field.folder.note"));

    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.autocomplete = "off";
    pathInput.spellcheck = false;
    pathInput.placeholder = "scripts/backup.sh";
    pathInput.value = existing.script?.path ?? "";
    const datalist = document.createElement("datalist");
    datalist.id = "sc-script-candidates";
    pathInput.setAttribute("list", datalist.id);
    field("path", pathInput, t("shortcuts.field.path"), t("shortcuts.field.path.note"));
    pathInput.parentElement.appendChild(datalist);

    // What the file does, read before one saves: the shortcut runs it with
    // the rights of Allkin, in one click, each time.
    const previewRow = document.createElement("div");
    previewRow.className = "sc-preview";
    const previewTitle = document.createElement("p");
    previewTitle.className = "option-title";
    previewTitle.textContent = t("shortcuts.script.preview");
    const previewNote = document.createElement("p");
    previewNote.className = "option-note";
    previewNote.textContent = t("shortcuts.script.preview.note");
    preview = document.createElement("pre");
    preview.className = "sc-script-source";
    preview.setAttribute("aria-live", "polite");
    previewRow.append(previewTitle, previewNote, preview);
    body.appendChild(previewRow);

    const fillCandidates = async () => {
      const scripts = await shortcutScriptCandidates();
      datalist.replaceChildren();
      for (const candidate of scripts.filter((c) => c.agentId === scope.value)) {
        const option = document.createElement("option");
        option.value = candidate.path;
        datalist.appendChild(option);
      }
    };
    let previewSeq = 0;
    const loadPreview = async () => {
      const seq = ++previewSeq;
      const path = pathInput.value.trim();
      preview.classList.remove("is-bad");
      if (!path) {
        preview.textContent = "";
        return;
      }
      preview.textContent = t("shortcuts.script.preview.loading");
      try {
        const res = await fetch(`/api/agents/${encodeURIComponent(scope.value)}/data/file?path=${encodeURIComponent(path)}`);
        if (seq !== previewSeq) return;
        if (!res.ok) {
          const detail = await res.json().catch(() => ({}));
          throw new Error(detail.error || `HTTP ${res.status}`);
        }
        const text = await res.text();
        if (seq !== previewSeq) return;
        preview.textContent = text.length > SCRIPT_PREVIEW_MAX ? `${text.slice(0, SCRIPT_PREVIEW_MAX)}\n…` : text;
      } catch (err) {
        if (seq !== previewSeq) return;
        preview.textContent = t("shortcuts.script.preview.failed", { message: err.message });
        preview.classList.add("is-bad");
      }
    };
    let previewTimer = null;
    const schedulePreview = () => {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => void loadPreview(), 350);
    };
    scope.addEventListener("change", () => {
      void fillCandidates();
      schedulePreview();
    });
    pathInput.addEventListener("input", schedulePreview);
    pathInput.addEventListener("change", () => void loadPreview());
    void fillCandidates();
    if (pathInput.value) void loadPreview();
  }

  // The picture: the site's icon for a link, the icon of its kind otherwise —
  // or a picture of one's own, framed square, for any shortcut.
  const picture = { file: null, remove: false, url: "" };
  const pictureBox = document.createElement("div");
  pictureBox.className = "sc-picture-field";
  const pictureIcon = document.createElement("span");
  pictureIcon.className = "sc-pic sc-picture-preview";
  const showPicture = () => {
    if (picture.url) URL.revokeObjectURL(picture.url);
    picture.url = "";
    if (picture.file) {
      picture.url = URL.createObjectURL(picture.file);
      pictureIcon.className = "sc-pic sc-picture-preview sc-pic-picture";
      pictureIcon.replaceChildren(Object.assign(document.createElement("img"), { src: picture.url, alt: "" }));
    } else {
      renderShortcutIcon(pictureIcon, picture.remove ? { ...existing, picture: undefined } : existing);
    }
    resetPicture.classList.toggle("hidden", !(picture.file || (existing.picture && !picture.remove)));
  };
  const filePicker = document.createElement("input");
  filePicker.type = "file";
  filePicker.accept = "image/*";
  filePicker.hidden = true;
  const choosePicture = document.createElement("button");
  choosePicture.type = "button";
  choosePicture.className = "secondary";
  choosePicture.textContent = t("shortcuts.picture.choose");
  const resetPicture = document.createElement("button");
  resetPicture.type = "button";
  resetPicture.className = "secondary";
  resetPicture.textContent = kind === "link" ? t("shortcuts.picture.site") : t("shortcuts.picture.remove");
  choosePicture.addEventListener("click", () => filePicker.click());
  filePicker.addEventListener("change", async () => {
    const file = filePicker.files?.[0];
    filePicker.value = "";
    if (!file) return;
    try {
      const framed = await openImageCropper(file);
      if (!framed) return;
      picture.file = await shrinkShortcutPicture(framed);
      picture.remove = false;
      showPicture();
    } catch (err) {
      setFieldError(choosePicture, err.message);
    }
  });
  resetPicture.addEventListener("click", () => {
    picture.file = null;
    picture.remove = true;
    showPicture();
  });
  pictureBox.append(pictureIcon, choosePicture, resetPicture, filePicker);
  body.appendChild(pluginOptionRow({ title: t("shortcuts.picture"), note: kind === "link" ? t("shortcuts.picture.note.link") : t("shortcuts.picture.note"), control: pictureBox }));
  showPicture();

  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    if (picture.url) URL.revokeObjectURL(picture.url);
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
  onModalDismiss(form, close);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = { kind, name: nameInput.value.trim() };
    if (kind === "link") payload.url = fields.url.value.trim();
    if (kind === "tab") {
      const choice = fields.tab._choices.find((c) => shortcutTabKey(c.tab) === fields.tab.value);
      if (!choice) {
        setFieldError(fields.tab, t("shortcuts.field.tab.required"));
        return;
      }
      payload.tab = choice.tab;
    }
    if (kind === "script") payload.script = { agentId: fields.agentId.value, path: fields.path.value.trim() };
    save.disabled = true;
    try {
      let { shortcut } = editing
        ? await api(`/api/shortcuts/${encodeURIComponent(existing.id)}`, { method: "PUT", body: JSON.stringify(payload) })
        : await api("/api/shortcuts", { method: "POST", body: JSON.stringify(payload) });
      // The shortcut is saved: a picture that does not follow is said, and the
      // window still closes (sending again would add the shortcut twice).
      try {
        if (picture.file) shortcut = await uploadShortcutPicture(shortcut.id, picture.file);
        else if (picture.remove && shortcut.picture) shortcut = (await api(`/api/shortcuts/${encodeURIComponent(shortcut.id)}/picture`, { method: "DELETE" })).shortcut;
      } catch (err) {
        showToast(t("shortcuts.picture.failed", { message: err.message }), "ko");
      }
      rememberShortcut(shortcut);
      renderShortcutsEverywhere();
      showToast(t("shortcuts.saved", { name: shortcutLabel(shortcut) }));
      close();
    } catch (err) {
      const input = err.code && fields[err.code];
      if (input) setFieldError(input, err.message);
      else showToast(err.message, "ko");
    } finally {
      save.disabled = false;
    }
  });

  el("app-screen").appendChild(backdrop);
  requestAnimationFrame(() => (kind === "link" ? fields.url : kind === "script" ? fields.path : nameInput).focus());
}

/* ---- Running a script: one window, the output live ---- */

/** Starts the script of `s` at once (the user wired it on purpose) and
 *  follows its output: `start`, `out` / `err`, `end` on one NDJSON stream
 *  (POST /api/shortcuts/:id/run). Stop ends it; so does closing the window,
 *  which cuts the connection — the server kills what it was following. */
function openShortcutRun(s) {
  closeShortcutRun();
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop sc-run-backdrop";
  const modal = document.createElement("div");
  modal.className = "modal modal-wide sc-run";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const head = document.createElement("div");
  head.className = "modal-head";
  const icon = document.createElement("span");
  icon.className = "sc-run-icon";
  icon.innerHTML = categoryIconSvg({ icon: "terminal-window" }, "icon icon-sm");
  const title = document.createElement("h2");
  title.className = "modal-title";
  title.id = "sc-run-title";
  title.textContent = shortcutLabel(s);
  const meta = document.createElement("span");
  meta.className = "modal-head-meta sc-run-meta";
  const stateEl = document.createElement("span");
  stateEl.className = "sc-run-state is-running";
  stateEl.textContent = t("shortcuts.run.running");
  head.append(icon, title, meta, stateEl, modalCloseButton());
  modal.setAttribute("aria-labelledby", title.id);
  const body = document.createElement("div");
  body.className = "modal-body";
  const output = document.createElement("pre");
  output.className = "sc-run-console";
  output.setAttribute("role", "log");
  output.setAttribute("aria-live", "polite");
  body.appendChild(output);
  const foot = document.createElement("div");
  foot.className = "modal-foot";
  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "danger";
  stop.textContent = t("shortcuts.run.stop");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "secondary modal-cancel";
  closeBtn.textContent = t("common.close");
  closeBtn.title = t("shortcuts.run.closeStops");
  foot.append(stop, closeBtn);
  modal.append(head, body, foot);
  backdrop.appendChild(modal);

  const controller = new AbortController();
  let runId = null;
  let done = false;
  const started = Date.now();
  // Drawn as a terminal draws it (web/ansi.js): colours, weights, a line
  // of progress redrawn in place — and bounded, the end kept.
  const terminal = ansiConsole(output);
  const append = (flux, text) => {
    const stick = output.scrollTop + output.clientHeight >= output.scrollHeight - 30;
    terminal.write(text, flux === "err" ? "sc-run-err" : "");
    if (stick) output.scrollTop = output.scrollHeight;
  };
  const finish = (label, cls) => {
    done = true;
    stateEl.textContent = label;
    stateEl.className = `sc-run-state ${cls}`;
    stop.classList.add("hidden");
    closeBtn.title = "";
  };
  const seconds = (ms) => (ms / 1000).toLocaleString(I18n.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const run = { backdrop, controller, onKey: null };
  run.onKey = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    closeShortcutRun();
  };
  document.addEventListener("keydown", run.onKey, true);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) closeShortcutRun();
  });
  onModalDismiss(modal, closeShortcutRun);
  stop.addEventListener("click", () => {
    if (!runId || done) return;
    stop.disabled = true;
    void fetch(`/api/shortcuts/${encodeURIComponent(s.id)}/run/${encodeURIComponent(runId)}/stop`, { method: "POST" }).catch(() => {});
  });
  shortcutsState.run = run;
  el("app-screen").appendChild(backdrop);

  (async () => {
    try {
      const res = await fetch(`/api/shortcuts/${encodeURIComponent(s.id)}/run`, { method: "POST", signal: controller.signal });
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        throw new Error(detail.error || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done: ended, value } = await reader.read();
        if (ended) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          if (!line) continue;
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (event.type === "start") {
            runId = event.runId;
            meta.textContent = t("shortcuts.run.meta", { command: event.argv.join(" "), folder: event.cwd });
            meta.title = meta.textContent;
          } else if (event.type === "out" || event.type === "err") {
            append(event.type, event.texte);
          } else if (event.type === "end") {
            const took = seconds(event.dureeMs ?? Date.now() - started);
            if (event.cause === "arret") finish(t("shortcuts.run.stopped", { seconds: took }), "is-stopped");
            else if (event.exitCode === 0 && !event.cause) finish(t("shortcuts.run.done", { seconds: took }), "is-ok");
            else finish(t("shortcuts.run.code", { code: event.exitCode ?? "?", seconds: took }), "is-bad");
          }
        }
      }
      if (!done) finish(t("shortcuts.run.interrupted"), "is-bad");
    } catch (err) {
      if (err.name === "AbortError") return;
      append("err", `\n[Allkin] ${err.message}`);
      finish(t("shortcuts.run.failed"), "is-bad");
    }
  })();
}

function closeShortcutRun() {
  const run = shortcutsState.run;
  if (!run) return;
  shortcutsState.run = null;
  document.removeEventListener("keydown", run.onKey, true);
  // Cutting the connection stops a script still running (the server watches it).
  run.controller.abort();
  run.backdrop.remove();
}

/* ---- The last runs of a script (2026-10-22) ----
   What the server kept (src/shortcut-runs.ts): the last runs — when, how
   long, how they ended — and the end of the last one's output. While the
   script runs (started here or on another device), the window follows that
   run instead: its output so far, read again every second and a half, and
   Stop (2026-10-28, the « Output » of a card). */

async function openShortcutRuns(s) {
  const runsUrl = `/api/shortcuts/${encodeURIComponent(s.id)}/runs`;
  let data;
  try {
    data = await api(runsUrl);
  } catch (err) {
    showToast(err.message, "ko");
    return;
  }
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop sc-run-backdrop";
  const modal = document.createElement("div");
  modal.className = "modal modal-wide sc-runs";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const head = document.createElement("div");
  head.className = "modal-head";
  const icon = document.createElement("span");
  icon.className = "modal-icon";
  icon.innerHTML = categoryIconSvg({ icon: "terminal-window" }, "icon icon-sm");
  const title = document.createElement("h2");
  title.className = "modal-title";
  title.id = "sc-runs-title";
  title.textContent = shortcutLabel(s);
  const meta = document.createElement("span");
  meta.className = "modal-head-meta";
  meta.textContent = t("shortcuts.runs.title");
  head.append(icon, title, meta, modalCloseButton());
  modal.setAttribute("aria-labelledby", title.id);

  const body = document.createElement("div");
  body.className = "modal-body";
  const foot = document.createElement("div");
  foot.className = "modal-foot";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "secondary modal-cancel";
  closeBtn.textContent = t("common.close");
  const stopBtn = document.createElement("button");
  stopBtn.type = "button";
  stopBtn.className = "danger";
  stopBtn.textContent = t("shortcuts.run.stop");
  const runBtn = document.createElement("button");
  runBtn.type = "button";
  runBtn.textContent = t("shortcuts.run");
  foot.append(closeBtn, stopBtn, runBtn);
  modal.append(head, body, foot);
  backdrop.appendChild(modal);

  const runRow = (state, at, took, end) => {
    const row = document.createElement("div");
    row.className = "sc-runs-row";
    const dot = document.createElement("span");
    dot.className = `sc-dot is-${state}`;
    const when = document.createElement("span");
    when.textContent = new Date(at).toLocaleString(I18n.locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const tookEl = document.createElement("span");
    tookEl.className = "dim";
    tookEl.textContent = t("shortcuts.runs.seconds", { seconds: took.toLocaleString(I18n.locale) });
    const endEl = document.createElement("span");
    endEl.className = `sc-runs-end is-${state}`;
    endEl.textContent = end;
    row.append(dot, when, tookEl, endEl);
    return row;
  };
  let timer = null;
  let closed = false;
  const fill = (data) => {
    const live = data.live ?? null;
    const old = body.querySelector(".sc-run-console");
    const stick = !old || old.scrollTop + old.clientHeight >= old.scrollHeight - 30;
    body.replaceChildren();
    if (!data.runs.length && !live) {
      const none = document.createElement("p");
      none.className = "dim";
      none.textContent = t("shortcuts.runs.none");
      body.appendChild(none);
    } else {
      const list = document.createElement("div");
      list.className = "sc-runs-list";
      if (live) list.appendChild(runRow("run", live.at, Math.max(0, Math.round((Date.now() - Date.parse(live.at)) / 1000)), t("shortcuts.runs.runningShort")));
      for (const run of data.runs) {
        const state = run.outcome === "ok" ? "ok" : run.outcome === "failed" ? "bad" : "idle";
        const end =
          run.outcome === "stopped" ? t("shortcuts.runs.stoppedShort") : run.exitCode === null ? t("shortcuts.runs.failedShort") : t("shortcuts.runs.code", { code: run.exitCode });
        list.appendChild(runRow(state, run.at, run.seconds, end));
      }
      const label = document.createElement("p");
      label.className = "sc-runs-label";
      label.textContent = live ? t("shortcuts.runs.liveOutput") : t("shortcuts.runs.output");
      const output = document.createElement("pre");
      output.className = "sc-run-console";
      const kept = live ? live.output : data.output;
      if (kept) renderAnsi(output, kept);
      else output.textContent = t("shortcuts.runs.noOutput");
      body.append(list, label, output);
      if (stick) requestAnimationFrame(() => (output.scrollTop = output.scrollHeight));
    }
    stopBtn.classList.toggle("hidden", !live);
    stopBtn.disabled = false;
    stopBtn.onclick = live
      ? () => {
          stopBtn.disabled = true;
          void api(`/api/shortcuts/${encodeURIComponent(s.id)}/run/${encodeURIComponent(live.runId)}/stop`, { method: "POST" })
            .catch((err) => showToast(err.message, "ko"))
            .finally(() => void refresh());
        }
      : null;
    runBtn.classList.toggle("hidden", Boolean(live));
    runBtn.disabled = Boolean(shortcutProblem(s));
    clearTimeout(timer);
    if (live && !closed) timer = setTimeout(() => void refresh(), 1500);
  };
  const refresh = async () => {
    if (closed) return;
    try {
      fill(await api(runsUrl));
    } catch {
      // The server did not answer: what is shown stays, and it is asked again.
      if (!closed) timer = setTimeout(() => void refresh(), 3000);
    }
  };

  const close = () => {
    closed = true;
    clearTimeout(timer);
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
  runBtn.addEventListener("click", () => {
    close();
    openShortcutRun(s);
  });
  fill(data);
  el("app-screen").appendChild(backdrop);
}

/* ---- For the tools ----
   What a tool's interface may ask of the shortcuts (the file explorer offers
   "Add to shortcuts" on its items): whether a window or a script is there
   already, and to add it or take it out — a toast says which. */
// `window.Allkin` is frozen (app.js): the object it holds for this is filled, not replaced.
Object.assign(window.Allkin.shortcuts, {
  ofTab: (tab) => tabShortcutOf(tab),
  ofScript: (agentId, path) => scriptShortcutOf(agentId, path),
  toggleTab: (tab, options) => toggleTabShortcut(tab, options),
  toggleScript: (agentId, path, name) => toggleScriptShortcut(agentId, path, name),
  open: () => openShortcutsView(),
});

/* ---- Wiring ---- */

el("shortcut-new-btn")?.addEventListener("click", (e) => openNewShortcutMenu(e.currentTarget, e));
el("shortcuts-organize-btn")?.addEventListener("click", (e) => openShortcutsOrganizeMenu(e.currentTarget, e));
// The arrangement is a preference: read, changed on another device, saved here.
window.addEventListener("allkin:preferences", () => renderShortcutsEverywhere());
el("shortcuts-search")?.addEventListener("input", (e) => {
  shortcutsState.query = e.target.value;
  renderShortcutsPage();
});
// The pencils of the sidebar's section and of the home widget: the page.
el("sm-shortcuts-manage-btn")?.addEventListener("click", openShortcutsView);
el("home-shortcut-manage-btn")?.addEventListener("click", openShortcutsView);
