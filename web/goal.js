/**
 * The goal of a conversation, in its thread (2026-12-16): the lines the server
 * writes as the work goes on by itself — set, sent back to the work, paused,
 * met — and the answer to a /goal typed in the send box that changes nothing.
 * The server holds the goal and the loop (src/server/goals.ts); the page
 * draws what it is told: these lines, and the strip over the send box.
 */

const GOAL_ICON =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M220.06,84a102.06,102.06,0,1,1-24.31-32.27l24-24a6,6,0,0,1,8.48,8.49l-96,96a6,6,0,1,1-8.48-8.49l29.39-29.4a42,42,0,1,0,16.78,31.24,6,6,0,1,1,12-.68A54,54,0,1,1,161.7,85.83l25.54-25.55a89.91,89.91,0,1,0,22,28.93A6,6,0,1,1,220.06,84Z"/></g></svg>';

/** Why a goal waits: a reason of a newer server reads as a plain pause. */
const GOAL_REASONS = new Set(["user", "needs_user", "impossible", "idle", "limit", "failed", "disabled"]);

const goalPaused = (reason) => t(GOAL_REASONS.has(reason) ? `chat.goal.paused.${reason}` : "chat.goal.paused.user");

const goalTime = (iso) => new Date(iso).toLocaleString(I18n.locale, { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** What the line of a step says: its sentence, and what stands after it. */
function goalLineText(record) {
  if (record.event === "set") return [t(record.by === "agent" ? "chat.goal.setByAgent" : "chat.goal.set"), record.by === "agent" ? record.goal : ""];
  if (record.event === "paused") return [goalPaused(record.reason), record.remark];
  if (record.event === "waiting") return [t("chat.goal.waiting", { time: goalTime(record.until) }), ""];
  return [t(`chat.goal.${record.event}`, { n: record.n ?? "" }), record.remark];
}

function goalLine(text, detail, tone, timestamp) {
  const line = document.createElement("div");
  line.className = `context-line goal-line${tone ? ` goal-line--${tone}` : ""}`;
  if (timestamp) line.title = new Date(timestamp).toLocaleString(I18n.locale);
  line.insertAdjacentHTML("afterbegin", GOAL_ICON);
  const label = document.createElement("span");
  label.className = "context-line-label";
  label.textContent = t("chat.goal.label");
  const body = document.createElement("span");
  body.className = "context-line-text";
  body.textContent = text;
  line.append(label, body);
  if (detail) {
    const more = document.createElement("span");
    more.className = "goal-line-detail";
    more.textContent = detail;
    line.appendChild(more);
  }
  el("chat-messages").appendChild(line);
  return line;
}

const GOAL_TONES = { met: "met", paused: "paused", waiting: "paused" };

function appendGoalLine(record, timestamp) {
  if (!record) return;
  const [text, detail] = goalLineText(record);
  goalLine(text, detail, GOAL_TONES[record.event], timestamp);
}

/** Where the goal stands, asked with /goal: for who asked, kept nowhere. */
function appendGoalStatus(goal) {
  const text = goal.state === "running" ? (goal.waitUntil ? t("chat.goal.waiting", { time: goalTime(goal.waitUntil) }) : t("chat.goal.running")) : goal.state === "met" ? t("chat.goal.met") : goalPaused(goal.reason);
  const line = goalLine(text, [goal.goal, goal.remark].filter(Boolean).join("\n"), GOAL_TONES[goal.state]);
  const figures = document.createElement("span");
  figures.className = "context-line-figures";
  figures.textContent = t("chat.goal.figures", { relaunches: goal.relaunches, actions: goal.actions, tokens: formatTokens(goal.tokens) });
  line.querySelector(".context-line-text").after(figures);
}

/* ---- The strip over the send box (2026-12-16, style A, chosen among five) ----
   While the conversation has a goal, a strip glued to the top of the box says
   it, where it stands and why it waits, with the one command that matters;
   unfolded, its figures, its log, and the rest. The button of the box — the
   target — gives a goal: lit, what is sent is the goal itself. */

const GOAL_GLYPHS = {
  pause:
    "M200,34H160a14,14,0,0,0-14,14V208a14,14,0,0,0,14,14h40a14,14,0,0,0,14-14V48A14,14,0,0,0,200,34Zm2,174a2,2,0,0,1-2,2H160a2,2,0,0,1-2-2V48a2,2,0,0,1,2-2h40a2,2,0,0,1,2,2ZM96,34H56A14,14,0,0,0,42,48V208a14,14,0,0,0,14,14H96a14,14,0,0,0,14-14V48A14,14,0,0,0,96,34Zm2,174a2,2,0,0,1-2,2H56a2,2,0,0,1-2-2V48a2,2,0,0,1,2-2H96a2,2,0,0,1,2,2Z",
  play:
    "M231.36,116.19,87.28,28.06a14,14,0,0,0-14.18-.27A13.69,13.69,0,0,0,66,39.87V216.13a13.69,13.69,0,0,0,7.1,12.08,14,14,0,0,0,14.18-.27l144.08-88.13a13.82,13.82,0,0,0,0-23.62Zm-6.26,13.38L81,217.7a2,2,0,0,1-2.06,0,1.78,1.78,0,0,1-1-1.61V39.87a1.78,1.78,0,0,1,1-1.61A2.06,2.06,0,0,1,80,38a2,2,0,0,1,1,.31L225.1,126.43a1.82,1.82,0,0,1,0,3.14Z",
  up: "M212.24,164.24a6,6,0,0,1-8.48,0L128,88.49,52.24,164.24a6,6,0,0,1-8.48-8.48l80-80a6,6,0,0,1,8.48,0l80,80A6,6,0,0,1,212.24,164.24Z",
  down: "M212.24,100.24l-80,80a6,6,0,0,1-8.48,0l-80-80a6,6,0,0,1,8.48-8.48L128,167.51l75.76-75.75a6,6,0,0,1,8.48,8.48Z",
  edit: "M225.9,74.78,181.21,30.09a14,14,0,0,0-19.8,0L38.1,153.41a13.94,13.94,0,0,0-4.1,9.9V208a14,14,0,0,0,14,14H92.69a13.94,13.94,0,0,0,9.9-4.1L225.9,94.58a14,14,0,0,0,0-19.8ZM94.1,209.41a2,2,0,0,1-1.41.59H48a2,2,0,0,1-2-2V163.31a2,2,0,0,1,.59-1.41L136,72.48,183.51,120ZM217.41,86.1,192,111.51,144.49,64,169.9,38.58a2,2,0,0,1,2.83,0l44.68,44.69a2,2,0,0,1,0,2.83Z",
  x: "M204.24,195.76a6,6,0,1,1-8.48,8.48L128,136.49,60.24,204.24a6,6,0,0,1-8.48-8.48L119.51,128,51.76,60.24a6,6,0,0,1,8.48-8.48L128,119.51l67.76-67.75a6,6,0,0,1,8.48,8.48L136.49,128Z",
  check:
    "M172.24,99.76a6,6,0,0,1,0,8.48l-56,56a6,6,0,0,1-8.48,0l-24-24a6,6,0,0,1,8.48-8.48L112,151.51l51.76-51.75A6,6,0,0,1,172.24,99.76ZM230,128A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z",
};
const goalGlyph = (name) =>
  `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${GOAL_GLYPHS[name]}"/></g></svg>`;
const GOAL_SPINNER =
  '<svg class="thinking-spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2.5" opacity="0.25"/><path d="M21 12a9 9 0 00-9-9" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>';

/** The longest goal the server keeps (GOAL_MAX_CHARS, src/goals-store.ts). */
const GOAL_LONGEST = 4000;

/** The goal as the server said it, and when: its clock runs from here. */
function heardGoal(goal) {
  return goal ? { ...goal, heardAt: Date.now() } : null;
}

/** The box gives a goal ("set") or writes the one there is otherwise
 *  ("change"), for the session it was lit in; `draft`: what was typed before. */
let goalArm = null;
/** The session whose strip is unfolded. */
let goalOpenFor = null;
let goalClock = null;

const goalArmed = () => (goalArm && goalArm.sessionId === state.currentSessionId ? goalArm.kind : null);
/** A goal met leaves with the cross, or with the next message. */
const goalHeld = () => (state.goal && !(state.goal.state === "met" && state.goal.seen) ? state.goal : null);
const goalStripShown = () => Boolean(wfAvailable() && (goalArmed() || goalHeld()));

function setGoalBox(value) {
  const input = el("chat-input");
  input.value = value;
  ajusterHauteurSaisie(input);
}

function armGoal(kind) {
  if (goalArmed()) disarmGoal();
  const draft = el("chat-input").value;
  goalArm = { kind, sessionId: state.currentSessionId, draft };
  if (kind === "change") {
    goalArm.filled = state.goal?.goal ?? "";
    setGoalBox(goalArm.filled);
  }
  goalOpenFor = null;
  refreshGoalStrips();
  el("chat-input").focus({ preventScroll: true });
}

/** Back to ordinary messages. Not sent: what the box held before comes back,
 *  unless something else was typed since. */
function disarmGoal({ sent = false } = {}) {
  if (!goalArm) return;
  const { kind, draft, filled } = goalArm;
  goalArm = null;
  if (!sent && kind === "change" && el("chat-input").value === filled) setGoalBox(draft);
  refreshGoalStrips();
}

/** Both strips of the box: one gives way to the other. */
function refreshGoalStrips() {
  renderGoalStrip();
  if (typeof renderWorkFileStrip === "function") renderWorkFileStrip();
}

/** A goal needs words, and no more than the server keeps. */
function goalTextFits(text) {
  if (text && text.length <= GOAL_LONGEST) return true;
  if (text) showToast(t("chat.goal.tooLong", { max: GOAL_LONGEST.toLocaleString(I18n.locale) }), "ko");
  el("chat-input").focus({ preventScroll: true });
  return false;
}

function pressGoal(op) {
  if (state.ws?.readyState !== WebSocket.OPEN) {
    showToast(t("chat.send.notConnected"), "ko");
    return;
  }
  sendWs({ type: "goal_button", op });
}

function goalWorked(goal) {
  return Math.max(0, goal.worked ?? 0) + (goal.working ? Date.now() - goal.heardAt : 0);
}

/** The second line of the strip: where the goal stands, in a few words; the
 *  details unfolded, what the check said is the first line of their log. */
function goalStanding(goal, open = false) {
  const remark = open ? "" : goal.remark;
  const worked = goalWorked(goal);
  const time = worked >= 60_000 ? formatDurationSys(worked / 1000) : "";
  if (goal.state === "met") return [t("chat.goal.met"), time, remark].filter(Boolean).join(" · ");
  if (goal.state === "paused") {
    // What it waits for, in the words of the check; the box says the rest.
    if (goal.reason === "needs_user" && remark) return t("chat.goal.strip.needs", { remark });
    return [goalPaused(goal.reason), goal.reason === "user" ? "" : remark].filter(Boolean).join(" · ");
  }
  if (emergencyState.paused) return t("chat.goal.strip.stopped");
  if (goal.waitUntil) return t("chat.goal.waiting", { time: goalTime(goal.waitUntil) });
  return [goal.relaunches ? t("chat.goal.strip.relaunch", { n: goal.relaunches }) : t("chat.goal.strip.atWork"), time, remark].filter(Boolean).join(" · ");
}

function goalButton(glyph, label, onClick, labelled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `secondary goal-strip-btn${labelled ? " is-labelled" : ""}`;
  button.innerHTML = goalGlyph(glyph);
  if (labelled) button.append(label);
  else {
    button.title = label;
    button.setAttribute("aria-label", label);
  }
  button.addEventListener("click", onClick);
  return button;
}

/** The figures, the log from the last step back, and the rarer commands. */
function goalDetails(goal) {
  const box = document.createElement("div");
  box.className = "goal-strip-more";
  box.id = "goal-strip-more";
  const figures = document.createElement("div");
  figures.className = "goal-strip-figures";
  const worked = goalWorked(goal);
  for (const [value, label] of [
    [goal.relaunches.toLocaleString(I18n.locale), goal.state === "met" ? t("chat.goal.figure.relaunches") : t("chat.goal.figure.relaunchesLeft", { left: goal.left })],
    [goal.actions.toLocaleString(I18n.locale), t("chat.goal.figure.actions")],
    [worked >= 60_000 ? formatDurationSys(worked / 1000) : "< 1 min", t("chat.goal.figure.worked")],
    [formatTokens(goal.tokens), t("chat.goal.figure.tokens")],
  ]) {
    const figure = document.createElement("span");
    const strong = document.createElement("b");
    strong.textContent = value;
    figure.append(strong, " ", label);
    figures.appendChild(figure);
  }
  const log = document.createElement("ol");
  log.className = "goal-strip-log";
  for (const step of [...(goal.steps ?? [])].reverse()) {
    const line = document.createElement("li");
    const when = document.createElement("time");
    const at = new Date(step.at);
    when.dateTime = step.at;
    when.textContent = at.toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" });
    when.title = at.toLocaleString(I18n.locale);
    const says = document.createElement("span");
    // A relaunch: what was left then says more than the fact of it.
    if (step.event === "relaunch" && step.remark) says.textContent = step.remark;
    else {
      const [sentence, detail] = goalLineText({ ...step, by: step.event === "set" ? goal.by : undefined, until: goal.waitUntil ?? step.at });
      says.textContent = [sentence, step.event === "set" ? "" : detail].filter(Boolean).join(" · ");
    }
    line.append(when, says);
    log.appendChild(line);
  }
  const commands = document.createElement("div");
  commands.className = "goal-strip-commands";
  if (goal.state !== "met") commands.appendChild(goalButton("edit", t("chat.goal.edit"), () => armGoal("change"), true));
  commands.appendChild(goalButton("x", t("chat.goal.remove"), () => pressGoal("clear"), true));
  box.append(figures, log, commands);
  return box;
}

/** The strip grows or shrinks over the thread: one that is read at its end
 *  stays there. */
function keepThreadFoot() {
  const thread = el("chat-messages");
  if (thread.scrollHeight - thread.scrollTop - thread.clientHeight > 40) return;
  requestAnimationFrame(() => requestAnimationFrame(() => (thread.scrollTop = thread.scrollHeight)));
}

/** Draws the strip and the button from state.goal and what the box is lit for. */
function renderGoalStrip() {
  const form = el("chat-form");
  const button = el("goal-btn");
  if (!form || !button) return;
  // Lit in a session one has left: the box goes back to ordinary messages.
  if (goalArm && goalArm.sessionId !== state.currentSessionId) {
    disarmGoal();
    return;
  }
  const available = wfAvailable();
  const arm = available ? goalArmed() : null;
  const goal = available ? goalHeld() : null;
  const current = goal && goal.state !== "met";
  button.classList.toggle("hidden", !available);
  button.classList.toggle("is-on", Boolean(arm));
  button.setAttribute("aria-pressed", String(Boolean(arm)));
  const says = t(arm ? "chat.goal.giveNot" : current ? "chat.goal.details" : "chat.goal.give");
  button.title = says;
  button.setAttribute("aria-label", says);
  el("chat-input").placeholder = t(arm ? "chat.goal.arm.placeholder" : current && goal.reason === "needs_user" ? "chat.goal.answer.placeholder" : "chat.input.placeholder");

  let strip = el("goal-strip");
  clearInterval(goalClock);
  if (!arm && !goal) {
    strip?.remove();
    return;
  }
  if (!strip) {
    strip = document.createElement("div");
    strip.id = "goal-strip";
    form.querySelector(".chat-composer").before(strip);
  }
  const open = !arm && goalOpenFor === state.currentSessionId;
  keepThreadFoot();
  const log = strip.querySelector(".goal-strip-log")?.scrollTop ?? 0;
  const focused = strip.contains(document.activeElement) ? [...strip.querySelectorAll("button")].indexOf(document.activeElement) : -1;
  const working = !arm && goal.state === "running" && !goal.waitUntil && !emergencyState.paused;
  const tone = arm ? "" : goal.state === "met" ? "met" : working ? "" : "paused";
  strip.className = `work-file-offer goal-strip${tone ? ` goal-strip--${tone}` : ""}${open ? " is-open" : ""}${working ? " is-working" : ""}`;

  const icon = document.createElement("span");
  icon.className = "goal-strip-icon";
  icon.innerHTML = arm || !working ? (tone === "met" ? goalGlyph("check") : GOAL_ICON) : GOAL_SPINNER;
  const text = document.createElement("span");
  text.className = "goal-strip-text";
  const first = document.createElement("b");
  const second = document.createElement("span");
  second.className = "goal-strip-standing";
  if (arm) {
    first.textContent = t(arm === "change" ? "chat.goal.arm.change" : "chat.goal.arm.title");
    second.textContent = t(arm === "change" ? "chat.goal.arm.changeText" : "chat.goal.arm.text");
  } else {
    first.textContent = goal.goal;
    first.title = goal.goal;
    second.textContent = goalStanding(goal, open);
    second.title = second.textContent;
  }
  text.append(first, second);
  if (working) {
    // A card or a form of the thread waits for the user: the stylesheet shows
    // this line in place of the other for as long.
    const waits = document.createElement("span");
    waits.className = "goal-strip-waits";
    waits.textContent = t("chat.goal.strip.waits");
    text.appendChild(waits);
  }
  strip.replaceChildren(icon, text);
  if (arm) strip.appendChild(goalButton("x", t("chat.goal.giveNot"), () => disarmGoal()));
  else {
    if (goal.state === "running") strip.appendChild(goalButton("pause", t("chat.goal.pause"), () => pressGoal("pause")));
    else if (goal.state === "paused") strip.appendChild(goalButton("play", t("chat.goal.resume"), () => pressGoal("resume")));
    const more = goalButton(open ? "down" : "up", t(open ? "chat.goal.fold" : "chat.goal.details"), toggleGoalDetails);
    more.setAttribute("aria-expanded", String(open));
    more.setAttribute("aria-controls", "goal-strip-more");
    strip.appendChild(more);
    if (goal.state === "met") strip.appendChild(goalButton("x", t("chat.goal.close"), () => pressGoal("seen")));
    if (open) strip.appendChild(goalDetails(goal));
    if (goal.working) {
      goalClock = setInterval(() => {
        if (state.goal !== goal) return;
        second.textContent = goalStanding(goal, open);
        second.title = second.textContent;
      }, 20_000);
    }
  }
  if (log) {
    const list = strip.querySelector(".goal-strip-log");
    if (list) list.scrollTop = log;
  }
  if (focused >= 0) (strip.querySelectorAll("button")[focused] ?? strip.querySelector("button"))?.focus({ preventScroll: true });
}

function toggleGoalDetails() {
  goalOpenFor = goalOpenFor === state.currentSessionId ? null : state.currentSessionId;
  renderGoalStrip();
}

el("goal-btn").addEventListener("click", () => {
  if (goalArmed()) disarmGoal();
  else if (goalHeld() && goalHeld().state !== "met") toggleGoalDetails();
  else armGoal("set");
});
el("chat-input").addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !goalArmed() || (typeof slashMenuOpen === "function" && slashMenuOpen())) return;
  e.preventDefault();
  e.stopPropagation();
  disarmGoal();
});

/** A goal message of the conversation's socket; `own`: its session is the one shown. */
function receiveGoalMessage(msg, own) {
  inSessionThread(msg.sessionId, () => {
    if (msg.record) appendGoalLine(msg.record, msg.timestamp);
    else if (msg.say === "status" && msg.goal) appendGoalStatus(msg.goal);
    else if (msg.say) goalLine(t(`chat.goal.say.${msg.say}`), "", "paused");
  });
  // The strip, in the session shown or the one set aside.
  if (own) {
    state.goal = heardGoal(msg.goal);
    refreshGoalStrips();
  } else if (chatStash.has(msg.sessionId)) {
    chatStash.get(msg.sessionId).goal = heardGoal(msg.goal);
  }
  // The indicator follows the server: at work between two turns, at rest once over.
  const skew = Date.now() - msg.now;
  const work = msg.work && { since: msg.work.since + skew, queued: msg.work.queued, steps: msg.work.steps.map((step) => ({ ...step, at: step.at + skew })) };
  if (own) {
    if (!work) setThinking(false);
    else setThinking(true, work);
  } else if (chatStash.has(msg.sessionId)) {
    chatStash.get(msg.sessionId).work = work;
  }
}
