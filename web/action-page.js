/* ===========================================================================
   The page of an action (2026-11-17): creating one, and changing one.
   A window until then, found too complicated: style A « La phrase », chosen
   among five.

   The action is ONE SENTENCE WITH HOLES, written large:
     « Quand ⟦une connexion est refusée⟧, ⟦réveiller⟧ ⟦Veille⟧ et lui dire : … »
   A hole is a raised token; a click opens its panel inside the page, right
   under the sentence, tied to it by a point — never a window. Reading the
   finished sentence is checking the action. What is rarely changed — who the
   event is about, who acted, the limits of a burst, the automatic approval —
   is a second, smaller sentence whose words in bold are changed in place.

   Choosing an event is the heart of it: a hundred and forty types, sorted
   into twelve families by subject (web/action-events.js), each event with a
   glyph of its own, the search finding at once (the name first, then the
   other words, then the family), the alerts and errors first, and "seen 6
   times this week" read from the journal so that one recognises what really
   happens on this machine.

   The model is the window's, unchanged: what is sent to POST /api/cron and
   PUT /api/cron/:id is the same body, and a refusal of the server lands on
   the hole or the field it names. One draft per tab (kind "action", its path
   the action's id, or "new"), kept while the tab lives.

   Loaded after app.js (its helpers) and action-events.js.
   =========================================================================== */

/** The ceilings per hour the page offers; another value kept by an action stays offered. */
const ACTION_MAX_PER_HOUR = [1, 2, 3, 6, 12, 30, 60];
const ACTION_ACTORS = ["user", "agent", "tool", "system", "cli", "webhook"];
const ACTION_MODES = ["once", "daily", "weekly", "monthly", "interval"];
/** Monday first, as the days are read; cron counts Sunday as 0. */
const ACTION_DAYS = [
  [1, "monday"], [2, "tuesday"], [3, "wednesday"], [4, "thursday"], [5, "friday"], [6, "saturday"], [0, "sunday"],
];
const ACTION_NEW = "new";

const actionPage = {
  /** The drafts of the open tabs, by their path. */
  drafts: new Map(),
  /** The one shown. */
  draft: null,
  path: null,
  /** Lines of each type over the last week (GET /api/journal/types); null from a server that has no such route. */
  counts: null,
  countsAt: 0,
  previewTimer: null,
};

const actEsc = (text) => String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* ---- The draft ---- */

/** A draft from an action to change (`job`), or a new one — `prefill` as
 *  openActionPage takes it. */
function newActionDraft(job = null, prefill = null) {
  const webhook = isWebhookAction(job);
  const house = isHouseAction(job);
  const event = webhook || house ? null : ((isEventAction(job) ? job.event : prefill?.event) ?? null);
  const tomorrow = new Date(Date.now() + 86_400_000);
  const pad = (n) => String(n).padStart(2, "0");
  const values = job && !isEventAction(job) ? cronToForm(job.schedule) : { mode: "daily", time: "08:00" };
  const missionId = job?.mission?.id ?? prefill?.missionId ?? "";
  // A server older than the events offers the schedule only.
  const trigger = webhook ? "webhook" : house ? "ha" : event && (isEventAction(job) || cronEventTypes !== null) ? "event" : job ? "schedule" : null;
  const kind = missionId ? "mission" : !job || job.agent ? "agent" : "command";
  const agentId = kind === "agent" ? job?.agent?.id ?? prefill?.agentId ?? "" : "";
  return {
    job,
    trigger,
    name: job?.label ?? "",
    // A name Allkin proposes follows the sentence until one types one's own.
    nameTouched: Boolean(job),
    mode: values.mode,
    time: values.time ?? "08:00",
    // "Once" offers tomorrow: today, the usual hour is often gone already.
    onceDate: values.onceDate ?? `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`,
    days: new Set(values.days ?? [1, 2, 3, 4, 5]),
    monthDay: String(values.monthDay ?? "1"),
    every: String(values.every ?? "15"),
    everyUnit: values.everyUnit ?? "minutes",
    schedule: values.schedule ?? "",
    lastSchedule: job && !isEventAction(job) ? job.schedule : "",
    eventType: event?.type ?? "",
    level: event?.level ?? "",
    eventAgent: event?.agentId ?? "",
    actor: event?.actor ?? "",
    // A target is offered when the line named one, kept when the action has it.
    target: event?.target ?? null,
    targetOn: Boolean(isEventAction(job) && job.event?.target),
    cooldown: job?.cooldown ?? 300,
    maxPerHour: job?.maxPerHour ?? 6,
    kind,
    agentId,
    instruction: job?.agent?.instruction ?? "",
    missionId,
    autoApprove: (job?.mission ?? job?.agent)?.autoApprove === true,
    // One answer, or the work carried to its end (server/goals.ts).
    untilDone: (job?.mission ?? job?.agent)?.untilDone === true,
    command: kind === "command" ? job.command ?? "" : "",
    // The hole whose panel is open: when, verb, agent, mission, or none.
    open: job ? null : trigger === "event" && kind === "agent" && !agentId ? "agent" : trigger ? null : "when",
    // What the "when" panel shows: both ways, the schedule, the events.
    view: trigger ?? "both",
    // The address of an action on a webhook, read when its panel opens: the
    // action's own, or — not saved yet — one the server gives beforehand,
    // whose key (`webhookKey`) the action takes when it is saved.
    webhookUrl: "",
    webhookKey: "",
    // No address beforehand (an older server): it comes with the action.
    webhookLater: false,
    // The owner's choice: a GET of the address starts the action too.
    webhookGet: job?.webhookGet === true,
    // In the house: the device watched, and the panel's own state (action-house.js).
    ...actionHouseDraft(job),
    query: "",
    family: "",
    cursor: 0,
    agentQuery: "",
    preview: null,
    errors: {},
    busy: false,
  };
}

/** The cron expression the draft's schedule says ("" while incomplete). */
function actionCronOf(d) {
  const [h, m] = (d.time || "").split(":").map(Number);
  const hasTime = Number.isInteger(h) && Number.isInteger(m);
  switch (d.mode) {
    case "once": {
      const [, mo, day] = (d.onceDate || "").split("-").map(Number);
      return hasTime && mo && day ? `${m} ${h} ${day} ${mo} *` : "";
    }
    case "daily":
      return hasTime ? `${m} ${h} * * *` : "";
    case "weekly": {
      const days = [...d.days].sort();
      return hasTime && days.length ? `${m} ${h} * * ${days.join(",")}` : "";
    }
    case "monthly": {
      const day = Number(d.monthDay);
      return hasTime && day >= 1 && day <= 31 ? `${m} ${h} ${day} * *` : "";
    }
    case "interval": {
      const n = Math.max(1, Math.floor(Number(d.every) || 1));
      if (d.everyUnit === "hours") return n === 1 ? "0 * * * *" : `0 */${Math.min(n, 23)} * * *`;
      return `*/${Math.min(n, 59)} * * * *`;
    }
    default:
      return d.schedule.trim();
  }
}

/* ---- The events ---- */

/** Every event an action may wait for, as the page shows it. */
function actionEvents() {
  return (cronEventTypes ?? []).map((one) => {
    const info = actionEventInfo(one.type, one.cat);
    const name = actionEventName(one.type);
    const kw = I18n.has(`journal.kw.${one.type}`) ? t(`journal.kw.${one.type}`) : "";
    return { ...one, ...info, name, kw, seen: actionPage.counts ? actionPage.counts[one.type] ?? 0 : null };
  });
}

/** The event of a type the server offers no more (an older action): shown by its name all the same. */
function actionEventOf(type) {
  const known = (cronEventTypes ?? []).find((one) => one.type === type);
  const info = actionEventInfo(type, known?.cat);
  return { type, cat: known?.cat ?? "", level: known?.level ?? "info", ...info, name: actionEventName(type) };
}

/** An event said inside the sentence: the clause that completes "When …", else its name. */
function actionEventSaid(type) {
  return I18n.has(`journal.when.${type}`) ? t(`journal.when.${type}`) : actionEventName(type);
}

const actionGrave = (event) => event.level === "warning" || event.level === "error";

/** What one waits for first: an alert or an error, then what the machine sees most. */
function actionByWorth(a, b) {
  return actionGrave(b) - actionGrave(a) || (b.seen ?? 0) - (a.seen ?? 0) || byText(a.name, b.name);
}

/**
 * The events a text finds, in the order one expects: an event named so before
 * one only its family names; a name that starts with the text; an alert or
 * an error before a plain line; then the most seen.
 */
function actionFindEvents(query, familyId = "") {
  const words = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  const all = actionEvents().filter((event) => !familyId || event.family === familyId);
  if (!words.length) return all;
  const read = all.map((event) => {
    const name = normalizeForSearch(event.name);
    const own = `${name} ${normalizeForSearch(event.kw)}`;
    return { event, name, own, whole: `${own} ${normalizeForSearch(t(`actions.family.${event.family}`))}` };
  });
  const isOwn = (x) => words.every((w) => x.own.includes(w));
  const starts = (x) => words.some((w) => x.name.startsWith(w));
  return read
    .filter((x) => words.every((w) => x.whole.includes(w)))
    .sort((a, b) => isOwn(b) - isOwn(a) || starts(b) - starts(a) || actionByWorth(a.event, b.event))
    .map((x) => x.event);
}

/** A name with the searched words marked. */
function actionMark(name, query) {
  const words = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  if (!words.length) return actEsc(name);
  const plain = normalizeForSearch(name);
  // Accents fold to one letter each here, so the places match the name's.
  if (plain.length !== name.length) return actEsc(name);
  let out = "";
  let i = 0;
  while (i < name.length) {
    const word = words.find((w) => plain.startsWith(w, i));
    if (word) {
      out += `<mark>${actEsc(name.slice(i, i + word.length))}</mark>`;
      i += word.length;
    } else {
      out += actEsc(name[i]);
      i++;
    }
  }
  return out;
}

function actionSeenHtml(event) {
  if (event.seen === null || event.seen === undefined) return "";
  return event.seen
    ? `<span class="act-seen">${actEsc(tn("actions.page.seen", event.seen))}</span>`
    : `<span class="act-seen is-never">${actEsc(t("actions.page.seenNever"))}</span>`;
}

function actionLevelHtml(event) {
  return actionGrave(event) ? `<span class="act-lvl act-lvl-${event.level}">${actEsc(t(`actions.page.level.${event.level}`))}</span>` : "";
}

/** The week's counts, read again after a minute; a server without the route leaves none. */
async function loadActionCounts() {
  if (Date.now() - actionPage.countsAt < 60_000) return;
  actionPage.countsAt = Date.now();
  try {
    const answer = await api("/api/journal/types?days=7");
    actionPage.counts = answer?.counts && typeof answer.counts === "object" ? answer.counts : null;
  } catch {
    actionPage.counts = null;
  }
  if (actionPage.draft?.open === "when" && state.view === "action") renderActionPage();
}

/* ---- Who, what ---- */

/** The agents an action may wake: all but the integrations' (they work for their own interface). */
function actionAgents(d) {
  const list = state.agents.filter((a) => !a.plugin && !a.disabled).sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id));
  if (d.agentId && !state.agents.some((a) => a.id === d.agentId)) list.push({ id: d.agentId, name: t("cron.agentDeletedNamed", { id: d.agentId }), missing: true });
  return list;
}

function actionAgentOf(d) {
  return d.agentId ? actionAgents(d).find((a) => a.id === d.agentId) ?? null : null;
}

function actionMissionOf(d) {
  return d.missionId ? (missions.list ?? []).find((m) => m.id === d.missionId) ?? null : null;
}

function actionMissionName(d) {
  const mission = actionMissionOf(d);
  if (mission) return missionLabel(mission);
  // Gone since, or the list not read yet: the action's own memory of it.
  return d.job?.mission?.title || (missions.list ? t("cron.mission.deleted") : "…");
}

/** The name Allkin proposes, from what the sentence says. */
function actionProposedName(d) {
  const when =
    d.trigger === "webhook" ? t("cron.webhook.pill") : d.trigger === "ha" ? (actionHouseReady(d.ha) ? actionHouseSaid(d.ha) : "") : d.trigger === "event" ? (d.eventType ? actionEventName(d.eventType) : "") : d.trigger === "schedule" ? d.preview?.description ?? "" : "";
  const who = d.kind === "mission" ? (d.missionId ? actionMissionName(d) : "") : d.kind === "agent" ? actionAgentOf(d)?.name ?? "" : "";
  return [when, who].filter(Boolean).join(" → ").slice(0, 120);
}

function actionNameOf(d) {
  return (d.nameTouched ? d.name : actionProposedName(d)).trim();
}

/** What the sentence still lacks, as the keys of `actions.page.missing.*`. */
function actionMissing(d) {
  const missing = [];
  if (!d.trigger || (d.trigger === "event" && !d.eventType) || (d.trigger === "ha" && !actionHouseReady(d.ha)) || (d.trigger === "schedule" && !actionCronOf(d))) missing.push("when");
  if (d.kind === "agent") {
    if (!d.agentId) missing.push("agent");
    if (!d.instruction.trim()) missing.push("message");
  } else if (d.kind === "mission") {
    if (!d.missionId) missing.push("mission");
  } else if (!d.command.trim()) missing.push("command");
  return missing;
}

/* ---- Drawing ---- */

/** Started by something that happens — an event, a webhook, a device of the
 *  house —, not by the clock: never a command, and what happened comes as data. */
const actionFromOutside = (d) => d.trigger === "event" || d.trigger === "webhook" || d.trigger === "ha";

/** A hole of the sentence. */
function actionHole(d, id, { icon = "", text, empty = false, caret = false }) {
  const cls = `${empty ? "" : "secondary "}act-hole${empty ? " is-empty" : ""}${d.open === id ? " is-open" : ""}${d.errors[id] ? " is-invalid" : ""}`;
  return `<button type="button" class="${cls}" data-hole="${id}" aria-expanded="${d.open === id}">${icon}<span class="act-hole-text">${text}</span>${caret ? actionGlyph("caret-down", "act-hole-caret") : ""}</button>`;
}

function actionWhenHole(d) {
  const plus = `<span class="act-hole-plus">${actionGlyph("plus")}</span>`;
  if (d.trigger === "event" && d.eventType) {
    const event = actionEventOf(d.eventType);
    return actionHole(d, "when", { icon: actionEventIcon(event.type, event), text: actEsc(actionEventSaid(event.type)) });
  }
  if (d.trigger === "webhook") return actionHole(d, "when", { icon: actionTile("webhooks-logo", "violet"), text: actEsc(t("actions.page.webhook.said")) });
  if (d.trigger === "ha" && d.ha) return actionHole(d, "when", { icon: houseLogo(), text: actEsc(actionHouseReady(d.ha) ? actionHouseSaid(d.ha) : d.ha.name || d.ha.entity) });
  if (d.trigger === "schedule") {
    const said = d.preview?.description || (d.mode === "advanced" ? d.schedule.trim() || t("cron.form.repeat.cron") : t(`actions.page.mode.${d.mode}`));
    return actionHole(d, "when", { icon: actionTile("clock", "teal"), text: actEsc(said) });
  }
  if (d.trigger === "event") return actionHole(d, "when", { icon: plus, text: actEsc(t("actions.page.when.pickEvent")), empty: true });
  return actionHole(d, "when", {
    icon: plus,
    text: `<span class="act-long">${actEsc(t("actions.page.when.empty"))}</span><span class="act-short">${actEsc(t("actions.page.when.emptyShort"))}</span>`,
    empty: true,
  });
}

function actionWhoHole(d) {
  const plus = `<span class="act-hole-plus">${actionGlyph("plus")}</span>`;
  if (d.kind === "mission") {
    return d.missionId
      ? actionHole(d, "mission", { icon: actionTile("paper-plane-tilt", "amber"), text: actEsc(actionMissionName(d)) })
      : actionHole(d, "mission", { icon: plus, text: actEsc(t("actions.page.mission.empty")), empty: true });
  }
  const agent = actionAgentOf(d);
  return agent
    ? actionHole(d, "agent", { icon: `<span class="act-av" data-agent="${actEsc(agent.id)}"></span>`, text: actEsc(agent.name) })
    : actionHole(d, "agent", { icon: plus, text: actEsc(t("actions.page.agent.empty")), empty: true });
}

/**
 * The sentence, from its template in the page's language — the order of the
 * words is the language's own (German puts the verb after the agent) —: the
 * words between the holes, and a comma or a colon kept on the hole before it.
 */
function actionSentence(d) {
  const trigger = d.trigger === "schedule" ? "schedule" : "event";
  const mark = (name) => `\u0001${name}\u0001`;
  const text = t(`actions.page.sentence.${trigger}.${d.kind}`, { when: mark("when"), verb: mark("verb"), agent: mark("who"), mission: mark("who") });
  const holes = {
    when: () => actionWhenHole(d),
    verb: () => actionHole(d, "verb", { icon: actionGlyph({ agent: "bell-ringing", mission: "paper-plane-tilt", command: "terminal-window" }[d.kind], "act-hole-glyph"), text: actEsc(t(`actions.page.verb.${d.kind}`)), caret: true }),
    who: () => actionWhoHole(d),
  };
  const parts = text.split(/\u0001(\w+)\u0001/);
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    if (i % 2) {
      // A hole, and the punctuation that follows it.
      const after = /^([,;:.!?]+)\s*/.exec(parts[i + 1] ?? "");
      if (after) parts[i + 1] = parts[i + 1].slice(after[0].length);
      out += `<span class="act-stick">${holes[parts[i]]?.() ?? ""}${after ? `<span class="act-comma">${actEsc(after[1])}</span>` : ""}</span>`;
    } else if (parts[i].trim()) out += `<b class="act-w">${actEsc(parts[i].trim())}</b>`;
  }
  return out;
}

/* The panels */

function actionModeSwitch(d) {
  // A server older than the events offers the schedule only.
  if (cronEventTypes === null) return "";
  // Each way by its name, a shorter one where the page lacks room.
  const button = (view, glyph, long, short) =>
    `<button type="button" class="seg-switch-btn${d.view === view ? " active" : ""}" role="radio" aria-checked="${d.view === view}" data-view="${view}">${actionGlyph(glyph)}<span class="act-long">${actEsc(long)}</span><span class="act-short">${actEsc(short)}</span></button>`;
  return `<div class="seg-switch act-seg act-mode" role="radiogroup">${button("schedule", "clock", t("actions.page.atTime"), t("actions.page.atTime.short"))}${button("event", "lightning", t("actions.page.onEvent"), t("actions.page.onEvent.short"))}${button("webhook", "webhooks-logo", t("actions.page.onWebhook.switch"), t("actions.page.onWebhook.switch.short"))}${button("ha", "house-line", t("actions.page.inHouse"), t("actions.page.inHouse.short"))}</div>`;
}

/** Nothing chosen yet: the two ways, side by side. */
function actionPanelBoth(d) {
  const chip = (mode, glyph) => `<button type="button" class="secondary act-chip" data-mode="${mode}">${actionGlyph(glyph)}<span>${actEsc(t(`actions.page.mode.${mode}`))}</span></button>`;
  const example = (key, glyph, cron) => `<button type="button" class="act-row" data-example="${cron}">${actionGlyph(glyph)}<span class="act-row-name">${actEsc(t(key))}</span></button>`;
  const useful = actionEvents().filter((event) => event.useful).sort(actionByWorth).slice(0, 5);
  const events = cronEventTypes === null
    ? ""
    : `<div class="act-or"><span>${actEsc(t("actions.page.or"))}</span></div>
      <section class="act-half">
        <header class="act-hh">${actionTile("lightning", "indigo")}<div><h3>${actEsc(t("actions.page.onEvent"))}</h3><p>${actEsc(t("actions.page.onEvent.note"))}</p></div></header>
        <label class="hub-search act-search">${actionGlyph("magnifying-glass")}<input type="search" data-field="query" placeholder="${actEsc(t("actions.page.search.short"))}" autocomplete="off" spellcheck="false"></label>
        <p class="act-sub">${actEsc(t("actions.page.useful"))}</p>
        <div class="act-list">${useful.map((event) => `<button type="button" class="act-row act-row-ev" data-event="${actEsc(event.type)}">${actionEventIcon(event.type, event)}<span class="act-row-name">${actEsc(event.name)}</span>${actionLevelHtml(event)}</button>`).join("")}</div>
        <button type="button" class="act-row act-browse" data-view="event"><span class="act-row-name">${actEsc(tn("actions.page.families", ACTION_EVENT_FAMILIES.length))}</span><span class="act-browse-icons">${ACTION_EVENT_FAMILIES.map((family) => actionFamilyIcon(family.id)).join("")}</span>${actionGlyph("caret-right", "act-row-caret")}</button>
      </section>`;
  const third = cronEventTypes === null
    ? ""
    : `<button type="button" class="act-third" data-view="webhook">${actionTile("webhooks-logo", "violet")}<span class="act-third-text"><span class="act-third-title">${actEsc(t("actions.page.onWebhook"))}</span><span class="act-third-note">${actEsc(t("actions.page.onWebhook.note"))}</span></span>${actionGlyph("caret-right", "act-row-caret")}</button>
      <button type="button" class="act-third" data-view="ha">${houseLogo()}<span class="act-third-text"><span class="act-third-title">${actEsc(t("actions.page.inHouse"))}</span><span class="act-third-note">${actEsc(t("actions.page.inHouse.note"))}</span></span>${actionGlyph("caret-right", "act-row-caret")}</button>`;
  return `<div class="act-halves${events ? "" : " is-one"}">
      <section class="act-half">
        <header class="act-hh">${actionTile("clock", "teal")}<div><h3>${actEsc(t("actions.page.atTime"))}</h3><p>${actEsc(t("actions.page.atTime.note"))}</p></div></header>
        <div class="act-chips">${chip("daily", "sun")}${chip("weekly", "calendar-dots")}${chip("once", "calendar-check")}${chip("monthly", "calendar-blank")}${chip("interval", "repeat")}</div>
        <p class="act-sub">${actEsc(t("actions.page.examples"))}</p>
        <div class="act-list">
          ${example("actions.page.example.daily", "sun-horizon", "0 8 * * *")}
          ${example("actions.page.example.monday", "calendar-dots", "0 9 * * 1")}
          ${example("actions.page.example.first", "calendar-blank", "0 7 1 * *")}
          ${example("actions.page.example.halfHour", "hourglass", "*/30 * * * *")}
        </div>
      </section>${events}
    </div>${third}`;
}

/** What the server says of the schedule: its next run, or what is wrong with it. */
function actionNextHtml(d) {
  if (d.mode === "weekly" && !d.days.size) return `<p class="act-next is-warn">${actionGlyph("warning")}<span>${actEsc(t("cron.form.pickDay"))}</span></p>`;
  const p = d.preview;
  if (!p) return `<p class="act-next"></p>`;
  if (p.error) return `<p class="act-next is-error">${actionGlyph("warning")}<span>${actEsc(p.error)}</span></p>`;
  if (p.past) return `<p class="act-next is-warn">${actionGlyph("warning")}<span>${actEsc(t("cron.form.datePassed"))}</span></p>`;
  return p.next ? `<p class="act-next">${actionGlyph("clock-countdown")}<span>${actEsc(t("cron.form.nextRun", { value: formatNextRun(p.next) }))}</span></p>` : `<p class="act-next"></p>`;
}

function actionPanelSchedule(d) {
  const advanced = d.mode === "advanced";
  const repeat = `<div class="seg-switch act-seg act-repeat" role="radiogroup">${ACTION_MODES.map((mode) => `<button type="button" class="seg-switch-btn${d.mode === mode ? " active" : ""}" role="radio" aria-checked="${d.mode === mode}" data-mode="${mode}"><span>${actEsc(t(`actions.page.mode.${mode}`))}</span></button>`).join("")}</div>`;
  const time = `<span class="act-label">${actEsc(t("cron.form.time"))}</span>
      <div class="act-at"><input type="time" class="act-time" data-field="time" value="${actEsc(d.time)}" aria-label="${actEsc(t("cron.form.time"))}"><span class="act-at-note">${actEsc(t("actions.page.machineTime"))}</span></div>`;
  const rows = advanced
    ? `<span class="act-label">${actEsc(t("cron.form.repeat.cron"))}</span>
      <div class="act-expr"><input type="text" class="act-expr-input" data-field="schedule" value="${actEsc(d.schedule)}" placeholder="30 6 * * 1-5" autocomplete="off" spellcheck="false" aria-label="${actEsc(t("cron.form.repeat.cron"))}"><span class="act-at-note">${actEsc(t("cron.form.cron.hint"))}</span></div>`
    : `<span class="act-label">${actEsc(t("cron.form.repeat"))}</span><div>${repeat}</div>
      ${d.mode === "once" ? `<span class="act-label">${actEsc(t("cron.form.date"))}</span><div class="act-at"><input type="date" class="act-date" data-field="onceDate" value="${actEsc(d.onceDate)}" aria-label="${actEsc(t("cron.form.date"))}"></div>` : ""}
      ${d.mode === "weekly" ? `<span class="act-label">${actEsc(t("cron.form.days"))}</span><div class="act-days">${ACTION_DAYS.map(([dow, day]) => `<button type="button" class="act-day${d.days.has(dow) ? " is-on" : ""}" aria-pressed="${d.days.has(dow)}" data-dow="${dow}" title="${actEsc(t(`day.${day}`))}">${actEsc(t(`day.${day}.letter`))}</button>`).join("")}</div>` : ""}
      ${d.mode === "monthly" ? `<span class="act-label">${actEsc(t("cron.form.monthDay"))}</span><div class="act-at"><input type="number" class="act-num" data-field="monthDay" min="1" max="31" value="${actEsc(d.monthDay)}" aria-label="${actEsc(t("cron.form.monthDay"))}"></div>` : ""}
      ${d.mode === "interval"
        ? `<span class="act-label">${actEsc(t("cron.form.every"))}</span><div class="act-at"><input type="number" class="act-num" data-field="every" min="1" max="59" value="${actEsc(d.every)}" aria-label="${actEsc(t("cron.form.interval"))}"><select data-field="everyUnit" aria-label="${actEsc(t("cron.form.unit"))}"><option value="minutes"${d.everyUnit === "minutes" ? " selected" : ""}>${actEsc(t("cron.form.unit.minutes"))}</option><option value="hours"${d.everyUnit === "hours" ? " selected" : ""}>${actEsc(t("cron.form.unit.hours"))}</option></select></div>`
        : time}`;
  // Said only when the machine and this device do not live in the same time zone.
  const zone = typeof cronTimezoneNote === "string" && cronTimezoneNote ? `<p class="act-zone">${actionGlyph("info")}<span>${actEsc(cronTimezoneNote)}</span></p>` : "";
  return `<header class="act-ph">${actionModeSwitch(d)}</header>
    ${zone}
    <div class="act-rows">${rows}</div>
    <footer class="act-pf">
      <div class="act-next-slot">${actionNextHtml(d)}</div>
      <button type="button" class="act-hand" data-do="${advanced ? "choices" : "hand"}" title="${actEsc(t("actions.page.byHand.tip"))}">${actionGlyph("code")}<span>${actEsc(t(advanced ? "actions.page.byChoices" : "actions.page.byHand"))}</span>${advanced ? "" : `<code>${actEsc(actionCronOf(d) || "…")}</code>`}</button>
      <button type="button" class="secondary act-btn act-done" data-do="close">${actEsc(t("actions.page.done"))}</button>
    </footer>`;
}

/** The rows of the events panel: what the search finds, or the catalogue by family. */
function actionResultsHtml(d) {
  const query = d.query.trim();
  const found = actionFindEvents(query, d.family);
  d.found = found;
  d.cursor = Math.min(d.cursor, Math.max(0, found.length - 1));
  if (!found.length) return `<p class="act-none">${actEsc(t("actions.page.search.none"))}</p>`;
  const row = (event, index) => {
    const familyName = t(`actions.family.${event.family}`);
    return `<button type="button" class="act-res${index === d.cursor ? " is-cur" : ""}" data-event="${actEsc(event.type)}" data-index="${index}" role="option" aria-selected="${event.type === d.eventType}">
      ${actionEventIcon(event.type, event)}
      <span class="act-res-text"><span class="act-res-line"><span class="act-res-name">${actionMark(event.name, query)}</span>${actionLevelHtml(event)}</span><span class="act-res-fam">${actionFamilyIcon(event.family)}<span>${actEsc(familyName)}</span></span></span>
      <span class="act-res-seen">${actionSeenHtml(event)}</span>
      <span class="act-res-key">${index === d.cursor ? `<kbd class="act-kbd">${actEsc(t("actions.page.key.enter"))}</kbd>` : ""}</span>
    </button>`;
  };
  if (query) return found.map(row).join("");
  // Nothing typed: the most useful first, then every family in turn.
  const heading = (html) => `<p class="act-sub act-res-head">${html}</p>`;
  const ordered = [];
  let out = "";
  const push = (events) => events.map((event) => row(event, ordered.push(event) - 1)).join("");
  if (d.family) out = push([...found].sort((a, b) => b.useful - a.useful || actionByWorth(a, b)));
  else {
    out += heading(actEsc(t("actions.page.useful"))) + push(found.filter((event) => event.useful).sort(actionByWorth));
    for (const family of ACTION_EVENT_FAMILIES) {
      const own = found.filter((event) => event.family === family.id && !event.useful).sort(actionByWorth);
      if (own.length) out += heading(`${actionFamilyIcon(family.id)}<span>${actEsc(t(`actions.family.${family.id}`))}</span>`) + push(own);
    }
  }
  d.found = ordered;
  d.cursor = Math.min(d.cursor, Math.max(0, ordered.length - 1));
  return out;
}

function actionFamilyChipsHtml(d) {
  const query = d.query.trim();
  const all = actionFindEvents(query, "");
  const count = (id) => all.filter((event) => event.family === id).length;
  const chip = (id, label, n, icon = "") =>
    `<button type="button" class="hub-chip act-fam${d.family === id ? " active" : ""}${n ? "" : " is-none"}" data-family="${id}" aria-pressed="${d.family === id}" title="${actEsc(id ? t(`actions.family.${id}.hint`) : "")}">${icon}<span>${actEsc(label)}</span>${n ? `<span class="hub-chip-count">${n}</span>` : ""}</button>`;
  return chip("", t("actions.page.allFamilies"), all.length) + ACTION_EVENT_FAMILIES.map((family) => chip(family.id, t(`actions.family.${family.id}.short`), count(family.id), actionFamilyIcon(family.id))).join("");
}

function actionPanelEvent(d) {
  return `<header class="act-ph">${actionModeSwitch(d)}<p class="act-keys"><kbd class="act-kbd">↑</kbd><kbd class="act-kbd">↓</kbd><span>${actEsc(t("actions.page.key.browse"))}</span><kbd class="act-kbd">${actEsc(t("actions.page.key.enter"))}</kbd><span>${actEsc(t("actions.page.key.pick"))}</span></p></header>
    <div class="act-find">
      <label class="hub-search act-search act-search-big">${actionGlyph("magnifying-glass")}<input type="search" data-field="query" value="${actEsc(d.query)}" placeholder="${actEsc(t("actions.page.search"))}" autocomplete="off" spellcheck="false" aria-controls="action-results"></label>
      <div class="act-fams" id="action-families">${actionFamilyChipsHtml(d)}</div>
    </div>
    <div class="act-results" id="action-results" role="listbox">${actionResultsHtml(d)}</div>`;
}

/**
 * Started by a webhook: the action has an address of its own, and a call of
 * it starts it — a POST, or a GET too when the owner chooses so. The address
 * is a key, shown to the owner here and nowhere else: **before the action is
 * saved** (the server gives one beforehand, the action takes it then), so
 * that it can be pasted where it will be called; with the way to make another.
 */
function actionPanelWebhook(d) {
  const made = isWebhookAction(d.job);
  const note = (glyph, key) => `<p class="act-hook-note">${actionGlyph(glyph)}<span>${actEsc(t(key))}</span></p>`;
  const method = (get, key) => `<button type="button" class="seg-switch-btn${d.webhookGet === get ? " active" : ""}" role="radio" aria-checked="${d.webhookGet === get}" data-webhook-get="${get ? 1 : 0}"><span>${actEsc(t(key))}</span></button>`;
  const examples = d.webhookGet
    ? `curl ${actEsc(d.webhookUrl)}\n\ncurl -X POST ${actEsc(d.webhookUrl)} \\\n     -H "Content-Type: application/json" -d '{"exemple": 1}'`
    : `curl -X POST ${actEsc(d.webhookUrl)} \\\n     -H "Content-Type: application/json" -d '{"exemple": 1}'`;
  const address = d.webhookUrl
    ? `<div class="act-hook-url">
        <input type="text" class="act-hook-input" id="action-webhook-url" readonly value="${actEsc(d.webhookUrl)}" aria-label="${actEsc(t("actions.page.webhook.address"))}" spellcheck="false">
        <button type="button" class="secondary act-btn" data-do="copy-url">${actionGlyph("copy")}<span>${actEsc(t("actions.page.webhook.copy"))}</span></button>
        <button type="button" class="secondary act-btn" data-do="rotate-url" title="${actEsc(t("actions.page.webhook.rotate.tip"))}">${actionGlyph("arrows-clockwise")}<span>${actEsc(t("actions.page.webhook.rotate"))}</span></button>
      </div>
      ${made ? "" : `<p class="act-hook-soon">${actionGlyph("info")}<span>${actEsc(t("actions.page.webhook.pending"))}</span></p>`}
      <pre class="act-hook-example"><code>${examples}</code></pre>`
    : `<p class="act-hook-soon">${actionGlyph("info")}<span>${actEsc(d.webhookLater ? t("actions.page.webhook.soon") : "…")}</span></p>`;
  return `<header class="act-ph">${actionModeSwitch(d)}</header>
    <div class="act-hook">
      <header class="act-hh">${actionTile("webhooks-logo", "violet")}<div><h3>${actEsc(t("actions.page.onWebhook"))}</h3><p>${actEsc(t("actions.page.onWebhook.note"))}</p></div></header>
      ${address}
      <div class="act-hook-methods">
        <span class="act-label">${actEsc(t("actions.page.webhook.methods"))}</span>
        <div class="seg-switch act-seg" role="radiogroup" aria-label="${actEsc(t("actions.page.webhook.methods"))}">${method(false, "actions.page.webhook.methods.post")}${method(true, "actions.page.webhook.methods.get")}</div>
      </div>
      ${note(d.webhookGet ? "warning" : "info", d.webhookGet ? "actions.page.webhook.getNote" : "actions.page.webhook.postNote")}
      ${note("paper-plane-tilt", d.kind === "mission" ? "actions.page.webhook.bodyMission" : "actions.page.webhook.body")}
      ${note("lock", "actions.page.webhook.secret")}
    </div>
    <footer class="act-pf"><div class="act-next-slot"></div><button type="button" class="secondary act-btn act-done" data-do="close">${actEsc(t("actions.page.done"))}</button></footer>`;
}

/** The address of the action on a webhook, read once per draft: its own, or
 *  one given beforehand for an action that is not saved yet. */
async function loadActionWebhookUrl(d, { again = false } = {}) {
  if (d.webhookUrl && !again) return;
  try {
    if (isWebhookAction(d.job)) {
      const answer = await api(`/api/cron/${encodeURIComponent(d.job.id)}/webhook`);
      d.webhookUrl = answer.url ?? "";
    } else {
      const answer = await api("/api/cron/webhook-address", { method: "POST", body: "{}" });
      d.webhookUrl = answer.url ?? "";
      d.webhookKey = d.webhookUrl.split("/").pop() ?? "";
    }
  } catch (err) {
    // A server older than this page gives none beforehand: the address comes with the action.
    if (isWebhookAction(d.job)) showToast(err.message, "ko");
    else d.webhookLater = true;
  }
  if (actionPage.draft === d && d.open === "when" && d.view === "webhook") renderActionPage();
}

/** What the action does: wake an agent, send a mission, run a command — a command never on an event. */
function actionPanelVerb(d) {
  const card = (kind, glyph, colour, off = false) => `<button type="button" class="act-verb${d.kind === kind ? " is-on" : ""}${off ? " is-off" : ""}" data-kind="${kind}"${off ? " disabled" : ""}>
      ${actionTile(glyph, colour)}
      <span class="act-verb-text"><span class="act-verb-title">${actEsc(t(`cron.form.type.${kind}`))}</span><span class="act-verb-note">${actEsc(t(`actions.page.kind.${kind}.note`))}</span>${off ? `<span class="act-verb-off">${actionGlyph("lock")}<span>${actEsc(t("actions.page.kind.command.off"))}</span></span>` : ""}</span>
      ${d.kind === kind ? `<span class="act-verb-check">${actionGlyph("check")}</span>` : ""}
    </button>`;
  return `<div class="act-verbs">${card("agent", "bell-ringing", "cyan")}${card("mission", "paper-plane-tilt", "amber")}${card("command", "terminal-window", "slate", actionFromOutside(d))}</div>`;
}

function actionAgentRowsHtml(d) {
  const query = normalizeForSearch(d.agentQuery.trim());
  const list = actionAgents(d).filter((agent) => !query || normalizeForSearch(`${agent.name} ${agent.id} ${agent.description ?? ""}`).includes(query));
  if (!list.length) return `<p class="act-none">${actEsc(t("agents.noMatch"))}</p>`;
  return list
    .map((agent) => `<button type="button" class="act-res act-res-who${agent.id === d.agentId ? " is-cur" : ""}" data-agent-pick="${actEsc(agent.id)}" role="option" aria-selected="${agent.id === d.agentId}">
      <span class="act-av" data-agent="${actEsc(agent.id)}"></span>
      <span class="act-res-text"><span class="act-res-line"><span class="act-res-name">${actEsc(agent.name)}</span></span>${agent.description ? `<span class="act-res-fam"><span>${actEsc(agent.description)}</span></span>` : ""}</span>
      <span class="act-res-key">${agent.id === d.agentId ? actionGlyph("check") : ""}</span>
    </button>`)
    .join("");
}

function actionPanelAgent(d) {
  return `<div class="act-find">
      <label class="hub-search act-search">${actionGlyph("magnifying-glass")}<input type="search" data-field="agentQuery" value="${actEsc(d.agentQuery)}" placeholder="${actEsc(t("sidebar.findAgent"))}" autocomplete="off" spellcheck="false"></label>
    </div>
    <div class="act-results" id="action-agents" role="listbox">${actionAgentRowsHtml(d)}</div>`;
}

function actionPanelMission(d) {
  const list = [...(missions.list ?? [])].sort((a, b) => byText(missionLabel(a), missionLabel(b)));
  const rows = list
    .map((m) => {
      const agents = missionAgentIds(m).map(missionAgent).filter(Boolean);
      return `<button type="button" class="act-res act-res-who${m.id === d.missionId ? " is-cur" : ""}" data-mission-pick="${actEsc(m.id)}" role="option" aria-selected="${m.id === d.missionId}">
        ${actionTile("paper-plane-tilt", "amber")}
        <span class="act-res-text"><span class="act-res-line"><span class="act-res-name">${actEsc(missionLabel(m))}</span>${m.permanent ? `<span class="act-lvl act-lvl-plain">${actEsc(t("mission.permanent"))}</span>` : ""}</span>${agents.length ? `<span class="act-res-fam"><span>${actEsc(agentNamesList(agents))}</span></span>` : ""}</span>
        <span class="act-res-key">${m.id === d.missionId ? actionGlyph("check") : ""}</span>
      </button>`;
    })
    .join("");
  const none = missions.list ? t("cron.form.mission.none") : "…";
  return `<div class="act-results" role="listbox">${rows || `<p class="act-none">${actEsc(none)}</p>`}</div>
    <p class="act-panel-note">${actionGlyph("info")}<span>${actEsc(t("cron.form.mission.hint"))}</span></p>`;
}

function actionPanelHtml(d) {
  if (!d.open) return "";
  const kind = d.open === "when" ? d.view : d.open;
  const inner = { both: actionPanelBoth, schedule: actionPanelSchedule, event: actionPanelEvent, webhook: actionPanelWebhook, ha: actionPanelHouse, verb: actionPanelVerb, agent: actionPanelAgent, mission: actionPanelMission }[kind]?.(d);
  return inner ? `<div class="act-panel act-panel-${kind}" id="action-panel"><div class="act-panel-in">${inner}</div></div>` : "";
}

/** The end of the sentence: the message an agent receives, or the command. */
function actionSayHtml(d) {
  if (d.kind === "mission") return "";
  if (d.kind === "command") {
    return `<div class="act-say act-say-command${d.command.trim() ? "" : " is-empty"}${d.errors.command ? " is-invalid" : ""}">
        <span class="act-say-q">${actionGlyph("terminal-window")}</span>
        <input type="text" class="act-say-text" data-field="command" value="${actEsc(d.command)}" placeholder="${actEsc(t("cron.form.command.placeholder"))}" autocomplete="off" spellcheck="false" aria-label="${actEsc(t("cron.form.command"))}">
      </div>${d.errors.command ? `<p class="field-error act-error" role="alert">${actEsc(d.errors.command)}</p>` : ""}`;
  }
  const placeholder = t(d.trigger === "webhook" ? "actions.page.webhook.placeholder" : d.trigger === "event" || d.trigger === "ha" ? "cron.form.message.eventPlaceholder" : "cron.form.message.placeholder");
  return `<div class="act-say${d.instruction.trim() ? "" : " is-empty"}${d.errors.instruction ? " is-invalid" : ""}">
      <span class="act-say-q">${actionGlyph("quotes")}</span>
      <textarea class="act-say-text" data-field="instruction" rows="1" placeholder="${actEsc(placeholder)}" aria-label="${actEsc(t("cron.form.message"))}">${actEsc(d.instruction)}</textarea>
    </div>${d.errors.instruction ? `<p class="field-error act-error" role="alert">${actEsc(d.errors.instruction)}</p>` : ""}
    ${actionFromOutside(d) ? `<p class="act-note">${actionGlyph("info")}<span>${actEsc(t(d.trigger === "webhook" ? "actions.page.webhook.safety" : "cron.form.event.safety"))}</span></p>` : ""}`;
}

/** A word of the second sentence that is changed in place. */
function actionToken(key, label, { warn = false } = {}) {
  return `<button type="button" class="act-q${warn ? " is-warn" : ""}" data-token="${key}" aria-haspopup="menu">${actEsc(label)}</button>`;
}

/** A template of the second sentence, its {tokens} put in. */
function actionFineLine(key, tokens) {
  const mark = (name) => `\u0001${name}\u0001`;
  const text = t(key, Object.fromEntries(Object.keys(tokens).map((name) => [name, mark(name)])));
  return text
    .split(/\u0001(\w+)\u0001/)
    .map((part, i) => (i % 2 ? tokens[part] ?? "" : actEsc(part)))
    .join("");
}

function actionCooldownLabel(seconds) {
  return seconds < 3600 ? tn("cron.form.minutes", seconds / 60) : tn("cron.form.hours", seconds / 3600);
}

/** What is rarely changed, said as a second, smaller sentence. */
function actionFineHtml(d) {
  const lines = [];
  if (d.trigger === "event" && d.eventType) {
    const about = d.eventAgent ? state.agents.find((a) => a.id === d.eventAgent)?.name ?? t("cron.agentDeletedNamed", { id: d.eventAgent }) : t("actions.page.any.agent");
    let filters = actionFineLine("actions.page.fine.filters", {
      agent: actionToken("eventAgent", about),
      actor: actionToken("actor", t(`actions.page.actor.${d.actor || "any"}`)),
      level: actionToken("level", t(`actions.page.levels.${d.level || "any"}`)),
    });
    if (d.eventType === ACTION_MAIL_EVENT) {
      // A mail that arrives: in which mailbox — any of them, or one chosen here.
      const name = d.target && d.targetOn ? d.target.name || d.target.id : "";
      filters += `<i class="act-dot">·</i><span class="act-seg-text">${actionToken("mailbox", name ? t("actions.page.mailbox.one", { name }) : t("actions.page.mailbox.any"))}</span>`;
    } else if (d.target) {
      const name = d.target.name || d.target.id;
      filters += `<i class="act-dot">·</i><span class="act-seg-text">${actionToken("target", d.targetOn ? t("actions.page.target.on", { name }) : t("actions.page.target.off"))}</span>`;
    }
    lines.push(`<span class="act-seg-text">${filters}</span>`);
  }
  // The limits of a burst: an event, and the calls of a webhook.
  if ((d.trigger === "event" && d.eventType) || d.trigger === "webhook" || d.trigger === "ha") {
    lines.push(`<span class="act-seg-text">${actionFineLine("actions.page.fine.limits", {
      max: actionToken("maxPerHour", tn("actions.page.times", d.maxPerHour)),
      cooldown: actionToken("cooldown", actionCooldownLabel(d.cooldown)),
    })}</span>`);
  }
  if (d.kind !== "command") {
    const approval = `<span class="act-seg-text" title="${actEsc(t("cron.form.autoApprove.hint"))}">${actionFineLine("actions.page.fine.approval", { mode: actionToken("autoApprove", t(d.autoApprove ? "actions.page.with" : "actions.page.without"), { warn: d.autoApprove }) })}</span>`;
    const work = `<span class="act-seg-text">${actionFineLine("actions.page.fine.work", { mode: actionToken("untilDone", t(d.untilDone ? "actions.page.work.untilDone" : "actions.page.work.once")) })}</span>`;
    // How the agent works is a line of its own once the event's filters and limits are there.
    lines.push(`${work}<i class="act-dot">·</i>${approval}`);
  }
  // In the house: where the agent's answer goes.
  const reply = actionHouseFineHtml(d);
  if (reply) lines.push(reply);
  if (!lines.length) return "";
  const fineError = ["level", "eventAgent", "actor", "target", "cooldown", "maxPerHour"].map((key) => d.errors[key]).find(Boolean);
  return `<p class="act-fine">${lines.map((line) => `<span class="act-fine-line">${line}</span>`).join("")}</p>
    ${d.autoApprove && actionFromOutside(d) ? `<p class="act-note is-warn">${actionGlyph("warning")}<span>${actEsc(t("cron.form.autoApprove.eventHint"))}</span></p>` : ""}
    ${fineError ? `<p class="field-error act-error" role="alert">${actEsc(fineError)}</p>` : ""}`;
}

function actionNameHtml(d) {
  const proposed = actionProposedName(d);
  const value = d.nameTouched ? d.name : proposed;
  const note = d.nameTouched ? "" : proposed ? t("actions.page.name.proposed") : t("actions.page.name.willPropose");
  return `<div class="act-name${value ? "" : " is-empty"}">
      <label class="act-name-field${d.errors.label ? " is-invalid" : ""}">${actionGlyph("pencil-simple")}<input type="text" class="act-name-input" data-field="name" value="${actEsc(value)}" maxlength="120" placeholder="${actEsc(t(d.job ? "cron.form.name" : "cron.new"))}" autocomplete="off" aria-label="${actEsc(t("cron.form.nameTitle"))}" style="width:${Math.max(12, value.length + 2)}ch"></label>
      <span class="act-name-note" id="action-name-note">${actEsc(note)}</span>
    </div>${d.errors.label ? `<p class="field-error act-error" role="alert">${actEsc(d.errors.label)}</p>` : ""}`;
}

/** What the foot says: what is missing, or what the action will do. */
function actionFootMetaHtml(d) {
  const missing = actionMissing(d);
  if (missing.length) {
    const names = missing.map((key) => t(`actions.page.missing.${key}`));
    let list = names.join(", ");
    try {
      list = new Intl.ListFormat(I18n.locale, { style: "long", type: "conjunction" }).format(names);
    } catch {
      // a browser without ListFormat: the commas do
    }
    return `${actionGlyph("info")}<span>${actEsc(t("actions.page.missing", { list }))}</span>`;
  }
  if (d.trigger === "webhook") {
    return `${actionGlyph("webhooks-logo")}<span>${actEsc(t("actions.page.foot.webhook", { times: tn("actions.page.times", d.maxPerHour) }))}</span>`;
  }
  if (d.trigger === "ha") {
    return `${actionGlyph("house-line")}<span>${actEsc(t("actions.page.foot.ha", { said: actionHouseSaid(d.ha), times: tn("actions.page.times", d.maxPerHour) }))}</span>`;
  }
  if (d.trigger === "event") {
    return `${actionGlyph("lightning")}<span>${actEsc(t("actions.page.foot.event", { event: actionEventName(d.eventType), times: tn("actions.page.times", d.maxPerHour) }))}</span>`;
  }
  const p = d.preview;
  if (p?.error) return `${actionGlyph("warning")}<span>${actEsc(p.error)}</span>`;
  if (p?.past) return `${actionGlyph("warning")}<span>${actEsc(t("cron.form.datePassed"))}</span>`;
  return p?.next ? `${actionGlyph("clock-countdown")}<span>${actEsc(t("cron.form.nextRun", { value: formatNextRun(p.next) }))}</span>` : "";
}

function actionTabName(d) {
  return actionNameOf(d) || t(d.job ? "cron.edit" : "cron.new");
}

/** The foot and the bar, which follow every keystroke without the page being drawn again. */
function updateActionChrome() {
  const d = actionPage.draft;
  if (!d) return;
  el("action-foot-meta").innerHTML = actionFootMetaHtml(d);
  el("action-submit").disabled = d.busy;
  el("action-submit").classList.toggle("is-waiting", actionMissing(d).length > 0);
  el("action-submit-label").textContent = t(d.job ? "common.save" : "actions.page.create");
  el("action-delete").classList.toggle("hidden", !d.job);
  el("action-bar-text").textContent = actionTabName(d);
  const tab = findTab(null, "action", actionPage.path);
  if (tab && tab.name !== actionTabName(d)) {
    tab.name = actionTabName(d);
    renderTabBar();
  }
}

/** The name follows the sentence while it is Allkin's proposal. */
function updateActionName() {
  const d = actionPage.draft;
  const input = el("action-page").querySelector(".act-name-input");
  if (!d || !input || d.nameTouched) return;
  const proposed = actionProposedName(d);
  input.value = proposed;
  input.style.width = `${Math.max(12, proposed.length + 2)}ch`;
  input.closest(".act-name").classList.toggle("is-empty", !proposed);
  el("action-name-note").textContent = proposed ? t("actions.page.name.proposed") : t("actions.page.name.willPropose");
}

/** The whole page, from the draft. Typing never calls it: a field keeps its caret. */
function renderActionPage({ focus = "" } = {}) {
  const d = actionPage.draft;
  const page = el("action-page");
  if (!d) {
    page.replaceChildren();
    return;
  }
  const holeError = ["when", "agent", "mission"].map((key) => d.errors[key]).find(Boolean);
  page.innerHTML = `<div class="act-wrap${d.open ? " has-panel" : ""}">
      ${actionNameHtml(d)}
      <p class="act-sentence">${actionSentence(d)}</p>
      ${holeError ? `<p class="field-error act-error" role="alert">${actEsc(holeError)}</p>` : ""}
      ${actionPanelHtml(d)}
      ${actionSayHtml(d)}
      ${actionFineHtml(d)}
    </div>`;
  for (const node of page.querySelectorAll(".act-av")) {
    const agent = state.agents.find((a) => a.id === node.dataset.agent);
    if (agent) renderTabRowAvatar(node, agent);
  }
  placeActionPanel();
  growActionMessage();
  updateActionChrome();
  if (focus) {
    const target = page.querySelector(focus);
    target?.focus({ preventScroll: focus.includes("say") });
    if (target?.type === "search") target.setSelectionRange?.(target.value.length, target.value.length);
  }
}

/** The point of the panel, under the middle of its hole. */
function placeActionPanel() {
  const page = el("action-page");
  const open = page.querySelector(".act-hole.is-open");
  const panel = page.querySelector(".act-panel");
  if (!open || !panel) return;
  const a = open.getBoundingClientRect();
  const b = panel.getBoundingClientRect();
  panel.style.setProperty("--act-px", `${Math.round(Math.min(Math.max(a.left + a.width / 2 - b.left, 18), b.width - 18))}px`);
}

/** The message takes the height of what it holds. */
function growActionMessage() {
  const area = el("action-page").querySelector("textarea.act-say-text");
  if (!area) return;
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
}

/* ---- The schedule, as the server reads it ---- */

function scheduleActionPreview() {
  clearTimeout(actionPage.previewTimer);
  actionPage.previewTimer = setTimeout(() => void loadActionPreview(), 200);
}

/** The schedule in words and its next run come from the server: the clock of the machine is the one that counts. */
async function loadActionPreview() {
  const d = actionPage.draft;
  if (!d || d.trigger !== "schedule") return;
  const schedule = actionCronOf(d);
  const settle = (preview) => {
    // Overtaken by a newer entry, another tab, or a move to the events.
    if (actionPage.draft !== d || d.trigger !== "schedule" || schedule !== actionCronOf(d)) return;
    d.preview = preview;
    const page = el("action-page");
    const hole = page.querySelector('.act-hole[data-hole="when"] .act-hole-text');
    if (hole && preview?.description) hole.textContent = preview.description;
    const slot = page.querySelector(".act-next-slot");
    if (slot) slot.innerHTML = actionNextHtml(d);
    const code = page.querySelector(".act-hand code");
    if (code) code.textContent = schedule || "…";
    placeActionPanel();
    updateActionName();
    updateActionChrome();
  };
  if (!schedule) return settle(null);
  d.lastSchedule = schedule;
  try {
    const r = await api("/api/cron/preview", { method: "POST", body: JSON.stringify({ schedule }) });
    settle(r.ok ? { description: r.description, next: r.nextRuns?.[0] ?? "", past: Boolean(r.past) } : { error: r.error });
  } catch {
    settle(null);
  }
}

/* ---- Choosing ---- */

function clearActionError(...keys) {
  for (const key of keys) delete actionPage.draft.errors[key];
}

/** After a choice: the next hole still empty opens, so that the sentence fills from left to right. */
function nextActionHole(d) {
  if (!d.trigger || (d.trigger === "event" && !d.eventType) || (d.trigger === "ha" && !actionHouseReady(d.ha))) return "when";
  if (d.kind === "agent" && !d.agentId) return "agent";
  if (d.kind === "mission" && !d.missionId) return "mission";
  return null;
}

function pickActionEvent(type) {
  const d = actionPage.draft;
  d.trigger = "event";
  d.view = "event";
  if (d.eventType !== type) {
    // The target came with the line of another event.
    if (!d.job) d.target = null;
    d.targetOn = d.targetOn && Boolean(d.target);
  }
  d.eventType = type;
  // An event sends a message or a mission, never a command.
  if (d.kind === "command") d.kind = "agent";
  clearActionError("when", "event");
  d.open = nextActionHole(d);
  renderActionPage({ focus: d.open === "agent" ? '[data-field="agentQuery"]' : d.open ? "" : ".act-say-text" });
}

function setActionSchedule(mode, cron = "") {
  const d = actionPage.draft;
  // What the choices said so far: writing by hand starts from there.
  const said = d.trigger === "schedule" ? actionCronOf(d) : "";
  d.trigger = "schedule";
  d.view = "schedule";
  if (cron) Object.assign(d, { mode: "daily" }, actionScheduleFields(cronToForm(cron)));
  else d.mode = mode;
  if (d.mode === "advanced") d.schedule = said || d.schedule || d.lastSchedule || "0 8 * * *";
  d.preview = null;
  clearActionError("when", "schedule");
  renderActionPage();
  void loadActionPreview();
}

/** The fields of a draft an expression sets (cronToForm). */
function actionScheduleFields(values) {
  return {
    mode: values.mode,
    ...(values.time ? { time: values.time } : {}),
    ...(values.onceDate ? { onceDate: values.onceDate } : {}),
    ...(values.days ? { days: new Set(values.days) } : {}),
    ...(values.monthDay ? { monthDay: String(values.monthDay) } : {}),
    ...(values.every ? { every: String(values.every) } : {}),
    ...(values.everyUnit ? { everyUnit: values.everyUnit } : {}),
    ...(values.schedule ? { schedule: values.schedule } : {}),
  };
}

/** Started by a webhook: nothing more to choose — the address comes with the action. */
function setActionWebhook() {
  const d = actionPage.draft;
  d.trigger = "webhook";
  d.view = "webhook";
  // A call from outside sends a message or a mission, never a command.
  if (d.kind === "command") d.kind = "agent";
  clearActionError("when", "event", "schedule");
  renderActionPage();
  void loadActionWebhookUrl(d);
}

async function copyActionWebhookUrl() {
  const d = actionPage.draft;
  if (!d?.webhookUrl) return;
  try {
    await navigator.clipboard.writeText(d.webhookUrl);
    showToast(t("actions.page.webhook.copied"));
  } catch {
    // No clipboard here (a page not served over https): the address is selected, to copy by hand.
    el("action-webhook-url")?.select();
  }
}

/** A new address: the old one stops working at once — asked first. */
async function rotateActionWebhookUrl() {
  const d = actionPage.draft;
  if (!d) return;
  // Not saved yet: nothing calls this address, another one takes its place.
  if (!isWebhookAction(d.job)) return loadActionWebhookUrl(d, { again: true });
  const ok = await appConfirm({ title: t("common.confirmation"), text: t("actions.page.webhook.rotate.confirm"), okLabel: t("actions.page.webhook.rotate"), danger: true });
  if (!ok) return;
  try {
    const answer = await api(`/api/cron/${encodeURIComponent(d.job.id)}/webhook`, { method: "POST", body: JSON.stringify({ rotate: true }) });
    d.webhookUrl = answer.url ?? "";
    showToast(t("actions.page.webhook.rotated"));
    if (actionPage.draft === d) renderActionPage();
  } catch (err) {
    showToast(err.message, "ko");
  }
}

function setActionKind(kind) {
  const d = actionPage.draft;
  if (kind === "command" && actionFromOutside(d)) return;
  d.kind = kind;
  clearActionError("agent", "agentId", "mission", "missionId", "instruction", "command");
  if (kind === "mission" && !missions.list) void loadMissions().then(() => state.view === "action" && actionPage.draft === d && renderActionPage());
  d.open = nextActionHole(d) === "when" ? null : nextActionHole(d);
  renderActionPage({ focus: d.open ? "" : ".act-say-text" });
}

/** The event a mailbox writes when mail arrives (src/mail-watch.ts): its
 *  target is the mailbox, chosen among the services that are one. */
const ACTION_MAIL_EVENT = "mail.received";

/** The menu of the mailbox a "mail arrives" action waits on. */
async function openActionMailboxes(button) {
  const d = actionPage.draft;
  let mailboxes = [];
  try {
    const { services } = await api("/api/services");
    mailboxes = (services ?? []).filter((service) => service.mailbox).sort((a, b) => byText(a.label, b.label));
  } catch (err) {
    showToast(err.message, "ko");
    return;
  }
  if (actionPage.draft !== d || !button.isConnected) return; // the page moved on meanwhile
  const pick = (target) => () => {
    d.target = target;
    d.targetOn = Boolean(target);
    clearActionError("target");
    renderActionPage();
  };
  const chosen = d.targetOn ? d.target?.id : "";
  openHubMenu(
    button,
    [
      { label: t("actions.page.mailbox.any"), active: !chosen, onClick: pick(null) },
      mailboxes.length ? "sep" : null,
      ...mailboxes.map((service) => ({ label: service.label, active: chosen === service.id, onClick: pick({ kind: "service", id: service.id, name: service.label }) })),
    ].filter(Boolean),
    { choice: true },
  );
}

/** The menu of a word of the second sentence. */
function openActionToken(button) {
  const d = actionPage.draft;
  const key = button.dataset.token;
  if (key === "mailbox") return void openActionMailboxes(button);
  if (openHouseToken(button, key, d)) return;
  const set = (field, value) => () => {
    d[field] = value;
    clearActionError(field);
    renderActionPage();
  };
  if (key === "autoApprove") return set("autoApprove", !d.autoApprove)();
  if (key === "target") return set("targetOn", !d.targetOn)();
  let items = [];
  if (key === "untilDone") {
    items = [
      { label: t("actions.page.work.once"), description: t("actions.page.work.once.hint"), active: !d.untilDone, onClick: set("untilDone", false) },
      { label: t("actions.page.work.untilDone"), description: t("actions.page.work.untilDone.hint"), active: d.untilDone, onClick: set("untilDone", true) },
    ];
  }
  if (key === "eventAgent") {
    const agents = [...state.agents].sort((a, b) => byText(a.name, b.name));
    items = [{ label: t("cron.form.eventAgent.any"), active: !d.eventAgent, onClick: set("eventAgent", "") }, "sep", ...agents.map((agent) => ({ label: agent.name, active: d.eventAgent === agent.id, onClick: set("eventAgent", agent.id) }))];
  } else if (key === "actor") {
    items = [{ label: t("cron.form.actor.any"), active: !d.actor, onClick: set("actor", "") }, "sep", ...ACTION_ACTORS.map((actor) => ({ label: t(`cron.form.actor.${actor}`), active: d.actor === actor, onClick: set("actor", actor) }))];
  } else if (key === "level") {
    items = [
      { label: t("journal.levels.all"), active: !d.level, onClick: set("level", "") },
      { label: t("journal.levels.alerts"), active: d.level === "warning", onClick: set("level", "warning") },
      { label: t("journal.levels.errors"), active: d.level === "error", onClick: set("level", "error") },
    ];
  } else if (key === "maxPerHour") {
    const values = [...new Set([...ACTION_MAX_PER_HOUR, d.maxPerHour])].sort((a, b) => a - b);
    items = values.map((n) => ({ label: tn("actions.page.times", n), active: d.maxPerHour === n, onClick: set("maxPerHour", n) }));
  } else if (key === "cooldown") {
    items = CRON_COOLDOWNS.map((seconds) => ({ label: actionCooldownLabel(seconds), active: d.cooldown === seconds, onClick: set("cooldown", seconds) }));
  }
  openHubMenu(button, items, { choice: true });
}

/* ---- The page's events ---- */

function onActionClick(e) {
  const d = actionPage.draft;
  if (!d) return;
  if (d.open === "when" && d.view === "ha" && onHouseClick(e, d)) return;
  const on = (selector) => e.target.closest(selector);
  let node;
  if ((node = on("[data-hole]"))) {
    const id = node.dataset.hole;
    d.open = d.open === id ? null : id;
    if (id === "when") d.view = d.trigger ?? "both";
    if (id === "mission" && !missions.list) void loadMissions().then(() => state.view === "action" && actionPage.draft === d && renderActionPage());
    const focus = d.open === "when" && d.view !== "schedule" ? '[data-field="query"]' : d.open === "agent" ? '[data-field="agentQuery"]' : "";
    renderActionPage({ focus: window.matchMedia("(pointer: coarse)").matches ? "" : focus });
    if (d.open === "when" && d.view === "schedule" && !d.preview) void loadActionPreview();
    if (d.open === "when" && d.view === "webhook") void loadActionWebhookUrl(d);
    if (d.open === "when" && d.view === "ha") void loadActionHouse(d);
  } else if ((node = on("[data-event]"))) pickActionEvent(node.dataset.event);
  else if ((node = on("[data-example]"))) setActionSchedule("", node.dataset.example);
  else if ((node = on("[data-mode]"))) setActionSchedule(node.dataset.mode);
  else if ((node = on("[data-view]"))) {
    if (node.dataset.view === "schedule") setActionSchedule(d.mode);
    else if (node.dataset.view === "webhook") setActionWebhook();
    else if (node.dataset.view === "ha") {
      // In the house: the devices are read; the action is one once a device is chosen.
      d.view = "ha";
      renderActionPage();
      void loadActionHouse(d);
    } else {
      d.view = "event";
      renderActionPage({ focus: '[data-field="query"]' });
    }
  } else if ((node = on("[data-webhook-get]"))) {
    d.webhookGet = node.dataset.webhookGet === "1";
    renderActionPage();
  } else if ((node = on("[data-family]"))) {
    d.family = node.dataset.family;
    d.cursor = 0;
    renderActionResults();
  } else if ((node = on("[data-dow]"))) {
    const dow = Number(node.dataset.dow);
    if (d.days.has(dow)) d.days.delete(dow);
    else d.days.add(dow);
    node.classList.toggle("is-on", d.days.has(dow));
    node.setAttribute("aria-pressed", String(d.days.has(dow)));
    clearActionError("when");
    void loadActionPreview();
  } else if ((node = on("[data-kind]"))) setActionKind(node.dataset.kind);
  else if ((node = on("[data-agent-pick]"))) {
    d.agentId = node.dataset.agentPick;
    d.agentQuery = "";
    clearActionError("agent", "agentId");
    d.open = nextActionHole(d);
    renderActionPage({ focus: d.open ? "" : ".act-say-text" });
  } else if ((node = on("[data-mission-pick]"))) {
    d.missionId = node.dataset.missionPick;
    clearActionError("mission", "missionId");
    d.open = nextActionHole(d);
    renderActionPage();
  } else if ((node = on("[data-token]"))) {
    // The click that opens a menu must not reach the document, which closes one on a click beside it.
    e.stopPropagation();
    openActionToken(node);
  }
  else if ((node = on("[data-do]"))) {
    if (node.dataset.do === "copy-url") void copyActionWebhookUrl();
    else if (node.dataset.do === "rotate-url") void rotateActionWebhookUrl();
    else if (node.dataset.do === "hand") setActionSchedule("advanced");
    else if (node.dataset.do === "choices") {
      // Back to the choices: those that say the expression, when some do.
      if (cronToForm(d.schedule || "").mode === "advanced") setActionSchedule("daily");
      else setActionSchedule("", d.schedule);
    } else {
      d.open = nextActionHole(d) === "when" ? null : nextActionHole(d);
      renderActionPage({ focus: d.open ? "" : ".act-say-text" });
    }
  } else if (on(".act-say") && !on("textarea, input")) el("action-page").querySelector(".act-say-text")?.focus();
}

/** The rows and the chips of the events panel alone: the search keeps its caret. */
function renderActionResults() {
  const d = actionPage.draft;
  const results = el("action-results");
  if (!results) return;
  results.innerHTML = actionResultsHtml(d);
  el("action-families").innerHTML = actionFamilyChipsHtml(d);
  results.querySelector(".is-cur")?.scrollIntoView({ block: "nearest" });
}

function onActionInput(e) {
  const d = actionPage.draft;
  const field = e.target.dataset?.field;
  if (!d || !field) return;
  const value = e.target.value;
  if (onHouseInput(field, value, d)) return;
  switch (field) {
    case "name":
      d.name = value;
      // An emptied name goes back to Allkin's proposal.
      d.nameTouched = value.trim() !== "";
      e.target.style.width = `${Math.max(12, value.length + 2)}ch`;
      e.target.closest(".act-name").classList.toggle("is-empty", !value);
      el("action-name-note").textContent = d.nameTouched ? "" : actionProposedName(d) ? t("actions.page.name.proposed") : t("actions.page.name.willPropose");
      clearActionError("label");
      break;
    case "query":
      d.query = value;
      d.cursor = 0;
      // Typing in the first panel goes to the events, the text kept.
      if (d.view !== "event") {
        d.view = "event";
        renderActionPage({ focus: '[data-field="query"]' });
      } else renderActionResults();
      return;
    case "agentQuery":
      d.agentQuery = value;
      el("action-agents").innerHTML = actionAgentRowsHtml(d);
      for (const node of el("action-agents").querySelectorAll(".act-av")) {
        const agent = state.agents.find((a) => a.id === node.dataset.agent);
        if (agent) renderTabRowAvatar(node, agent);
      }
      return;
    case "instruction":
      d.instruction = value;
      e.target.closest(".act-say").classList.toggle("is-empty", !value.trim());
      growActionMessage();
      clearActionError("instruction");
      break;
    case "command":
      d.command = value;
      e.target.closest(".act-say").classList.toggle("is-empty", !value.trim());
      clearActionError("command");
      break;
    default:
      // A field of the schedule.
      d[field] = value;
      clearActionError("when", "schedule");
      scheduleActionPreview();
  }
  updateActionChrome();
}

function onActionKeydown(e) {
  const d = actionPage.draft;
  if (!d) return;
  const field = e.target.dataset?.field;
  if (field === "query" && d.view === "event") {
    const n = d.found?.length ?? 0;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n) {
      e.preventDefault();
      d.cursor = (d.cursor + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      renderActionResults();
    } else if (e.key === "Enter" && d.found?.[d.cursor]) {
      e.preventDefault();
      pickActionEvent(d.found[d.cursor].type);
    }
  } else if (field === "agentQuery" && e.key === "Enter") {
    e.preventDefault();
    el("action-agents").querySelector("[data-agent-pick]")?.click();
  } else if (field === "name" && e.key === "Enter") {
    e.preventDefault();
    e.target.blur();
  }
  if (e.key === "Escape" && d.open && el("hub-menu").classList.contains("hidden")) {
    e.preventDefault();
    e.stopPropagation();
    const hole = d.open;
    d.open = null;
    renderActionPage({ focus: `.act-hole[data-hole="${hole}"]` });
  } else if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    void submitActionPage();
  }
}

/* ---- Saving ---- */

/** The hole or the field a refusal of the server names (`code`). */
function actionErrorKey(code) {
  return { label: "label", schedule: "when", event: "when", webhook: "when", ha: "when", agentId: "agent", missionId: "mission", instruction: "instruction", command: "command" }[code] ?? code;
}

async function submitActionPage() {
  const d = actionPage.draft;
  if (!d || d.busy) return;
  d.errors = {};
  const label = actionNameOf(d);
  const body = { label, trigger: d.trigger ?? "schedule" };
  if (!d.trigger) d.errors.when = t("actions.page.error.when");
  else if (d.trigger === "event") {
    if (!d.eventType) d.errors.when = t("cron.form.eventMissing");
    body.event = {
      type: d.eventType,
      ...(d.level ? { level: d.level } : {}),
      ...(d.eventAgent ? { agentId: d.eventAgent } : {}),
      ...(d.actor ? { actor: d.actor } : {}),
      ...(d.target && d.targetOn ? { target: d.target } : {}),
    };
    body.cooldown = d.cooldown;
    body.maxPerHour = d.maxPerHour;
  } else if (d.trigger === "ha") {
    if (!actionHouseReady(d.ha)) d.errors.when = t("actions.page.error.when");
    else {
      const { value, ...rest } = d.ha;
      body.ha = { ...rest, ...(rest.mode === "above" || rest.mode === "below" ? { value: Number(String(value).replace(",", ".")) } : {}) };
    }
    body.cooldown = d.cooldown;
    body.maxPerHour = d.maxPerHour;
  } else if (d.trigger === "webhook") {
    body.cooldown = d.cooldown;
    body.maxPerHour = d.maxPerHour;
    body.webhookGet = d.webhookGet;
    // The address the owner read before saving becomes the action's.
    if (d.webhookKey && !isWebhookAction(d.job)) body.webhookKey = d.webhookKey;
  } else {
    body.schedule = actionCronOf(d);
    if (!body.schedule) d.errors.when = t(d.mode === "weekly" ? "cron.form.pickDay" : "cron.form.when");
  }
  if (d.kind === "mission") {
    // The mission's agent, text and files are read when it leaves.
    body.missionId = d.missionId;
    body.autoApprove = d.autoApprove;
    body.untilDone = d.untilDone;
    if (!d.missionId) d.errors.mission = t("cron.form.missionMissing");
  } else if (d.kind === "agent") {
    // An empty mission turns an action that sent one back into a message.
    body.missionId = "";
    body.agentId = d.agentId;
    body.instruction = d.instruction;
    body.autoApprove = d.autoApprove;
    body.untilDone = d.untilDone;
    if (!d.agentId) d.errors.agent = t("agents.pick");
    if (!d.instruction.trim()) d.errors.instruction = t("cron.form.messageMissing");
  } else {
    body.command = d.command;
    if (!d.command.trim()) d.errors.command = t("actions.page.error.command");
  }
  if (!label) d.errors.label = t("cron.form.nameMissing");
  if (Object.keys(d.errors).length) {
    // What is at fault says so under it; its hole opens when it is one.
    d.open = d.errors.when ? "when" : d.errors.agent ? "agent" : d.errors.mission ? "mission" : d.open;
    if (d.open === "when") d.view = d.trigger ?? "both";
    renderActionPage({ focus: d.errors.label && !d.open ? ".act-name-input" : "" });
    return;
  }
  d.busy = true;
  updateActionChrome();
  const path = actionPage.path;
  try {
    const answer = d.job
      ? await api(`/api/cron/${encodeURIComponent(d.job.id)}`, { method: "PUT", body: JSON.stringify(body) })
      : await api("/api/cron", { method: "POST", body: JSON.stringify(body) });
    showToast(t(d.job ? "cron.saved" : "cron.created"));
    // An action that got an address its owner has not read (a server that
    // gave none beforehand): the page stays, on the address to copy.
    if (d.trigger === "webhook" && !isWebhookAction(d.job) && !d.webhookKey && answer?.job?.id) await showActionWebhook(path, answer.job.id);
    else leaveActionPage(path);
  } catch (err) {
    d.busy = false;
    const key = actionErrorKey(err.code);
    if (err.code && key) {
      d.errors[key] = err.message;
      if (["when", "agent", "mission"].includes(key)) d.open = key;
      if (actionPage.draft === d) renderActionPage();
    } else {
      showToast(err.message, "ko");
      if (actionPage.draft === d) updateActionChrome();
    }
  }
}

/** The action was just set on a webhook: its page, open on its address. */
async function showActionWebhook(path, id) {
  await loadCronJobs();
  const job = cronJobsCache.find((one) => one.id === id);
  if (!job) return leaveActionPage(path);
  actionPage.drafts.delete(path);
  const old = findTab(null, "action", path);
  openActionPage(job);
  if (old && old.path !== job.id) closeTab(old);
  const draft = actionPage.drafts.get(job.id);
  draft.open = "when";
  draft.view = "webhook";
  if (actionPage.draft === draft) renderActionPage();
  void loadActionWebhookUrl(draft);
}

/** Closes the page of an action and goes back to the list, read again. */
function leaveActionPage(path = actionPage.path) {
  actionPage.drafts.delete(path);
  const tab = findTab(null, "action", path);
  openCronView();
  if (tab) closeTab(tab);
  void loadCronJobs();
}

async function deleteActionFromPage() {
  const d = actionPage.draft;
  if (!d?.job) return;
  const ok = await appConfirm({ title: t("common.confirmation"), text: t("cron.delete.confirm", { label: d.job.label }), okLabel: t("common.delete"), danger: true });
  if (!ok) return;
  try {
    await api(`/api/cron/${encodeURIComponent(d.job.id)}`, { method: "DELETE" });
    showToast(t("cron.deleted.one"));
    leaveActionPage();
  } catch (err) {
    showToast(err.message, "ko");
  }
}

/* ---- Opening ---- */

/**
 * Opens the page of an action: `job` to change it, null for a new one.
 * `prefill` starts a new one already set — `{ trigger: "event", event:
 * {type, level?, agentId?, actor?, target?}, agentId?, missionId? }`, see
 * openActionForEvent. A new action already begun is taken up where it was
 * left, unless something is prefilled.
 */
function openActionPage(job = null, prefill = null) {
  const path = job ? job.id : ACTION_NEW;
  if (job || prefill || !actionPage.drafts.has(path)) actionPage.drafts.set(path, newActionDraft(job, prefill));
  const tab = openTab(null, "action", { path, name: actionTabName(actionPage.drafts.get(path)) });
  // The tab was already the one shown: its draft is the new one all the same.
  if (actionPage.draft !== actionPage.drafts.get(path)) void activateActionPage(tab);
}

/** The tab comes into view: its draft, or — a tab brought back by the server, a pane — the action read again. */
async function activateActionPage(tab) {
  const path = tab.path ?? ACTION_NEW;
  actionPage.path = path;
  let draft = actionPage.drafts.get(path);
  if (!draft) {
    await loadCronEventTypes();
    if (path !== ACTION_NEW) {
      if (!cronJobsCache.some((job) => job.id === path)) await loadCronJobs();
      const job = cronJobsCache.find((one) => one.id === path);
      // The action is gone since: its tab goes too.
      if (!job) {
        if (findTab(null, "action", path) === tab) closeTab(tab);
        return;
      }
      draft = newActionDraft(job);
    } else draft = newActionDraft();
    actionPage.drafts.set(path, draft);
  }
  if (actionPage.path !== path) return;
  actionPage.draft = draft;
  renderActionPage();
  if (draft.kind === "mission" && !missions.list) void loadMissions().then(() => actionPage.draft === draft && renderActionPage());
  if (draft.trigger === "schedule") void loadActionPreview();
  void loadCronEventTypes().then(() => actionPage.draft === draft && !draft.trigger && renderActionPage());
  void loadActionCounts();
}

window.Allkin.registerTabKind("action", {
  panels: ["action-view"],
  byPath: true,
  label: (tab) => {
    const draft = actionPage.drafts.get(tab.path ?? ACTION_NEW);
    return draft ? actionTabName(draft) : tab.name || t("cron.new");
  },
  scroller: () => el("action-page"),
  activate: (tab) => void activateActionPage(tab),
  leave: () => clearTimeout(actionPage.previewTimer),
  beforeClose: (tab) => {
    actionPage.drafts.delete(tab.path ?? ACTION_NEW);
    if (actionPage.path === (tab.path ?? ACTION_NEW)) actionPage.draft = null;
  },
});

el("action-page").addEventListener("click", onActionClick);
el("action-page").addEventListener("input", onActionInput);
el("action-page").addEventListener("change", (e) => {
  // A list (the unit of an interval) changes without an input event everywhere.
  if (e.target.dataset?.field === "everyUnit") onActionInput(e);
});
el("action-page").addEventListener("keydown", onActionKeydown);
el("action-back").addEventListener("click", () => openCronView());
el("action-cancel").addEventListener("click", () => leaveActionPage());
el("action-delete").addEventListener("click", () => void deleteActionFromPage());
el("action-submit").addEventListener("click", () => void submitActionPage());
window.addEventListener("resize", () => {
  if (state.view === "action") placeActionPanel();
});
