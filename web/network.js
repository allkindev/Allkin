/* ===========================================================================
   Network (2026-10-17) — server: src/server/network.ts (the routes),
   src/network.ts (the machine), src/tailscale.ts (Tailscale).

   What it shows: the name of the machine and its local address; its public
   address and whether Allkin answers from the Internet (checked from outside,
   when the panel opens — the server keeps the answer a few minutes);
   Tailscale — on or off, and on which coordination server: Tailscale's own, a
   personal Headscale, or the Allkin network (subscribers only); and the
   firewall (2026-10-21, src/firewall.ts) — Allkin, or the whole machine,
   closed to the Internet, Tailscale and the local network left open.

   One panel in two places, drawn from the same state: the Network window,
   opened by its button in the tab bar (a tool of the tab bar, Settings ›
   This device) and from the quick switcher; and the Network section of the
   Settings, where the listening port and address of the web interface follow
   it. Every change of state redraws both; a field being typed in keeps its
   value, its caret and the focus.

   Loaded after app.js, whose helpers it uses.
   =========================================================================== */

const NETWORK_PANELS = [
  { id: "network-modal-panel", prefix: "netm" },
  { id: "settings-network-panel", prefix: "setnet" },
];
/** While something moves (a login, an installation): how often the state is read again. */
const NETWORK_POLL_MS = 2000;
const TAILSCALE_INSTALL_COMMAND = "curl -fsSL https://tailscale.com/install.sh | sh";

const net = {
  /** GET /api/network. */
  info: null,
  error: "",
  loading: null,
  /** GET /api/network/outside: the public address, reachable or not. */
  outside: null,
  outsideLoading: false,
  /** The change asked for and not answered yet: "connect", "disconnect", "logout", "install". */
  action: "",
  /** Typed and not sent yet: kept across redraws. The key never leaves this page but to connect. */
  draft: { headscaleUrl: null, authKey: "" },
  /** The messages under the fields, kept across redraws. */
  fieldErrors: { url: "", key: "" },
  /** The installation last seen running: its end is announced once. */
  installing: false,
  timer: 0,
  /** GET /api/network/firewall: read apart, when a panel opens and after a
   *  change — each reading of the machine's rules is a run of sudo. */
  firewall: null,
  firewallError: "",
  firewallLoading: null,
  /** "apply", "confirm" or "install" while it runs. */
  firewallAction: "",
  /** A choice refused because it would cut this page off: under its control. */
  firewallFieldError: { field: "", message: "" },
};
/** How long the page waits for its own confirmation to cross the new rules;
 *  the server takes them back after 30 s without it (CONFIRM_MS). */
const FIREWALL_CONFIRM_WAIT_MS = 15_000;
const FIREWALL_MODES = ["off", "allkin", "machine"];

function networkModalOpen() {
  return !el("network-modal").classList.contains("hidden");
}

function networkSectionShown() {
  // Drawn for the search of the Settings too, once it is used (settingsSearchWarm).
  return settingsModalOpen() && (currentSettingsSection === "network" || settingsSearchWarm);
}

function networkShown() {
  return networkModalOpen() || networkSectionShown();
}

// ---- Reading ----

function refreshNetwork({ outside = false } = {}) {
  if (outside) void loadNetworkOutside(false);
  net.loading ??= api("/api/network")
    .then((info) => {
      net.info = info;
      net.error = "";
      announceInstallEnd(info.tailscale);
    })
    .catch((err) => {
      net.error = err.message;
    })
    .finally(() => {
      net.loading = null;
      renderNetwork();
      scheduleNetworkPoll();
    });
  return net.loading;
}

/** Goes to the network on the server's side (two outside services): only
 *  when a panel opens, or on "Check again". */
async function loadNetworkOutside(refresh) {
  if (net.outsideLoading) return;
  net.outsideLoading = true;
  renderNetwork();
  try {
    net.outside = await api(`/api/network/outside${refresh ? "?refresh=1" : ""}`);
  } catch (err) {
    showToast(t("network.outside.failed", { message: err.message }), "ko");
  } finally {
    net.outsideLoading = false;
    renderNetwork();
  }
}

/** Why the installation of Tailscale failed: the machine's own updates, waited
 *  for in vain, are said in plain words. */
function tailscaleInstallFailure(job) {
  if (job.error === "packages-busy") return t("network.install.packagesBusy");
  return t("network.install.failed", { detail: job.detail || job.error || "" });
}

function announceInstallEnd(ts) {
  const running = ts?.job?.kind === "install" && ts.job.status === "running";
  if (net.installing && !running) {
    if (ts.job?.status === "done") showToast(t("network.install.done"));
    else if (ts.job?.status === "failed") showToast(tailscaleInstallFailure(ts.job), "ko");
  }
  net.installing = running;
}

/** What Tailscale is doing, in the words of the panel. */
function tailscaleView(ts) {
  if (!ts.installed) return "notInstalled";
  if (!ts.daemon) return "daemonDown";
  if (net.action === "connect") return "connecting";
  if (ts.backendState === "NeedsMachineAuth") return "machineAuth";
  // A login waits — the first one, or a change of server (Running then).
  if (ts.authUrl && ts.wantRunning) return "signin";
  if (ts.backendState === "Running") return "connected";
  if (ts.backendState === "Starting" && ts.wantRunning) return "starting";
  return "off";
}

function networkMoving() {
  const ts = net.info?.tailscale;
  if (!ts) return false;
  if (net.action || ts.busy || ts.job?.status === "running") return true;
  return ["signin", "starting", "machineAuth"].includes(tailscaleView(ts));
}

function scheduleNetworkPoll() {
  clearTimeout(net.timer);
  if (!networkShown() || !networkMoving()) return;
  net.timer = setTimeout(() => {
    if (networkShown()) void refreshNetwork();
  }, NETWORK_POLL_MS);
}

// ---- Small parts ----

function netGroup(title, rows) {
  const group = document.createElement("div");
  group.className = "set-group";
  const heading = document.createElement("h3");
  heading.className = "set-group-title";
  heading.textContent = title;
  const card = document.createElement("div");
  card.className = "set-card set-card--list";
  card.append(...rows.filter(Boolean));
  group.append(heading, card);
  return group;
}

function netCopyButton(text) {
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "bk-copy";
  copy.title = t("common.copy");
  copy.setAttribute("aria-label", t("common.copy"));
  copy.innerHTML = ICON_COPY;
  copy.addEventListener("click", async () => {
    if (!(await copyToClipboard(copy, text))) showToast(t("network.copyFailed"), "ko");
  });
  return copy;
}

/** A value of the machine (a name, an address), with its copy button. */
function netValue(text, { href = "" } = {}) {
  const wrap = document.createElement("span");
  wrap.className = "net-value";
  const value = document.createElement(href ? "a" : "span");
  value.className = "net-value-text";
  value.textContent = text;
  if (href) {
    value.href = href;
    value.target = "_blank";
    value.rel = "noopener noreferrer";
  }
  wrap.append(value, netCopyButton(text));
  return wrap;
}

function netDim(text) {
  const span = document.createElement("span");
  span.className = "net-dim";
  span.textContent = text;
  return span;
}

function netBadge(text, kind) {
  const badge = document.createElement("span");
  badge.className = `service-status-badge status-${kind}`;
  badge.textContent = text;
  return badge;
}

/** A sentence whose {url} is a link. */
function netLinkedText(text, url) {
  const [before, after = ""] = text.split("\u0000");
  const span = document.createElement("span");
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = url;
  span.append(before, link, after);
  return span;
}

/** A command to type in a terminal, with its copy button. */
function netCommand(command) {
  const line = document.createElement("span");
  line.className = "bk-cmd-line net-command";
  const code = document.createElement("code");
  code.className = "bk-cmd";
  code.textContent = command;
  line.append(code, netCopyButton(command));
  return line;
}

function netActions(...nodes) {
  const wrap = document.createElement("span");
  wrap.className = "net-actions";
  wrap.append(...nodes.filter(Boolean));
  return wrap;
}

function netButton(label, onClick, { secondary = false } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  if (secondary) button.className = "secondary";
  button.textContent = label;
  button.disabled = Boolean(net.action);
  button.addEventListener("click", onClick);
  return button;
}

/** One server, however it is written (see sameServer, src/tailscale.ts). */
function netSameUrl(a, b) {
  const normal = (url) => {
    try {
      const parsed = new URL(url);
      return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
    } catch {
      return String(url ?? "").trim().replace(/\/+$/, "");
    }
  };
  return normal(a) === normal(b);
}

/** The server chosen is the one Tailscale is signed in to. */
function netChoiceInForce(info) {
  const ts = info.tailscale;
  if (info.choice.server !== ts.server.kind) return false;
  return info.choice.server !== "headscale" || netSameUrl(info.choice.headscaleUrl, ts.server.url);
}

function netServerLabel(kind, url = "") {
  if (kind === "headscale") {
    try {
      return url ? `Headscale (${new URL(url).host})` : t("network.server.headscale");
    } catch {
      return t("network.server.headscale");
    }
  }
  return kind === "allkin" ? t("network.server.allkin") : t("network.server.tailscale");
}

// ---- The panel ----

function machineGroup() {
  const info = net.info;
  const [primary, ...others] = info.addresses;
  const notes = [];
  if (others.length) notes.push(t("network.machine.local.others", { addresses: others.map((a) => `${a.address} (${a.name})`).join(", ") }));
  if (primary && info.listening.host !== "127.0.0.1") {
    const url = `http://${primary.address}:${info.listening.port}`;
    notes.push(netLinkedText(t("network.machine.local.open", { url: "\u0000" }), url));
  }
  return netGroup(t("network.machine.title"), [
    pluginOptionRow({ title: t("network.machine.name"), help: t("network.machine.name.help"), control: netValue(info.hostname) }),
    pluginOptionRow({
      title: t("network.machine.local"),
      help: t("network.machine.local.help"),
      note: notes,
      control: primary ? netValue(primary.address) : netDim(t("network.machine.local.none")),
    }),
    // The machine's network: Test and Restart (web/machine.js, 2026-10-26).
    typeof machineNetRow === "function" ? machineNetRow(info) : null,
  ]);
}

function outsideGroup() {
  const info = net.info;
  const outside = net.outside;
  const ts = info.tailscale;
  const loading = net.outsideLoading;
  const port = info.listening.port;
  // Tailscale Funnel publishes Allkin whatever the router does.
  const funnel = ts.funnel && ts.serveUrl;

  const publicNotes = outside?.ipv6 ? [t("network.outside.public.ipv6", { address: outside.ipv6 })] : [];
  const publicControl = outside?.ipv4
    ? netValue(outside.ipv4)
    : netDim(loading ? t("network.outside.checking") : t("network.outside.public.none"));

  let badge;
  if (funnel || outside?.reachable === "yes") badge = netBadge(t("network.outside.yes"), "connected");
  else if (loading) badge = netBadge(t("network.outside.checking"), "stopped");
  else if (outside?.reachable === "no") badge = netBadge(t("network.outside.no"), "stopped");
  else badge = netBadge(t("network.outside.unknown"), "stopped");
  const notes = [];
  if (outside && !loading) {
    const reasons = {
      open: () => t("network.outside.reason.open", { port }),
      closed: () => t("network.outside.reason.closed", { port }),
      "local-only": () => t("network.outside.reason.localOnly"),
      "no-ipv4": () => t("network.outside.reason.noIpv4"),
      "probe-failed": () => t("network.outside.reason.probeFailed"),
    };
    if (reasons[outside.reason]) notes.push(reasons[outside.reason]());
  }
  if (funnel) notes.push(netLinkedText(t("network.outside.funnel", { url: "\u0000" }), ts.serveUrl));
  const check = netButton(t("network.outside.check"), () => void loadNetworkOutside(true), { secondary: true });
  check.disabled = loading;

  return netGroup(t("network.outside.title"), [
    pluginOptionRow({ title: t("network.outside.public"), help: t("network.outside.public.help"), note: publicNotes, control: publicControl }),
    pluginOptionRow({
      title: t("network.outside.reachable"),
      help: t("network.outside.reachable.help"),
      note: notes,
      control: netActions(badge, check),
    }),
  ]);
}

function tailscaleStateText(ts, view) {
  switch (view) {
    case "notInstalled":
      return t("network.tailscale.state.notInstalled");
    case "daemonDown":
      return t("network.tailscale.state.daemonDown");
    case "connecting":
      return t("network.tailscale.state.connecting");
    case "signin":
      return t("network.tailscale.state.signin");
    case "machineAuth":
      return t("network.tailscale.state.machineAuth");
    case "starting":
      return t("network.tailscale.state.starting");
    case "connected": {
      const name = ts.self?.name || net.info.hostname;
      if (ts.server.kind === "headscale") return t("network.tailscale.state.connected.headscale", { server: netServerLabel("headscale", ts.server.url), name });
      if (ts.server.kind === "allkin") return t("network.tailscale.state.connected.allkin", { name });
      return t("network.tailscale.state.connected.tailscale", { name });
    }
    default:
      return t("network.tailscale.state.off");
  }
}

function tailscaleUseRow(prefix, ts, view) {
  const notes = [tailscaleStateText(ts, view)];
  // Tailscale's own words explain a login that does not come.
  if (view !== "connected" && ts.wantRunning) for (const line of ts.health.slice(0, 2)) notes.push(t("network.health", { message: line }));
  const job = ts.job?.kind === "install" ? ts.job : null;
  if (job?.status === "running" && job.waitingFor !== undefined) {
    // Another program installs software — a new machine's first updates:
    // Allkin waits for it, then goes on by itself.
    notes.push(t("network.install.waiting"));
    if (job.waitingFor) notes.push(t("network.install.waiting.program", { program: job.waitingFor }));
  } else if (job?.status === "running") notes.push(t("network.install.running"));
  else if (job?.status === "failed") notes.push(tailscaleInstallFailure(job));

  if (!ts.installed) {
    const canInstall = ts.access === "root" || ts.access === "sudo";
    if (!canInstall) notes.push(t("network.install.manual"), netCommand(TAILSCALE_INSTALL_COMMAND));
    const install = canInstall ? netButton(t("network.install"), () => void installTailscaleNow()) : null;
    if (install && (job?.status === "running" || net.action)) install.disabled = true;
    return pluginOptionRow({ title: t("network.tailscale.use"), help: t("network.tailscale.use.help"), note: notes, control: install });
  }

  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = `${prefix}-ts-use`;
  input.checked = ["connected", "signin", "machineAuth", "starting", "connecting"].includes(view);
  input.disabled = Boolean(net.action) || ts.busy;
  input.addEventListener("change", () => void (input.checked ? connectTailscaleNow() : turnTailscaleOff()));
  return pluginOptionRow({
    title: t("network.tailscale.use"),
    help: t("network.tailscale.use.help"),
    note: notes,
    control: pluginSwitch(input),
    forId: input.id,
  });
}

function tailscaleServerRow(prefix, info) {
  const allowed = info.allkin.offered && info.allkin.subscriber;
  const select = document.createElement("select");
  select.id = `${prefix}-ts-server`;
  select.add(new Option(t("network.server.tailscale"), "tailscale"));
  select.add(new Option(t("network.server.headscale"), "headscale"));
  const allkin = new Option(allowed ? t("network.server.allkin") : info.allkin.subscriber ? t("network.server.allkin.soon") : t("network.server.allkin.locked"), "allkin");
  allkin.disabled = !allowed;
  select.add(allkin);
  select.value = info.choice.server;
  select.disabled = Boolean(net.action);
  select.addEventListener("change", () => void saveNetworkChoice({ server: select.value }));
  const help = [t("network.server.help"), info.allkin.subscriber ? t("network.server.allkin.unavailable") : t("network.server.allkin.reserved")];
  return pluginOptionRow({ title: t("network.server.title"), help: allowed ? help.slice(0, 1) : help, control: select, forId: select.id });
}

function tailscaleUrlRow(prefix, info) {
  const input = document.createElement("input");
  input.type = "url";
  input.id = `${prefix}-ts-url`;
  input.placeholder = t("network.headscale.url.placeholder");
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = net.draft.headscaleUrl ?? info.choice.headscaleUrl ?? "";
  input.disabled = Boolean(net.action);
  input.addEventListener("input", () => {
    net.draft.headscaleUrl = input.value;
    net.fieldErrors.url = "";
  });
  // A text is saved when its field is left (the rule of the settings).
  input.addEventListener("change", () => void saveNetworkChoice({ server: "headscale", headscaleUrl: input.value.trim() }));
  return pluginOptionRow({ title: t("network.headscale.url"), help: t("network.headscale.url.help"), control: input, forId: input.id });
}

function tailscaleKeyRow(prefix) {
  const input = secretField(document.createElement("input"));
  input.id = `${prefix}-ts-key`;
  input.placeholder = t("network.authKey.placeholder");
  input.value = net.draft.authKey;
  input.disabled = Boolean(net.action);
  input.addEventListener("input", () => {
    net.draft.authKey = input.value;
    net.fieldErrors.key = "";
  });
  return pluginOptionRow({ title: t("network.authKey"), help: t("network.authKey.help"), control: input, forId: input.id });
}

function tailscaleSigninRow(ts) {
  const box = document.createElement("span");
  box.className = "net-signin";
  if (ts.qr) {
    const qr = document.createElement("img");
    qr.className = "net-qr";
    qr.src = ts.qr;
    qr.alt = t("network.signin.qr");
    box.appendChild(qr);
  }
  const link = document.createElement("a");
  link.className = "secondary";
  link.href = ts.authUrl;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = t("network.signin.open");
  box.appendChild(link);
  return pluginOptionRow({ title: t("network.signin.title"), note: t("network.signin.note"), control: box });
}

function tailscaleConnectedRows(info) {
  const ts = info.tailscale;
  const rows = [];
  const ip = ts.self.ips.find((address) => !address.includes(":")) ?? ts.self.ips[0];
  const ipNotes = info.listening.host !== "127.0.0.1" ? [netLinkedText(t("network.ip.open", { url: "\u0000" }), `http://${ip}:${info.listening.port}`)] : [];
  rows.push(pluginOptionRow({ title: t("network.ip"), help: t("network.ip.help"), note: ipNotes, control: netValue(ip) }));
  if (ts.self.dnsName) rows.push(pluginOptionRow({ title: t("network.dns"), control: netValue(ts.self.dnsName) }));
  if (ts.serveUrl) {
    rows.push(
      pluginOptionRow({
        title: t("network.serve"),
        note: ts.funnel ? t("network.serve.funnel") : t("network.serve.note"),
        control: netValue(ts.serveUrl, { href: ts.serveUrl }),
      }),
    );
  }
  return rows;
}

function tailscaleGroup(prefix) {
  const info = net.info;
  const ts = info.tailscale;
  const view = tailscaleView(ts);
  const rows = [tailscaleUseRow(prefix, ts, view)];
  if (!ts.installed) return netGroup(t("network.tailscale.title"), rows);
  // Tailscale's service, next to its switch: Restart and Sign in again (web/machine.js).
  if (typeof machineTailscaleRow === "function") rows.push(machineTailscaleRow(info));

  if (ts.access === "none") {
    rows.push(pluginOptionRow({ title: t("network.operator.title"), note: [t("network.operator.note"), netCommand(`sudo tailscale set --operator=${ts.user}`)] }));
  }
  rows.push(tailscaleServerRow(prefix, info));
  if (info.choice.server === "headscale") rows.push(tailscaleUrlRow(prefix, info));
  const inForce = ts.loggedIn && netChoiceInForce(info);
  // A key serves the next login: Tailscale off and signed in nowhere, or
  // signed in elsewhere than the server chosen.
  if (["off", "daemonDown", "connected"].includes(view) && !inForce) rows.push(tailscaleKeyRow(prefix));
  if (view === "signin") rows.push(tailscaleSigninRow(ts));
  if (view === "connected" && !inForce) {
    rows.push(
      pluginOptionRow({
        title: t("network.switch.title"),
        note: t("network.switch.note", { choice: netServerLabel(info.choice.server, info.choice.headscaleUrl) }),
        control: netButton(t("network.switch.action"), () => void switchTailscaleServer()),
      }),
    );
  }
  if (view === "connected" && ts.self) rows.push(...tailscaleConnectedRows(info));
  if (ts.loggedIn && ["connected", "off"].includes(view)) {
    rows.push(
      pluginOptionRow({
        title: t("network.tailnet"),
        note: ts.tailnet || netServerLabel(ts.server.kind, ts.server.url),
        control: netButton(t("network.logout"), () => void logoutTailscaleNow(), { secondary: true }),
      }),
    );
  }
  // Until when this machine's key holds (web/machine.js).
  if (typeof machineTailscaleKeyRow === "function" && view === "connected") rows.push(machineTailscaleKeyRow(info));
  const group = netGroup(t("network.tailscale.title"), rows);
  // When Tailscale asks for a new sign-in, the group says so first.
  const notice = typeof machineTailscaleNotice === "function" ? machineTailscaleNotice(info) : null;
  if (notice) group.querySelector(".set-card")?.before(notice);
  return group;
}

// ---- The firewall (2026-10-21) ----

function refreshFirewall({ fresh = false } = {}) {
  net.firewallLoading ??= api(`/api/network/firewall${fresh ? "?fresh=1" : ""}`)
    .then((state) => {
      net.firewall = state;
      net.firewallError = "";
    })
    .catch((err) => {
      net.firewallError = err.message;
    })
    .finally(() => {
      net.firewallLoading = null;
      renderNetwork();
    });
  return net.firewallLoading;
}

/** Tailscale carries the page from the Internet once the rules are on: it
 *  must be connected. */
function firewallTailscaleUp() {
  const ts = net.info?.tailscale;
  return Boolean(ts && tailscaleView(ts) === "connected");
}

/** Where to open Allkin through Tailscale: its secure address, else its
 *  address in the network. */
function firewallTailscaleUrl() {
  const ts = net.info?.tailscale;
  if (!ts || !firewallTailscaleUp()) return "";
  if (ts.serveUrl) return ts.serveUrl;
  const ip = ts.self?.ips.find((address) => !address.includes(":"));
  return ip && net.info.listening.host !== "127.0.0.1" ? `http://${ip}:${net.info.listening.port}` : "";
}

/** What stays open, in a sentence. */
function firewallOpenText(lan) {
  return lan ? t("network.firewall.open.lan") : t("network.firewall.open.noLan");
}

/** What the rules do now, read on the machine, and what to know about them. */
function firewallNotes(fw) {
  const notes = [];
  const { choice, live } = fw;
  if (fw.access === "none") notes.push(t("network.firewall.needsRoot"));
  else if (live?.table && choice.mode !== "off") {
    notes.push(choice.mode === "machine" ? t("network.firewall.state.machine") : t("network.firewall.state.allkin", { port: fw.port }));
    notes.push(firewallOpenText(choice.lan));
    if (live.dropped > 0) notes.push(tn("network.firewall.state.dropped", live.dropped, { count: live.dropped.toLocaleString(I18n.locale) }));
    if (fw.boot.how === "boot") notes.push(t("network.firewall.state.boot"));
    else if (fw.boot.how === "allkin") notes.push(t("network.firewall.state.bootAllkin"));
  } else if (live && !live.table && choice.mode === "off") notes.push(t("network.firewall.state.off"));
  if (fw.rolledBack && !fw.pending) {
    notes.push(t("network.firewall.rolledBack", { mode: t(`network.firewall.mode.${fw.rolledBack.choice.mode}`) }));
  }
  if (choice.mode !== "off") {
    if (net.info && !firewallTailscaleUp()) notes.push(t("network.firewall.noTailscale"));
    if (net.info?.tailscale.funnel && net.info.tailscale.serveUrl) notes.push(t("network.firewall.funnel"));
  }
  if (fw.others.length) notes.push(t("network.firewall.others", { names: fw.others.join(", ") }));
  return notes;
}

function firewallRulesRow(prefix, fw) {
  const select = document.createElement("select");
  select.id = `${prefix}-fw-mode`;
  for (const mode of FIREWALL_MODES) select.add(new Option(t(`network.firewall.mode.${mode}`), mode));
  select.value = fw.pending?.choice.mode ?? fw.choice.mode;
  select.disabled = Boolean(net.firewallAction) || Boolean(fw.pending) || fw.access === "none" || fw.nft === false;
  select.addEventListener("change", () => void applyFirewall({ mode: select.value, lan: fw.choice.lan }, "mode"));
  return pluginOptionRow({
    title: t("network.firewall.rules"),
    help: [t("network.firewall.rules.help"), t("network.firewall.rules.help.open"), t("network.firewall.rules.help.trial")],
    note: firewallNotes(fw),
    control: select,
    forId: select.id,
  });
}

function firewallLanRow(prefix, fw) {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = `${prefix}-fw-lan-input`;
  input.checked = fw.choice.lan;
  input.disabled = Boolean(net.firewallAction) || Boolean(fw.pending) || fw.access === "none" || fw.nft === false;
  input.addEventListener("change", () => void applyFirewall({ mode: fw.choice.mode, lan: input.checked }, "lan"));
  const control = pluginSwitch(input);
  // The message of a refusal goes under the switch, not inside it.
  control.id = `${prefix}-fw-lan`;
  return pluginOptionRow({ title: t("network.firewall.lan"), help: t("network.firewall.lan.help"), control, forId: input.id });
}

/** The machine's rules are not those of the choice (taken away by another
 *  command, or left behind): one button puts them back in order. */
function firewallMismatchRow(fw) {
  if (!fw.live || fw.pending) return null;
  const want = fw.choice.mode !== "off";
  if (want === fw.live.table) return null;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = want ? t("network.firewall.mismatch.restore") : t("network.firewall.mismatch.remove");
  button.disabled = Boolean(net.firewallAction);
  button.addEventListener("click", () => void applyFirewall(fw.choice, "mode", { again: true }));
  return pluginOptionRow({
    title: t("network.firewall.mismatch.title"),
    note: want ? t("network.firewall.mismatch.missing") : t("network.firewall.mismatch.stray"),
    control: button,
  });
}

function firewallInstallRow(fw) {
  const canInstall = fw.access === "root" || fw.access === "sudo";
  const notes = [t("network.firewall.install.note")];
  if (!canInstall) notes.push(t("network.firewall.install.manual"));
  let control = null;
  if (canInstall) {
    control = document.createElement("button");
    control.type = "button";
    control.textContent = net.firewallAction === "install" ? t("network.firewall.install.running") : t("network.install");
    control.disabled = Boolean(net.firewallAction);
    control.addEventListener("click", () => void installNftablesNow());
  }
  return pluginOptionRow({ title: t("network.firewall.install.title"), note: notes, control });
}

function firewallGroup(prefix) {
  const fw = net.firewall;
  if (!fw) {
    const note = net.firewallError ? t("network.firewall.loadFailed", { message: net.firewallError }) : t("common.loading");
    return netGroup(t("network.firewall.title"), [pluginOptionRow({ title: t("network.firewall.rules"), note })]);
  }
  const rows = [firewallRulesRow(prefix, fw)];
  if (fw.choice.mode !== "off" && fw.nft !== false) rows.push(firewallLanRow(prefix, fw));
  if (fw.nft === false) rows.push(firewallInstallRow(fw));
  rows.push(firewallMismatchRow(fw));
  return netGroup(t("network.firewall.title"), rows);
}

/** The confirmation's text: what closes, what stays open, what if the page
 *  cannot follow. */
function firewallConfirmText(choice) {
  if (choice.mode === "off") return t("network.firewall.confirm.off.text");
  const parts = [
    choice.mode === "machine" ? t("network.firewall.confirm.machine.text") : t("network.firewall.confirm.allkin.text", { port: net.firewall.port }),
    firewallOpenText(choice.lan),
  ];
  if (!firewallTailscaleUp()) parts.push(t("network.firewall.noTailscale"));
  parts.push(t("network.firewall.confirm.trial"));
  return parts.join("\n\n");
}

/** Sends the confirmation the server waits for — from a new connection, the
 *  server closed the others. null when it does not get through. */
async function confirmFirewallNow(token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FIREWALL_CONFIRM_WAIT_MS);
  try {
    return await api("/api/network/firewall/confirm", { method: "POST", body: JSON.stringify({ token }), signal: controller.signal });
  } catch (err) {
    // The server answered (too late, the change was taken back): its words.
    if (err.status) showToast(err.message, "ko");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Applies a choice of the firewall, after a confirmation. A choice that
 * would cut this very page off is not tried: the message goes under its
 * control. Closing something is a trial the page confirms at once; when the
 * confirmation does not get through, the server takes the rules back by
 * itself, and the panel reads the outcome once it can.
 */
async function applyFirewall(choice, field, { again = false } = {}) {
  const fw = net.firewall;
  net.firewallFieldError = { field: "", message: "" };
  if (!again && choice.mode === fw.choice.mode && choice.lan === fw.choice.lan) return;
  if (choice.mode !== "off" && fw.cuts[choice.mode][choice.lan ? "lan" : "noLan"]) {
    const url = firewallTailscaleUrl();
    let message;
    if (fw.path.via === "lan" && !choice.lan) message = t("network.firewall.wouldCut.lan");
    else message = url ? t("network.firewall.wouldCut.url", { url }) : t("network.firewall.wouldCut.noTailscale");
    net.firewallFieldError = { field, message };
    renderNetwork();
    return;
  }
  const ok = await appConfirm({
    title: t(`network.firewall.confirm.${choice.mode}.title`),
    text: firewallConfirmText(choice),
    okLabel: choice.mode === "off" ? t("network.firewall.confirm.off.ok") : t("network.firewall.apply"),
  });
  if (!ok) {
    renderNetwork();
    return;
  }
  net.firewallAction = "apply";
  renderNetwork();
  try {
    const answer = await api("/api/network/firewall", { method: "PUT", body: JSON.stringify(choice) });
    net.firewall = answer.firewall;
    if (!answer.pending) {
      showToast(t("network.firewall.toast.off"));
      return;
    }
    net.firewallAction = "confirm";
    renderNetwork();
    const confirmed = await confirmFirewallNow(answer.pending.token);
    if (confirmed) {
      net.firewall = confirmed.firewall;
      showToast(choice.mode === "machine" ? t("network.firewall.toast.machine") : t("network.firewall.toast.allkin"));
    } else {
      showToast(t("network.firewall.toast.unconfirmed"), "ko");
      // Read again once the server has taken the rules back.
      setTimeout(() => void refreshFirewall({ fresh: true }), new Date(answer.pending.deadline).getTime() - Date.now() + 3000);
    }
  } catch (err) {
    if (err.code === "would-cut") net.firewallFieldError = { field, message: err.message };
    else showToast(err.message, "ko");
  } finally {
    net.firewallAction = "";
    renderNetwork();
  }
}

async function installNftablesNow() {
  const ok = await appConfirm({
    title: t("network.firewall.install.confirm.title"),
    text: t("network.firewall.install.confirm.text"),
    okLabel: t("network.install"),
  });
  if (!ok) return;
  net.firewallAction = "install";
  renderNetwork();
  try {
    const answer = await api("/api/network/firewall/install", { method: "POST" });
    net.firewall = answer.firewall;
    showToast(t("network.firewall.install.done"));
  } catch (err) {
    showToast(err.message, "ko");
  } finally {
    net.firewallAction = "";
    renderNetwork();
  }
}

function networkGroups(prefix) {
  if (!net.info) {
    const status = document.createElement("p");
    status.className = "net-status";
    status.textContent = net.error ? t("network.loadFailed", { message: net.error }) : t("common.loading");
    return [status];
  }
  return [machineGroup(), outsideGroup(), tailscaleGroup(prefix), firewallGroup(prefix)];
}

/** Draws the panel wherever it is shown. A field being typed in gets back
 *  its focus and its caret: the state is read again every two seconds while
 *  a login waits. */
function renderNetwork() {
  for (const { id, prefix } of NETWORK_PANELS) {
    const container = document.getElementById(id);
    const shown = id === "network-modal-panel" ? networkModalOpen() : networkSectionShown();
    if (!container || !shown) continue;
    const active = document.activeElement;
    const focusId = active && container.contains(active) ? active.id : "";
    const caret = focusId && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
    container.replaceChildren(...networkGroups(prefix));
    for (const [field, message] of Object.entries(net.fieldErrors)) {
      if (message) setFieldError(document.getElementById(`${prefix}-ts-${field}`), message);
    }
    const fwError = net.firewallFieldError;
    if (fwError.message) setFieldError(document.getElementById(`${prefix}-fw-${fwError.field}`), fwError.message);
    if (!focusId) continue;
    const again = document.getElementById(focusId);
    if (!again || again.disabled) continue;
    again.focus();
    if (caret) {
      try {
        again.setSelectionRange(caret[0], caret[1]);
      } catch {
        // Not a text field.
      }
    }
  }
}

// ---- What the user does ----

/** The sentences added to a confirmation when the page itself comes through
 *  Tailscale (what is about to happen cuts it off), and when the firewall
 *  leaves Tailscale the only way in from the Internet. */
function netCutWarning(text) {
  const parts = [text];
  if (net.info?.viaTailscale) parts.push(t("network.cutWarning"));
  if (firewallOn()) parts.push(t("network.firewall.tailscaleWarning"));
  return parts.join("\n\n");
}

/** Allkin's firewall closes something to the Internet. */
function firewallOn() {
  return Boolean(net.firewall && net.firewall.choice.mode !== "off");
}

async function saveNetworkChoice(patch) {
  try {
    const saved = await api("/api/network/choice", { method: "PUT", body: JSON.stringify(patch) });
    net.info.choice = { ...net.info.choice, ...saved };
    if ("headscaleUrl" in patch) net.draft.headscaleUrl = null;
    showToast(t("common.saved"));
  } catch (err) {
    if (err.code === "invalid-url") net.fieldErrors.url = err.message;
    else showToast(t("common.notSaved", { error: err.message }), "error");
  }
  renderNetwork();
}

async function connectTailscaleNow() {
  const choice = net.info.choice;
  const headscaleUrl = (net.draft.headscaleUrl ?? choice.headscaleUrl ?? "").trim();
  if (choice.server === "headscale" && !headscaleUrl) {
    net.fieldErrors.url = t("network.headscale.url.required");
    renderNetwork();
    return;
  }
  net.action = "connect";
  renderNetwork();
  try {
    const authKey = net.draft.authKey.trim();
    const answer = await api("/api/network/tailscale/connect", {
      method: "POST",
      body: JSON.stringify({ server: choice.server, headscaleUrl, ...(authKey ? { authKey } : {}) }),
    });
    net.info = answer.network;
    net.draft = { headscaleUrl: null, authKey: "" };
    if (answer.result.status === "running") showToast(t("network.toast.connected"));
    else if (answer.result.status === "signin") showToast(t("network.toast.signin"));
  } catch (err) {
    if (err.code === "invalid-url") net.fieldErrors.url = err.message;
    else if (err.code === "invalid-key") net.fieldErrors.key = err.message;
    else showToast(err.message, "ko");
  } finally {
    net.action = "";
    renderNetwork();
    void refreshNetwork();
  }
}

async function tailscaleAction(action, done) {
  net.action = action;
  renderNetwork();
  try {
    const answer = await api(`/api/network/tailscale/${action}`, { method: "POST" });
    net.info = answer.network;
    done();
  } catch (err) {
    showToast(err.message, "ko");
  } finally {
    net.action = "";
    renderNetwork();
    scheduleNetworkPoll();
  }
}

/** While the firewall closes the Internet, a connected Tailscale is the way in
 *  that remains: it is neither turned off, nor left, nor moved to another
 *  network (the owner's rule, 2026-10-21; the server refuses it too). The
 *  firewall is opened first. */
function keptByFirewall() {
  if (!firewallOn() || tailscaleView(net.info.tailscale) !== "connected") return false;
  showToast(t("network.tailscale.keptByFirewall"), "ko");
  renderNetwork();
  return true;
}

async function turnTailscaleOff() {
  if (keptByFirewall()) return;
  // Waiting for a sign-in: off cancels it, nothing to confirm.
  const connected = tailscaleView(net.info.tailscale) === "connected";
  if (connected && net.info.viaTailscale) {
    const ok = await appConfirm({
      title: t("network.off.confirm.title"),
      text: t("network.off.confirm.text"),
      okLabel: t("network.off.confirm.ok"),
      danger: true,
    });
    if (!ok) {
      renderNetwork();
      return;
    }
  }
  await tailscaleAction("disconnect", () => showToast(t("network.toast.off")));
}

async function switchTailscaleServer() {
  if (keptByFirewall()) return;
  const choice = net.info.choice;
  const ok = await appConfirm({
    title: t("network.switch.confirm.title"),
    text: netCutWarning(t("network.switch.confirm.text", { choice: netServerLabel(choice.server, choice.headscaleUrl) })),
    okLabel: t("network.switch.action"),
  });
  if (ok) await connectTailscaleNow();
}

async function logoutTailscaleNow() {
  if (keptByFirewall()) return;
  const ts = net.info.tailscale;
  const ok = await appConfirm({
    title: t("network.logout.confirm.title"),
    text: netCutWarning(t("network.logout.confirm.text", { network: ts.tailnet || netServerLabel(ts.server.kind, ts.server.url) })),
    okLabel: t("network.logout"),
    danger: true,
  });
  if (ok) await tailscaleAction("logout", () => showToast(t("network.toast.loggedOut")));
}

async function installTailscaleNow() {
  const ok = await appConfirm({
    title: t("network.install.confirm.title"),
    text: t("network.install.confirm.text"),
    okLabel: t("network.install"),
  });
  if (!ok) return;
  net.installing = true;
  await tailscaleAction("install", () => {});
}

// ---- Where it opens ----

function openNetworkModal() {
  el("network-modal").classList.remove("hidden");
  renderNetwork();
  void refreshNetwork({ outside: true });
  void refreshFirewall();
}

function closeNetworkModal() {
  el("network-modal").classList.add("hidden");
  scheduleNetworkPoll();
}

/** Settings › Network and SSH is shown (switchSettingsSection, app.js). */
function showNetworkSection() {
  renderNetwork();
  void refreshNetwork({ outside: true });
  void refreshFirewall();
}

// The button of the tab bar opens the Network bubble (web/bubbles.js), whose
// foot opens this window.
el("netm-close").addEventListener("click", closeNetworkModal);
el("network-modal").addEventListener("mousedown", (e) => {
  if (e.target === el("network-modal")) closeNetworkModal();
});
// Escape closes it — unless a confirmation or a help bubble is in front.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && networkModalOpen() && !helpOwner && el("app-dialog").classList.contains("hidden")) closeNetworkModal();
});
