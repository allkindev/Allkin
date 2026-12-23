/* ===========================================================================
   Updates: a tool of the tab bar and its window (2026-12-22).

   The button is grey while there is nothing to install, lit whole when an
   update waits, a ring that fills while one is being installed, red after a
   failure. Its window — one of the windows under their button
   (openAnchoredWindow, app.js) — shows Allkin at its head, on a banner of its
   own since installing it restarts it, then the integrations that came from
   the repositories. The banner is dark on the light theme and light on the
   dark one (--upd-hero-*, style.css). The competences update by themselves:
   the window says it, it asks nothing.

   The server gathers what waits (GET /api/updates, server/updates-routes.ts).
   Read at the start, at a notification and when the window opens — no timer,
   but while an installation of Allkin runs. Each time the user signs in,
   unlocks or opens Allkin, the repositories are asked too
   (checkUpdatesAtSignIn).
   =========================================================================== */

const UPD_GLYPHS = {
  up: "M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26Zm0,192a90,90,0,1,1,90-90A90.1,90.1,0,0,1,128,218Zm36.24-102.24a6,6,0,1,1-8.48,8.48L134,102.49V168a6,6,0,0,1-12,0V102.49l-21.76,21.75a6,6,0,0,1-8.48-8.48l32-32a6,6,0,0,1,8.48,0Z",
  check: "M222,48V96a6,6,0,0,1-6,6H168a6,6,0,0,1,0-12h33.52L183.47,72a81.51,81.51,0,0,0-57.53-24h-.46A81.5,81.5,0,0,0,68.19,71.28a6,6,0,1,1-8.38-8.58,93.38,93.38,0,0,1,65.67-26.76H126a93.45,93.45,0,0,1,66,27.53l18,18V48a6,6,0,0,1,12,0ZM187.81,184.72a81.5,81.5,0,0,1-57.29,23.34h-.46a81.51,81.51,0,0,1-57.53-24L54.48,166H88a6,6,0,0,0,0-12H40a6,6,0,0,0-6,6v48a6,6,0,0,0,12,0V174.48l18,18.05a93.45,93.45,0,0,0,66,27.53h.52a93.38,93.38,0,0,0,65.67-26.76,6,6,0,1,0-8.38-8.58Z",
  restart: "M238,56v48a6,6,0,0,1-6,6H184a6,6,0,0,1,0-12h32.55l-30.38-27.8c-.06-.06-.12-.13-.19-.19a82,82,0,1,0-1.7,117.65,6,6,0,0,1,8.24,8.73A93.46,93.46,0,0,1,128,222h-1.28A94,94,0,1,1,194.37,61.4L226,90.35V56a6,6,0,1,1,12,0Z",
  tick: "M228.24,76.24l-128,128a6,6,0,0,1-8.48,0l-56-56a6,6,0,0,1,8.48-8.48L96,191.51,219.76,67.76a6,6,0,0,1,8.48,8.48Z",
  info: "M142,176a6,6,0,0,1-6,6,14,14,0,0,1-14-14V128a2,2,0,0,0-2-2,6,6,0,0,1,0-12,14,14,0,0,1,14,14v40a2,2,0,0,0,2,2A6,6,0,0,1,142,176ZM124,94a10,10,0,1,0-10-10A10,10,0,0,0,124,94Zm106,34A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z",
  dots: "M138,128a10,10,0,1,1-10-10A10,10,0,0,1,138,128ZM60,118a10,10,0,1,0,10,10A10,10,0,0,0,60,118Zm136,0a10,10,0,1,0,10,10A10,10,0,0,0,196,118Z",
};

/** How many lines of what is new the banner shows. */
const UPD_NEWS = 3;
const UPD_POLL_MS = 1500;

const upd = {
  /** The last answer of GET /api/updates; null until one came — an older
   *  server has none, and the button then stays away. */
  data: null,
  checking: false,
  /** The check under way is the one of a sign-in: the button does not turn. */
  quiet: false,
  /** The integrations being installed from this window: id → "wait", "run",
   *  "done" or "error", with their name and version. */
  queue: new Map(),
  /** Why the last thing asked from the window failed, shown in it. */
  error: "",
  reading: null,
  again: false,
  poll: null,
};

function updIcon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${UPD_GLYPHS[name]}"/></g></svg>`;
}

function updEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** `key` names a button across two drawings: the one that had the focus gets
 *  it back. */
function updButton(key, label, onClick, { className = "secondary", icon = "", title = "", disabled = false } = {}) {
  const button = updEl("button", className);
  button.type = "button";
  button.dataset.upd = key;
  if (icon) button.innerHTML = updIcon(icon);
  if (label) button.appendChild(updEl("span", "", label));
  if (title) {
    button.title = title;
    button.setAttribute("aria-label", title);
  }
  button.disabled = disabled;
  button.addEventListener("click", onClick);
  return button;
}

// ---- Where things stand ----

function updAllkin() {
  const allkin = upd.data?.allkin;
  const check = allkin?.check ?? null;
  const code = Boolean(check && !check.upToDate);
  const engine = check?.engineVersion ?? null;
  const job = allkin?.job ?? null;
  return {
    allkin,
    check,
    code,
    engine,
    job,
    waits: code || Boolean(engine),
    // The engine alone installs in place, whatever the state of the folder.
    installable: code ? allkin.updatable && !allkin.dirty : Boolean(engine),
    running: Boolean(job && (job.status === "running" || job.restarting)),
  };
}

function updIntegrations() {
  return upd.data?.integrations.updates ?? [];
}

function updInstalling() {
  return [...upd.queue.values()].some((item) => item.state === "wait" || item.state === "run");
}

function updCount() {
  const { waits, job } = updAllkin();
  return (waits && job?.status !== "done" ? 1 : 0) + updIntegrations().length;
}

/** "none", "check", "wait", "run" or "fail": what the button shows. */
function updState() {
  const { running, job } = updAllkin();
  if (running || updInstalling()) return "run";
  if (upd.checking && !upd.quiet) return "check";
  if (job?.status === "error" || [...upd.queue.values()].some((item) => item.state === "error")) return "fail";
  return updCount() ? "wait" : "none";
}

/** The share done, on the steps and the integrations really finished. */
function updPercent() {
  const { running, job } = updAllkin();
  if (running) return Math.round((job.steps.filter((s) => s.status === "done").length / Math.max(1, job.steps.length)) * 100);
  const items = [...upd.queue.values()];
  return items.length ? Math.round((items.filter((i) => i.state === "done" || i.state === "error").length / items.length) * 100) : 0;
}

// ---- The button ----

const UPD_BUTTON = el("header-updates-btn");
const UPD_BUTTON_GLYPH = UPD_BUTTON.innerHTML;

function updRing(percent) {
  return `<svg class="upd-ring" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9.5" stroke-opacity="0.22" stroke-width="2.4"/><circle cx="12" cy="12" r="9.5" stroke-width="2.4" stroke-linecap="round" pathLength="100" stroke-dasharray="${Math.max(4, percent)} 100" transform="rotate(-90 12 12)"/><path d="M12 8v7M9 12.2l3 3 3-3" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function updRenderButton() {
  if (!upd.data) return;
  const state = updState();
  const percent = updPercent();
  const drawn = `${state}:${state === "run" ? percent : ""}`;
  if (UPD_BUTTON.dataset.drawn !== drawn) {
    UPD_BUTTON.dataset.drawn = drawn;
    UPD_BUTTON.dataset.state = state;
    UPD_BUTTON.innerHTML = state === "run" ? updRing(percent) : state === "check" ? updIcon("check") : UPD_BUTTON_GLYPH;
    // Something to say: the chevron of the bar never folds it away.
    UPD_BUTTON.classList.toggle("is-on", state !== "none");
  }
  const count = updCount();
  const what =
    state === "run" ? t("updates.state.run", { percent }) : state === "check" ? t("updates.checking") : state === "fail" ? t("updates.state.fail") : count ? tn("updates.state.wait", count) : t("updates.upToDate");
  const label = `${t("updates.title")} — ${what}`;
  UPD_BUTTON.title = label;
  UPD_BUTTON.setAttribute("aria-label", label);
  if (UPD_BUTTON.dataset.unavailable === "1") {
    UPD_BUTTON.dataset.unavailable = "";
    applyHeaderTools();
  }
}

// ---- The window ----

function updOpen() {
  if (anchoredWindowOpen("updates")) {
    closeAnchoredWindow();
    return;
  }
  const shown = openAnchoredWindow({ key: "updates", button: UPD_BUTTON, title: t("updates.title"), icon: updIcon("up"), className: "anchored-updates" });
  if (!shown) return;
  updRender();
  void refreshUpdates();
}

/** What is new, a few lines of it: the commits, or the list of the release's
 *  notes. A note without a list has nothing to show here. */
function updNews(check) {
  const commits = (check?.commits ?? []).map((c) => c.subject).filter((s) => !/^Release v/.test(s));
  if (commits.length) return commits.slice(0, UPD_NEWS);
  return String(check?.notes ?? "")
    .split("\n")
    .map((line) => /^\s*[-*]\s+(.+)$/.exec(line)?.[1] ?? "")
    .map((line) => line.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]{1,2}/g, "").replace(/ by @\S+ in \S+$/, "").trim())
    .filter(Boolean)
    .slice(0, UPD_NEWS);
}

function updOpenSettings() {
  closeAnchoredWindow();
  openSettingsView("system", "settings-about-group");
}

function updNote(text, action = null) {
  const note = updEl("p", "upd-note");
  note.innerHTML = updIcon("info");
  note.appendChild(updEl("span", "", text));
  if (action) note.appendChild(action);
  return note;
}

function updHero() {
  const { allkin, check, code, engine, job, waits, installable, running } = updAllkin();
  const hero = updEl("section", "upd-hero");
  const top = updEl("div", "upd-hero-top");
  const logo = updEl("img", "upd-hero-logo");
  logo.src = "/logo.webp";
  logo.alt = "";
  const words = updEl("div", "upd-hero-words");
  top.append(logo, words);
  hero.appendChild(top);
  const say = (title, sub) => words.append(updEl("b", "", title), updEl("span", "", sub));
  const target = code ? t("updates.allkin.name", { version: check.version ?? check.commit ?? "" }) : t("updates.engine.name", { version: engine ?? "" });

  if (running) {
    const now = job.steps.findIndex((s) => s.status === "running");
    const next = now >= 0 ? now : job.steps.findIndex((s) => s.status === "pending");
    const at = next >= 0 ? next : job.steps.length - 1;
    say(
      waits ? t("updates.installing", { name: target }) : t("updates.installing.plain"),
      job.restarting ? t("updates.restarting") : job.waitingFor ? tn("updates.waiting", job.waitingFor) : t("updates.step", { step: at + 1, total: job.steps.length, name: job.steps[at]?.label ?? "" }),
    );
    const track = updEl("div", "upd-bar");
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(updPercent()));
    track.appendChild(updEl("i")).style.width = `${updPercent()}%`;
    const steps = updEl("ol", "upd-steps");
    for (const step of job.steps) steps.appendChild(updEl("li", `is-${step.status}`, step.label));
    hero.append(track, steps);
    return hero;
  }

  if (job?.status === "done") {
    // Not a service: the new version is there, the restart is the user's.
    say(t("updates.allkin.installed"), t("updates.allkin.restartByHand"));
    return hero;
  }

  if (!waits) {
    say(t("updates.allkin.name", { version: allkin.version }), check ? t("updates.upToDate.allkin") : t("updates.unchecked"));
    if (check) {
      const mark = updEl("span", "upd-hero-ok");
      mark.innerHTML = updIcon("tick");
      top.appendChild(mark);
    }
    return hero;
  }

  say(target, code ? t(engine ? "updates.allkin.fromWithEngine" : "updates.allkin.from", { version: allkin.version }) : t("updates.engine.from", { version: allkin.engine ?? "?" }));
  const news = code ? updNews(check) : [];
  if (news.length) {
    const list = updEl("ul", "upd-news");
    for (const line of news) list.appendChild(updEl("li", "", line));
    hero.appendChild(list);
  }
  if (job?.status === "error") hero.appendChild(updEl("p", "upd-hero-error", t("updates.failed", { message: job.error ?? "" })));
  else if (!installable && allkin.reason) hero.appendChild(updEl("p", "upd-hero-error", allkin.reason));
  const foot = updEl("div", "upd-hero-foot");
  if (installable) foot.appendChild(updButton("allkin", t(allkin.service ? "updates.allkin.install" : "common.install"), () => void updInstallAllkin(), { className: "", icon: "restart", disabled: updInstalling() }));
  if (code) foot.appendChild(updButton("news", t("updates.allNews"), updOpenSettings, { className: "upd-link" }));
  if (foot.childElementCount) hero.appendChild(foot);
  return hero;
}

function updRow(item, state) {
  const row = updEl("div", `upd-row${state === "wait" ? " is-waiting" : ""}`);
  const icon = updEl("span", "upd-ico");
  setPluginTile(icon, item);
  const words = updEl("div", "upd-words");
  const name = updEl("span", "upd-name");
  name.appendChild(updEl("span", "upd-name-text", item.name));
  if (item.newRights && !state) {
    const tag = updEl("span", "upd-tag", t("updates.newRights"));
    tag.title = t("updates.newRights.tip");
    name.appendChild(tag);
  }
  words.append(name, updEl("small", "", [`${item.installedVersion} → ${item.version}`, item.repoName].filter(Boolean).join(" · ")));
  words.title = `${item.name} — ${words.lastChild.textContent}`;
  row.append(icon, words);
  if (state === "run") {
    const spin = updEl("span", "upd-spin");
    spin.setAttribute("role", "img");
    spin.setAttribute("aria-label", t("common.installing"));
    row.appendChild(spin);
  } else if (state === "wait") row.appendChild(updEl("span", "upd-dim", t("updates.queued")));
  else if (state === "done") {
    const mark = updEl("span", "upd-ok");
    mark.innerHTML = updIcon("tick");
    row.appendChild(mark);
  } else {
    const busy = updInstalling() || updAllkin().running;
    row.append(
      updButton(`install:${item.id}`, t("common.install"), () => void updInstallIntegrations([item]), { disabled: busy }),
      updButton(`more:${item.id}`, "", (e) => {
        e.stopPropagation();
        updMenu(e.currentTarget, item);
      }, { className: "upd-more", icon: "dots", title: t("updates.more", { name: item.name }), disabled: busy }),
    );
  }
  return row;
}

function updMenu(anchor, item) {
  openHubMenu(anchor, [
    {
      label: t("updates.openPage"),
      icon: "eye",
      onClick: () => {
        closeAnchoredWindow();
        void openPluginPage(item.id);
      },
    },
    { label: t("plugins.ignoreUpdate"), icon: "close", onClick: () => void updIgnore(item) },
  ]);
}

/** A thing up to date, on one quiet line. */
function updQuiet(object, text, tip = "", ok = true) {
  const row = updEl("div", "upd-row is-quiet");
  const icon = updEl("span", "upd-ico");
  icon.innerHTML = objectIcon(object);
  row.append(icon, updEl("span", "upd-words", text));
  if (ok) {
    const mark = updEl("span", "upd-ok");
    mark.innerHTML = updIcon("tick");
    row.appendChild(mark);
  }
  if (tip) row.title = tip;
  return row;
}

function updLabel(text, action = null) {
  const label = updEl("div", "upd-label");
  label.appendChild(updEl("span", "", text));
  if (action) label.appendChild(action);
  return label;
}

function updRender() {
  updRenderButton();
  if (!anchoredWindowOpen("updates")) return;
  const body = anchored.backdrop.querySelector(".modal-body");
  const focused = body.contains(document.activeElement) ? document.activeElement.dataset.upd : null;
  const scroll = body.scrollTop;
  const parts = [];
  if (!upd.data) parts.push(updEl("p", `anchored-note${upd.error ? " is-error" : ""}`, upd.error || t("common.loading")));
  else {
    const { integrations, skills, agentsAtWork } = upd.data;
    const { allkin, waits, installable, running, job } = updAllkin();
    parts.push(updHero());
    if (running) {
      if (job.waitingFor) parts.push(updNote(t("updates.waiting.note"), updButton("now", t("updates.restartNow"), () => void updRestartNow(), { className: "upd-link" })));
      else if (!job.restarting) parts.push(updNote(t("updates.canClose")));
    } else if (waits && installable && allkin.service && agentsAtWork && job?.status !== "done") parts.push(updNote(tn("updates.agentsAtWork", agentsAtWork)));

    // The integrations: those being installed keep their line until the end.
    const waiting = updIntegrations().filter((item) => !upd.queue.has(item.id));
    const rows = [...[...upd.queue.values()].map((q) => updRow(q.item, q.state === "error" ? "" : q.state)), ...waiting.map((item) => updRow(item, ""))];
    if (rows.length) {
      const busy = updInstalling() || running;
      const left = rows.length - [...upd.queue.values()].filter((q) => q.state === "done").length;
      parts.push(updLabel(left ? t("updates.integrations", { count: left }) : t("nav.plugins"), updIntegrations().length > 1 && !busy ? updButton("all", t("updates.installAll"), () => void updInstallIntegrations(updIntegrations()), { className: "upd-link" }) : null));
      const list = updEl("div", "upd-list");
      list.append(...rows);
      parts.push(list);
    } else if (integrations.installed) parts.push(updQuiet("tab:plugins", tn("updates.integrations.ok", integrations.installed)));
    if (integrations.error) parts.push(updEl("p", "anchored-note is-error", t("updates.reposFailed", { message: integrations.error })));
    else if (integrations.failed.length) parts.push(updEl("p", "anchored-note is-error", t("updates.reposSilent", { names: integrations.failed.join(", ") })));
    if (skills.last) parts.push(updQuiet("tab:skills", tn("updates.skills.updated", skills.last.ids.length, { when: formatRelativeTime(skills.last.at) }), t("updates.skills.tip")));
    else if (skills.installed) parts.push(updQuiet("tab:skills", tn("updates.skills.ok", skills.installed), t("updates.skills.tip")));
    if (upd.error) parts.push(updEl("p", "anchored-note is-error", upd.error));

    const strip = updEl("div", "upd-strip");
    const at = allkin.check?.checkedAt;
    const check = updButton("check", t(upd.checking ? "updates.checking" : "updates.check"), () => void updCheck(), { icon: "check", disabled: running || updInstalling() });
    check.classList.toggle("is-busy", upd.checking);
    if (upd.checking) check.setAttribute("aria-busy", "true");
    const gear = updButton("settings", "", updOpenSettings, { className: "secondary upd-gear", title: t("updates.settings") });
    gear.innerHTML = hbIcon("gear");
    strip.append(updEl("span", "upd-dim", at ? t("updates.checkedAt", { when: formatRelativeTime(at) }) : t("updates.neverChecked")), check, gear);
    parts.push(strip);
  }
  body.replaceChildren(...parts);
  body.scrollTop = scroll;
  if (focused) body.querySelector(`[data-upd="${CSS.escape(focused)}"]:not(:disabled)`)?.focus({ preventScroll: true });
  placeAnchoredWindow();
}

// ---- Reading and acting ----

/** Reads what waits. Two callers at once share one reading, and a call made
 *  while one runs is answered by another right after it. */
function refreshUpdates() {
  if (upd.reading) {
    upd.again = true;
    return upd.reading;
  }
  upd.reading = (async () => {
    try {
      upd.data = await api("/api/updates");
      updFollow();
    } catch (err) {
      if (updAllkin().running) waitForServerRestart();
      // Without a first answer the button is not there: nobody to tell.
      else if (upd.data) upd.error = err.message;
    } finally {
      upd.reading = null;
    }
    updRender();
    if (upd.again) {
      upd.again = false;
      void refreshUpdates();
    }
  })();
  return upd.reading;
}

/** While Allkin installs itself, its state is read again; once it restarts,
 *  the page waits for the new version and reloads. */
function updFollow() {
  clearTimeout(upd.poll);
  const { job } = updAllkin();
  // Started from the Settings, its own window follows it.
  if (job?.restarting) waitForServerRestart();
  else if (job?.status === "running") upd.poll = setTimeout(() => void refreshUpdates(), UPD_POLL_MS);
}

/** Allkin, the integrations, then the competences — which are updated on the
 *  way, as by their own page. */
async function updCheck() {
  if (upd.checking) return;
  upd.checking = true;
  upd.error = "";
  upd.queue.clear();
  updRender();
  const answers = await Promise.allSettled([
    api("/api/system/update/check", { method: "POST" }),
    api("/api/plugin-catalogue?refresh=1").then(() => api("/api/skill-catalogue?refresh=1")),
  ]);
  upd.error = [...new Set(answers.filter((a) => a.status === "rejected").map((a) => a.reason.message))].join(" — ");
  upd.checking = false;
  await refreshUpdates();
  void loadVersionState();
}

/** Called once the interface is up, so after every sign-in and unlock
 *  (startApp, app.js). Silent: what it finds lights the button. */
async function checkUpdatesAtSignIn() {
  await refreshUpdates();
  // No answer: a server from before these routes.
  if (!upd.data || upd.checking || updAllkin().running) return;
  upd.checking = true;
  upd.quiet = true;
  updRender();
  try {
    await api("/api/updates/check", { method: "POST" });
  } catch {
    // The last answer stays; the window says when it was checked.
  }
  upd.checking = false;
  upd.quiet = false;
  await refreshUpdates();
  void loadVersionState();
}

async function updInstallAllkin() {
  upd.error = "";
  try {
    await api("/api/updates/allkin/install", { method: "POST" });
  } catch (err) {
    upd.error = err.message;
  }
  await refreshUpdates();
}

async function updRestartNow() {
  try {
    await api("/api/updates/allkin/now", { method: "POST" });
  } catch (err) {
    upd.error = err.message;
  }
  await refreshUpdates();
}

/** One after the other, in place. An integration that asks for a new right
 *  goes last, through the installation window: it shows the rights, and its
 *  page then opens, where they are granted. */
async function updInstallIntegrations(items) {
  if (updInstalling()) return;
  const plain = items.filter((item) => !item.newRights);
  const withRights = items.filter((item) => item.newRights);
  upd.error = "";
  upd.queue = new Map(plain.map((item) => [item.id, { item, state: "wait" }]));
  updRender();
  const failed = [];
  let done = 0;
  for (const entry of upd.queue.values()) {
    entry.state = "run";
    updRender();
    try {
      await api(`/api/plugins/${encodeURIComponent(entry.item.id)}/install`, { method: "POST" });
      entry.state = "done";
      done += 1;
    } catch (err) {
      entry.state = "error";
      failed.push(`${entry.item.name}: ${err.message}`);
    }
    updRender();
  }
  if (done) showToast(tn("plugins.updateAll.done", done));
  if (failed.length) upd.error = t("plugins.update.failed", { message: failed.join(" — ") });
  if (state.view === "plugins") void loadPluginList();
  if (withRights.length) {
    closeAnchoredWindow();
    try {
      const { plugins } = await api("/api/plugin-catalogue");
      for (const item of withRights) {
        const entry = plugins.find((p) => p.id === item.id);
        if (entry) await installPlugin(entry);
      }
    } catch (err) {
      showToast(t("plugins.update.failed", { message: err.message }), "ko");
    }
  }
  await refreshUpdates();
}

async function updIgnore(item) {
  try {
    await api(`/api/plugins/${encodeURIComponent(item.id)}/ignore-update`, { method: "POST", body: JSON.stringify({ version: item.version }) });
    showToast(t("plugins.ignoreUpdate.done", { name: item.name, version: item.version }));
  } catch (err) {
    showToast(err.message, "ko");
  }
  await refreshUpdates();
}

UPD_BUTTON.addEventListener("click", updOpen);
