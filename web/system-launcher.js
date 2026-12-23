/* ===========================================================================
   The System window (2026-10-28, style E; laid out
   again on 2026-11-03 as the owner described it after five start-menu
   mockups): the last icon of the sidebar's head opens
   it under that icon — on a phone it rises from the bottom of the screen. At
   the left the pages of Allkin and of its integrations on one column, each
   with its object icon and a counter where something waits (integrations to
   update, services in error); at the right the integrations' things to open
   as icons with their names, and "Add"; in the foot the sidebar's own foot
   (the version, the Session button — see "The Session window" below —, the
   light / dark switch, the emergency stop), moved there while the window is
   open. The head is the user's since 2026-12-21: the picture, the name and
   the Allkin account's pill (see "The user at the head" below), no title.
   Since 2026-12-22 the head has no cross — a press beside the window closes
   it — and Settings and Help are two icons at its right, out of the list.
   "Reorganize", the last row of the pages' column, lets the user order
   the pages and hide some (never delete one), the same for every device; see
   "Reorganizing" below. It took the place of the Home panel's System section
   and of the sidebar's Integrations panel. The window under its button is
   openAnchoredWindow (app.js), which the tab bar's tools share.

   Loaded after app.js and the scripts whose pages it opens (skills.js,
   shortcuts.js, forum.js, system.js).
   =========================================================================== */

/* The pages, in their order: Allkin's, then the integrations'. Each wears its
   object icon (a drawing of object-icons.js in
   its family's three hues). `view`: the window it opens, marked when
   shown, which its right click adds to the workspace. */
const SYSTEM_LAUNCHER_PAGES = [
  { key: "settings", label: "nav.settings", family: ["#cbd5e1", "#64748b", "#334155"], draw: "gear", open: () => openSettingsView() },
  { key: "system", label: "nav.system", family: ["#d8b4fe", "#9333ea", "#581c87"], draw: "cpu", view: "system", open: () => openSystemView() },
  { key: "backup", label: "nav.backup", family: ["#86efac", "#16a34a", "#166534"], draw: "archive", open: () => void openBackupModal() },
  { key: "cron", label: "nav.cron", family: ["#5eead4", "#0d9488", "#115e59"], draw: "clock", view: "cron", open: () => openCronView() },
  { key: "shortcuts", label: "nav.shortcuts", family: ["#fde68a", "#f59e0b", "#b45309"], draw: "star", view: "shortcuts", open: () => openShortcutsView() },
  { key: "help", label: "nav.help", family: ["#c4b5fd", "#7c3aed", "#4c1d95"], draw: "question", view: "help", open: () => openHelpView() },
  { key: "forum", label: "nav.forum", family: ["#7dd3fc", "#0284c7", "#0c4a6e"], draw: "forum", view: "forum", open: () => openForumView() },
  { key: "plugins", label: "nav.plugins", family: ["#93c5fd", "#2563eb", "#1e3a8a"], draw: "puzzle", view: "plugins", open: () => openPluginsView(), counter: "updates" },
  { key: "services", label: "nav.services", family: ["#fdba74", "#ea580c", "#9a3412"], draw: "plug", view: "services", open: () => openServicesView(), counter: "serviceErrors" },
  { key: "skills", label: "nav.skills", family: ["#f9a8d4", "#db2777", "#9d174d"], draw: "cap", view: "skills", open: () => openSkillsView() },
];

/* System, Settings and Help are icons of the window's head (2026-12-22),
   never rows of its list nor of its arrangement. */
const LAUNCHER_HEAD_PAGES = ["system", "settings", "help"];
/* Backup is a button of the foot, where the version stood (2026-12-23). */
const LAUNCHER_FOOT_PAGES = ["backup"];
const LAUNCHER_OUT_OF_LIST = [...LAUNCHER_HEAD_PAGES, ...LAUNCHER_FOOT_PAGES];
/* Drawn there as bare light glyphs, the tab bar's tools' look (2026-12-22,
   style B of five): Phosphor's cpu, gear and question. */
const LAUNCHER_HEAD_GLYPHS = {
  system: () => `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M152,98H104a6,6,0,0,0-6,6v48a6,6,0,0,0,6,6h48a6,6,0,0,0,6-6V104A6,6,0,0,0,152,98Zm-6,48H110V110h36Zm86,0H214V110h18a6,6,0,0,0,0-12H214V56a14,14,0,0,0-14-14H158V24a6,6,0,0,0-12,0V42H110V24a6,6,0,0,0-12,0V42H56A14,14,0,0,0,42,56V98H24a6,6,0,0,0,0,12H42v36H24a6,6,0,0,0,0,12H42v42a14,14,0,0,0,14,14H98v18a6,6,0,0,0,12,0V214h36v18a6,6,0,0,0,12,0V214h42a14,14,0,0,0,14-14V158h18a6,6,0,0,0,0-12Zm-30,54a2,2,0,0,1-2,2H56a2,2,0,0,1-2-2V56a2,2,0,0,1,2-2H200a2,2,0,0,1,2,2Z"/></g></svg>`,
  settings: () => hubSvg("gear"),
  help: () => `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M138,180a10,10,0,1,1-10-10A10,10,0,0,1,138,180ZM128,74c-21,0-38,15.25-38,34v4a6,6,0,0,0,12,0v-4c0-12.13,11.66-22,26-22s26,9.87,26,22-11.66,22-26,22a6,6,0,0,0-6,6v8a6,6,0,0,0,12,0v-2.42c18.11-2.58,32-16.66,32-33.58C166,89.25,149,74,128,74Zm102,54A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z"/></g></svg>`,
};

/** The object icon of a page. */
function launcherObjectIcon(page) {
  return objectIconMarkup(page.draw, page.family, `launcher-${page.key}`);
}

/** The glyph of the window's head: the duotone gear of the System button
 *  that opened it from the sidebar's head until 2026-11-04. */
const SYSTEM_WINDOW_ICON = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M230.1,108.76,198.25,90.62c-.64-1.16-1.31-2.29-2-3.41l-.12-36A104.61,104.61,0,0,0,162,32L130,49.89c-1.34,0-2.69,0-4,0L94,32A104.58,104.58,0,0,0,59.89,51.25l-.16,36c-.7,1.12-1.37,2.26-2,3.41l-31.84,18.1a99.15,99.15,0,0,0,0,38.46l31.85,18.14c.64,1.16,1.31,2.29,2,3.41l.12,36A104.61,104.61,0,0,0,94,224l32-17.87c1.34,0,2.69,0,4,0L162,224a104.58,104.58,0,0,0,34.08-19.25l.16-36c.7-1.12,1.37-2.26,2-3.41l31.84-18.1A99.15,99.15,0,0,0,230.1,108.76ZM128,168a40,40,0,1,1,40-40A40,40,0,0,1,128,168Z"/><path d="M128,80a48,48,0,1,0,48,48A48.05,48.05,0,0,0,128,80Zm0,80a32,32,0,1,1,32-32A32,32,0,0,1,128,160Zm109.94-52.79a8,8,0,0,0-3.89-5.4l-29.83-17-.12-33.62a8,8,0,0,0-2.83-6.08,111.91,111.91,0,0,0-36.72-20.67,8,8,0,0,0-6.46.59L128,41.85,97.88,25a8,8,0,0,0-6.47-.6A111.92,111.92,0,0,0,54.73,45.15a8,8,0,0,0-2.83,6.07l-.15,33.65-29.83,17a8,8,0,0,0-3.89,5.4,106.47,106.47,0,0,0,0,41.56,8,8,0,0,0,3.89,5.4l29.83,17,.12,33.63a8,8,0,0,0,2.83,6.08,111.91,111.91,0,0,0,36.72,20.67,8,8,0,0,0,6.46-.59L128,214.15,158.12,231a7.91,7.91,0,0,0,3.9,1,8.09,8.09,0,0,0,2.57-.42,112.1,112.1,0,0,0,36.68-20.73,8,8,0,0,0,2.83-6.07l.15-33.65,29.83-17a8,8,0,0,0,3.89-5.4A106.47,106.47,0,0,0,237.94,107.21Zm-15,34.91-28.57,16.25a8,8,0,0,0-3,3c-.58,1-1.19,2.06-1.81,3.06a7.94,7.94,0,0,0-1.22,4.21l-.15,32.25a95.89,95.89,0,0,1-25.37,14.3L134,199.13a8,8,0,0,0-3.91-1h-.19c-1.21,0-2.43,0-3.64,0a8.1,8.1,0,0,0-4.1,1l-28.84,16.1A96,96,0,0,1,67.88,201l-.11-32.2a8,8,0,0,0-1.22-4.22c-.62-1-1.23-2-1.8-3.06a8.09,8.09,0,0,0-3-3.06l-28.6-16.29a90.49,90.49,0,0,1,0-28.26L61.67,97.63a8,8,0,0,0,3-3c.58-1,1.19-2.06,1.81-3.06a7.94,7.94,0,0,0,1.22-4.21l.15-32.25a95.89,95.89,0,0,1,25.37-14.3L122,56.87a8,8,0,0,0,4.1,1c1.21,0,2.43,0,3.64,0a8,8,0,0,0,4.1-1l28.84-16.1A96,96,0,0,1,188.12,55l.11,32.2a8,8,0,0,0,1.22,4.22c.62,1,1.23,2,1.8,3.06a8.09,8.09,0,0,0,3,3.06l28.6,16.29A90.49,90.49,0,0,1,222.9,142.12Z"/></g></svg>`;

/* ---- The menu as arranged (2026-11-03) ----------------------------------
   The order of the pages and the hidden ones, one arrangement for every
   device, kept by the server (~/.allkin/system-menu.json, GET / PUT / DELETE
   /api/system-menu, pushed as `system_menu`). Read once per page and kept;
   null means the default order with every page. */
const launcher = {
  menu: null,
  loading: null,
  /** This page's name in what it sends, so that its own change pushed back is not applied twice. */
  client: `page-${Math.random().toString(36).slice(2, 10)}`,
  editing: false,
  dragKey: null,
};

function loadLauncherMenu() {
  launcher.loading ??= api("/api/system-menu")
    .then((data) => {
      launcher.menu = data.menu ?? null;
    })
    .catch((err) => console.error("[launcher] menu unavailable:", err));
  return launcher.loading;
}

/** The pages in the user's order — the ones the arrangement names first, in
 *  its order, then the others as declared —, each with `hidden`. */
function launcherArrangedPages() {
  const order = launcher.menu?.order ?? [];
  const hidden = new Set(launcher.menu?.hidden ?? []);
  const byKey = new Map(SYSTEM_LAUNCHER_PAGES.filter((page) => !LAUNCHER_OUT_OF_LIST.includes(page.key)).map((page) => [page.key, page]));
  const pages = [];
  for (const key of order) {
    if (byKey.has(key)) {
      pages.push(byKey.get(key));
      byKey.delete(key);
    }
  }
  pages.push(...byKey.values());
  return pages.map((page) => ({ page, hidden: hidden.has(page.key) }));
}

/** Writes the arrangement; a failure is said, the window keeps what it shows. */
async function saveLauncherMenu(order, hidden) {
  launcher.menu = { order, hidden };
  try {
    const data = await api("/api/system-menu", { method: "PUT", body: JSON.stringify({ menu: { order, hidden }, client: launcher.client }) });
    launcher.menu = data.menu ?? launcher.menu;
  } catch (err) {
    showToast(t("launcher.saveFailed", { error: err.message }), "ko");
  }
}

/** Another page arranged the menu (or this one, echoed back): the window
 *  shown follows, unless it is being arranged here. */
function handleSystemMenuPush(msg) {
  launcher.menu = msg.menu ?? null;
  if (msg.client === launcher.client || launcher.editing) return;
  if (anchoredWindowOpen("system")) renderLauncherPages();
}

/* ---- The window ---------------------------------------------------------- */

/** Opens the System window, or closes it when it is open (its icon toggles
 *  it). The window under its button: openAnchoredWindow (app.js), which the
 *  tab bar's tools share since 2026-10-28. Its layout is the owner's own of
 *  2026-11-03: the pages on one column at the left,
 *  the integrations' things to open as named icons at the right, and the
 *  sidebar's foot — the user, the theme switch, the emergency stop — moved
 *  into the window's foot while it is open. */
async function openSystemLauncher() {
  if (anchoredWindowOpen("system")) {
    closeAnchoredWindow();
    return;
  }
  // Under the logo of the tab bar (2026-11-04; under the System button of
  // the sidebar's head before); on a phone the window rises from the bottom.
  const button = el("menu-btn");
  const sidebarFoot = document.querySelector("#sidebar .sb-foot");
  const footHome = sidebarFoot ? { parent: sidebarFoot.parentNode, next: sidebarFoot.nextSibling } : null;
  const shown = openAnchoredWindow({
    key: "system",
    button,
    title: t("nav.system"),
    icon: SYSTEM_WINDOW_ICON,
    className: "anchored-system",
    onClose: () => {
      launcher.editing = false;
      // The foot goes back to the sidebar, at its place.
      if (footHome && sidebarFoot.parentNode !== footHome.parent) footHome.parent.insertBefore(sidebarFoot, footHome.next);
    },
  });
  if (!shown) return;
  const { modal, head, body } = shown;
  fillLauncherUserHead(head);
  const pages = document.createElement("div");
  pages.className = "anchored-items launcher-pages";
  const apps = document.createElement("div");
  apps.className = "launcher-apps";
  body.append(pages, apps);
  const tools = document.createElement("span");
  tools.className = "launcher-head-tools";
  head.insertBefore(tools, head.querySelector(".modal-close"));
  if (sidebarFoot) {
    const foot = document.createElement("div");
    foot.className = "modal-foot launcher-foot";
    foot.appendChild(sidebarFoot);
    modal.appendChild(foot);
  }
  // What the window shows is asked for at once, all of it together: the
  // arrangement of the pages, the integrations' things to open — the last
  // list at once, then what is installed here, without waiting for the
  // catalogue, which may read the repositories over the network (see
  // listToolApps) —, and the counters.
  const open = () => anchoredWindowOpen("system") && body.isConnected;
  if (toolAppsCache) fillLauncherApps(apps, toolAppsCache);
  else fillLauncherWaiting(apps);
  void listToolApps({ onInstalled: (tools) => open() && fillLauncherApps(apps, tools) })
    .then((tools) => {
      if (!open()) return;
      fillLauncherApps(apps, tools);
      setLauncherCount("plugins", tools.updates ?? 0, (n) => tn("launcher.updates", n));
    })
    .catch(() => {});
  const services = api("/api/services").catch(() => null);
  // The Allkin account may have been linked or unlinked from another device.
  void api("/api/settings")
    .then((settings) => {
      state.allkinAccount = settings.allkinAccount ?? { connected: false };
      renderLauncherAccount();
    })
    .catch(() => {});
  await loadLauncherMenu();
  if (!open()) return;
  renderLauncherPages();
  placeAnchoredWindow();
  pages.querySelector("button")?.focus({ preventScroll: true });
  // The counters go on the pages, once these are drawn.
  if (toolAppsCache) setLauncherCount("plugins", toolAppsCache.updates ?? 0, (n) => tn("launcher.updates", n));
  void services.then((data) => {
    if (!data || !open()) return;
    const errors = (data.services ?? []).filter((service) => service.status === "error").length;
    setLauncherCount("services", errors, (n) => tn("launcher.serviceErrors", n));
  });
}

/* ---- The user at the head (2026-12-21, style A « Carte » of five, with
   the account's pill of style B) ----------------------------------------
   The window's head is the user's: the picture, well in sight — a click
   opens Settings › Account and security —, the name at its right, and under
   it a pill that says whether an Allkin account is linked (« Se connecter »
   in it when none is). The window keeps its name for the readers of the
   screen (aria-label), no title is drawn. */
function fillLauncherUserHead(head) {
  head.classList.add("launcher-user-head");
  head.querySelector(".modal-icon")?.remove();
  head.querySelector(".modal-title")?.remove();
  head.querySelector(".modal-head-meta")?.remove();
  // No cross: a press beside the window, Escape or the logo close it.
  head.querySelector(".modal-close")?.remove();
  const user = document.createElement("div");
  user.className = "launcher-user";
  const picture = document.createElement("button");
  picture.type = "button";
  picture.className = "sm-avatar launcher-avatar";
  picture.id = "launcher-user-avatar";
  picture.title = t("settings.nav.account");
  picture.setAttribute("aria-label", t("settings.nav.account"));
  renderUserAvatar(picture);
  picture.addEventListener("click", () => {
    closeAnchoredWindow();
    openSettingsView("account", "settings-identity-group");
  });
  const text = document.createElement("div");
  text.className = "launcher-user-text";
  const name = document.createElement("b");
  name.className = "launcher-user-name";
  name.textContent = el("sm-user-name").textContent || state.userName || "Allkin";
  name.title = name.textContent;
  const pill = document.createElement("span");
  pill.id = "launcher-acct";
  text.append(name, pill);
  user.append(picture, text);
  head.prepend(user);
  renderLauncherAccount();
}

/** The pill of the Allkin account, from `state.allkinAccount` (GET
 *  /api/settings, read again at each opening; Settings › Account and security
 *  keeps it current). Nothing while it is not known. Linked: the logo, the
 *  words, a dot — green when the subscription is active, amber when it waits
 *  for something, grey when cancelled —, the address in its tooltip, a click
 *  opening the account's card. None: the words and « Se connecter ». */
function renderLauncherAccount() {
  const old = document.getElementById("launcher-acct");
  if (!old) return;
  const account = state.allkinAccount;
  const linked = Boolean(account?.connected);
  const pill = document.createElement(linked ? "button" : "span");
  pill.id = "launcher-acct";
  pill.className = `launcher-acct${account ? "" : " hidden"}${linked ? "" : " is-off"}`;
  old.replaceWith(pill);
  if (!account) return;
  const logo = document.createElement("img");
  logo.className = "launcher-acct-logo";
  logo.src = "/logo.webp";
  logo.alt = "";
  const words = document.createElement("span");
  words.className = "launcher-acct-words";
  if (!linked) {
    words.textContent = t("launcher.account.none");
    const connect = document.createElement("button");
    connect.type = "button";
    connect.className = "launcher-acct-connect";
    connect.textContent = t("settings.general.allkinAccount.connect");
    connect.addEventListener("click", () => {
      closeAnchoredWindow();
      openAllkinAccountDialog();
    });
    pill.append(logo, words, connect);
    return;
  }
  pill.type = "button";
  const kind = account.status === "active" ? (account.subscribed ? "ok" : "warn") : account.status === "cancelled" ? "off" : "warn";
  const word = document.createElement("b");
  word.textContent = account.status === "active" || !account.status ? t("launcher.account.linked") : allkinAccountStatusLabel(account);
  // The logo says Allkin: the pill says the state alone, the account in its tooltip.
  words.appendChild(word);
  const dot = document.createElement("i");
  dot.className = `launcher-acct-dot is-${kind}`;
  dot.setAttribute("aria-hidden", "true");
  pill.append(logo, words, dot);
  pill.title = account.email ? `${t("launcher.account.label")} — ${account.email}` : t("launcher.account.label");
  pill.addEventListener("click", () => {
    closeAnchoredWindow();
    openSettingsView("account", "settings-identity-group");
  });
}

/** Read ahead at the start of the app (startApp, app.js), so that the first
 *  opening of the window draws at once: the arrangement of the pages and the
 *  integrations' things to open. */
function warmSystemLauncher() {
  void loadLauncherMenu();
  void listToolApps().catch(() => {});
}

/** The list of the pages and the head's tools, drawn again at each change:
 *  at rest the pages shown, as buttons, and the Reorganize button; at work
 *  (`launcher.editing`) every page as a row with its grip and its "−", the
 *  hidden ones greyed under a rule with their "+", and in the head "Default
 *  order" and "Done". */
function renderLauncherPages() {
  const backdrop = anchored.backdrop;
  const pages = backdrop?.querySelector(".launcher-pages");
  const tools = backdrop?.querySelector(".launcher-head-tools");
  if (!pages || !tools) return;
  backdrop.querySelector(".anchored-system")?.classList.toggle("is-editing", launcher.editing);
  const arranged = launcherArrangedPages();
  pages.replaceChildren();
  tools.replaceChildren();
  if (!launcher.editing) {
    for (const { page, hidden } of arranged) if (!hidden) pages.appendChild(launcherPageButton(page));
    // Reorganize: a quiet row at the foot of the column.
    const reorder = document.createElement("button");
    reorder.type = "button";
    reorder.className = "anchored-item launcher-reorder";
    reorder.innerHTML = `<span class="anchored-ico">${LAUNCHER_GRIP}</span><span class="anchored-name"></span>`;
    reorder.querySelector(".anchored-name").textContent = t("launcher.reorder");
    reorder.addEventListener("click", () => {
      launcher.editing = true;
      renderLauncherPages();
      anchored.backdrop?.querySelector(".launcher-grip")?.focus({ preventScroll: true });
    });
    pages.appendChild(reorder);
    for (const key of LAUNCHER_HEAD_PAGES) {
      const page = SYSTEM_LAUNCHER_PAGES.find((entry) => entry.key === key);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "launcher-head-page";
      button.dataset.page = key;
      button.title = t(page.label);
      button.setAttribute("aria-label", t(page.label));
      button.innerHTML = LAUNCHER_HEAD_GLYPHS[key]();
      button.addEventListener("click", () => {
        closeAnchoredWindow();
        page.open();
      });
      if (page.view) bindToolRowMenu(button, { agentId: null, kind: page.view, path: null, name: "" }, page.open);
      tools.appendChild(button);
    }
  } else {
    const shown = arranged.filter((entry) => !entry.hidden);
    const hidden = arranged.filter((entry) => entry.hidden);
    for (const { page } of shown) pages.appendChild(launcherEditRow(page, false));
    if (hidden.length) {
      const rule = document.createElement("div");
      rule.className = "anchored-rule";
      pages.appendChild(rule);
      for (const { page } of hidden) pages.appendChild(launcherEditRow(page, true));
    }
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "secondary launcher-reset";
    reset.title = t("launcher.reset");
    reset.innerHTML = `${hubSvg("restart")}<span>${escapeHtml(t("launcher.reset"))}</span>`;
    reset.addEventListener("click", () => void resetLauncherMenu());
    const done = document.createElement("button");
    done.type = "button";
    done.className = "launcher-done";
    done.textContent = t("launcher.done");
    done.addEventListener("click", () => {
      launcher.editing = false;
      renderLauncherPages();
      anchored.backdrop?.querySelector(".launcher-reorder")?.focus({ preventScroll: true });
    });
    tools.append(reset, done);
  }
  markSystemLauncherCurrent();
  placeAnchoredWindow();
}

/** A page of the window at rest: its object icon, its name, its counter. */
function launcherPageButton(page) {
  const icon = document.createElement("span");
  icon.className = "anchored-object";
  icon.innerHTML = launcherObjectIcon(page);
  const count = document.createElement("span");
  count.className = "anchored-count hidden";
  const item = anchoredItem({ icon, name: t(page.label), side: count, onClick: page.open });
  item.dataset.page = page.key;
  // Its right click, as on the rows it replaced: the window joins the workspace.
  if (page.view) bindToolRowMenu(item, { agentId: null, kind: page.view, path: null, name: "" }, page.open);
  return item;
}

/* ---- Reorganizing ---------------------------------------------------------
   A grip at the right of every row — dragged with the mouse, moved with the
   arrows on the keyboard, or tapped for a menu (Move up, Move down: a finger
   drags nothing) — and a "−" that hides the page. A hidden page waits at the
   end, greyed, with the "+" that puts it back: nothing is ever deleted. Every
   change is saved at once. */
const LAUNCHER_GRIP = `<svg viewBox="0 0 16 16" aria-hidden="true"><g fill="currentColor"><circle cx="5.5" cy="3" r="1.4"/><circle cx="10.5" cy="3" r="1.4"/><circle cx="5.5" cy="8" r="1.4"/><circle cx="10.5" cy="8" r="1.4"/><circle cx="5.5" cy="13" r="1.4"/><circle cx="10.5" cy="13" r="1.4"/></g></svg>`;

function launcherEditRow(page, hidden) {
  const icon = document.createElement("span");
  icon.className = "anchored-object";
  icon.innerHTML = launcherObjectIcon(page);
  const tools = document.createElement("span");
  tools.className = "launcher-tools";
  const row = anchoredItem({ icon, name: t(page.label), side: tools, className: `launcher-row${hidden ? " is-off" : ""}` });
  row.dataset.page = page.key;
  if (hidden) {
    const show = document.createElement("button");
    show.type = "button";
    show.className = "launcher-show";
    show.title = t("launcher.show");
    show.setAttribute("aria-label", `${t("launcher.show")} — ${t(page.label)}`);
    show.textContent = "+";
    show.addEventListener("click", () => void setLauncherHidden(page.key, false));
    tools.appendChild(show);
    return row;
  }
  const hide = document.createElement("button");
  hide.type = "button";
  hide.className = "secondary launcher-hide";
  hide.title = t("launcher.hide");
  hide.setAttribute("aria-label", `${t("launcher.hide")} — ${t(page.label)}`);
  hide.textContent = "−";
  hide.addEventListener("click", () => void setLauncherHidden(page.key, true));
  const grip = document.createElement("button");
  grip.type = "button";
  grip.className = "launcher-grip";
  grip.title = t("launcher.reorder");
  grip.setAttribute("aria-label", `${t("launcher.reorder")} — ${t(page.label)}`);
  grip.innerHTML = LAUNCHER_GRIP;
  grip.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    e.stopPropagation();
    void moveLauncherPage(page.key, e.key === "ArrowUp" ? -1 : 1, { focus: true });
  });
  grip.addEventListener("click", (e) => {
    e.stopPropagation();
    openHubMenu(grip, [
      { label: t("launcher.moveUp"), iconHtml: hubSvg("up"), onClick: () => void moveLauncherPage(page.key, -1) },
      { label: t("launcher.moveDown"), iconHtml: hubSvg("down"), onClick: () => void moveLauncherPage(page.key, 1) },
    ]);
  });
  tools.append(hide, grip);
  bindLauncherDrag(row, page.key);
  return row;
}

/** Dragging a row before or after another of the shown ones. */
function bindLauncherDrag(row, key) {
  row.draggable = true;
  const clear = () => row.classList.remove("is-drop-before", "is-drop-after");
  row.addEventListener("dragstart", (e) => {
    launcher.dragKey = key;
    row.classList.add("is-dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", key);
  });
  row.addEventListener("dragend", () => {
    launcher.dragKey = null;
    row.classList.remove("is-dragging");
    for (const other of anchored.backdrop?.querySelectorAll(".is-drop-before, .is-drop-after") ?? []) other.classList.remove("is-drop-before", "is-drop-after");
  });
  row.addEventListener("dragover", (e) => {
    if (!launcher.dragKey || launcher.dragKey === key) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const box = row.getBoundingClientRect();
    const after = e.clientY > box.top + box.height / 2;
    row.classList.toggle("is-drop-before", !after);
    row.classList.toggle("is-drop-after", after);
  });
  row.addEventListener("dragleave", clear);
  row.addEventListener("drop", (e) => {
    e.preventDefault();
    const after = row.classList.contains("is-drop-after");
    clear();
    if (launcher.dragKey) void placeLauncherPage(launcher.dragKey, key, after);
  });
}

/** The keys shown and hidden as they are now, to write them back changed. */
function launcherKeys() {
  const arranged = launcherArrangedPages();
  return { order: arranged.map(({ page }) => page.key), hidden: arranged.filter((entry) => entry.hidden).map(({ page }) => page.key) };
}

/** Puts `key` before or after `targetKey`. */
async function placeLauncherPage(key, targetKey, after) {
  const { order, hidden } = launcherKeys();
  const from = order.indexOf(key);
  if (from < 0 || key === targetKey) return;
  order.splice(from, 1);
  const at = order.indexOf(targetKey);
  if (at < 0) return;
  order.splice(after ? at + 1 : at, 0, key);
  await saveLauncherMenu(order, hidden);
  renderLauncherPages();
}

/** Moves `key` one step up or down among the pages shown. */
async function moveLauncherPage(key, step, { focus = false } = {}) {
  const { order, hidden } = launcherKeys();
  const shown = order.filter((k) => !hidden.includes(k));
  const at = shown.indexOf(key);
  const to = at + step;
  if (at < 0 || to < 0 || to >= shown.length) return;
  // Swapped among the shown ones; the hidden keep their place at the end.
  const other = shown[to];
  const next = order.slice();
  next[order.indexOf(key)] = other;
  next[order.indexOf(other)] = key;
  await saveLauncherMenu(next, hidden);
  renderLauncherPages();
  if (focus) anchored.backdrop?.querySelector(`.launcher-row[data-page="${key}"] .launcher-grip`)?.focus({ preventScroll: true });
}

/** Hides a page, or puts it back at the end of the ones shown. */
async function setLauncherHidden(key, hide) {
  const { order, hidden } = launcherKeys();
  const next = hidden.filter((k) => k !== key);
  if (hide) next.push(key);
  // Shown first, hidden after: a page put back lands at the end of the shown ones.
  const reordered = [...order.filter((k) => !next.includes(k)), ...order.filter((k) => next.includes(k))];
  await saveLauncherMenu(reordered, next);
  renderLauncherPages();
  anchored.backdrop?.querySelector(hide ? ".launcher-show:last-of-type" : `.launcher-row[data-page="${key}"] .launcher-grip`)?.focus({ preventScroll: true });
}

/** "Default order": the server forgets the arrangement, every page comes back. */
async function resetLauncherMenu() {
  try {
    await api(`/api/system-menu?client=${encodeURIComponent(launcher.client)}`, { method: "DELETE" });
    launcher.menu = null;
    renderLauncherPages();
  } catch (err) {
    showToast(t("launcher.saveFailed", { error: err.message }), "ko");
  }
}

/* ---- Counters, the integrations, the page shown --------------------------- */

/** What waits on a page: a pill, said in full in its tooltip. */
function setLauncherCount(key, n, words) {
  const count = anchored.backdrop?.querySelector(`.anchored-item[data-page="${key}"] .anchored-count`);
  if (!count) return;
  count.classList.toggle("hidden", !n);
  count.textContent = n ? String(n) : "";
  count.title = n ? words(n) : "";
  if (n) count.setAttribute("aria-label", words(n));
  else count.removeAttribute("aria-label");
}

/** The integrations' things to open — the user's first — as icons with their
 *  names, then "Add", which opens the window of what the repositories offer. */
function fillLauncherApps(holder, tools) {
  // The same list as the one shown (the last one, then the server's): left as
  // it is, so that nothing blinks under the pointer.
  const drawn = JSON.stringify([...tools.mine, ...tools.others].map((app) => [app.key, app.name, app.meta ?? "", app.plugin?.icon ?? ""]));
  if (holder.dataset.drawn === drawn) return;
  holder.dataset.drawn = drawn;
  holder.removeAttribute("aria-busy");
  const tiles = [...tools.mine, ...tools.others].map((app) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "launcher-app";
    if (app.meta) button.title = `${app.name} — ${app.meta}`;
    const icon = document.createElement("span");
    icon.className = "launcher-app-ico";
    if (app.plugin) setPluginTile(icon, app.plugin);
    else icon.innerHTML = app.icon;
    const name = document.createElement("span");
    name.className = "launcher-app-name";
    name.textContent = app.name;
    button.append(icon, name);
    button.addEventListener("click", () => {
      closeAnchoredWindow();
      app.onOpen();
    });
    bindToolRowMenu(button, app.tab ?? null, app.onOpen);
    return button;
  });
  const add = document.createElement("button");
  add.type = "button";
  add.className = "launcher-app is-add";
  add.title = t("sidebar.plugins.manage");
  const icon = document.createElement("span");
  icon.className = "launcher-app-ico";
  icon.innerHTML = hubSvg("plus");
  const name = document.createElement("span");
  name.className = "launcher-app-name";
  name.textContent = t("launcher.add");
  add.append(icon, name);
  add.addEventListener("click", () => {
    closeAnchoredWindow();
    openPluginBrowser();
  });
  holder.replaceChildren(...tiles, add);
  placeAnchoredWindow();
}

/** Nothing to show yet — the first opening, before the server answered —:
 *  grey tiles in place of the icons, as the lists that wait do (.hub-skeleton). */
function fillLauncherWaiting(holder) {
  holder.setAttribute("aria-busy", "true");
  holder.replaceChildren(
    ...Array.from({ length: 6 }, () => {
      const tile = document.createElement("span");
      tile.className = "launcher-app is-waiting";
      tile.setAttribute("aria-hidden", "true");
      tile.innerHTML = '<span class="launcher-app-ico"></span><span class="launcher-app-name"></span>';
      return tile;
    }),
  );
}

/** The page shown, when it is one of the window's (renderSidebarFooter, app.js). */
function markSystemLauncherCurrent() {
  if (!anchoredWindowOpen("system")) return;
  const view = state.systemView;
  for (const page of SYSTEM_LAUNCHER_PAGES) {
    anchored.backdrop.querySelector(`[data-page="${page.key}"]:is(.anchored-item, .launcher-head-page)`)?.classList.toggle("is-current", Boolean(page.view) && page.view === view);
  }
}

/* ---- The Session window (2026-11-23) ---------------------------------------
   The Session button of the window's foot — the sidebar's own foot, moved in —
   opens the one window with what ends or restarts what the user is in: Lock,
   Sign out, Restart Allkin, Restart the machine. It took the place of the
   Session group of Settings › Account and security (the owner's request).
   Lock and Sign out act at once, as their buttons of the Settings did; the two
   restarts are the machine's own gestures (machine.js), offered only when the
   server can do them. Never a shutdown.
   One line per entry since 2026-12-22 — its glyph and its name, what it does in
   the tooltip. Restart the machine unfolds in place: what it interrupts, and
   the word to type (machineRebootForm); nothing else asks for a word. */
const SESSION_SIGN_OUT_ICON = `<svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${ACTION_GLYPHS["sign-out"]}"/></g></svg>`;

async function openSessionWindow() {
  if (document.querySelector(".session-dialog-backdrop")) return;
  closeAnchoredWindow();
  // What the machine can do, and whether it waits for a restart.
  const info = typeof loadMachine === "function" ? await loadMachine() : null;
  const can = (action) => Boolean(info?.actions?.includes(action));

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop session-dialog-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", t("session.title"));
  const modal = document.createElement("div");
  modal.className = "modal session-dialog";
  const head = document.createElement("div");
  head.className = "modal-head";
  const h2 = document.createElement("h2");
  h2.className = "modal-title";
  h2.textContent = t("session.title");
  head.append(h2, modalCloseButton());
  const body = document.createElement("div");
  body.className = "modal-body";
  const list = document.createElement("div");
  list.className = "session-actions";
  body.appendChild(list);
  modal.append(head, body);
  backdrop.appendChild(modal);

  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const entries = [...list.querySelectorAll("button.session-action")];
    const at = entries.indexOf(document.activeElement);
    if (!entries.length) return;
    e.preventDefault();
    entries[(at + (e.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length].focus();
  };

  /** An entry: its glyph and its name on one line, what it does in its tooltip. */
  const entry = ({ iconHtml, title, note, meta = "", disabled = false, warn = false, onClick }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `session-action${warn ? " is-warn" : ""}`;
    button.title = note;
    if (disabled) button.setAttribute("aria-disabled", "true");
    button.innerHTML = iconHtml;
    const name = document.createElement("span");
    name.className = "session-action-name";
    name.textContent = title;
    button.appendChild(name);
    if (meta) {
      const pill = document.createElement("span");
      pill.className = "session-action-meta";
      pill.textContent = meta;
      button.appendChild(pill);
    }
    button.addEventListener("click", () => onClick(button));
    list.appendChild(button);
    return button;
  };
  const leave = (action) => () => {
    close();
    void action();
  };

  // Without an unlock code, locking would ask for the full password, like
  // signing out: the entry is there, greyed, and says why when pressed.
  const hasPin = Boolean(authState.hasPin);
  entry({
    iconHtml: hubSvg("lock"),
    title: t("session.lock.title"),
    note: hasPin ? t("session.lock.note") : t("session.lock.needsCode"),
    disabled: !hasPin,
    onClick: hasPin ? leave(lockNow) : () => showToast(t("session.lock.needsCode"), "ko"),
  });
  entry({ iconHtml: SESSION_SIGN_OUT_ICON, title: t("session.logout.title"), note: t("session.logout.note"), onClick: leave(signOutNow) });
  if (can("restart-allkin") || can("reboot")) {
    const rule = document.createElement("hr");
    rule.className = "session-rule";
    list.appendChild(rule);
  }
  if (can("restart-allkin")) {
    entry({ iconHtml: hubSvg("restart"), title: t("machine.menu.restartAllkin"), note: t("session.restartAllkin.note"), onClick: leave(confirmAllkinRestart) });
  }
  if (can("reboot")) {
    const box = document.createElement("div");
    box.className = "session-reboot";
    const button = entry({
      iconHtml: machineIcon("power"),
      title: t("machine.menu.reboot.ok"),
      note: t("session.reboot.note"),
      meta: info.rebootRequired ? t("machine.menu.toDo") : "",
      warn: Boolean(info.rebootRequired),
      onClick: () => {
        const open = box.querySelector("form");
        button.setAttribute("aria-expanded", String(!open));
        box.classList.toggle("is-open", !open);
        if (open) {
          open.remove();
          return;
        }
        const form = machineRebootForm(info, close);
        box.appendChild(form);
        form.querySelector("input").focus();
        box.scrollIntoView({ block: "nearest" });
      },
    });
    button.setAttribute("aria-expanded", "false");
    box.appendChild(button);
    list.appendChild(box);
  }

  document.body.appendChild(backdrop);
  onModalDismiss(backdrop, close);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener("keydown", onKey, true);
  requestAnimationFrame(() => list.querySelector('button:not([aria-disabled="true"])')?.focus({ preventScroll: true }));
}

el("sm-session-btn").addEventListener("click", () => void openSessionWindow());
el("sm-backup-btn").addEventListener("click", () => {
  closeAnchoredWindow();
  void openBackupModal();
});
el("menu-btn").addEventListener("click", () => void openSystemLauncher());
