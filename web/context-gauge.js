/**
 * The context gauge of a conversation's band (2026-12-18): a button whose
 * icon is a bar — how full the model's context is, green, yellow, orange then
 * red as it fills — and, on a click, what fills it by category.
 *
 * The figures are the engine's. The fill comes with every turn's usage (the
 * server reads it once the turn ended) and with a compaction; the window asks
 * the engine for the breakdown, counted by the provider when it has a
 * token-count API, estimated by the engine otherwise. Nothing is computed
 * here but a ratio.
 */

/** sessionId -> { tokens, max }: the last fill heard for each conversation. */
const contextFills = new Map();
/** The answer the window waits for: a later one, or another session's, is dropped. */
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

function paintContextBar(bar, fill) {
  const ratio = contextRatio(fill);
  bar.dataset.level = fill ? contextLevel(ratio) : "none";
  // A sliver while something is in the window: an empty bar would say "unknown".
  bar.firstElementChild.style.width = fill ? `${Math.min(100, Math.max(fill.tokens > 0 ? 6 : 0, ratio * 100))}%` : "0";
}

function renderContextGauge() {
  const button = el("strip-context-btn");
  if (!button) return;
  const fill = contextFills.get(shownSessionId()) ?? null;
  const ratio = contextRatio(fill);
  paintContextBar(el("strip-context-bar"), fill);
  el("strip-context-percent").textContent = fill ? contextPercent(ratio) : "";
  const tip = fill
    ? t("chat.context.gauge.tip", { used: formatTokens(fill.tokens), max: formatTokens(fill.max), percent: contextPercent(ratio) })
    : t("chat.context.gauge.unknown");
  button.title = tip;
  button.setAttribute("aria-label", tip);
  if (!el("strip-context-pop").classList.contains("hidden")) paintContextFigures();
}

/** The engine's names of its rows, in the dictionaries; an unknown one stays as the engine wrote it. */
const CONTEXT_ROWS = {
  "system prompt": "systemPrompt",
  "system tools": "systemTools",
  "system tools (deferred)": "systemToolsDeferred",
  "mcp tools": "mcpTools",
  "mcp tools (deferred)": "mcpToolsDeferred",
  "custom agents": "agents",
  "memory files": "memory",
  skills: "skills",
  messages: "messages",
};

function contextRowName(row) {
  if (row.kind === "free") return t("chat.context.row.free");
  if (row.kind === "buffer") return t("chat.context.row.buffer");
  const key = CONTEXT_ROWS[String(row.name).trim().toLowerCase()];
  return key ? t(`chat.context.row.${key}`) : row.name;
}

/** The head of the window: the bar again, wide, and the figures under it. */
function paintContextFigures() {
  const fill = contextFills.get(shownSessionId()) ?? null;
  paintContextBar(el("strip-context-pop").querySelector(".context-gauge"), fill);
  el("strip-context-pop").querySelector(".context-pop-figures").textContent = fill
    ? t("chat.context.figuresNow", { used: formatTokens(fill.tokens), max: formatTokens(fill.max), percent: contextPercent(contextRatio(fill)) })
    : t("chat.context.unknown");
}

function contextNote(text) {
  const note = document.createElement("p");
  note.className = "pop-note";
  note.textContent = text;
  return note;
}

function contextRows(report) {
  const rows = document.createElement("div");
  rows.className = "context-rows";
  // What is in the window first, the heaviest at the head; then what is left of it; what is out of it last.
  const order = { used: 0, free: 1, buffer: 2, deferred: 3 };
  const sorted = [...report.categories].sort((a, b) => order[a.kind] - order[b.kind] || b.tokens - a.tokens);
  for (const category of sorted) {
    const row = document.createElement("div");
    row.className = "context-row";
    row.dataset.kind = category.kind;
    const name = document.createElement("span");
    name.className = "context-row-name";
    name.textContent = contextRowName(category);
    const tokens = document.createElement("span");
    tokens.className = "context-row-tokens";
    tokens.textContent = formatTokens(category.tokens);
    const share = document.createElement("span");
    share.className = "context-row-share";
    share.textContent = category.kind === "deferred" ? t("chat.context.row.outside") : contextShare(category.tokens / report.max);
    row.append(name, tokens, share);
    rows.append(row);
  }
  return rows;
}

/** The window under the gauge: what is known at once, then the engine's breakdown. */
async function openContextWindow() {
  const pop = el("strip-context-pop");
  const agentId = state.currentAgentId;
  const sessionId = shownSessionId();
  const asked = ++contextAsk;

  const head = document.createElement("div");
  head.className = "context-pop-head";
  const label = document.createElement("span");
  label.className = "pop-label";
  label.textContent = t("chat.context.label");
  const model = document.createElement("span");
  model.className = "context-pop-model";
  head.append(label, model);
  const bar = document.createElement("span");
  bar.className = "context-gauge context-gauge--wide";
  bar.append(document.createElement("span"));
  const figures = document.createElement("p");
  figures.className = "context-pop-figures";
  const body = document.createElement("div");
  body.className = "context-pop-body";
  body.append(contextNote(t("chat.context.reading")));
  const compact = document.createElement("button");
  compact.type = "button";
  compact.className = "pop-item";
  compact.innerHTML = el("compact-session-btn").innerHTML;
  compact.addEventListener("click", () => {
    closeChatPopovers();
    el("compact-session-btn").click();
  });
  const sep = document.createElement("div");
  sep.className = "pop-sep";
  pop.replaceChildren(head, bar, figures, body, sep, compact);
  paintContextFigures();

  if (!agentId || !sessionId) {
    body.replaceChildren(contextNote(t("chat.context.none.unavailable")));
    return;
  }
  let answer = null;
  try {
    answer = await api(`/api/agents/${agentId}/sessions/${sessionId}/context`);
  } catch {
    answer = null;
  }
  if (asked !== contextAsk || sessionId !== shownSessionId()) return;
  const report = answer?.report;
  if (!report) {
    const reason = ["paused", "disabled"].includes(answer?.reason) ? answer.reason : "unavailable";
    body.replaceChildren(contextNote(t(`chat.context.none.${reason}`)));
    return;
  }
  noteContextFill(sessionId, report);
  model.textContent = report.model;
  body.replaceChildren();
  if (report.categories.length > 0) body.append(contextRows(report));
  // Estimated: the provider counts no tokens by category.
  if (report.detail !== "full" || report.categories.length === 0) body.append(contextNote(t("chat.context.estimated")));
  if (report.autoCompact) body.append(contextNote(t("chat.context.autoCompact")));
}

CHAT_POPOVERS["strip-context-btn"] = "strip-context-pop";
el("strip-context-btn").addEventListener("click", () => {
  if (toggleChatPopover("strip-context-btn")) void openContextWindow();
  else contextAsk += 1;
});
renderContextGauge();
