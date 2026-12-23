/* ===========================================================================
   Actions on the machine (2026-10-26) — styles A + D,
   the owner's choice, without the shutdown he
   ruled out:

   · A — the Machine button at the end of the System page's band and its menu
     (what the machine waits for at its head, then restart the machine,
     restart Allkin, restart the network or Tailscale, sign in to Tailscale
     again); the same entries in "⋯" on a phone; at the foot of the logo's
     menu, restart Allkin and restart the machine;
   · D — what waits shows up where one looks: a restart the system waits for,
     and Tailscale asking for a new sign-in, as lines of "To handle" on the
     System page, each with its gesture (and "Later" for the restart);
   · the rows of the Network window — the machine's network, Tailscale's
     service, its key's expiry, and the notice when it asks for a sign-in —
     are drawn by network.js with the pieces of this file.

   Every action asks first; the server answers, then acts (src/machine.ts).
   A restart of the machine or of Allkin covers the page with the screen of
   the restart, which reloads the page once the server is back: a new boot
   (bootedAt) or a new start (startedAt).

   Loaded after app.js, journal.js, system.js and network.js.
   =========================================================================== */

/** Phosphor glyphs, light weight. */
const MACHINE_GLYPHS = {
  power:
    "M122,128V48a6,6,0,0,1,12,0v80a6,6,0,0,1-12,0Zm57.28-77A6,6,0,0,0,172.72,61C196.41,76.47,210,100.88,210,128a82,82,0,0,1-164,0c0-27.12,13.59-51.53,37.28-67A6,6,0,0,0,76.72,51C49.57,68.68,34,96.75,34,128a94,94,0,0,0,188,0C222,96.75,206.43,68.68,179.28,51Z",
  stethoscope:
    "M218,160a10,10,0,1,1-10-10A10,10,0,0,1,218,160Zm-4.35,37.58A46.05,46.05,0,0,1,168,238H144a46.06,46.06,0,0,1-46-46V149.71A62,62,0,0,1,42,88V40a6,6,0,0,1,6-6H72a6,6,0,0,1,0,12H54V88a50,50,0,0,0,50,50h.67c27.2-.36,49.33-23.16,49.33-50.83V46H136a6,6,0,0,1,0-12h24a6,6,0,0,1,6,6V87.17c0,32.43-24.68,59.44-56,62.52V192a34,34,0,0,0,34,34h24a34.05,34.05,0,0,0,33.56-28.56,38,38,0,1,1,12.09.14ZM234,160a26,26,0,1,0-26,26A26,26,0,0,0,234,160Z",
};

/** A glyph in the app's 24-unit wrapper: one of MACHINE_GLYPHS or of the bubbles'. */
function machineIcon(name, color = "currentColor") {
  const d = MACHINE_GLYPHS[name] ?? HB_GLYPHS[name];
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="${color}" stroke="none"><path d="${d}"/></g></svg>`;
}
const MACHINE_KEY_ICON = () => `<svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">${HUB_ICONS.key}</svg>`;
const MACHINE_RESTART_ICON = () => `<svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">${HUB_ICONS.restart}</svg>`;

const MACHINE_LATER_KEY = "allkin.machine.rebootLater";
/** "Later" hides the restart's line in "To handle" this long, on this device. */
const MACHINE_LATER_MS = 7 * 24 * 3600_000;
/** How long the state read is trusted. */
const MACHINE_FRESH_MS = 30_000;
/** A key that expires within this time is said in amber. */
const MACHINE_KEY_SOON_MS = 14 * 24 * 3600_000;

const machine = {
  /** GET /api/machine: what the machine waits for, and what can be done. */
  info: null,
  at: 0,
  loading: null,
};

/** The machine's state, read again when it is older than MACHINE_FRESH_MS. */
function loadMachine({ fresh = false } = {}) {
  if (!fresh && machine.info && Date.now() - machine.at < MACHINE_FRESH_MS) return Promise.resolve(machine.info);
  machine.loading ??= api("/api/machine")
    .then((info) => {
      machine.info = info;
      machine.at = Date.now();
      renderMachineBand();
      if (state.view === "system") renderSystemLead();
      return info;
    })
    .catch(() => machine.info)
    .finally(() => {
      machine.loading = null;
    });
  return machine.loading;
}

const machineCan = (action) => Boolean(machine.info?.actions?.includes(action));

/** "7 October" — the year too when it is not this one. */
function machineDay(iso) {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(I18n.locale, { day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
}

function machineRebootText(info) {
  const reboot = info.rebootRequired;
  const kernel = reboot.packages.find((name) => /^linux-image-/.test(name))?.replace(/^linux-image-/, "").replace(/-generic$/, "");
  return kernel ? t("machine.reboot.sinceKernel", { date: machineDay(reboot.since), kernel }) : t("machine.reboot.since", { date: machineDay(reboot.since) });
}

function machineLaterUntil() {
  try {
    return Number(localStorage.getItem(MACHINE_LATER_KEY)) || 0;
  } catch {
    return 0;
  }
}

function machineLater() {
  try {
    localStorage.setItem(MACHINE_LATER_KEY, String(Date.now() + MACHINE_LATER_MS));
  } catch {
    /* A private window: hidden for the page only. */
  }
  machine.laterThisPage = true;
  if (state.view === "system") renderSystemLead();
}

const machineLaterNow = () => machine.laterThisPage || machineLaterUntil() > Date.now();

// ---- A: the Machine button of the System page's band, and the menus ----

/** The button shows when something can be done; its dot when a restart waits. */
function renderMachineBand() {
  const button = el("sy-machine-btn");
  if (!button) return;
  const info = machine.info;
  button.classList.toggle("hidden", !info?.actions?.length);
  el("sy-machine-dot")?.classList.toggle("hidden", !info?.rebootRequired);
  if (info?.rebootRequired) button.title = `${t("machine.menu.tip")} — ${t("machine.reboot.required")}`;
  else button.title = t("machine.menu.tip");
}

/** The entries of the Machine menu: what the machine waits for first. */
function machineMenuItems({ note = true } = {}) {
  const info = machine.info;
  if (!info) return [];
  const items = [];
  if (note && info.rebootRequired) {
    items.push({ note: { title: t("machine.reboot.required"), text: machineRebootText(info), iconHtml: journalGlyph("warning") } });
  }
  if (machineCan("reboot")) {
    items.push({ label: t("machine.menu.reboot"), iconHtml: machineIcon("power"), meta: info.rebootRequired ? t("machine.menu.toDo") : "", warn: Boolean(info.rebootRequired), onClick: () => void confirmMachineReboot() });
  }
  if (machineCan("restart-allkin")) items.push({ label: t("machine.menu.restartAllkin"), iconHtml: MACHINE_RESTART_ICON(), onClick: () => void confirmAllkinRestart() });
  const network = [];
  if (machineCan("restart-network")) network.push({ label: t("machine.menu.restartNetwork"), iconHtml: machineIcon("globe"), onClick: () => void confirmNetworkRestart() });
  if (machineCan("restart-tailscale")) network.push({ label: t("machine.menu.restartTailscale"), iconHtml: machineIcon("tailscale"), onClick: () => void confirmTailscaleRestart() });
  if (machineCan("reconnect-tailscale")) network.push({ label: t("machine.menu.reconnectTailscale"), iconHtml: MACHINE_KEY_ICON(), onClick: () => void reconnectTailscaleNow() });
  if (network.length && items.some((item) => !item.note)) items.push("sep");
  items.push(...network);
  return items;
}

/** The two entries the logo's menu ends with: Allkin, then the machine. */
function machineLogoItems() {
  const info = machine.info;
  if (!info) return [];
  const items = [];
  if (machineCan("restart-allkin")) items.push({ label: t("machine.menu.restartAllkin"), iconHtml: MACHINE_RESTART_ICON(), onClick: () => void confirmAllkinRestart() });
  if (machineCan("reboot")) {
    items.push({ label: t("machine.menu.reboot"), iconHtml: machineIcon("power"), meta: info.rebootRequired ? t("machine.menu.toDo") : "", warn: Boolean(info.rebootRequired), onClick: () => void confirmMachineReboot() });
  }
  return items.length ? ["sep", ...items] : [];
}

async function openMachineMenu(anchor) {
  await loadMachine();
  const items = machineMenuItems();
  if (!items.some((item) => item !== "sep" && !item.note)) return;
  openHubMenu(anchor, items, { label: t("machine.menu.title") });
}

// ---- D: the machine's lines in "To handle" ----

function machineWaitRow({ kind, since, title, text, actions }) {
  const tr = document.createElement("tr");
  tr.className = "hub-row jr-row sy-wait";
  tr.dataset.kind = "machine";
  tr.dataset.machine = kind;
  const at = since ? Date.parse(since) : NaN;
  systemCell(tr, "jr-col-time", Number.isFinite(at) ? new Date(at).toLocaleDateString(I18n.locale, { day: "numeric", month: "short" }) : "");
  const mark = document.createElement("span");
  mark.className = "sy-wait-mark sy-machine-mark";
  mark.innerHTML = kind === "reboot" ? machineIcon("power") : MACHINE_KEY_ICON();
  systemCell(tr, "jr-col-lvl", mark);
  const cell = systemCell(tr, "jr-col-event sy-wait-cell");
  cell.colSpan = 3;
  const who = document.createElement("div");
  who.className = "sy-wait-who";
  const name = document.createElement("b");
  name.textContent = title;
  who.appendChild(name);
  const detail = document.createElement("p");
  detail.className = "sy-wait-detail";
  detail.textContent = text;
  const buttons = document.createElement("div");
  buttons.className = "sy-wait-actions";
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    if (action.secondary) button.className = "secondary";
    button.textContent = action.label;
    button.addEventListener("click", action.onClick);
    buttons.appendChild(button);
  }
  cell.append(who, detail, buttons);
  systemCell(tr, "jr-col-end", "");
  return tr;
}

/** The lines the machine adds at the head of "To handle" (system.js). */
function machineLeadRows() {
  const info = machine.info;
  if (!info) return [];
  const rows = [];
  if (info.rebootRequired && machineCan("reboot") && !machineLaterNow()) {
    const working = state.agents.filter((agent) => agent.status === "working").length;
    rows.push(
      machineWaitRow({
        kind: "reboot",
        since: info.rebootRequired.since,
        title: t("machine.wait.reboot.title"),
        text: [machineRebootText(info), working ? tn("machine.wait.reboot.agents", working) : ""].filter(Boolean).join(" "),
        actions: [
          { label: t("machine.wait.later"), secondary: true, onClick: machineLater },
          { label: t("machine.menu.reboot"), onClick: () => void confirmMachineReboot() },
        ],
      }),
    );
  }
  const ts = info.tailscale;
  if (ts?.state === "NeedsLogin" && ts.wanted && machineCan("reconnect-tailscale")) {
    rows.push(
      machineWaitRow({
        kind: "tailscale",
        since: null,
        title: t("machine.wait.tailscale.title"),
        text: t("machine.wait.tailscale.text"),
        actions: [{ label: t("machine.tailscale.reconnect"), onClick: () => void reconnectTailscaleNow() }],
      }),
    );
  }
  return rows;
}

// ---- Asking first ----

/** The word typed to restart the machine, the same in every language. */
const MACHINE_REBOOT_WORD = "reboot";

/** What a restart of the machine interrupts, in one line — the agents at work,
 *  what waits for the user, then the containers and virtual machines once the
 *  server counted them (`guests`, by engine: libvirt's are virtual machines,
 *  the others' are counted as containers). */
function machineStopsText(guests = {}) {
  const { libvirt, ...others } = guests ?? {};
  const containers = Object.values(others).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const vms = Number(libvirt) || 0;
  const working = state.agents.filter((agent) => agent.status === "working").length;
  const waits = notifState.pending.filter((p) => p.kind === "approval" || p.kind === "form").length;
  const parts = [];
  if (working) parts.push(tn("machine.stops.agents", working));
  if (waits) parts.push(tn("machine.stops.waits", waits));
  if (containers) parts.push(tn("machine.stops.containers", containers));
  if (vms) parts.push(tn("machine.stops.vms", vms));
  if (!parts.length) return t("machine.stops.none");
  return t("machine.stops.line", { list: new Intl.ListFormat(I18n.locale, { style: "long", type: "conjunction" }).format(parts) });
}

/** The confirmation of a restart of the machine (2026-12-22): what it
 *  interrupts, a warning when Allkin will not come back by itself, and the
 *  word to type, which alone lights the button. The Session window unfolds it
 *  in its entry, confirmMachineReboot() shows it in a window of its own.
 *  `onAccepted` runs once the server took the request. */
function machineRebootForm(info, onAccepted) {
  const form = document.createElement("form");
  form.className = "machine-reboot";
  const stops = document.createElement("p");
  stops.className = "machine-reboot-stops";
  stops.textContent = machineStopsText();
  form.appendChild(stops);
  // Without the count, the line says what the page knows.
  void api("/api/machine/stops")
    .then(({ guests }) => {
      stops.textContent = machineStopsText(guests);
    })
    .catch(() => {});
  if (!info.allkin.service || info.allkin.enabled === false) {
    const warning = document.createElement("p");
    warning.className = "machine-reboot-warning";
    warning.title = t(info.allkin.service ? "machine.reboot.notEnabled" : "machine.reboot.notService");
    warning.innerHTML = journalGlyph("warning");
    const text = document.createElement("span");
    text.textContent = t("machine.reboot.noReturn");
    warning.appendChild(text);
    form.appendChild(warning);
  }
  const row = document.createElement("div");
  row.className = "machine-reboot-row";
  const input = document.createElement("input");
  input.type = "text";
  input.autocomplete = "off";
  input.autocapitalize = "none";
  input.spellcheck = false;
  input.setAttribute("autocorrect", "off");
  input.placeholder = t("machine.reboot.type", { word: MACHINE_REBOOT_WORD });
  input.setAttribute("aria-label", input.placeholder);
  const ok = document.createElement("button");
  ok.type = "submit";
  ok.textContent = t("machine.reboot.ok");
  ok.disabled = true;
  row.append(input, ok);
  form.appendChild(row);
  let sending = false;
  const typed = () => input.value.trim().toLowerCase() === MACHINE_REBOOT_WORD;
  const refresh = () => {
    ok.disabled = sending || !typed();
  };
  input.addEventListener("input", refresh);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (sending || !typed()) return;
    sending = true;
    refresh();
    await machinePost("/api/machine/reboot", () => {
      onAccepted();
      showMachineRestart("machine", info);
    });
    sending = false;
    refresh();
  });
  return form;
}

/** The same confirmation in a window of its own: from the System page and the
 *  menus, where there is no entry to unfold. */
async function confirmMachineReboot() {
  const info = await loadMachine({ fresh: true });
  if (!info || document.querySelector(".machine-reboot-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop machine-dialog-backdrop machine-reboot-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", t("machine.reboot.confirm.title"));
  const modal = document.createElement("div");
  modal.className = "modal machine-reboot-dialog";
  const head = document.createElement("div");
  head.className = "modal-head";
  const h2 = document.createElement("h2");
  h2.className = "modal-title";
  h2.textContent = t("machine.reboot.confirm.title");
  head.append(h2, modalCloseButton());
  const body = document.createElement("div");
  body.className = "modal-body";
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  body.appendChild(machineRebootForm(info, close));
  modal.append(head, body);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  onModalDismiss(backdrop, close);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener("keydown", onKey, true);
  requestAnimationFrame(() => body.querySelector("input").focus());
}

async function confirmAllkinRestart() {
  const info = await loadMachine({ fresh: true });
  if (!info) return;
  const working = state.agents.filter((agent) => agent.status === "working").length;
  const ok = await appConfirm({
    title: t("machine.allkin.confirm.title"),
    text: [t("machine.allkin.confirm.text"), working ? tn("machine.allkin.confirm.agents", working) : ""].filter(Boolean).join(" "),
    okLabel: t("machine.menu.restartAllkin"),
  });
  if (!ok) return;
  await machinePost("/api/machine/restart-allkin", () => showMachineRestart("allkin", info));
}

async function confirmNetworkRestart() {
  const info = await loadMachine({ fresh: true });
  if (!info) return;
  const ok = await appConfirm({
    title: t("machine.network.confirm.title"),
    text: t("machine.network.confirm.text", { service: info.network.manager ?? "" }),
    okLabel: t("machine.network.restart"),
  });
  if (!ok) return;
  await machinePost("/api/machine/network/restart", () => showToast(t("machine.network.done")));
}

async function confirmTailscaleRestart() {
  const via = Boolean(net.info?.viaTailscale);
  const ok = await appConfirm({
    title: t("machine.tailscale.restart.confirm.title"),
    text: via ? t("machine.tailscale.restart.confirm.via") : t("machine.tailscale.restart.confirm.text"),
    okLabel: t("machine.menu.restartTailscale"),
  });
  if (!ok) return;
  await machinePost("/api/machine/tailscale/restart", () => showToast(t("machine.tailscale.restart.done")));
}

/** A new sign-in: the Network window then shows where to sign in. A machine
 *  still connected leaves the Tailscale network until it is done. */
async function reconnectTailscaleNow() {
  const info = await loadMachine({ fresh: true });
  if (!info) return;
  if (info.tailscale.state === "Running") {
    const via = Boolean(net.info?.viaTailscale);
    const ok = await appConfirm({
      title: t("machine.tailscale.reconnect.confirm.title"),
      text: [t("machine.tailscale.reconnect.confirm.text"), via ? t("machine.tailscale.reconnect.confirm.via") : ""].filter(Boolean).join(" "),
      okLabel: t("machine.tailscale.reconnect"),
    });
    if (!ok) return;
  }
  try {
    const answer = await api("/api/machine/tailscale/reconnect", { method: "POST" });
    if (answer.status === "running") showToast(t("machine.tailscale.reconnect.running"));
    else {
      // The window shows the sign-in: its QR code and its link.
      if (typeof openNetworkModal === "function") openNetworkModal();
      else if (answer.authUrl) window.open(answer.authUrl, "_blank", "noopener");
    }
  } catch (err) {
    showToast(err.message, "ko");
  }
  void loadMachine({ fresh: true });
}

/** An action asked of the server: what follows when it accepted, a red
 *  bubble with its words when it refused. */
async function machinePost(path, then) {
  try {
    await api(path, { method: "POST" });
  } catch (err) {
    showToast(err.message, "ko");
    return;
  }
  then();
}

// ---- The screen of a restart ----

/** Covers the page while the machine or Allkin restarts; reloads the page
 *  once the server answers again from a new boot, or a new start. */
function showMachineRestart(kind, before) {
  closeHubMenu();
  const screen = document.createElement("div");
  screen.className = "machine-restart";
  screen.setAttribute("role", "status");
  screen.setAttribute("aria-live", "polite");
  const card = document.createElement("div");
  card.className = "machine-restart-card";
  const logo = document.createElement("img");
  logo.className = "machine-restart-logo";
  logo.src = "/logo.webp";
  logo.alt = "";
  const h2 = document.createElement("h2");
  h2.textContent = kind === "machine" ? t("machine.restart.title.machine", { name: before.hostname }) : t("machine.restart.title.allkin");
  const lead = document.createElement("p");
  lead.className = "machine-restart-lead";
  lead.textContent = t("machine.restart.lead");
  const steps = document.createElement("ol");
  steps.className = "machine-steps";
  const step = (label) => {
    const li = document.createElement("li");
    const dot = document.createElement("span");
    dot.className = "machine-step-dot";
    const text = document.createElement("span");
    text.className = "machine-step-label";
    text.textContent = label;
    const time = document.createElement("span");
    time.className = "machine-step-time";
    li.append(dot, text, time);
    steps.appendChild(li);
    return { li, time };
  };
  const list =
    kind === "machine"
      ? [step(t("machine.restart.step.stop")), step(t("machine.restart.step.machine")), step(t("machine.restart.step.back"))]
      : [step(t("machine.restart.step.stop")), step(t("machine.restart.step.back"))];
  const hint = document.createElement("p");
  hint.className = "machine-restart-hint hidden";
  const local = net.info?.addresses?.[0]?.address;
  hint.textContent = local ? t("machine.restart.hint.local", { url: `http://${local}:${net.info.listening.port}` }) : t("machine.restart.hint");
  card.append(logo, h2, lead, steps, hint);
  screen.appendChild(card);
  document.body.appendChild(screen);

  const startedAt = Date.now();
  let phase = 0;
  const setPhase = (next) => {
    phase = next;
    list.forEach((item, i) => {
      item.li.classList.toggle("is-done", i < phase);
      item.li.classList.toggle("is-now", i === phase);
    });
  };
  setPhase(0);
  const clock = setInterval(() => {
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    list[Math.min(phase, list.length - 1)].time.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    if (seconds > 300) hint.classList.remove("hidden");
  }, 1000);
  let gone = false;
  const poll = async () => {
    try {
      const res = await fetch("/api/machine", { cache: "no-store", credentials: "same-origin" });
      if (res.status === 401) {
        if (gone) location.reload();
      } else if (res.ok) {
        const now = await res.json();
        const back = kind === "machine" ? now.bootedAt !== before.bootedAt && Math.abs(Date.parse(now.bootedAt) - Date.parse(before.bootedAt)) > 60_000 : now.allkin?.startedAt !== before.allkin.startedAt;
        if (back) {
          clearInterval(clock);
          setPhase(list.length);
          setTimeout(() => location.reload(), 600);
          return;
        }
      }
    } catch {
      // The server is gone: the machine (or Allkin) is restarting.
      if (!gone) {
        gone = true;
        setPhase(1);
      }
    }
    setTimeout(() => void poll(), 2500);
  };
  setTimeout(() => void poll(), 2500);
}

// ---- The Network window's rows (network.js) ----

/** "The machine's network": its service, online or not, Test and Restart. */
function machineNetRow(info) {
  const m = info.machine;
  if (!m?.network?.manager && !m?.actions?.includes("restart-network")) return null;
  const note = [m.network.manager, m.network.online ? t("machine.network.online") : t("machine.network.offline")].filter(Boolean).join(" · ");
  const test = netButton(t("machine.network.test"), () => void openConnectionTest(), { secondary: true });
  const restart = m.actions.includes("restart-network") ? netButton(t("machine.network.restartAsk"), () => void confirmNetworkRestart(), { secondary: true }) : null;
  return pluginOptionRow({ title: t("machine.network.title"), help: t("machine.network.help"), note, control: netActions(test, restart) });
}

/** "Tailscale's service": it answers or not, Restart and Sign in again. */
function machineTailscaleRow(info) {
  const ts = info.tailscale;
  const m = info.machine;
  if (!ts.installed || !m) return null;
  const note = ts.daemon ? t("machine.tailscale.service.up", { version: ts.version }) : t("machine.tailscale.service.down");
  const restart = m.actions.includes("restart-tailscale") ? netButton(t("machine.tailscale.restart"), () => void confirmTailscaleRestart(), { secondary: true }) : null;
  const reconnect = m.actions.includes("reconnect-tailscale") ? netButton(t("machine.tailscale.reconnect"), () => void reconnectTailscaleNow(), { secondary: true }) : null;
  if (!restart && !reconnect) return null;
  return pluginOptionRow({ title: t("machine.tailscale.service"), help: t("machine.tailscale.service.help"), note, control: netActions(restart, reconnect) });
}

/** "This machine's key": until when, in amber when it is soon. */
function machineTailscaleKeyRow(info) {
  const ts = info.tailscale;
  // A server older than the field says nothing of the key: no row rather than a wrong one.
  if (!ts.loggedIn || ts.keyExpiry === undefined) return null;
  const value = document.createElement("span");
  value.className = "net-value machine-key";
  if (ts.keyExpiry) {
    const left = Date.parse(ts.keyExpiry) - Date.now();
    value.textContent = t("machine.tailscale.key.until", { date: machineDay(ts.keyExpiry) });
    if (left < MACHINE_KEY_SOON_MS) value.classList.add("is-soon");
  } else {
    value.textContent = t("machine.tailscale.key.never");
  }
  return pluginOptionRow({ title: t("machine.tailscale.key"), note: t("machine.tailscale.key.note"), control: value });
}

/** D: when Tailscale asks for a new sign-in, the group says so first. */
function machineTailscaleNotice(info) {
  const ts = info.tailscale;
  if (ts.backendState !== "NeedsLogin" || !ts.wantRunning) return null;
  const box = document.createElement("div");
  box.className = "machine-notice";
  box.innerHTML = journalGlyph("warning");
  const lines = document.createElement("span");
  const b = document.createElement("b");
  b.textContent = t("machine.wait.tailscale.title");
  const span = document.createElement("span");
  span.textContent = ts.authUrl ? t("machine.tailscale.notice.link") : t("machine.tailscale.notice.text");
  lines.append(b, span);
  box.appendChild(lines);
  return box;
}

// ---- The test of the connection ----

async function openConnectionTest() {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop machine-dialog-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  const modal = document.createElement("div");
  modal.className = "modal machine-dialog";
  const head = document.createElement("div");
  head.className = "modal-head";
  const h2 = document.createElement("h2");
  h2.className = "modal-title";
  h2.textContent = t("machine.test.title");
  head.append(h2, modalCloseButton());
  const body = document.createElement("div");
  body.className = "modal-body";
  const list = document.createElement("ul");
  list.className = "machine-checks";
  body.appendChild(list);
  const foot = document.createElement("div");
  foot.className = "modal-foot";
  const again = document.createElement("button");
  again.type = "button";
  again.className = "secondary";
  again.textContent = t("machine.test.again");
  const close = document.createElement("button");
  close.type = "button";
  close.className = "modal-cancel";
  close.textContent = t("common.close");
  foot.append(again, close);
  modal.append(head, body, foot);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  const finish = () => {
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      finish();
    }
  };
  onModalDismiss(backdrop, finish);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) finish();
  });
  document.addEventListener("keydown", onKey, true);

  const row = (key, check, detail) => {
    const li = document.createElement("li");
    li.dataset.state = check === null ? "unknown" : check ? "ok" : "bad";
    const mark = document.createElement("span");
    mark.className = "machine-check-mark";
    mark.innerHTML = journalGlyph(check === null ? "info" : check ? "seal-check" : "error");
    const lines = document.createElement("span");
    const b = document.createElement("b");
    b.textContent = t(`machine.test.${key}`);
    const span = document.createElement("span");
    span.textContent = detail;
    lines.append(b, span);
    li.append(mark, lines);
    return li;
  };
  const run = async () => {
    again.disabled = true;
    list.replaceChildren(row("running", null, t("machine.test.wait")));
    try {
      const r = await api("/api/machine/network/test", { method: "POST" });
      const ms = (c) => (c.ms !== undefined ? t("machine.test.ms", { ms: c.ms }) : "");
      list.replaceChildren(
        row("gateway", r.gateway.ok, r.gateway.ok === null ? t("machine.test.gateway.none") : [r.gateway.target, r.gateway.ok ? ms(r.gateway) : t("machine.test.noAnswer")].filter(Boolean).join(" · ")),
        row("dns", r.dns.ok, r.dns.ok ? ms(r.dns) : t("machine.test.noAnswer")),
        row("internet", r.internet.ok, r.internet.ok ? ms(r.internet) : t("machine.test.noAnswer")),
        row("tailscale", r.tailscale.state === "not-installed" ? null : r.tailscale.state === "Running", t(`machine.tailscale.state.${machineTailscaleStateKey(r.tailscale.state)}`)),
      );
    } catch (err) {
      list.replaceChildren(row("running", false, err.message));
    }
    again.disabled = false;
  };
  again.addEventListener("click", () => void run());
  requestAnimationFrame(() => close.focus());
  await run();
}

function machineTailscaleStateKey(state) {
  switch (state) {
    case "Running":
      return "running";
    case "NeedsLogin":
    case "NeedsMachineAuth":
      return "needsLogin";
    case "Starting":
      return "starting";
    case "daemon-down":
      return "down";
    case "not-installed":
      return "absent";
    default:
      return "stopped";
  }
}

// ---- Wiring ----

el("sy-machine-btn")?.addEventListener("click", (e) => {
  // The click must not reach the document, which closes an open menu.
  e.stopPropagation();
  void openMachineMenu(e.currentTarget);
});
