/**
 * The "+" of the send box (2026-12-20). The conversation lost the band it had
 * above its thread: what that band held, and the paperclip, are one menu at
 * the left of the field —
 *
 *   <the agent>     its picture and name (its profile), then its files, its
 *                   history and its settings as glyphs
 *   Auto-approve    under it, on a ground of its own: a switch, kept on the
 *                   agent, so for its next sessions too — greyed for an agent
 *                   that does not administer the system, which has no command
 *                   to approve
 *   ─
 *   Add a file
 *   Rights ›        a switch per right of the agent, its access to the system
 *                   as a double button, "All rights…"
 *   Competences ›   those the agent holds, "Add a competence…"
 *   Display ›       what the thread shows and how wide (2026-12-21), a switch
 *                   each: Exchanges between agents, Calls to the services —
 *                   the agent's, on unless switched off —, Full width, this
 *                   device's
 *   ─
 *   New session
 *   Sessions ›      the active ones
 *   All sessions…   the Sessions window, the archived ones with them
 *
 * Compacting the conversation is in the window of the context gauge.
 *
 * A right changed here is saved at once, as on the Agent page; a change that
 * restarts the agent reloads its conversation when the menu closes, as the
 * Agent page does when its window closes. An integration's agent has neither
 * rights nor competences to set, and a composer lent to another window offers
 * the file alone.
 */

/** The agent whose rights changed one that restarts it, while the menu is open. */
let plusMenuRestarted = null;

/** The rights of the menu, in the order of the Agent page: the field of the
 *  agent, its label, its glyph. Those that are on unless refused say so. */
const PLUS_RIGHTS = [
  { field: "canBrowseWeb", label: "profile.right.web", icon: "web" },
  { field: "canUseBrowser", label: "profile.right.browser", icon: "browser" },
  { field: "canTalkToAgents", label: "chat.plus.right.talk", icon: "users", onByDefault: true },
  { field: "canManageAgents", label: "profile.right.manage", icon: "userPlus" },
  { field: "canUseSubagents", label: "profile.right.subagents", icon: "tree" },
  { field: "canSchedule", label: "profile.right.schedule", icon: "clock" },
  { field: "canRemember", label: "agent.rights.memory.title", icon: "memory", onByDefault: true },
  { field: "canUseComputers", label: "profile.right.computers", icon: "desktop" },
  { field: "servicesReadOnly", label: "chat.plus.right.servicesReadOnly", icon: "plugs" },
];

const rightIsOn = (agent, right) => (right.onByDefault ? agent[right.field] !== false : Boolean(agent[right.field]));
const systemAccessOf = (agent) => (agent.canAdminSystem ? "admin" : agent.canReadSystem ? "read" : "none");

/** Saves one change of the agent's rights; false when it did not hold. */
async function patchAgentFromPlus(agentId, patch) {
  try {
    const { agent, restarted } = await api(`/api/agents/${encodeURIComponent(agentId)}`, { method: "PATCH", body: JSON.stringify(patch) });
    const index = state.agents.findIndex((a) => a.id === agentId);
    if (index >= 0) state.agents[index] = { ...state.agents[index], ...agent };
    afterAgentSaved(agentId);
    syncPlusApprove(agentId);
    if (restarted) plusMenuRestarted = agentId;
    return true;
  } catch (err) {
    showToast(t("common.notSaved", { error: err.message }), "error");
    return false;
  }
}

function plusRightsItems(agentId) {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) return [];
  const items = [
    { title: t("chat.plus.rights.head", { name: agent.name }) },
    {
      label: t("profile.right.system"),
      icon: "terminal",
      segments: {
        value: systemAccessOf(agent),
        options: ["none", "read", "admin"].map((value) => ({ value, label: t(`chat.plus.system.${value}`), title: t(`agent.rights.system.${value}.title`) })),
        onChange: (value) => patchAgentFromPlus(agentId, { canAdminSystem: value === "admin", canReadSystem: value === "read" }),
      },
    },
    ...PLUS_RIGHTS.map((right) => ({
      label: t(right.label),
      icon: right.icon,
      toggle: { on: rightIsOn(agent, right), onChange: (on) => patchAgentFromPlus(agentId, { [right.field]: on }) },
    })),
  ];
  items.push("sep", { label: t("chat.plus.rights.all"), icon: "gear", onClick: () => openAgentConfigPage(agentId, "rights") });
  return items;
}

/** The count beside "Rights": how many are granted, of how many. */
function plusRightsCount(agent) {
  const on = PLUS_RIGHTS.filter((right) => rightIsOn(agent, right)).length + (systemAccessOf(agent) === "none" ? 0 : 1);
  return t("chat.plus.rights.count", { on, total: PLUS_RIGHTS.length + 1 });
}

/** The picture of a competence, drawn as its page draws it. */
function plusSkillIcon(skill) {
  const tile = document.createElement("span");
  if (typeof setSkillTile === "function") setSkillTile(tile, skill);
  return tile.innerHTML;
}

function plusSkillsItems(agentId, installed) {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) return [];
  const known = new Map((installed ?? []).map((skill) => [skill.id, skill]));
  const held = agent.skillIds ?? [];
  const items = held.map((id) => {
    const skill = known.get(id) ?? { id, name: id };
    return { label: skill.name || id, iconHtml: plusSkillIcon(skill), onClick: () => void openSkillPage(id) };
  });
  if (items.length === 0) items.push({ title: t("chat.plus.skills.none") });
  items.push("sep", { label: t("chat.plus.skills.add"), icon: "plus", onClick: () => openAgentConfigPage(agentId, "skills") });
  return items;
}

/** The active sessions of the agent, the latest first, the one shown marked.
 *  The archived ones are in the Sessions window, an entry of the menu itself. */
function plusSessionsItems(agentId, active) {
  return active.map((session) => {
    const title = session.title || t("sessions.emptyTitle");
    return {
      label: title,
      plain: true,
      meta: sessionRowDate(session),
      // The agent at work in it: the dot of its state, before the date.
      dot: session.working ? "info" : null,
      active: session.id === state.currentSessionId,
      onClick: () => {
        try {
          openChatSession(agentId, session.id, { name: title });
        } catch (err) {
          showToast(t("chat.session.resumeFailed", { message: err.message }), "error");
        }
      },
    };
  });
}

/** The agent, at the head of the menu: its picture and its name lead to its
 *  profile, its other pages are the glyphs at the right. */
function plusAgentHead(agent) {
  return {
    label: agent.name,
    title: t("agents.menu.profile"),
    iconHtml: plusAvatarHtml(agent),
    onClick: () => openTab(agent.id, "profile"),
    tools: [
      TAB_VIEWS.has("files") && { label: t("agents.menu.files"), icon: "folder", onClick: () => openTab(agent.id, "files") },
      { label: t("agents.menu.history"), icon: "history", onClick: () => openTab(agent.id, "history") },
      { label: t("agents.menu.settings"), icon: "gear", onClick: () => openAgentConfigPage(agent.id) },
    ].filter(Boolean),
  };
}

function plusAvatarHtml(agent) {
  const face = document.createElement("span");
  face.className = "hub-menu-avatar";
  renderAvatar(face, agent);
  return face.outerHTML;
}

/** What the thread shows, and its width: a switch each. The width only where
 *  the page is wider than the column of the messages. */
function plusDisplayItems(agentId) {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) return [];
  const thread = el("chat-messages");
  const column = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--measure")) * parseFloat(getComputedStyle(document.documentElement).fontSize);
  return [
    {
      label: t("chat.plus.show.exchanges"),
      icon: "users",
      title: t("chat.plus.show.exchanges.tip"),
      toggle: { on: showsExchanges(agent), onChange: (on) => patchAgentFromPlus(agent.id, { showAgentExchanges: on }) },
    },
    {
      label: t("chat.plus.show.services"),
      icon: "plugs",
      title: t("chat.plus.show.services.tip"),
      toggle: { on: showsServiceCalls(agent), onChange: (on) => patchAgentFromPlus(agent.id, { showServiceCalls: on }) },
    },
    thread.clientWidth > column + 80 && {
      label: t("chat.fullWidth"),
      icon: "width",
      title: t("chat.fullWidth.note"),
      toggle: { on: chatIsFullWidth(), onChange: (on) => setChatWidth(on) },
    },
  ];
}

/** The switch of the head, as the menu open holds it. */
let plusApprove = null;

/** Auto-approve, in the head of the menu: always there, greyed with why for
 *  an agent without the right to administer the system. */
function plusApproveItem(agent) {
  const admin = Boolean(agent.canAdminSystem);
  return {
    label: t("chat.plus.autoApprove"),
    icon: "bolt",
    headline: true,
    disabled: !admin,
    title: t(admin ? "chat.plus.autoApprove.tip" : "chat.plus.autoApprove.needsAdmin"),
    toggle: { on: admin && Boolean(agent.autoApproveAll), danger: true, onChange: (on) => setAutoApprove(on) },
  };
}

/** The right to administer given or taken in the sub-menu: the switch follows
 *  at once, on screen and in the entry a phone comes back to. */
function syncPlusApprove(agentId) {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!plusApprove || !agent) return;
  const { disabled, title, toggle } = plusApproveItem(agent);
  Object.assign(plusApprove, { disabled, title });
  plusApprove.toggle.on = toggle.on;
  const row = el("hub-menu").querySelector("button.is-headline");
  if (!row) return;
  row.disabled = disabled;
  row.title = title;
  row.setAttribute("aria-checked", String(toggle.on));
}

async function openComposerPlusMenu() {
  const button = el("plus-btn");
  closeChatPopovers();
  // A second press closes the menu it opened.
  if (button.getAttribute("aria-expanded") === "true") {
    closeHubMenu();
    return;
  }
  const file = { label: t("chat.plus.file"), icon: "paperclip", onClick: () => el("file-input").click() };
  const agent = currentAgent();
  if (!agent || chatPanelsLentTo()) {
    openHubMenu(button, [file], { align: "start", label: t("chat.plus.tip") });
    return;
  }
  const agentId = agent.id;
  // Read as the menu opens: a session archived elsewhere, a competence given
  // on the Agent page, are there.
  const [sessions, installed] = await Promise.all([
    refreshAgentSessions(agentId),
    agent.plugin ? null : api("/api/skills").then((r) => r.skills ?? [], () => []),
  ]);
  if (currentAgent()?.id !== agentId) return;
  const active = (sessions ?? []).filter((s) => s.status === "active").sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const fresh = state.agents.find((a) => a.id === agentId) ?? agent;
  plusApprove = plusApproveItem(fresh);
  const items = [
    plusAgentHead(fresh),
    plusApprove,
    "sep",
    file,
    !fresh.plugin && { label: t("chat.plus.rights"), icon: "shieldCheck", meta: plusRightsCount(fresh), submenu: () => plusRightsItems(agentId) },
    !fresh.plugin && { label: t("chat.plus.skills"), icon: "cap", meta: String((fresh.skillIds ?? []).length || ""), submenu: () => plusSkillsItems(agentId, installed) },
    { label: t("chat.plus.display"), icon: "eye", submenu: () => plusDisplayItems(agentId) },
    "sep",
    { label: t("chat.plus.newSession"), icon: "plus", onClick: () => void startNewSession() },
    active.length > 0 && { label: t("chat.plus.sessions"), icon: "chats", meta: tn("chat.plus.sessions.open", active.length), submenu: () => plusSessionsItems(agentId, active) },
    {
      label: sessions ? t("chat.session.allCount", { length: sessions.length }) : t("chat.session.all"),
      icon: "list",
      onClick: () => void openSessionsDialog(),
    },
  ];
  plusMenuRestarted = null;
  openHubMenu(button, items, {
    align: "start",
    label: t("chat.plus.tip"),
    onClose: () => {
      const restarted = plusMenuRestarted;
      plusMenuRestarted = null;
      plusApprove = null;
      // A right that restarts the agent: its conversation on screen is read
      // again, behind the loading page, as when the Agent page closes.
      if (restarted) void reloadAgentSession(restarted);
    },
  });
}

el("plus-btn").addEventListener("click", (e) => {
  // The click must not reach the document, whose listener would close the
  // menu it opens.
  e.stopPropagation();
  void openComposerPlusMenu();
});
