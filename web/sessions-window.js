/* The Sessions window of an agent (2026-12-21, style D "Cleanup", chosen
   among five): the one window, its active sessions in a card, the archived
   ones in another, folded by age. A click opens a session — an archived one
   is resumed, the others untouched —; at the end of a row its bin, and, under
   the pointer, a tab of its own and Archive; the right click (long press) has
   them all, and Rename. Deleting many at once: the button of a period, or
   "Cleanup" in the foot — the empty ones and those of a certain age, archived
   or active, or every archived one. An active one is left when it is open in
   a tab, or held: the agent at work in it, a reply not read, a goal under way
   (`held`, the server's, which checks it again when it deletes). */

const SESSIONS_DAY_MS = 86_400_000;

/** The periods of the archived sessions, by days since the last message. */
const SESSION_PERIODS = [
  { key: "week", holds: (days) => days <= 7 },
  { key: "month", holds: (days) => days > 7 && days <= 30 },
  { key: "older", holds: (days) => days > 30 },
];

/** The window shown: { agentId, paint(sessions) }, null when closed.
 *  refreshAgentSessions hands it every list it reads. */
let sessionsWindow = null;

const sessionAgeDays = (session) => (Date.now() - new Date(session.updatedAt).getTime()) / SESSIONS_DAY_MS;

/** When a session last spoke: the time today, the day within a week, the date before. */
function sessionWindowDate(session) {
  const date = new Date(session.updatedAt);
  const show = (options) => new Intl.DateTimeFormat(I18n.locale, options).format(date);
  const days = sessionAgeDays(session);
  if (date.toDateString() === new Date().toDateString()) return show({ hour: "2-digit", minute: "2-digit" });
  if (days < 6) return show({ weekday: "short", hour: "2-digit", minute: "2-digit" });
  if (date.getFullYear() === new Date().getFullYear()) return show({ day: "numeric", month: "short" });
  return show({ day: "numeric", month: "short", year: "numeric" });
}

async function openSessionsDialog() {
  const agentId = state.currentAgentId;
  if (!agentId) return;
  const backdrop = el("sessions-dialog-template").content.cloneNode(true).firstElementChild;
  const body = backdrop.querySelector(".modal-body");
  const meta = backdrop.querySelector(".modal-head-meta");
  const cleanup = backdrop.querySelector(".sw-cleanup");
  backdrop.querySelector(".modal-icon").innerHTML = hubSvg("chats");
  backdrop.querySelector(".modal-title").textContent = t("sessions.of", { name: state.agents.find((a) => a.id === agentId)?.name || agentId });
  cleanup.innerHTML = `${hubSvg("broom")}<span></span>`;
  cleanup.lastElementChild.textContent = t("sessions.cleanup");
  const create = backdrop.querySelector(".sw-new");
  create.innerHTML = `${hubSvg("plus")}<span></span>`;
  create.lastElementChild.textContent = t("chat.plus.newSession");

  let sessions = null;
  /** The periods unfolded; the first one that holds something at opening. */
  let unfolded = null;

  const close = () => {
    document.removeEventListener("keydown", onKey);
    if (sessionsWindow?.close === close) sessionsWindow = null;
    backdrop.remove();
  };
  const onKey = (e) => {
    // A menu or a confirmation over the window takes the key first.
    if (e.key === "Escape" && !e.defaultPrevented && !menuOpenAtKey && el("app-dialog").classList.contains("hidden")) close();
  };
  let menuOpenAtKey = false;
  const beforeKey = (e) => {
    if (!backdrop.isConnected) document.removeEventListener("keydown", beforeKey, true);
    else if (e.key === "Escape") menuOpenAtKey = Boolean(hubMenuAnchor);
  };
  const fail = (err) => showToast(err.message, "error");
  const reload = async () => {
    try {
      paint((await api(`/api/agents/${agentId}/sessions`)).sessions);
    } catch (err) {
      fail(err);
    }
  };

  const titleOf = (session) => session.title || t("sessions.emptyTitle");
  const isActive = (session) => session.status === "active";
  const isOpen = (session) => (session.id === state.currentSessionId && agentId === state.currentAgentId) || Boolean(findTab(agentId, "chat", session.id));
  /** What a cleanup may take: any archived session, an active one nothing holds. */
  const cleanable = () => (sessions ?? []).filter((s) => !isActive(s) || (!s.held && !isOpen(s)));
  const CLEANUPS = {
    empty: (s) => s.empty === true,
    week: (s) => sessionAgeDays(s) > 7,
    month: (s) => sessionAgeDays(s) > 30,
    archived: (s) => !isActive(s),
  };

  async function open(session, newTab = false) {
    try {
      if (isActive(session)) openChatSession(agentId, session.id, { newTab, name: titleOf(session) });
      else await resumeSession(agentId, session.id, { newTab, name: titleOf(session) });
      close();
    } catch (err) {
      showToast(t("chat.session.resumeFailed", { message: err.message }), "error");
    }
  }
  const archive = (session) => archiveSessionFromList(agentId, session.id).then(reload);
  const remove = (session) => deleteSessionFromList(agentId, session.id).then(reload);

  /** Deletes several sessions at once, after one confirmation. */
  async function removeMany(list) {
    if (list.length === 0) return;
    const ok = await appConfirm({
      title: t("common.confirmation"),
      text: tn("sessions.cleanup.text", list.length),
      okLabel: t("common.delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      const { deleted } = await api(`/api/agents/${agentId}/sessions/cleanup`, { method: "POST", body: JSON.stringify({ sessions: list.map(({ id, status, updatedAt }) => ({ id, status, updatedAt })) }) });
      invalidateRenderedChat(agentId);
      sessionsLeft(agentId, deleted);
      showToast(tn("sessions.cleanup.done", deleted.length));
    } catch (err) {
      fail(err);
    }
    await reload();
  }

  function openRowMenu(session, row, at) {
    openHubMenu(
      row,
      [
        { label: t(isActive(session) ? "sessions.show" : "chat.session.resume"), icon: "chat", onClick: () => void open(session) },
        { label: t("chat.session.openTab"), icon: "doc", onClick: () => void open(session, true) },
        { label: t("common.rename"), icon: "edit", onClick: () => void renameSessionFromList(agentId, session).then(reload) },
        "sep",
        isActive(session) && { label: t("sessions.archive"), icon: "history", onClick: () => void archive(session) },
        { label: t("common.delete"), icon: "trash", danger: true, onClick: () => void remove(session) },
      ].filter(Boolean),
      { at },
    );
  }

  function tool(glyph, label, onClick, className = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `ghost sw-tool ${className}`.trim();
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = hubSvg(glyph);
    button.addEventListener("click", onClick);
    return button;
  }

  function buildRow(session) {
    const shown = isActive(session) && session.id === state.currentSessionId && agentId === state.currentAgentId;
    const row = document.createElement("div");
    row.className = "sw-row" + (shown ? " is-current" : "");
    row.dataset.sessionId = session.id;
    const main = document.createElement("button");
    main.type = "button";
    main.className = "ghost sw-main";
    main.title = titleOf(session);
    const mark = document.createElement("span");
    mark.className = "sw-mark";
    if (session.working) mark.append(sessionWorkingDots());
    else if (isActive(session) && (session.unread || 0) > 0 && !shown) mark.append(liveDot("green", tn("agents.unread", session.unread)));
    else mark.classList.add(shown ? "is-shown" : isActive(session) ? "is-active" : "is-archived");
    const name = document.createElement("span");
    name.className = "sw-name";
    name.textContent = titleOf(session);
    main.append(mark, name);
    if (shown) {
      const tag = document.createElement("span");
      tag.className = "sw-tag";
      tag.textContent = t("sessions.shown");
      main.append(tag);
    }
    const when = document.createElement("span");
    when.className = "sw-when";
    when.textContent = sessionWindowDate(session);
    when.title = new Date(session.updatedAt).toLocaleString(I18n.locale);
    main.append(when);
    main.addEventListener("click", () => void open(session));
    row.append(main, tool("doc", t("chat.session.openTab"), () => void open(session, true), "is-hover"));
    if (isActive(session)) row.append(tool("archive", t("sessions.archive"), () => void archive(session), "is-hover"));
    row.append(tool("trash", t("common.delete"), () => void remove(session), "is-bin"));
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openRowMenu(session, row, { x: e.clientX, y: e.clientY });
    });
    bindLongPress(row, (touch) => openRowMenu(session, row, { x: touch.clientX, y: touch.clientY }));
    return row;
  }

  function buildCard(label, count, children) {
    const section = document.createElement("section");
    const head = document.createElement("h3");
    head.className = "sw-head";
    head.textContent = label;
    const n = document.createElement("span");
    n.textContent = count;
    head.append(n);
    const card = document.createElement("div");
    card.className = "sw-card";
    card.append(...children);
    section.append(head, card);
    return section;
  }

  function buildPeriod(key, list) {
    const open = unfolded.has(key);
    const box = document.createElement("div");
    box.className = "sw-period" + (open ? " is-open" : "");
    const head = document.createElement("div");
    head.className = "sw-period-head";
    const fold = document.createElement("button");
    fold.type = "button";
    fold.className = "ghost sw-fold";
    fold.setAttribute("aria-expanded", open ? "true" : "false");
    fold.innerHTML = `${hubSvg("caretRight")}<span class="sw-fold-name"></span><span class="sw-fold-count"></span>`;
    fold.querySelector(".sw-fold-name").textContent = t(`sessions.period.${key}`);
    fold.querySelector(".sw-fold-count").textContent = list.length;
    fold.addEventListener("click", () => {
      if (unfolded.has(key)) unfolded.delete(key);
      else unfolded.add(key);
      paint(sessions);
      body.querySelector(`.sw-period[data-period="${key}"] .sw-fold`)?.focus({ preventScroll: true });
    });
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "ghost sw-clear";
    clear.textContent = tn("sessions.period.delete", list.length);
    clear.addEventListener("click", () => void removeMany(list));
    head.append(fold, clear);
    box.dataset.period = key;
    box.append(head);
    if (open) box.append(...list.map(buildRow));
    return box;
  }

  function paint(list) {
    if (!backdrop.isConnected) return;
    sessions = list;
    const active = sessions.filter(isActive);
    const archived = sessions.filter((s) => !isActive(s));
    const periods = SESSION_PERIODS.map(({ key, holds }) => ({ key, list: archived.filter((s) => holds(sessionAgeDays(s))) })).filter((p) => p.list.length > 0);
    unfolded ??= new Set(periods.slice(0, 1).map((p) => p.key));
    meta.textContent = tn("sessions.count", sessions.length);
    cleanup.disabled = !cleanable().some((s) => Object.values(CLEANUPS).some((takes) => takes(s)));
    const cards = [];
    if (active.length) cards.push(buildCard(t("sessions.group.active"), active.length, active.map(buildRow)));
    if (archived.length) cards.push(buildCard(t("sessions.group.archived"), archived.length, periods.map((p) => buildPeriod(p.key, p.list))));
    if (cards.length === 0) {
      const none = document.createElement("p");
      none.className = "dim sw-none";
      none.textContent = t("sessions.none");
      cards.push(none);
    }
    const top = body.scrollTop;
    body.replaceChildren(...cards);
    body.scrollTop = top;
  }

  cleanup.addEventListener("click", (e) => {
    e.stopPropagation();
    const entry = (label, list, danger = false) => ({ label, meta: String(list.length), danger, disabled: list.length === 0, onClick: () => void removeMany(list) });
    openHubMenu(cleanup, [
      { title: t("sessions.cleanup.menu") },
      entry(t("sessions.cleanup.empty"), cleanable().filter(CLEANUPS.empty)),
      entry(t("sessions.cleanup.olderThan", { days: 7 }), cleanable().filter(CLEANUPS.week)),
      entry(t("sessions.cleanup.olderThan", { days: 30 }), cleanable().filter(CLEANUPS.month)),
      "sep",
      entry(t("sessions.cleanup.all"), cleanable().filter(CLEANUPS.archived), true),
    ], { align: "start" });
  });
  create.addEventListener("click", () => {
    close();
    void startNewSession();
  });
  onModalDismiss(backdrop, close);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });

  sessionsWindow?.close();
  // Beside the other windows of the page: the confirmation opens above it.
  el("app-screen").append(backdrop);
  document.addEventListener("keydown", beforeKey, true);
  document.addEventListener("keydown", onKey);
  sessionsWindow = { agentId, paint, close };
  await reload();
}
