/* ===========================================================================
   The System page (2026-10-22): the machine and its event log, one page —
   style E « Fil unique » under the header of
   D « Chronologie », chosen by the owner. It takes the place of the
   Pilotage of 2026-10-20 and of the Journal's own page.

   The band: the period of the timeline (1 hour, 24 hours, 7 days), the
   journal's search, categories and levels, then live, integrity, export, the
   processes and the system information (on a phone, the last four in "⋯").

   The timeline: at its left the figures that ask for the user — agents at
   work, waits, failures, replies, tokens of the day, alerts of the day —; at
   its right the processor and the memory over the period, and under them
   every line of the journal that stands out — an error, an alert, an action —
   as a mark, the others as dots. Pointing at a mark says its sentence and
   lights its line in the list; a click opens it; a stretch drawn on the
   curves keeps only that moment in the list (its chip in the band lifts it).
   The marks follow the list's filters.

   Then one list, drawn by web/journal.js with two groups of this file at its
   head (systemLeadBodies): what waits for the user — a command approved or
   refused right there, a question, a failure —; the agents' work of the
   moment, lighter lines gone a minute after the agent is done ("Hide" folds
   them, per device); then the journal, day by day. A line opens in a window
   (openJournalEntryWindow, journal.js).

   Live: the machine's snapshot of every 2 s (renderSystemStats, called by
   handleSystemStats in app.js), the journal's lines (systemPageOnJournal,
   after handleJournalPush), the tools the agents use (systemPageOnTool), the
   agents' statuses (systemPageOnStatus), the bell's waits
   (renderSystemPending).

   Loaded after app.js, home-widgets.js (agent states, object icons) and
   journal.js (the list, the sentences, the window of a line).
   =========================================================================== */

/** The agents' work kept for "now": the newest of their tools and states. */
const SYSTEM_STREAM_MAX = 60;
/** A tool used again by the same agent on the same item within this time
 *  counts on its line rather than adding one. */
const SYSTEM_STREAM_MERGE_MS = 60_000;
/** A line of "now" stays this long after its agent is done. */
const SYSTEM_LIVE_LINGER_MS = 60_000;
const SYSTEM_LIVE_SHOWN = 6;
const SYSTEM_RANGES = { "1h": 3600_000, "24h": 24 * 3600_000, "7d": 7 * 24 * 3600_000 };
/** The quiet lines of the journal along the timeline: counted in so many slots. */
const SYSTEM_MARK_SLOTS = 120;
const PROCESS_REFRESH_MS = 3000;
const SYSTEM_RANGE_KEY = "allkin.system.range";
const SYSTEM_LIVE_KEY = "allkin.system.hideLive";

function readSystemPref(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeSystemPref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* A private window: the choice lasts the page. */
  }
}

const systemPage = {
  /** /api/system/info: the machine (its name and uptime in the timeline's legend). */
  info: null,
  /** /api/overview: the tokens of the day. */
  overview: null,
  /** The period of the timeline, per device. */
  range: SYSTEM_RANGES[readSystemPref(SYSTEM_RANGE_KEY, "24h")] ? readSystemPref(SYSTEM_RANGE_KEY, "24h") : "24h",
  /** /api/system/history for that period. */
  history: null,
  /** /api/journal/marks for that period and the list's filters. */
  marks: null,
  marksRequest: 0,
  marksTimer: 0,
  /** Today's alerts and errors of the journal (the band's last figure). */
  alertsToday: null,
  /** The agents' work as the page saw it: their tools, their states. */
  stream: [],
  hideLive: readSystemPref(SYSTEM_LIVE_KEY, "") === "1",
  /** A stretch being drawn on the curves: its first point. */
  drawing: null,
  timers: [],
  seq: 0,
};

/** The tab "system" is shown (activateTab, app.js). */
function activateSystemView() {
  for (const timer of systemPage.timers) clearInterval(timer);
  systemPage.timers = [];
  const every = (ms, fn) =>
    systemPage.timers.push(
      setInterval(() => {
        if (state.view !== "system") {
          for (const timer of systemPage.timers) clearInterval(timer);
          systemPage.timers = [];
          return;
        }
        if (!document.hidden) fn();
      }, ms),
    );
  void loadSystemInfo();
  void loadSystemFigures();
  void loadSystemHistory();
  void loadSystemAlerts();
  // What the machine waits for, and its button (web/machine.js).
  if (typeof loadMachine === "function") void loadMachine({ fresh: true });
  every(30_000, () => void loadSystemFigures());
  if (typeof loadMachine === "function") every(60_000, () => void loadMachine({ fresh: true }));
  // The long periods gain a point every 5 minutes; the hour draws itself live.
  every(5 * 60_000, () => {
    if (systemPage.range !== "1h") void loadSystemHistory();
    void loadSystemMarks();
  });
  // "Now" lets the work of an agent that is done go after a while.
  every(15_000, () => renderSystemLead());
  renderSystemPage();
  // The list, with the marks of its filters (refreshJournal asks for them).
  const loading = refreshJournal();
  if (Date.now() - journalState.integrityAt > JOURNAL_VERIFY_EVERY_MS) void checkJournalIntegrity();
  return loading;
}

/* ---- Reading ---- */

async function loadSystemInfo() {
  try {
    const info = await api("/api/system/info");
    // A server not restarted since the page changed answers the old card: nothing shown from it.
    if (!info?.system) return;
    systemPage.info = info;
  } catch {
    return;
  }
  renderSystemLegend();
}

/** The tokens of the day. */
async function loadSystemFigures() {
  try {
    systemPage.overview = await api("/api/overview");
  } catch {
    return;
  }
  renderSystemBand();
}

async function loadSystemHistory() {
  const range = systemPage.range;
  try {
    const history = await api(`/api/system/history?range=${range}`);
    if (range !== systemPage.range) return;
    // A server not restarted since the page changed knows only the hour.
    systemPage.history = history.range === range || range === "1h" ? history : { range, stepMs: history.stepMs, points: [] };
  } catch {
    return;
  }
  renderSystemChart();
}

/** The marks of the period, under the list's filters (journalParams). */
async function loadSystemMarks() {
  const request = ++systemPage.marksRequest;
  const to = Date.now();
  const from = to - SYSTEM_RANGES[systemPage.range];
  const params = journalParams({ from: new Date(from).toISOString(), to: new Date(to + 1).toISOString(), buckets: String(SYSTEM_MARK_SLOTS) });
  // The marks show the whole period, whatever stretch the list keeps.
  params.delete("limit");
  try {
    const marks = await api(`/api/journal/marks?${params}`);
    if (request !== systemPage.marksRequest) return;
    systemPage.marks = { from, to, lines: marks.lines ?? [], counts: marks.counts ?? [], truncated: Boolean(marks.truncated) };
  } catch {
    if (request !== systemPage.marksRequest) return;
    systemPage.marks = null;
  }
  renderSystemMarks();
}

/** How many alerts and errors the journal holds since midnight. */
async function loadSystemAlerts() {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  try {
    const page = await api(`/api/journal?from=${encodeURIComponent(midnight.toISOString())}&level=warning,error&limit=500`);
    systemPage.alertsToday = page.entries.length;
  } catch {
    return;
  }
  renderSystemBand();
}

/* ---- Live ---- */

/** The machine's snapshot of every 2 s: the legend's figures; the hour's
 *  line grows with it, a point every 10 s, between two readings of the server's. */
function renderSystemStats() {
  if (state.view !== "system") return;
  const stats = state.systemStats;
  const history = systemPage.history;
  if (stats && history && systemPage.range === "1h") {
    const last = history.points[history.points.length - 1];
    if (!last || Date.now() - last.at >= (history.stepMs ?? 10_000)) {
      history.points.push({ at: Date.now(), cpu: stats.cpu.percent, mem: stats.mem.percent });
      if (history.points.length > 360) history.points.shift();
      renderSystemPlot();
    }
  }
  renderSystemLegend();
}

function pushSystemStream(item) {
  systemPage.stream.unshift(item);
  if (systemPage.stream.length > SYSTEM_STREAM_MAX) systemPage.stream.length = SYSTEM_STREAM_MAX;
  if (state.view === "system") renderSystemLead();
}

/** A line of the journal, as it is written (after handleJournalPush): a
 *  mark on the timeline when it stands out, and the day's alerts. */
function systemPageOnJournal(entry) {
  if (!entry) return;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  if (entry.level !== "info" && Date.parse(entry.at) >= midnight.getTime() && systemPage.alertsToday !== null) systemPage.alertsToday += 1;
  if (state.view !== "system") return;
  renderSystemBand();
  // The marks follow the filters only the server knows (a search): asked again, a moment later.
  clearTimeout(systemPage.marksTimer);
  systemPage.marksTimer = setTimeout(() => void loadSystemMarks(), 2000);
}

/** A tool an agent starts using (agent_tool, phase "start"). */
function systemPageOnTool(msg) {
  if (msg.phase !== "start") return;
  const now = Date.now();
  const last = systemPage.stream[0];
  if (last?.kind === "tool" && last.agentId === msg.agentId && last.tool === msg.tool && last.item === (msg.item ?? null) && now - last.at < SYSTEM_STREAM_MERGE_MS) {
    last.count += 1;
    last.at = now;
    if (state.view === "system") renderSystemLead();
    return;
  }
  pushSystemStream({ id: `t:${++systemPage.seq}`, kind: "tool", at: now, agentId: msg.agentId, tool: msg.tool, item: msg.item ?? null, count: 1 });
}

/** An agent's status changed: it starts, it waits for the user, it is done. */
function systemPageOnStatus(agent, before) {
  const after = agent.status;
  if (after !== before) {
    const change = after === "working" ? "started" : after === "awaiting_approval" ? "waiting" : before === "working" || before === "awaiting_approval" ? "done" : null;
    if (change) pushSystemStream({ id: `s:${++systemPage.seq}`, kind: "status", at: Date.now(), agentId: agent.id, change });
  }
  if (state.view === "system") renderSystemBand();
}

/* ---- The page ---- */

function renderSystemPage() {
  renderSystemRange();
  renderSystemBand();
  renderSystemChart();
  renderJournalPage();
}

function renderSystemRange() {
  for (const button of el("sy-range").querySelectorAll("button")) {
    const on = button.dataset.range === systemPage.range;
    button.classList.toggle("active", on);
    button.setAttribute("aria-pressed", String(on));
  }
}

function setSystemRange(range) {
  if (!SYSTEM_RANGES[range] || range === systemPage.range) return;
  systemPage.range = range;
  writeSystemPref(SYSTEM_RANGE_KEY, range);
  systemPage.history = null;
  systemPage.marks = null;
  renderSystemRange();
  renderSystemChart();
  void loadSystemHistory();
  void loadSystemMarks();
}

/** The figures of the timeline: each says how many and opens where it is told. */
function renderSystemBand() {
  if (state.view !== "system") return;
  const agents = agentsByNeed();
  const count = (wanted) => agents.filter((a) => wanted.includes(a.state)).length;
  const unread = state.agents.reduce((sum, agent) => sum + (agent.plugin ? 0 : agent.unreadCount ?? 0), 0);
  const today = systemPage.overview?.usage?.today;
  const tokens = today ? billedTokens(today) : null;
  const alerts = systemPage.alertsToday;
  const alertsOn = journalState.levels === "alerts";
  const stats = [
    { value: `${count(["working"])}`, total: `/${agents.length}`, label: t("system.band.working"), tone: "ok", zero: count(["working"]) === 0, open: () => revealSystemLead("live") },
    { value: String(count(["approval", "form"])), label: t("system.band.waiting"), tone: "bad", zero: count(["approval", "form"]) === 0, open: () => revealSystemLead("waits") },
    { value: String(count(["error"])), label: t("system.band.failed"), tone: "bad", zero: count(["error"]) === 0, open: () => openNotifPanel() },
    { value: String(unread), label: t("system.band.unread"), tone: "info", zero: unread === 0, open: () => openNotifPanel() },
    { value: tokens === null ? "—" : formatTokens(tokens), label: t("system.band.tokens"), tone: "info", zero: !tokens, open: () => openUsageView() },
    {
      value: alerts === null ? "—" : String(alerts),
      label: t("system.band.alerts"),
      tone: "warn",
      zero: !alerts,
      on: alertsOn,
      // The alerts of the journal, in the list below: a second click shows every level again.
      open: () => {
        journalState.levels = alertsOn ? "all" : "alerts";
        void refreshJournal();
      },
    },
  ];
  el("sy-stats").replaceChildren(
    ...stats.map((stat) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "hub-stat";
      button.dataset.state = stat.tone;
      if (stat.zero) button.dataset.zero = "";
      if (stat.on) button.classList.add("is-on");
      const value = document.createElement("span");
      value.className = "hub-stat-value";
      value.textContent = stat.value;
      if (stat.total) {
        const total = document.createElement("small");
        total.textContent = stat.total;
        value.appendChild(total);
      }
      const label = document.createElement("span");
      label.className = "hub-stat-label";
      label.textContent = stat.label;
      button.append(value, label);
      button.addEventListener("click", stat.open);
      return button;
    }),
  );
}

/* ---- The timeline ---- */

function renderSystemChart() {
  renderSystemLegend();
  renderSystemPlot();
  renderSystemMarks();
  renderSystemAxis();
}

/** What each line is, its value now — a click opens the processes or the
 *  disks —, and the machine itself at the right. */
function renderSystemLegend() {
  const box = el("sy-legend");
  if (!box) return;
  const stats = state.systemStats;
  const item = (cls, label, percent, title, onClick) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sy-key";
    button.title = title;
    const swatch = document.createElement("i");
    swatch.className = `sy-swatch ${cls}`;
    const value = document.createElement("b");
    value.textContent = Number.isFinite(percent) ? `${Math.round(percent)} %` : "—";
    button.append(swatch, label, " ", value);
    button.addEventListener("click", onClick);
    return button;
  };
  const load = stats?.cpu.load ? t("system.load", { value: stats.cpu.load[0].toLocaleString(I18n.locale, { maximumFractionDigits: 2 }) }) : "";
  const nodes = [
    item("is-cpu", t("system.cpu"), stats?.cpu.percent, [load, t("system.processes.byCpu")].filter(Boolean).join(" — "), () => openProcessWindow("cpu")),
    item("is-mem", t("system.memory"), stats?.mem.percent, stats ? `${formatBytesSys(stats.mem.usedBytes)} / ${formatBytesSys(stats.mem.totalBytes)} — ${t("system.processes.byMem")}` : t("system.processes.byMem"), () => openProcessWindow("mem")),
    item("is-disk", t("system.disk"), stats?.disk.percent, stats ? t("system.disk.free", { value: formatBytesSys(stats.disk.totalBytes - stats.disk.usedBytes) }) : "", () => void openSystemInfoWindow("disks")),
  ];
  const info = systemPage.info;
  if (info) {
    const host = document.createElement("span");
    host.className = "sy-host";
    const name = document.createElement("b");
    name.textContent = info.system.hostname;
    host.append(name, ` · ${t("system.uptime", { os: info.system.os, value: formatDurationSys((Date.now() - Date.parse(info.system.bootedAt)) / 1000) })}`);
    nodes.push(host);
  }
  box.replaceChildren(...nodes);
}

/** Where a moment sits along the period: 0 at its start, 1 now. */
function systemChartX(at) {
  const span = SYSTEM_RANGES[systemPage.range];
  const end = Date.now();
  return Math.max(0, Math.min(1, (at - (end - span)) / span));
}

/** The processor and the memory over the period: two lines, broken where
 *  the server was down; the processor's peaks a lighter ground under them. */
function renderSystemPlot() {
  const box = el("sy-plot");
  if (!box) return;
  const points = systemPage.history?.points ?? [];
  box.title = t("system.chart.hint");
  if (points.length < 2) {
    box.innerHTML = `<p class="sy-plot-wait">${escapeHtml(systemPage.history ? t("system.history.wait") : t("common.loading"))}</p>`;
    renderSystemSpan();
    return;
  }
  const width = 1000;
  const height = 100;
  const x = (at) => (systemChartX(at) * width).toFixed(1);
  const y = (v) => (height - 3 - (Math.max(0, Math.min(100, v)) / 100) * (height - 8)).toFixed(1);
  // A gap of more than three steps is a stop of the server: the line breaks there.
  const gap = (systemPage.history.stepMs ?? 10_000) * 3;
  const runs = [];
  let lastAt = -Infinity;
  for (const p of points) {
    if (p.at - lastAt > gap) runs.push([]);
    runs[runs.length - 1].push(p);
    lastAt = p.at;
  }
  const line = (key) => runs.map((run) => run.map((p, i) => `${i ? "L" : "M"}${x(p.at)},${y(p[key] ?? p.cpu)}`).join("")).join("");
  const area = (key) => runs.filter((run) => run.length > 1).map((run) => `${run.map((p, i) => `${i ? "L" : "M"}${x(p.at)},${y(p[key] ?? p.cpu)}`).join("")}L${x(run[run.length - 1].at)},${height}L${x(run[0].at)},${height}Z`).join("");
  const peaks = points.some((p) => p.cpuMax !== undefined);
  box.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(t("system.chart.label"))}"><defs><linearGradient id="sy-plot-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8b5cf6" stop-opacity="0.45"/><stop offset="1" stop-color="#3b82f6" stop-opacity="0"/></linearGradient></defs>${peaks ? `<path class="sy-plot-peak" d="${area("cpuMax")}"/>` : ""}<path d="${area("cpu")}" fill="url(#sy-plot-fill)"/><path class="sy-plot-mem" d="${line("mem")}" fill="none"/><path class="sy-plot-cpu" d="${line("cpu")}" fill="none"/></svg>`;
  renderSystemSpan();
}

/** The hours along the period, and now at its end. */
function renderSystemAxis() {
  const box = el("sy-axis");
  if (!box) return;
  const span = SYSTEM_RANGES[systemPage.range];
  const end = Date.now();
  const start = end - span;
  const ticks = [];
  const time = (at) => new Date(at).toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" });
  if (systemPage.range === "7d") {
    const day = new Date(start);
    day.setHours(0, 0, 0, 0);
    for (let at = day.getTime() + 86_400_000; at < end; at += 86_400_000) ticks.push([at, new Date(at).toLocaleDateString(I18n.locale, { weekday: "short", day: "numeric" })]);
  } else {
    const step = systemPage.range === "1h" ? 10 * 60_000 : 3 * 3600_000;
    // The ticks on round hours of this device's clock.
    const offset = new Date(start).getTimezoneOffset() * 60_000;
    for (let at = Math.ceil((start - offset) / step) * step + offset; at < end - step / 3; at += step) {
      const midnight = new Date(at).getHours() === 0 && new Date(at).getMinutes() === 0;
      ticks.push([at, midnight && systemPage.range === "24h" ? new Date(at).toLocaleDateString(I18n.locale, { weekday: "short", day: "numeric" }) : time(at)]);
    }
  }
  const nodes = ticks.map(([at, label]) => {
    const tick = document.createElement("span");
    tick.style.left = `${systemChartX(at) * 100}%`;
    tick.textContent = label;
    return tick;
  });
  const now = document.createElement("span");
  now.className = "is-now";
  now.style.left = "100%";
  now.textContent = time(end);
  box.replaceChildren(...nodes, now);
}

/** The lines that stand out, one mark each; the others as dots, darker
 *  where there are more. */
function renderSystemMarks() {
  const box = el("sy-marks");
  if (!box) return;
  const marks = systemPage.marks;
  if (!marks) {
    box.replaceChildren();
    return;
  }
  const nodes = [];
  const most = Math.max(1, ...marks.counts);
  const slot = (marks.to - marks.from) / Math.max(1, marks.counts.length);
  marks.counts.forEach((count, i) => {
    if (!count) return;
    const from = marks.from + i * slot;
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "sy-dot";
    dot.style.left = `${systemChartX(from + slot / 2) * 100}%`;
    dot.style.setProperty("--weight", String(0.35 + 0.65 * (Math.log(1 + count) / Math.log(1 + most))));
    dot.title = tn("system.chart.events", count);
    dot.setAttribute("aria-label", dot.title);
    dot.addEventListener("click", () => setSystemSpan(from, from + slot));
    nodes.push(dot);
  });
  for (const entry of marks.lines) {
    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = "sy-mark";
    mark.dataset.lvl = entry.level;
    mark.dataset.cat = entry.cat;
    mark.dataset.id = entry.id;
    mark.style.left = `${systemChartX(Date.parse(entry.at)) * 100}%`;
    if (entry.level === "info") mark.classList.add("is-action");
    else mark.innerHTML = journalGlyph(entry.level === "error" ? "error" : "warning");
    const sentence = journalSentence(entry) ?? entry.type;
    mark.setAttribute("aria-label", `${journalTime(entry.at)} — ${sentence}`);
    mark.addEventListener("mouseenter", () => pointSystemMark(entry, mark));
    mark.addEventListener("focus", () => pointSystemMark(entry, mark));
    mark.addEventListener("mouseleave", () => pointSystemMark(null));
    mark.addEventListener("blur", () => pointSystemMark(null));
    mark.addEventListener("click", () => openJournalEntryWindow(entry));
    nodes.push(mark);
  }
  box.replaceChildren(...nodes);
}

/** A mark pointed at: its sentence above the curves, its line lit in the list. */
function pointSystemMark(entry, mark = null) {
  const plot = el("sy-plot");
  plot.querySelector(".sy-tip")?.remove();
  plot.querySelector(".sy-rule")?.remove();
  for (const row of el("journal-list").querySelectorAll("tr.is-pointed")) row.classList.remove("is-pointed");
  if (!entry) return;
  const x = systemChartX(Date.parse(entry.at)) * 100;
  const rule = document.createElement("span");
  rule.className = "sy-rule";
  rule.style.left = `${x}%`;
  const tip = document.createElement("div");
  tip.className = "sy-tip";
  tip.classList.toggle("is-left", x > 60);
  tip.style.left = `${x}%`;
  const when = document.createElement("b");
  when.textContent = systemPage.range === "7d" ? new Date(entry.at).toLocaleString(I18n.locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }) : journalTime(entry.at).slice(0, 5);
  tip.append(when, " ", journalSentence(entry) ?? entry.type);
  plot.append(rule, tip);
  const row = el("journal-list").querySelector(`tr[data-id="${CSS.escape(entry.id)}"]`);
  row?.classList.add("is-pointed");
  mark?.classList.add("is-pointed");
}

/* ---- A stretch drawn on the curves: the list keeps that moment ---- */

function setSystemSpan(from, to) {
  journalState.span = to - from >= 1000 ? { from: Math.round(from), to: Math.round(to) } : null;
  journalState.selected = null;
  renderSystemSpan();
  void refreshJournal();
}

/** The stretch on the curves, and its chip in the band (a cross lifts it). */
function renderSystemSpan() {
  const span = journalState.span;
  const plot = el("sy-plot");
  plot?.querySelector(".sy-span-box")?.remove();
  const chip = el("sy-span");
  chip.classList.toggle("hidden", !span);
  chip.replaceChildren();
  if (!span) return;
  const left = systemChartX(span.from);
  const right = systemChartX(span.to);
  if (plot && right > left) {
    const boxEl = document.createElement("span");
    boxEl.className = "sy-span-box";
    boxEl.style.left = `${left * 100}%`;
    boxEl.style.width = `${(right - left) * 100}%`;
    plot.appendChild(boxEl);
  }
  const sameDay = new Date(span.from).toDateString() === new Date(span.to).toDateString() && new Date(span.from).toDateString() === new Date().toDateString();
  const format = (at) =>
    sameDay
      ? new Date(at).toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" })
      : new Date(at).toLocaleString(I18n.locale, { weekday: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const label = document.createElement("span");
  label.textContent = `${format(span.from)} – ${format(span.to)}`;
  const off = document.createElement("button");
  off.type = "button";
  off.className = "jr-agent-filter-off";
  off.title = t("system.span.clear");
  off.setAttribute("aria-label", t("system.span.clear"));
  off.innerHTML = journalGlyph("x");
  off.addEventListener("click", () => setSystemSpan(0, 0));
  const glyph = document.createElement("span");
  glyph.className = "sy-span-ico";
  glyph.innerHTML = journalGlyph("clock");
  chip.append(glyph, label, off);
}

/** Drawing with the mouse (or a pen): down, along, up. */
function wireSystemPlot() {
  const plot = el("sy-plot");
  const at = (e) => {
    const rect = plot.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return Date.now() - SYSTEM_RANGES[systemPage.range] * (1 - ratio);
  };
  plot.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch" || e.button !== 0) return;
    systemPage.drawing = at(e);
    plot.setPointerCapture(e.pointerId);
  });
  plot.addEventListener("pointermove", (e) => {
    if (systemPage.drawing === null) return;
    const now = at(e);
    const from = Math.min(systemPage.drawing, now);
    const to = Math.max(systemPage.drawing, now);
    let box = plot.querySelector(".sy-span-box");
    if (!box) {
      box = document.createElement("span");
      box.className = "sy-span-box";
      plot.appendChild(box);
    }
    box.style.left = `${systemChartX(from) * 100}%`;
    box.style.width = `${(systemChartX(to) - systemChartX(from)) * 100}%`;
  });
  const finish = (e) => {
    if (systemPage.drawing === null) return;
    const start = systemPage.drawing;
    systemPage.drawing = null;
    const end = at(e);
    // A click without a stretch: nothing to keep.
    if (Math.abs(end - start) < SYSTEM_RANGES[systemPage.range] / 200) {
      renderSystemSpan();
      return;
    }
    setSystemSpan(Math.min(start, end), Math.max(start, end));
  };
  plot.addEventListener("pointerup", finish);
  plot.addEventListener("pointercancel", () => {
    systemPage.drawing = null;
    renderSystemSpan();
  });
}

/* ---- The head of the list: what waits, what happens now ---- */

/** The two groups the list starts with (renderJournalTable, journal.js):
 *  what waits for the user, the agents' work of the moment. An agent's page
 *  of the journal keeps that agent's; a stretch of the past drops "now". */
function systemLeadBodies() {
  const agent = journalState.agent;
  const waits = notifState.pending.filter((p) => !agent || p.agentId === agent);
  const bodies = [];
  // What the machine waits for comes first (web/machine.js) — not on an agent's journal.
  const machineRows = !agent && typeof machineLeadRows === "function" ? machineLeadRows() : [];
  if (waits.length || machineRows.length) bodies.push(systemWaitsBody(waits, machineRows));
  const live = journalState.span ? [] : systemLiveItems().filter((item) => !agent || item.agentId === agent);
  if (live.length) bodies.push(systemLiveBody(live));
  return bodies;
}

/** The lead groups drawn again where they are, the journal's lines untouched. */
function renderSystemLead() {
  if (state.view !== "system") return;
  const table = el("journal-list")?.querySelector("table.jr-table");
  if (!table) {
    renderJournalTable();
    return;
  }
  for (const old of table.querySelectorAll("tbody.sy-lead")) old.remove();
  const first = table.querySelector("tbody");
  for (const body of systemLeadBodies()) table.insertBefore(body, first);
}

/** A figure of the band shows its group: scrolled to, unfolded. */
function revealSystemLead(kind) {
  if (kind === "live" && systemPage.hideLive) {
    systemPage.hideLive = false;
    writeSystemPref(SYSTEM_LIVE_KEY, "");
    renderSystemLead();
  }
  el("journal-list").querySelector(`tbody.sy-lead[data-lead="${kind}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/** The work of the moment: the agents at work or waiting, and those done
 *  less than a minute ago. */
function systemLiveItems() {
  const now = Date.now();
  const busy = new Set(state.agents.filter((a) => a.status === "working" || a.status === "awaiting_approval").map((a) => a.id));
  return systemPage.stream.filter((item) => busy.has(item.agentId) || now - item.at < SYSTEM_LIVE_LINGER_MS).slice(0, SYSTEM_LIVE_SHOWN);
}

function systemGroupRow(kind, label, note, action = null) {
  const tr = document.createElement("tr");
  tr.className = "hub-table-group";
  const th = document.createElement("th");
  th.colSpan = 6;
  const day = document.createElement("span");
  day.className = "jr-group-day";
  day.textContent = label;
  th.append(day, ` · ${note}`);
  if (action) th.appendChild(action);
  tr.appendChild(th);
  return tr;
}

function systemCell(tr, cls, content = null) {
  const td = document.createElement("td");
  td.className = cls;
  if (typeof content === "string") td.textContent = content;
  else if (content) td.appendChild(content);
  tr.appendChild(td);
  return td;
}

/** What waits, as lines of the list: a command approved or refused right there;
 *  `extra`, lines drawn elsewhere (the machine's) at the head of the group. */
function systemWaitsBody(waits, extra = []) {
  const body = document.createElement("tbody");
  body.className = "sy-lead";
  body.dataset.lead = "waits";
  body.appendChild(systemGroupRow("waits", t("system.lead.waits"), tn("system.lead.waits.count", waits.length + extra.length)));
  for (const row of extra) body.appendChild(row);
  for (const p of waits) {
    const agent = state.agents.find((a) => a.id === p.agentId) ?? { id: p.agentId, name: p.name };
    const tr = document.createElement("tr");
    tr.className = "hub-row jr-row sy-wait";
    tr.dataset.kind = p.kind;
    const since = p.since ? Date.parse(p.since) : NaN;
    systemCell(tr, "jr-col-time", Number.isFinite(since) ? journalTime(since) : "");
    const mark = document.createElement("span");
    mark.className = "sy-wait-mark";
    mark.innerHTML = journalGlyph(p.kind === "approval" ? "shield-check" : p.kind === "form" ? "chats" : "error");
    systemCell(tr, "jr-col-lvl", mark);
    const cell = systemCell(tr, "jr-col-event sy-wait-cell");
    cell.colSpan = 3;
    const who = document.createElement("div");
    who.className = "sy-wait-who";
    const tile = journalActorTile({ kind: "agent", id: agent.id }, "small");
    const name = document.createElement("b");
    name.textContent = agent.name;
    who.append(tile, name, ` ${t(`system.wait.${p.kind}`)}`);
    cell.appendChild(who);
    if (p.kind === "approval") {
      const command = document.createElement("code");
      command.className = "jr-code sy-wait-cmd";
      command.textContent = p.detail;
      cell.appendChild(command);
    } else {
      const detail = document.createElement("p");
      detail.className = "sy-wait-detail";
      detail.textContent = p.detail;
      cell.appendChild(detail);
    }
    const actions = document.createElement("div");
    actions.className = "sy-wait-actions";
    if (p.kind === "approval" && p.requestId) {
      if (p.risk) {
        const risk = document.createElement("span");
        risk.className = `risk ${p.risk}`;
        risk.textContent = t("chat.proposal.risk", { risk: riskLabel(p.risk) });
        actions.appendChild(risk);
      }
      const answers = document.createElement("span");
      answers.className = "proposal-actions";
      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "approve";
      approve.textContent = t("chat.proposal.approve");
      const deny = document.createElement("button");
      deny.type = "button";
      deny.className = "deny";
      deny.textContent = t("chat.proposal.deny");
      const answer = async (approved) => {
        approve.disabled = deny.disabled = true;
        try {
          await api(`/api/agents/${encodeURIComponent(p.agentId)}/approval`, {
            method: "POST",
            body: JSON.stringify({ sessionId: p.sessionId, requestId: p.requestId, approved }),
          });
          tr.classList.add("is-done");
          resolveProposalCard(p.requestId, approved);
          showToast(t(approved ? "notifications.approved" : "notifications.refused", { name: agent.name }));
        } catch (err) {
          approve.disabled = deny.disabled = false;
          showToast(err.message, "ko");
        }
        scheduleNotificationsReload();
      };
      approve.addEventListener("click", () => void answer(true));
      deny.addEventListener("click", () => void answer(false));
      answers.append(approve, deny);
      actions.appendChild(answers);
    }
    const open = document.createElement("button");
    open.type = "button";
    open.className = "secondary";
    open.textContent = t(p.kind === "form" ? "system.wait.answer" : "system.wait.open");
    open.addEventListener("click", () => openTab(agent.id, "chat"));
    actions.appendChild(open);
    cell.appendChild(actions);
    systemCell(tr, "jr-col-end", Number.isFinite(since) ? journalTime(since).slice(0, 5) : "");
    body.appendChild(tr);
  }
  return body;
}

/** What a tool does, in words: the key of its sentence. */
const SYSTEM_TOOL_SENTENCES = {
  Read: "read",
  Write: "write",
  Edit: "write",
  MultiEdit: "write",
  NotebookEdit: "write",
  Glob: "search",
  Grep: "search",
  "mcp__allkin-data__delete_data_file": "delete",
  "mcp__allkin__run_command": "command",
  Bash: "command",
  "mcp__allkin-read__read_system": "readSystem",
  WebSearch: "webSearch",
  WebFetch: "webFetch",
  "mcp__allkin-services__call_external_service": "service",
  "mcp__allkin-orchestration__delegate_to_agent": "delegate",
  Skill: "skill",
  Agent: "subagent",
  Task: "subagent",
  "mcp__allkin-images__generate_image": "image",
  "mcp__allkin-media__generate_video": "video",
  "mcp__allkin-media__speak": "speak",
  "mcp__allkin-media__transcribe_audio": "transcribe",
  "mcp__allkin-media__read_document": "document",
  "mcp__allkin-cron__schedule_task": "schedule",
  "mcp__allkin-cron__create_event_action": "schedule",
  "mcp__allkin-cron__list_event_types": "schedule",
  "mcp__allkin-cron__list_scheduled_tasks": "schedule",
  "mcp__allkin-cron__cancel_scheduled_task": "schedule",
  "mcp__allkin-memory__remember": "memory",
  "mcp__allkin-memory__update_memory": "memory",
  "mcp__allkin-memory__forget": "memory",
  "mcp__allkin-memory__propose_user_fact": "memory",
  "mcp__allkin-memory__search_conversations": "recall",
  "mcp__allkin-memory__read_past_conversation": "recall",
  "mcp__allkin-agent-admin__create_agent": "manage",
  "mcp__allkin-agent-admin__update_agent_prompt": "manage",
  "mcp__allkin-agent-admin__remove_agent": "manage",
};

function toolSentence(item) {
  const key = SYSTEM_TOOL_SENTENCES[item.tool];
  let thing = item.item;
  if (key === "delegate" && thing) thing = state.agents.find((a) => a.id === thing)?.name ?? thing;
  if (!key) return t("system.live.tool.other", { tool: item.tool.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "").replace(/_/g, " ") });
  const base = thing && I18n.has(`system.live.tool.${key}.item`) ? t(`system.live.tool.${key}.item`, { item: thing }) : t(`system.live.tool.${key}`);
  return item.count > 1 ? `${base} ${t("system.live.repeat", { count: item.count })}` : base;
}

/** The agents' work of the moment: lighter lines, folded away on demand. */
function systemLiveBody(items) {
  const body = document.createElement("tbody");
  body.className = "sy-lead";
  body.dataset.lead = "live";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "sy-lead-toggle";
  toggle.textContent = t(systemPage.hideLive ? "system.lead.show" : "system.lead.hide");
  toggle.setAttribute("aria-expanded", String(!systemPage.hideLive));
  toggle.addEventListener("click", () => {
    systemPage.hideLive = !systemPage.hideLive;
    writeSystemPref(SYSTEM_LIVE_KEY, systemPage.hideLive ? "1" : "");
    renderSystemLead();
  });
  body.appendChild(systemGroupRow("live", t("system.lead.live"), t("system.lead.live.note"), toggle));
  if (systemPage.hideLive) return body;
  const busy = new Set(state.agents.filter((a) => a.status === "working" || a.status === "awaiting_approval").map((a) => a.id));
  for (const item of items) {
    const agent = state.agents.find((a) => a.id === item.agentId) ?? { id: item.agentId, name: item.agentId };
    const tr = document.createElement("tr");
    tr.className = "hub-row jr-row sy-live";
    systemCell(tr, "jr-col-time", journalTime(item.at));
    const mark = document.createElement("span");
    mark.className = "sy-live-mark";
    mark.innerHTML = hubSvg(item.kind === "tool" ? "hwBolt" : item.change === "waiting" ? "hwWarning" : item.change === "done" ? "hwChat" : "hwPulse");
    systemCell(tr, "jr-col-lvl", mark);
    const event = systemCell(tr, "jr-col-event");
    const sentence = document.createElement("span");
    sentence.className = "jr-event sy-live-text";
    const who = document.createElement("b");
    who.textContent = agent.name;
    sentence.append(who, " ", item.kind === "tool" ? toolSentence(item) : t(`system.live.status.${item.change}`));
    const sub = document.createElement("span");
    sub.className = "jr-sub-narrow";
    sub.appendChild(journalActorEl({ kind: "agent", id: agent.id }, { size: "small" }));
    event.append(sentence, sub);
    systemCell(tr, "jr-col-actor", journalActorEl({ kind: "agent", id: agent.id }));
    const state_ = document.createElement("span");
    state_.className = "sy-live-tag";
    state_.dataset.busy = String(busy.has(agent.id));
    state_.textContent = t(busy.has(agent.id) ? "system.lead.live.running" : "system.lead.live.done");
    systemCell(tr, "jr-col-target", state_);
    systemCell(tr, "jr-col-end", journalTime(item.at).slice(0, 5));
    tr.addEventListener("click", (e) => {
      if (!e.target.closest("button, a")) openTab(agent.id, "chat");
    });
    body.appendChild(tr);
  }
  return body;
}

/** The bell's waits changed (app.js): the figures and the head of the list. */
function renderSystemPending() {
  if (state.view !== "system") return;
  renderSystemBand();
  renderSystemLead();
}

/** On a phone, what the band has no room for. */
function openSystemMoreMenu(anchor) {
  openHubMenu(
    anchor,
    [
      { label: t("journal.integrity.unknown"), iconHtml: journalGlyph("seal-check"), onClick: () => void checkJournalIntegrity() },
      { label: t("journal.export"), iconHtml: journalGlyph("download"), onClick: () => openJournalExportMenu(anchor) },
      "sep",
      { label: t("system.processes.title"), iconHtml: journalGlyph("terminal"), onClick: () => openProcessWindow("cpu") },
      { label: t("system.info.title"), iconHtml: journalGlyph("info"), onClick: () => void openSystemInfoWindow() },
      // The Machine menu of the band (web/machine.js), without its note.
      ...(typeof machineMenuItems === "function" && machineMenuItems({ note: false }).length ? ["sep", ...machineMenuItems({ note: false })] : []),
    ],
    { label: t("system.more") },
  );
}

/* ===========================================================================
   The window of the processes — as the task manager of Windows lists them:
   a line per process, sorted by the column clicked (the processor or the
   memory first, by the gauge that opened it), the totals at the head of
   their column, the heaviest cells tinted. Read again every 3 s while open.
   Only the short name of a command shows: its full line can hold secrets.
   =========================================================================== */

const PROCESS_COLUMNS = [
  { key: "name", label: "system.processes.col.name", text: true },
  { key: "pid", label: "system.processes.col.pid", numeric: true, narrowHide: true },
  { key: "user", label: "system.processes.col.user", text: true, narrowHide: true },
  { key: "state", label: "system.processes.col.state", text: true, narrowHide: true },
  { key: "cpu", label: "system.processes.col.cpu", numeric: true, heat: true },
  { key: "mem", label: "system.processes.col.mem", numeric: true, heat: true },
  { key: "threads", label: "system.processes.col.threads", numeric: true, narrowHide: true },
  { key: "time", label: "system.processes.col.time", numeric: true, narrowHide: true },
];
const PROCESS_STATES = { R: "running", S: "sleeping", D: "disk", Z: "zombie", T: "stopped", t: "stopped", I: "idle" };

function openProcessWindow(sort = "cpu") {
  if (document.querySelector(".sx-procs-backdrop")) return;
  const view = { sort, dir: -1, filter: "", processes: [], cores: 1, memTotal: 0, serverPid: null, error: "", loaded: false, timer: 0 };

  const back = document.createElement("div");
  back.className = "modal-backdrop sx-procs-backdrop";
  back.innerHTML = '<div class="modal modal-wide modal-tall sx-procs" role="dialog" aria-modal="true"><div class="modal-head"><h2 class="modal-title"></h2><span class="modal-head-meta"></span></div><div class="modal-body"></div><div class="modal-foot"><span class="modal-foot-aside sx-procs-note"></span></div></div>';
  const modal = back.querySelector(".modal");
  const title = t("system.processes.title");
  modal.setAttribute("aria-label", title);
  back.querySelector(".modal-title").textContent = title;
  back.querySelector(".modal-head").appendChild(modalCloseButton());
  const meta = back.querySelector(".modal-head-meta");
  const body = back.querySelector(".modal-body");
  back.querySelector(".sx-procs-note").textContent = t("system.processes.note");

  const tools = document.createElement("div");
  tools.className = "sx-procs-tools";
  // A <div>, not a <label>: the windows lay their labels out as a form's.
  const search = document.createElement("div");
  search.className = "hub-search";
  search.innerHTML = hubSvg("hwSearch");
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = t("system.filter");
  input.setAttribute("aria-label", t("system.filter"));
  input.autocomplete = "off";
  search.appendChild(input);
  const count = document.createElement("span");
  count.className = "sx-procs-count";
  tools.append(search, count);

  const wrap = document.createElement("div");
  wrap.className = "hub-table-wrap sx-procs-wrap";
  const table = document.createElement("table");
  table.className = "hub-table sx-procs-table";
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  table.append(thead, tbody);
  wrap.appendChild(table);
  body.append(tools, wrap);

  const foot = back.querySelector(".modal-foot");
  const close = document.createElement("button");
  close.type = "button";
  close.className = "modal-cancel";
  close.textContent = t("common.close");
  foot.appendChild(close);

  /** The share of the machine a process takes: what the columns show. */
  const cpuOf = (p) => machineCpu(p.cpu, view.cores);
  const value = (p, key) => {
    switch (key) {
      case "name":
        return p.command.toLowerCase();
      case "cpu":
        return cpuOf(p);
      case "mem":
        return p.rss;
      case "time":
        return p.etimeSeconds;
      case "state":
        return p.state;
      default:
        return p[key];
    }
  };

  const renderHead = () => {
    const totals = state.systemStats;
    const row = document.createElement("tr");
    for (const column of PROCESS_COLUMNS) {
      const th = document.createElement("th");
      th.scope = "col";
      th.className = `sx-col-${column.key}${column.numeric ? " is-num" : ""}${column.narrowHide ? " is-wide" : ""}`;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sx-sort";
      const sorted = view.sort === column.key;
      th.setAttribute("aria-sort", sorted ? (view.dir < 0 ? "descending" : "ascending") : "none");
      // The processor's and the memory's totals at the head of their column, as Windows does.
      if (column.key === "cpu" || column.key === "mem") {
        const total = document.createElement("span");
        total.className = "sx-col-total";
        total.textContent = totals ? `${Math.round(column.key === "cpu" ? totals.cpu.percent : totals.mem.percent)} %` : "";
        button.appendChild(total);
      }
      const line = document.createElement("span");
      line.className = "sx-sort-line";
      line.textContent = t(column.label);
      if (sorted) line.insertAdjacentHTML("beforeend", hubSvg(view.dir < 0 ? "hwCaretDown" : "hwCaretUp", 'class="sx-sort-ico"'));
      button.appendChild(line);
      button.addEventListener("click", () => {
        if (view.sort === column.key) view.dir = -view.dir;
        else {
          view.sort = column.key;
          view.dir = column.text ? 1 : -1;
        }
        renderHead();
        renderRows();
      });
      th.appendChild(button);
      row.appendChild(th);
    }
    thead.replaceChildren(row);
  };

  const heat = (share) => `${Math.min(55, 4 + share * 0.9).toFixed(1)}%`;
  const renderRows = () => {
    const needle = view.filter.trim().toLowerCase();
    let list = view.processes;
    if (needle) list = list.filter((p) => String(p.pid).includes(needle) || p.user.toLowerCase().includes(needle) || p.command.toLowerCase().includes(needle));
    const key = view.sort;
    list = [...list].sort((a, b) => {
      const va = value(a, key);
      const vb = value(b, key);
      const order = typeof va === "string" ? va.localeCompare(vb, I18n.locale) : va - vb;
      return order * view.dir || b.cpu - a.cpu;
    });
    const agentsByPid = new Map((state.systemStats?.allkin?.agents ?? []).filter((a) => a.pid != null).map((a) => [a.pid, a.id]));
    const rows = list.map((p) => {
      const tr = document.createElement("tr");
      tr.className = "sx-proc-row";
      const cells = {};
      for (const column of PROCESS_COLUMNS) {
        const td = document.createElement("td");
        td.className = `sx-col-${column.key}${column.numeric ? " is-num" : ""}${column.narrowHide ? " is-wide" : ""}`;
        cells[column.key] = td;
        tr.appendChild(td);
      }
      // The name: Allkin's server and its agents wear their picture.
      const name = document.createElement("span");
      name.className = "sx-proc-name-cell";
      const agentId = agentsByPid.get(p.pid);
      const agent = agentId && state.agents.find((a) => a.id === agentId);
      if (p.pid === view.serverPid) name.insertAdjacentHTML("beforeend", '<img class="sx-proc-logo" src="/logo.webp" alt="" />');
      else if (agent) {
        const face = document.createElement("span");
        face.className = "sx-proc-face";
        renderTabRowAvatar(face, agent);
        name.appendChild(face);
      }
      const label = document.createElement("span");
      label.textContent = agent ? `${p.command} — ${agent.name}` : p.command;
      name.appendChild(label);
      cells.name.appendChild(name);
      cells.pid.textContent = String(p.pid);
      cells.user.textContent = p.user;
      cells.state.textContent = t(`system.processes.state.${PROCESS_STATES[p.state] ?? "other"}`);
      const cpu = cpuOf(p);
      cells.cpu.textContent = pct(cpu);
      cells.cpu.style.setProperty("--heat", heat(cpu));
      const memShare = view.memTotal ? (p.rss / view.memTotal) * 100 : p.mem;
      cells.mem.textContent = formatBytesSys(p.rss);
      cells.mem.style.setProperty("--heat", heat(memShare * 2));
      cells.mem.title = pct(p.mem);
      cells.threads.textContent = Number.isFinite(p.threads) ? String(p.threads) : "—";
      cells.time.textContent = formatDurationSys(p.etimeSeconds);
      tr.title = [`${p.command} — PID ${p.pid}`, `${t("system.processes.col.user")} : ${p.user}`, `${t("system.processes.parent")} : ${p.ppid}`].join("\n");
      return tr;
    });
    if (!rows.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = PROCESS_COLUMNS.length;
      td.className = "sx-procs-empty";
      td.textContent = view.error ? t("system.processes.unavailable", { message: view.error }) : view.loaded ? t("system.processes.noMatch") : t("common.loading");
      tr.appendChild(td);
      rows.push(tr);
    }
    tbody.replaceChildren(...rows);
    count.textContent = view.loaded ? (needle ? t("system.processes.shown", { shown: list.length, total: view.processes.length }) : tn("system.processes.count", view.processes.length)) : "";
    meta.textContent = view.loaded ? t("system.processes.meta", { cores: view.cores, memory: formatBytesSys(view.memTotal) }) : "";
  };

  const load = async () => {
    try {
      const answer = await api("/api/system/processes");
      view.processes = answer.processes ?? [];
      view.cores = answer.cores ?? 1;
      view.memTotal = answer.memTotal ?? 0;
      view.serverPid = answer.serverPid ?? null;
      view.error = "";
    } catch (err) {
      view.error = err.message;
    }
    view.loaded = true;
    if (!back.isConnected) return;
    renderHead();
    renderRows();
  };

  const dismiss = () => {
    clearInterval(view.timer);
    document.removeEventListener("keydown", onKey, true);
    back.remove();
  };
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    dismiss();
  };
  onModalDismiss(back, dismiss);
  back.addEventListener("mousedown", (e) => {
    if (e.target === back) dismiss();
  });
  document.addEventListener("keydown", onKey, true);
  input.addEventListener("input", () => {
    view.filter = input.value;
    renderRows();
  });
  view.timer = setInterval(() => {
    if (!document.hidden) void load();
  }, PROCESS_REFRESH_MS);

  document.body.appendChild(back);
  renderHead();
  renderRows();
  void load();
  input.focus();
}

/* ===========================================================================
   The window "System information": everything worth knowing about the
   machine, as msinfo32 lists it — the system, the processor, the memory, the
   disks, the network, Allkin — and a button that copies it all as text.
   =========================================================================== */

async function openSystemInfoWindow(focus = "") {
  if (document.querySelector(".sx-info-backdrop")) return;
  const back = document.createElement("div");
  back.className = "modal-backdrop sx-info-backdrop";
  back.innerHTML = '<div class="modal modal-wide modal-tall sx-info" role="dialog" aria-modal="true"><div class="modal-head"><h2 class="modal-title"></h2><span class="modal-head-meta"></span></div><div class="modal-body"></div><div class="modal-foot"></div></div>';
  const modal = back.querySelector(".modal");
  const title = t("system.info.title");
  modal.setAttribute("aria-label", title);
  back.querySelector(".modal-title").textContent = title;
  back.querySelector(".modal-head").appendChild(modalCloseButton());
  const body = back.querySelector(".modal-body");
  body.innerHTML = `<p class="sx-info-wait">${escapeHtml(t("common.loading"))}</p>`;
  const foot = back.querySelector(".modal-foot");
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "secondary";
  copy.innerHTML = `${hubSvg("hwCopy")}<span></span>`;
  copy.lastChild.textContent = t("system.info.copy");
  copy.disabled = true;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "modal-cancel";
  close.textContent = t("common.close");
  foot.append(copy, close);

  const dismiss = () => {
    document.removeEventListener("keydown", onKey, true);
    back.remove();
  };
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    dismiss();
  };
  onModalDismiss(back, dismiss);
  back.addEventListener("mousedown", (e) => {
    if (e.target === back) dismiss();
  });
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(back);

  let info;
  try {
    info = await api("/api/system/info");
    if (!info?.system) throw new Error(t("system.info.restart"));
    systemPage.info = info;
  } catch (err) {
    body.innerHTML = "";
    const error = document.createElement("p");
    error.className = "hub-error";
    error.textContent = err.message;
    body.appendChild(error);
    return;
  }
  if (!back.isConnected) return;
  back.querySelector(".modal-head-meta").textContent = info.system.hostname;
  const sections = systemInfoSections(info);
  body.replaceChildren(
    ...sections.map((section) => {
      const block = document.createElement("section");
      block.className = "sx-info-section";
      block.dataset.section = section.key;
      const head = document.createElement("h3");
      head.className = "sx-info-title";
      head.innerHTML = hubSvg(section.icon);
      head.append(t(`system.info.section.${section.key}`));
      const list = document.createElement("dl");
      list.className = "sx-info-list";
      for (const [label, valueText, note] of section.rows) {
        const dt = document.createElement("dt");
        dt.textContent = label;
        const dd = document.createElement("dd");
        dd.textContent = valueText;
        if (note) {
          const small = document.createElement("span");
          small.className = "sx-info-note";
          small.textContent = note;
          dd.appendChild(small);
        }
        list.append(dt, dd);
      }
      block.append(head, list);
      return block;
    }),
  );
  copy.disabled = false;
  copy.addEventListener("click", async () => {
    if (!(await copyToClipboard(copy, systemInfoText(info, sections)))) showToast(t("system.info.copyFailed"), "ko");
  });
  if (focus) body.querySelector(`[data-section="${focus}"]`)?.scrollIntoView({ block: "start" });
}

/** The rows of the window, section by section: [label, value, note?]. */
function systemInfoSections(info) {
  const none = t("system.info.unknown");
  const since = (iso) => formatDurationSys((Date.now() - Date.parse(iso)) / 1000);
  const dateTime = (iso) => new Date(iso).toLocaleString(I18n.locale, { dateStyle: "long", timeStyle: "short" });
  const mhz = (value) => (value ? t("system.info.mhz", { value: (value / 1000).toLocaleString(I18n.locale, { maximumFractionDigits: 2 }) }) : none);
  const s = info.system;
  const c = info.cpu;
  const m = info.memory;
  return [
    {
      key: "system",
      icon: "hwMachine",
      rows: [
        [t("system.info.hostname"), s.hostname],
        [t("system.info.os"), s.os],
        [t("system.info.kernel"), `${s.kernel} (${s.arch})`],
        [t("system.info.model"), s.model ?? none],
        [t("system.info.virtual"), t(s.virtual ? "system.info.virtualYes" : "system.info.virtualNo")],
        [t("system.info.booted"), dateTime(s.bootedAt), t("system.info.since", { value: since(s.bootedAt) })],
        [t("system.info.timezone"), s.timezone],
        [t("system.info.locale"), s.locale ?? none],
      ],
    },
    {
      key: "cpu",
      icon: "hwCpu",
      rows: [
        [t("system.info.cpuModel"), c.model || none],
        [t("system.info.cores"), t("system.info.coresValue", { logical: c.logical, physical: c.physical ?? "?" }), c.sockets && c.sockets > 1 ? tn("system.info.sockets", c.sockets) : ""],
        [t("system.info.frequency"), mhz(c.mhz), c.maxMhz ? t("system.info.maxFrequency", { value: mhz(c.maxMhz) }) : ""],
        [t("system.info.load"), c.load.map((v) => v.toLocaleString(I18n.locale, { maximumFractionDigits: 2 })).join(" · "), t("system.info.loadNote")],
        [t("system.info.temperature"), c.temperature === null ? none : `${c.temperature.toLocaleString(I18n.locale)} °C`],
      ],
    },
    {
      key: "memory",
      icon: "hwMemory",
      rows: [
        [t("system.info.memTotal"), formatBytesSys(m.total)],
        [t("system.info.memUsed"), `${formatBytesSys(m.used)} (${pct((m.used / m.total) * 100)})`],
        [t("system.info.memAvailable"), formatBytesSys(m.available)],
        [t("system.info.memCache"), m.cache === null ? none : formatBytesSys(m.cache)],
        [t("system.info.swap"), m.swapTotal ? `${formatBytesSys(m.swapUsed)} / ${formatBytesSys(m.swapTotal)}` : t("system.info.swapNone")],
      ],
    },
    {
      key: "disks",
      icon: "hwDisk",
      rows: info.disks.length
        ? info.disks.map((d) => [
            d.mount,
            t("system.info.diskValue", { used: formatBytesSys(d.used), total: formatBytesSys(d.total), free: formatBytesSys(d.free), percent: pct(d.percent) }),
            [`${d.device} · ${d.type}`, d.allkin ? t("system.info.diskAllkin") : ""].filter(Boolean).join(" · "),
          ])
        : [[t("system.info.disks"), none]],
    },
    {
      key: "network",
      icon: "hwNetwork",
      rows: [
        ...info.network.interfaces.map((i) => [i.name, [...i.ipv4, ...i.ipv6].join(", ") || none, [t(`system.info.kind.${i.kind}`), i.mac ? `MAC ${i.mac}` : ""].filter(Boolean).join(" · ")]),
        [t("system.info.gateway"), info.network.gateway ?? none],
        [t("system.info.dns"), info.network.dns.join(", ") || none],
      ],
    },
    {
      key: "allkin",
      icon: "hwPulse",
      rows: [
        [t("system.info.version"), info.allkin.version],
        [t("system.info.node"), info.allkin.node],
        [t("system.info.started"), dateTime(info.allkin.startedAt), t("system.info.since", { value: since(info.allkin.startedAt) })],
        [t("system.info.pid"), String(info.allkin.pid)],
        [t("system.info.user"), info.allkin.user],
        [t("system.info.listen"), `${info.allkin.listen.host}:${info.allkin.listen.port}`],
        [t("system.info.service"), t(info.allkin.service ? "system.info.serviceYes" : "system.info.serviceNo")],
        [t("system.info.installDir"), info.allkin.installDir],
        [t("system.info.dataDir"), info.allkin.dataDir],
      ],
    },
  ];
}

/** The same, as plain text for the clipboard: a section, then "label: value". */
function systemInfoText(info, sections) {
  const lines = [`${t("system.info.title")} — ${info.system.hostname} — ${new Date().toLocaleString(I18n.locale)}`];
  for (const section of sections) {
    lines.push("", `## ${t(`system.info.section.${section.key}`)}`);
    for (const [label, valueText, note] of section.rows) lines.push(`${label}: ${valueText}${note ? ` (${note})` : ""}`);
  }
  return lines.join("\n");
}

/* ---- The buttons of the page ---- */

el("sy-procs-btn").addEventListener("click", () => openProcessWindow("cpu"));
el("sy-info-btn").addEventListener("click", () => void openSystemInfoWindow());
el("sy-more-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  openSystemMoreMenu(e.currentTarget);
});
for (const button of el("sy-range").querySelectorAll("button")) button.addEventListener("click", () => setSystemRange(button.dataset.range));
wireSystemPlot();
// A line of the list pointed at: its mark on the timeline.
el("journal-list").addEventListener("mouseover", (e) => {
  const id = e.target.closest("tr.jr-row[data-id]")?.dataset.id;
  for (const mark of el("sy-marks").querySelectorAll(".sy-mark.is-lit")) mark.classList.remove("is-lit");
  if (id) el("sy-marks").querySelector(`.sy-mark[data-id="${CSS.escape(id)}"]`)?.classList.add("is-lit");
});
