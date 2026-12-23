/* Competences — the skills an agent may load on demand (server: skills-store.ts,
   skills-repo.ts). The user reads "competence", the code keeps "skill".

   One page: every competence of the repositories, as tiles arranged by
   category, each with the pictures of the agents that use it (2026-12-22); a page per competence — who uses it (read
   only, 2026-11-23), its version, its author, its documentation. A
   competence is downloaded only when it is used (decided on 2026-11-03):
   giving it to an agent — from the agent's page (section Reach), which
   writes `skillIds` through PATCH /api/agents/:id — brings it to the machine
   on the way; a refresh of the repositories updates the ones already here.
   Loaded after app.js: it uses its helpers. */

const SKILLS_ICON =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="#fb7185" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="ph-light" transform="scale(0.09375)" fill="#fb7185" stroke="none"><path d="M250.82,90.71l-120-64a5.94,5.94,0,0,0-5.64,0l-120,64a6,6,0,0,0,0,10.58L34,116.67v49.62a14,14,0,0,0,3.55,9.32C50.42,189.94,79.29,214,128,214a127.21,127.21,0,0,0,50-9.73V240a6,6,0,0,0,12,0V198.35a113.18,113.18,0,0,0,28.45-22.75,13.91,13.91,0,0,0,3.55-9.31V116.67l28.82-15.38a6,6,0,0,0,0-10.58ZM128,202c-44,0-70-21.56-81.52-34.41a2,2,0,0,1-.48-1.3V123.07l79.18,42.22a6,6,0,0,0,5.64,0L178,140.13v51C165,197.35,148.45,202,128,202Zm82-35.71a2,2,0,0,1-.48,1.3A100.25,100.25,0,0,1,190,184.3V133.73l20-10.66Zm-22.15-45a6.27,6.27,0,0,0-1-.71l-56-29.86a6,6,0,0,0-5.64,10.58L175.25,128,128,153.2,20.75,96,128,38.8,235.25,96Z"/></g><g class="ph-duo" transform="scale(0.09375)" fill="#fb7185" stroke="none"><path d="M216,113.07v53.22a8,8,0,0,1-2,5.31c-11.3,12.59-38.9,36.4-86,36.4s-74.68-23.81-86-36.4a8,8,0,0,1-2-5.31V113.07L128,160Z" opacity="0.2"/><path d="M251.76,88.94l-120-64a8,8,0,0,0-7.52,0l-120,64a8,8,0,0,0,0,14.12L32,117.87v48.42a15.91,15.91,0,0,0,4.06,10.65C49.16,191.53,78.51,216,128,216a130,130,0,0,0,48-8.76V240a8,8,0,0,0,16,0V199.51a115.63,115.63,0,0,0,27.94-22.57A15.91,15.91,0,0,0,224,166.29V117.87l27.76-14.81a8,8,0,0,0,0-14.12ZM128,200c-43.27,0-68.72-21.14-80-33.71V126.4l76.24,40.66a8,8,0,0,0,7.52,0L176,143.47v46.34C163.4,195.69,147.52,200,128,200Zm80-33.75a97.83,97.83,0,0,1-16,14.25V134.93l16-8.53ZM188,118.94l-.22-.13-56-29.87a8,8,0,0,0-7.52,14.12L171,128l-43,22.93L25,96,128,41.07,231,96Z"/></g></svg>';

const skillsState = {
  /** Competences here (GET /api/skills). */
  list: [],
  /** The catalogue of the repositories, null until it answered. */
  catalogue: null,
  catalogueError: "",
  query: "",
  loaded: false,
  /** The competence whose page is open: { id, entry, local }, or null. */
  current: null,
  readme: new Map(),
  /** The last request to open a page: an older answer is ignored. */
  openSeq: 0,
};

/** The categories of the page, in the order it shows them (skills-store.ts
 *  knows the same list; a competence without one goes under "other"). */
const SKILL_CATEGORIES = ["writing", "code", "analysis", "communication", "organisation", "operations", "other"];

function openSkillsView() {
  openTab(null, "skills");
}

window.Allkin.registerTabKind("skills", {
  panels: ["skills-view"],
  icon: SKILLS_ICON,
  label: () => t("nav.skills"),
  scroller: () => el("skills-view"),
  activate: () => void loadSkillsPage(),
});

function showSkillPanel(name) {
  el("skills-browse").classList.toggle("hidden", name !== "browse");
  el("skill-page").classList.toggle("hidden", name !== "page");
  el("skills-view").scrollTop = 0;
}

/* ---- Loading ---- */

async function loadSkillsPage() {
  if (skillsState.current) {
    showSkillPanel("page");
    await openSkillPage(skillsState.current.id);
    return;
  }
  showSkillPanel("browse");
  await loadSkillList();
}

/** The competences here and the catalogue. `refresh` reads the repositories
 *  again, and the server then downloads every competence missing or older here. */
async function loadSkillList({ refresh = false } = {}) {
  if (!skillsState.loaded) hubSkeletons(el("skills-list"), 3);
  let catalogue;
  let installed;
  if (refresh) {
    // The downloads happen during that request: what is here is read after.
    [catalogue] = await Promise.allSettled([api("/api/skill-catalogue?refresh=1")]);
    [installed] = await Promise.allSettled([api("/api/skills")]);
  } else {
    [catalogue, installed] = await Promise.allSettled([api("/api/skill-catalogue"), api("/api/skills")]);
  }
  const errorEl = el("skills-error");
  if (installed.status === "fulfilled") {
    skillsState.list = installed.value.skills;
    errorEl.classList.add("hidden");
  } else {
    errorEl.textContent = installed.reason.message;
    errorEl.classList.remove("hidden");
  }
  if (catalogue.status === "fulfilled") {
    skillsState.catalogue = catalogue.value;
    skillsState.catalogueError = "";
  } else {
    skillsState.catalogueError = catalogue.reason.message;
  }
  skillsState.loaded = true;
  renderSkillList();
}

/* ---- One list, by category ---- */

function skillItems() {
  const installed = new Map(skillsState.list.map((k) => [k.id, k]));
  // Everything the repositories offer, here or not yet (2026-11-03).
  const catalogue = skillsState.catalogue?.skills ?? [];
  const items = catalogue.map((entry) => ({ id: entry.id, entry, local: installed.get(entry.id) ?? null }));
  for (const k of skillsState.list) if (!catalogue.some((e) => e.id === k.id)) items.push({ id: k.id, entry: null, local: k });
  return items;
}

/** The category of a competence: the catalogue's word, else the copy here's. */
function skillCategory(item) {
  const category = item.entry?.category ?? item.local?.category ?? "other";
  return SKILL_CATEGORIES.includes(category) ? category : "other";
}

function renderSkillList() {
  const items = skillItems();
  el("skills-count").innerHTML = tn("skills.count", items.length, { count: `<b>${items.length}</b>` });
  el("skills-refresh-btn").title = [t("skills.refresh"), skillsState.catalogueError ? t("skills.catalogue.unavailable") : ""].filter(Boolean).join("\n");

  const query = skillsState.query.trim();
  const shown = items
    .filter((item) => hubMatches(query, (item.local ?? item.entry).name, (item.local ?? item.entry).description, item.id, t(`skills.category.${skillCategory(item)}`)))
    .sort((a, b) => SKILL_CATEGORIES.indexOf(skillCategory(a)) - SKILL_CATEGORIES.indexOf(skillCategory(b)) || (a.local ?? a.entry).name.localeCompare((b.local ?? b.entry).name, I18n.locale));

  const list = el("skills-list");
  list.replaceChildren();
  if (shown.length === 0) {
    list.appendChild(
      hubEmpty({
        icon: SKILLS_ICON,
        title: items.length ? t("skills.empty.filtered") : t("skills.empty.title"),
        text: items.length ? "" : skillsState.catalogueError || t("skills.empty.text"),
        action: items.length ? null : { label: t("repos.open"), onClick: () => openReposSettings() },
      }),
    );
    return;
  }
  for (const category of SKILL_CATEGORIES) {
    const items = shown.filter((item) => skillCategory(item) === category);
    if (!items.length) continue;
    const section = document.createElement("section");
    const grid = document.createElement("div");
    grid.className = "page-tiles";
    for (const item of items) grid.appendChild(buildSkillTile(item));
    section.append(pageSectionHead(t(`skills.category.${category}`)), grid);
    list.appendChild(section);
  }
}

/** The agents that use a competence, by name — an integration's agent never
 *  has one of its own. */
function skillAgents(id) {
  return state.agents
    .filter((a) => !a.plugin && a.skillIds?.includes(id))
    .sort((a, b) => a.name.localeCompare(b.name, I18n.locale));
}

/** "Used by …", every name of the list. */
function skillUsedBy(agents) {
  return t("skills.agents.usedBy", { names: new Intl.ListFormat(I18n.locale, { type: "conjunction" }).format(agents.map((a) => a.name)) });
}

/** The pictures of the agents, stacked, then « +N » past `room` of them. */
function buildSkillAgentStack(agents, room) {
  const stack = document.createElement("span");
  stack.className = "skill-users-stack";
  // « +1 » would take the place of the picture it stands for.
  const shown = agents.length > room ? agents.slice(0, room - 1) : agents;
  for (const agent of shown) {
    const picture = document.createElement("span");
    picture.className = "skill-users-pic";
    renderAvatar(picture, agent);
    stack.appendChild(picture);
  }
  if (agents.length > shown.length) {
    const more = document.createElement("span");
    more.className = "skill-users-pic is-more";
    more.textContent = `+${agents.length - shown.length}`;
    stack.appendChild(more);
  }
  return stack;
}

/** How many pictures a tile stacks at most, « +N » included. */
const SKILL_TILE_AGENTS = 7;

/** One competence as a tile of the Missions page (2026-12-22): its icon, its
 *  name and, under it, the pictures of the agents that use it — or, in words,
 *  that nobody does or that it is not here yet. The description and the
 *  agents' names are in its tooltip; the tile opens its page. */
function buildSkillTile(item) {
  const source = item.local ?? item.entry;
  const agents = skillAgents(item.id);
  const status = agents.length ? skillUsedBy(agents) : item.local ? t("skills.agents.nobody") : t("skills.state.pending");
  const tile = document.createElement("div");
  tile.className = "page-tile";
  tile.tabIndex = 0;
  tile.setAttribute("role", "button");
  tile.setAttribute("aria-label", `${source.name}. ${status}`);
  tile.title = [source.description, status].filter(Boolean).join("\n");

  const picture = document.createElement("span");
  picture.className = "page-tile-pic service-tile plugin-tile skill-tile";
  setSkillTile(picture, source, skillCategory(item));
  const text = document.createElement("span");
  text.className = "page-tile-text";
  const name = document.createElement("span");
  name.className = "page-tile-title";
  name.textContent = source.name;
  const sub = document.createElement("span");
  sub.className = "page-tile-sub skill-tile-agents";
  if (agents.length) sub.appendChild(buildSkillAgentStack(agents, SKILL_TILE_AGENTS));
  else sub.textContent = status;
  text.append(name, sub);
  tile.append(picture, text);
  bindTileOpen(tile, () => void openSkillPage(item.id));
  return tile;
}

/** The picture of a competence: the icon file it ships, else its drawing in
 *  the colour of its category (`drawing` of its skill.json, 2026-11-18), else
 *  the drawing of its category. */
function setSkillTile(tile, k, category = k.category) {
  if (k.icon) {
    setPluginTile(tile, k);
    return;
  }
  const [drawing, family] = OBJECTS[`skills:${SKILL_CATEGORIES.includes(category) ? category : "other"}`];
  tile.innerHTML = objectIconMarkup(OBJECT_ICON_DRAWINGS[k.drawing] ? k.drawing : drawing, OBJECT_FAMILIES[family], `skill-${k.id ?? "x"}`);
}

/* ---- Refresh: the repositories read again, the competences here updated ---- */

/** The line of the downloads in the refresh window (`sync` of the progress). */
function skillSyncLine(sync) {
  if (!sync || sync.state === "pending") return { status: "pending", text: t("skills.refreshing.pending") };
  if (sync.state === "running") return { status: "running", text: t("skills.refreshing.downloading", { done: sync.done ?? 0, total: sync.total ?? 0 }) };
  const changed = (sync.downloaded?.length ?? 0) + (sync.updated?.length ?? 0);
  const failed = sync.failed ?? [];
  return {
    status: failed.length ? "error" : "done",
    text: failed.length ? tn("skills.refreshing.failed", failed.length) : changed ? tn("skills.refreshing.downloaded", changed) : t("skills.refreshing.upToDate"),
    title: failed.map((f) => `${f.id}: ${f.error}`).join("\n"),
  };
}

/** The Refresh button: the window of the Integrations page, with one line
 *  per source read, then the updates of the competences here. */
async function refreshSkillCatalogue() {
  const win = openCatalogueRefreshWindow(t("skills.refreshing.title"));
  const draw = (progress) => {
    const steps = progress.steps ?? [];
    const sync = progress.sync ?? null;
    const done = catalogueStepsDone(steps) + (sync?.state === "done" ? 1 : 0);
    return [[...catalogueSourceLines(steps), skillSyncLine(sync)], Math.round((done / (steps.length + 1)) * 100)];
  };
  const last = await followCatalogueRefresh(win, "/api/skill-catalogue/progress", () => loadSkillList({ refresh: true }), draw);
  if (!win.open) return;
  const cat = skillsState.catalogue;
  if (skillsState.catalogueError) {
    win.render(draw(last ?? {})[0], 100);
    win.finish(t("plugins.refreshing.failed", { error: skillsState.catalogueError }), true);
    return;
  }
  // The last reading may predate the end: the answer carries the full one.
  const sync = cat?.sync ?? last?.sync ?? { state: "done" };
  win.render(draw({ steps: cat?.refreshSteps ?? last?.steps ?? [], sync })[0], 100);
  const failed = sync.failed?.length ?? 0;
  win.finish([tn("skills.refreshing.summary", cat?.skills.length ?? 0), failed ? tn("skills.refreshing.summary.failed", failed) : ""].filter(Boolean).join(" "), failed > 0);
}

/* ---- The page of one competence ---- */

async function openSkillPage(id) {
  if (state.view !== "skills") openSkillsView();
  const seq = ++skillsState.openSeq;
  if (!skillsState.loaded) await loadSkillList();
  if (seq !== skillsState.openSeq) return;
  const item = skillItems().find((x) => x.id === id);
  if (!item) {
    closeSkillPage();
    return;
  }
  skillsState.current = item;
  const { entry, local } = item;
  const source = local ?? entry;
  setSkillTile(el("skill-page-icon"), source, skillCategory(item));
  el("skill-page-title").textContent = source.name;
  el("skill-page-sub").textContent = t(`skills.category.${skillCategory(item)}`);
  el("skill-page-version").textContent = local?.version ?? entry.version;
  el("skill-page-author").textContent = source.author ?? "";
  el("skill-page-author-row").classList.toggle("hidden", !source.author);

  const menu = el("skill-page-menu");
  menu.replaceChildren();
  const homepage = (entry ?? local)?.homepage;
  if (homepage) hubMoreButton(menu, () => [{ label: t("plugins.info.site"), icon: "doc", onClick: () => window.open(homepage, "_blank", "noopener,noreferrer") }], t("common.moreActions"));

  renderSkillUsers(item);
  showSkillPanel("page");

  const readme = el("skill-readme");
  const cached = skillsState.readme.get(`${local ? "local" : "catalogue"}:${id}:${source.version}`);
  if (cached) {
    readme.innerHTML = cached;
    return;
  }
  readme.textContent = t("plugins.doc.loading");
  try {
    const { markdown } = await api(local ? `/api/skills/${encodeURIComponent(id)}/readme` : `/api/skill-catalogue/${encodeURIComponent(id)}/readme`);
    if (skillsState.current?.id !== id) return;
    const html = window.renderMarkdown(markdown, { hardBreaks: false, ...(local ? { imageBase: `/api/skills/${encodeURIComponent(id)}/assets/` } : {}) });
    skillsState.readme.set(`${local ? "local" : "catalogue"}:${id}:${source.version}`, html);
    readme.innerHTML = html;
  } catch (err) {
    if (skillsState.current?.id === id) readme.textContent = err.message;
  }
}

/** How many pictures the bar stacks at most, « +N » included. */
const SKILL_USERS_SHOWN = 6;
const SKILL_USERS_SHOWN_PHONE = 4;

/** Who uses the competence, at the right of the page's bar (2026-11-23, style
 *  C « Dans la barre »): their pictures stacked,
 *  how many, their names in the tooltip; a press lists them, each opening its
 *  profile. Read only — a competence is given and taken away on the agent's
 *  page (the switches this page had until that day are gone). */
function renderSkillUsers(item) {
  const box = el("skill-page-users");
  box.replaceChildren();
  const agents = skillAgents(item.id);
  if (agents.length === 0) {
    const none = document.createElement("span");
    none.className = "skill-users-none";
    none.textContent = item.local ? t("skills.agents.nobody") : t("skills.state.pending");
    none.title = t("skills.agents.how");
    box.appendChild(none);
    return;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost skill-users-btn";
  button.title = skillUsedBy(agents);
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-haspopup", "menu");
  const stack = buildSkillAgentStack(agents, isMobileLayout() ? SKILL_USERS_SHOWN_PHONE : SKILL_USERS_SHOWN);
  const count = document.createElement("span");
  count.className = "skill-users-count";
  count.textContent = tn("skills.agents.count", agents.length);
  button.append(stack, count);
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", (e) => {
    e.stopPropagation(); // or the document's click closes the menu just opened
    openHubMenu(
      button,
      agents.map((agent) => ({
        label: agent.name,
        description: agent.description || "",
        oneLine: true, // the owner, 2026-11-23: never the whole description
        tab: { kind: "profile", agentId: agent.id },
        onClick: () => openTab(agent.id, "profile"),
      })),
      { label: t("skills.agents.title") },
    );
  });
  box.appendChild(button);
}

function closeSkillPage() {
  skillsState.current = null;
  showSkillPanel("browse");
  void loadSkillList();
}

/* ---- Wiring ---- */

el("skills-refresh-btn").addEventListener("click", () => void refreshSkillCatalogue());
el("skills-search").addEventListener("input", (e) => {
  skillsState.query = e.target.value;
  renderSkillList();
});
el("skill-back-btn").addEventListener("click", closeSkillPage);
