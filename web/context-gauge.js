/**
 * The context gauge of a conversation (2026-12-18; under the send box, at
 * its right, since 2026-12-20): a button whose icon is a ring (a bar until
 * 2026-12-21) — how full the model's context is, green, yellow, orange then
 * red as it fills — and, on a click, a menu saying what fills it.
 *
 * The figures are the engine's. The fill comes with every turn's usage (the
 * server reads it once the turn ended) and with a compaction; the window asks
 * the engine for the breakdown, counted by the provider when it has a
 * token-count API, estimated by the engine otherwise. Nothing is computed
 * here but a ratio.
 */

/** sessionId -> { tokens, max }: the last fill heard for each conversation. */
const contextFills = new Map();
/** The answer the menu waits for: a later one, or another session's, is dropped. */
let contextAsk = 0;

const contextRatio = (fill) => (fill && fill.max > 0 ? fill.tokens / fill.max : 0);
/** ok below half, warm to three quarters, hot to nine tenths, full beyond. */
const contextLevel = (ratio) => (ratio >= 0.9 ? "full" : ratio >= 0.75 ? "hot" : ratio >= 0.5 ? "warm" : "ok");
const contextPercent = (ratio) => new Intl.NumberFormat(I18n.locale, { style: "percent", maximumFractionDigits: 0 }).format(ratio);
/** The share of one row: something that rounds to nothing is said "under one percent". */
const contextShare = (ratio) => (ratio > 0 && ratio < 0.005 ? `< ${contextPercent(0.01)}` : contextPercent(ratio));

function validContextFill(fill) {
  return fill && Number.isFinite(fill.tokens) && Number.isFinite(fill.max) && fill.max > 0 ? { tokens: Math.max(0, fill.tokens), max: fill.max } : null;
}

/** The fill of a conversation, as a turn's usage or the engine's report gave it. */
function noteContextFill(sessionId, fill) {
  const known = validContextFill(fill);
  if (!sessionId || !known) return;
  contextFills.set(sessionId, known);
  if (sessionId === shownSessionId()) renderContextGauge();
}

/** A compaction: what is left in the window, against the window known so far. */
function noteContextCompacted(sessionId, compact) {
  const known = contextFills.get(sessionId);
  if (!known || !compact || !Number.isFinite(compact.after)) return;
  noteContextFill(sessionId, { tokens: compact.after, max: known.max });
}

/** A replay starts: the fill is read again from the conversation's own events. */
function forgetContextFill(sessionId) {
  if (sessionId) contextFills.delete(sessionId);
}

/** The ring of the button: its arc as long as the context is full. */
function renderContextGauge() {
  const button = el("context-gauge-btn");
  if (!button) return;
  const fill = contextFills.get(shownSessionId()) ?? null;
  const ratio = contextRatio(fill);
  const ring = el("context-gauge-ring");
  ring.dataset.level = fill ? contextLevel(ratio) : "none";
  // A sliver while something is in the window: an empty ring would say "unknown".
  const arc = fill ? Math.min(100, Math.max(fill.tokens > 0 ? 4 : 0, ratio * 100)) : 0;
  ring.querySelector(".context-ring-fill").setAttribute("stroke-dasharray", `${arc} 100`);
  const tip = fill
    ? t("chat.context.gauge.tip", { used: formatTokens(fill.tokens), max: formatTokens(fill.max), percent: contextPercent(ratio) })
    : t("chat.context.gauge.unknown");
  button.title = tip;
  button.setAttribute("aria-label", tip);
  contextMenu?.paintHead();
}

/* ---- Its menu (2026-12-21, style C, chosen among four) ----
   The common menu: the figures and the model, a bar cut by what weighs in
   the context, a line of the same colour for each with its tokens and its
   share, the room left and the reserve, then Compact. */

/** The engine's rows the page knows: their name in the dictionaries, and
 *  their colour — a hue for the messages, one for what instructs the agent,
 *  one for its tools. An unknown one stays as the engine wrote it, in grey. */
const CONTEXT_ROWS = {
  messages: { name: "messages", part: "messages" },
  "system prompt": { name: "systemPrompt", part: "instructions" },
  "memory files": { name: "memory", part: "memory" },
  skills: { name: "skills", part: "skills" },
  "custom agents": { name: "agents", part: "agents" },
  "mcp tools": { name: "mcpTools", part: "tools" },
  "system tools": { name: "systemTools", part: "engine-tools" },
};
const contextRowOf = (row) => CONTEXT_ROWS[String(row.name).trim().toLowerCase()] ?? null;

/** The menu open: { paintHead() }, null otherwise. */
let contextMenu = null;

function contextLine(key, label, tokens, max, tip = "") {
  const line = document.createElement("div");
  line.className = "context-line";
  line.dataset.part = key;
  if (tip) line.title = tip;
  const mark = document.createElement("span");
  mark.className = "context-mark";
  const name = document.createElement("span");
  name.className = "context-line-name";
  name.textContent = label;
  const value = document.createElement("span");
  value.className = "context-line-figure";
  value.textContent = formatTokens(tokens);
  const share = document.createElement("span");
  share.className = "context-line-share";
  share.textContent = contextShare(tokens / max);
  line.append(mark, name, value, share);
  return line;
}

function contextNote(text) {
  const note = document.createElement("p");
  note.className = "context-note";
  note.textContent = text;
  return note;
}

/** Fills the menu from the engine's report: what is in the window, the
 *  heaviest first, then what is left of it and the reserve. */
function paintContextReport(bar, lines, report) {
  const of = (kind) => report.categories.filter((row) => row.kind === kind).sort((a, b) => b.tokens - a.tokens);
  const used = of("used");
  bar.replaceChildren(
    ...used.map((row) => {
      const part = document.createElement("i");
      part.dataset.part = contextRowOf(row)?.part ?? "other";
      part.style.flexGrow = String(row.tokens);
      return part;
    })
  );
  const tip = report.autoCompact ? t("chat.context.autoCompact") : "";
  lines.replaceChildren(
    ...used.map((row) => {
      const known = contextRowOf(row);
      return contextLine(known?.part ?? "other", known ? t(`chat.context.row.${known.name}`) : row.name, row.tokens, report.max);
    }),
    ...of("free").map((row) => contextLine("free", t("chat.context.row.free"), row.tokens, report.max, tip)),
    ...of("buffer").map((row) => contextLine("free", t("chat.context.row.buffer"), row.tokens, report.max, tip))
  );
  // Estimated: the provider counts no tokens by category.
  if (report.detail !== "full" || used.length === 0) lines.append(contextNote(t("chat.context.estimated")));
}

async function openContextMenu() {
  const button = el("context-gauge-btn");
  const agentId = state.currentAgentId;
  const sessionId = shownSessionId();
  const asked = ++contextAsk;
  closeChatPopovers();

  const box = document.createElement("div");
  box.className = "context-menu";
  const head = document.createElement("div");
  head.className = "context-head";
  const label = document.createElement("span");
  label.textContent = t("chat.context.label");
  const model = document.createElement("span");
  model.className = "context-head-model";
  head.append(label, model);
  const figures = document.createElement("p");
  figures.className = "context-figures";
  const bar = document.createElement("div");
  bar.className = "context-stack";
  const lines = document.createElement("div");
  lines.className = "context-lines";
  lines.append(contextNote(t("chat.context.reading")));
  const sep = document.createElement("div");
  sep.className = "tl-menu-sep";
  const compact = document.createElement("div");
  box.append(head, figures, bar, lines, sep, compact);

  const paintHead = () => {
    const fill = contextFills.get(shownSessionId()) ?? null;
    const ratio = contextRatio(fill);
    figures.textContent = fill ? t("chat.context.figuresNow", { used: formatTokens(fill.tokens), max: formatTokens(fill.max), percent: contextPercent(ratio) }) : t("chat.context.unknown");
    // On a profile the conversation has not begun: nothing to compact.
    sep.classList.toggle("hidden", composerOnProfile());
    if (composerOnProfile()) return;
    // Past three quarters, the menu says it is time to.
    const advised = ratio >= 0.75;
    const entry = hubMenuItem({ label: t("chat.plus.compact"), icon: "compact", meta: advised ? t("chat.context.advised") : "", onClick: () => void compactSession() });
    entry.classList.toggle("is-advised", advised);
    compact.replaceChildren(entry);
  };
  paintHead();
  openHubMenu(button, [], {
    content: box,
    label: t("chat.context.label"),
    onClose: () => {
      contextAsk += 1;
      contextMenu = null;
    },
  });
  // The button pressed again: the menu it had opened is closed.
  if (hubMenuAnchor !== button) return;
  contextMenu = { paintHead };
  /** The menu stands on its button: its height changed, its top follows. */
  const settle = () => {
    if (isMobileLayout()) return;
    const menu = el("hub-menu");
    menu.style.top = `${Math.max(8, button.getBoundingClientRect().top - 6 - menu.offsetHeight)}px`;
  };
  const say = (reason) => {
    lines.replaceChildren(contextNote(t(`chat.context.none.${reason}`)));
    settle();
  };

  if (!agentId || !sessionId || composerIsFresh()) return say("unavailable");
  let answer = null;
  try {
    answer = await api(`/api/agents/${agentId}/sessions/${sessionId}/context`);
  } catch {
    answer = null;
  }
  if (asked !== contextAsk || sessionId !== shownSessionId()) return;
  const report = answer?.report;
  if (!report) return say(["paused", "disabled"].includes(answer?.reason) ? answer.reason : "unavailable");
  noteContextFill(sessionId, report);
  model.textContent = report.model;
  model.title = report.model;
  paintContextReport(bar, lines, report);
  settle();
}

el("context-gauge-btn").addEventListener("click", (e) => {
  // Reaching the document, the click would close the menu it opens.
  e.stopPropagation();
  void openContextMenu();
});
renderContextGauge();
