/* ===========================================================================
   Settings › Network and SSH (2026-10-21) — server: src/server/ssh-routes.ts (the routes),
   src/ssh-server.ts (the server and the keys), src/allkin-system-helper.ts
   (what needs root).

   Three groups. The SSH server: whether it runs, and the command that opens
   a session on this machine. Its settings — port, passwords, root —, written
   as root in a file of Allkin's own, checked by sshd before the server reads
   them again: a choice applies once confirmed, a port when its field is
   left. A new port is ADDED (2026-11-12): the old one stays open, on a row
   of its own, until the user closes it after trying the new one. And no
   change takes away the last way into the account (`lastWayIn`, judged by
   the server, which refuses with the code "last-way-in"). The keys allowed to sign in as Allkin's user: one row each with its
   bin, a field to paste one, and a new pair made here, its private half
   shown once in a window (#ssh-key-modal) to download or copy — the server
   keeps nothing of it.

   Loaded after network.js, whose small parts it uses (netGroup, netValue,
   netCommand, netBadge, netDim).
   =========================================================================== */

const ssh = {
  /** GET /api/ssh. */
  state: null,
  error: "",
  loading: null,
  /** The change under way: "settings", "add", "remove", "generate". */
  action: "",
  /** The public key being pasted: kept across redraws. */
  draftKey: "",
  /** The messages under the fields, kept across redraws. */
  fieldErrors: { port: "", password: "", root: "", key: "" },
  /** The pair made last, while its window is open: { privateKey, fileName, key, saved }. */
  generated: null,
};

function sshSectionShown() {
  // The page "Network and SSH" — and the search of the Settings, once used.
  return settingsModalOpen() && (currentSettingsSection === "network" || settingsSearchWarm);
}

function refreshSsh({ fresh = false } = {}) {
  ssh.loading ??= api(`/api/ssh${fresh ? "?fresh=1" : ""}`)
    .then((state) => {
      ssh.state = state;
      ssh.error = "";
    })
    .catch((err) => {
      ssh.error = err.message;
    })
    .finally(() => {
      ssh.loading = null;
      renderSsh();
    });
  return ssh.loading;
}

// ---- Small parts ----

/** Where to reach the machine: by Tailscale first (it goes everywhere, and
 *  the firewall leaves it open), else on the local network, else its name. */
function sshAddresses(state) {
  const { tailscale, lan, hostname } = state.addresses;
  return [tailscale && { address: tailscale, kind: "tailscale" }, lan && { address: lan, kind: "lan" }, { address: hostname, kind: "name" }].filter(Boolean);
}

/** The port to sign in on: the one chosen from Allkin when the server
 *  listens on it, else the first one it listens on. */
function sshPort(state) {
  const { port } = state.managed;
  if (port && (!state.effective || state.effective.ports.includes(port))) return port;
  return state.effective?.ports[0] ?? 22;
}

/** The command that opens a session, with a key file or without. */
function sshCommand(state, address, identity = "") {
  const port = sshPort(state);
  return ["ssh", identity ? `-i ${identity}` : "", port !== 22 ? `-p ${port}` : "", `${state.user}@${address}`].filter(Boolean).join(" ");
}

function sshKeyLabel(key) {
  const kind = { "ssh-ed25519": "Ed25519", "ssh-rsa": "RSA", "sk-ssh-ed25519@openssh.com": "Ed25519-SK", "sk-ecdsa-sha2-nistp256@openssh.com": "ECDSA-SK" }[key.type] ?? key.type.replace(/^ecdsa-sha2-nistp/, "ECDSA P-");
  return key.bits ? `${kind} ${key.bits}` : kind;
}

/** A row that only warns: its note, without a title or a control. */
function sshWarning(text) {
  const row = pluginOptionRow({ title: "", note: text });
  row.querySelector(".option-title").remove();
  row.querySelector(".option-note").classList.add("option-warning");
  return row;
}

// ---- The groups ----

function sshServerGroup(state) {
  let badge;
  const notes = [];
  if (!state.installed) {
    badge = netBadge(t("ssh.server.notInstalled"), "stopped");
    notes.push(t("ssh.server.notInstalled.note"));
  } else if (state.service?.active) badge = netBadge(t("ssh.server.active"), "connected");
  else if (state.service?.socketActive) {
    badge = netBadge(t("ssh.server.ready"), "connected");
    notes.push(t("ssh.server.ready.note"));
  } else if (state.service) badge = netBadge(t("ssh.server.stopped"), "stopped");
  else badge = netBadge(t("ssh.server.installed"), "stopped");
  if (state.effective) notes.push(tn("ssh.server.ports", state.effective.ports.length, { ports: state.effective.ports.join(", ") }));
  if (state.error) notes.push(t("ssh.server.error", { detail: state.error }));
  const rows = [pluginOptionRow({ title: t("ssh.server.state"), help: t("ssh.server.state.help"), note: notes, control: badge })];
  if (state.installed) {
    const [first, ...others] = sshAddresses(state);
    const otherNotes = others.map((entry) => t(`ssh.connect.${entry.kind}`, { command: sshCommand(state, entry.address) }));
    rows.push(
      pluginOptionRow({
        title: t("ssh.connect.title"),
        help: t("ssh.connect.help"),
        note: [netCommand(sshCommand(state, first.address)), ...otherNotes],
      }),
    );
  }
  return netGroup(t("ssh.server.title"), rows);
}

/** The ports of before a change of port, still open: the command to try the
 *  new one with, and the button that closes them. */
function sshOldPortsRow(state, kept, busy) {
  const close = document.createElement("button");
  close.type = "button";
  close.className = "secondary";
  close.textContent = tn("ssh.port.old.close", kept.length);
  close.disabled = busy;
  close.addEventListener("click", () => void closeSshOldPorts());
  const [first] = sshAddresses(state);
  return pluginOptionRow({
    title: tn("ssh.port.old", kept.length, { ports: kept.join(", ") }),
    note: [t("ssh.port.old.note"), netCommand(sshCommand(state, first.address)), t("ssh.port.old.firewall", { port: sshPort(state) })],
    control: close,
  });
}

function sshSettingsGroup(state) {
  const rows = [];
  if (state.access === "none") {
    rows.push(pluginOptionRow({ title: t("ssh.settings.locked"), note: t("ssh.settings.needsRoot") }));
    return netGroup(t("ssh.settings.title"), rows);
  }
  if (!state.effective) {
    rows.push(pluginOptionRow({ title: t("ssh.settings.locked"), note: state.error ? t("ssh.server.error", { detail: state.error }) : t("ssh.settings.unreadable") }));
    return netGroup(t("ssh.settings.title"), rows);
  }
  const busy = Boolean(ssh.action);

  const port = document.createElement("input");
  port.type = "number";
  port.id = "setssh-port";
  port.min = "1";
  port.max = "65535";
  port.value = String(sshPort(state));
  port.disabled = busy;
  port.addEventListener("input", () => (ssh.fieldErrors.port = ""));
  // A number typed is applied when its field is left (the rule of the settings).
  port.addEventListener("change", () => void changeSshPort(port));
  rows.push(pluginOptionRow({ title: t("ssh.port"), help: t("ssh.port.help"), control: port, forId: port.id }));
  const kept = state.managed.keepPorts ?? [];
  if (kept.length) rows.push(sshOldPortsRow(state, kept, busy));

  const password = document.createElement("input");
  password.type = "checkbox";
  password.id = "setssh-password";
  password.checked = state.effective.password;
  password.disabled = busy;
  password.addEventListener("change", () => void changeSshPassword(password.checked));
  // A message about the switch goes under the switch whole, not inside it.
  const passwordSwitch = pluginSwitch(password);
  passwordSwitch.id = "setssh-password-switch";
  // Passwords taken by the server, none on the account: not a way in.
  const noPassword = state.effective.password && state.accountPassword === false ? t("ssh.password.noAccountPassword", { user: state.user }) : "";
  rows.push(pluginOptionRow({ title: t("ssh.password"), help: t("ssh.password.help"), note: noPassword, control: passwordSwitch, forId: password.id }));

  const root = document.createElement("select");
  root.id = "setssh-root";
  for (const value of ["no", "prohibit-password", "yes"]) root.add(new Option(t(`ssh.root.${value}`), value));
  if (state.effective.root === "forced-commands-only") {
    const forced = new Option(t("ssh.root.forced"), "forced-commands-only");
    forced.disabled = true;
    root.add(forced);
  }
  root.value = state.effective.root;
  root.disabled = busy;
  root.addEventListener("change", () => void changeSshRoot(root));
  rows.push(pluginOptionRow({ title: t("ssh.root"), help: t("ssh.root.help"), control: root, forId: root.id }));

  if (!state.readsDropIns) rows.push(sshWarning(t("ssh.settings.noDropIns")));
  else if (!state.holds) rows.push(sshWarning(t("ssh.settings.notHeld")));
  return netGroup(t("ssh.settings.title"), rows);
}

function sshKeyRow(state, key) {
  const notes = [`${sshKeyLabel(key)} · ${key.fingerprint}`];
  if (key.options) notes.push(t("ssh.keys.options"));
  const trash = document.createElement("button");
  trash.type = "button";
  trash.className = "cron-row-trash ssh-key-delete";
  trash.title = t("ssh.keys.remove");
  trash.setAttribute("aria-label", t("ssh.keys.remove.named", { name: key.comment || key.fingerprint }));
  trash.innerHTML = ICON_TRASH;
  trash.disabled = Boolean(ssh.action) || !state.keysManaged;
  trash.addEventListener("click", () => void removeSshKeyNow(key));
  const title = document.createElement("span");
  title.className = key.comment ? "" : "net-dim";
  title.textContent = key.comment || t("ssh.keys.noComment");
  return pluginOptionRow({ title, note: notes, control: trash });
}

function sshKeysGroup(state) {
  const rows = state.keys.map((key) => sshKeyRow(state, key));
  if (!state.keys.length) rows.push(pluginOptionRow({ title: t("ssh.keys.none"), note: t("ssh.keys.none.note") }));
  if (!state.keysManaged) rows.push(sshWarning(t("ssh.keys.elsewhere", { path: state.keysFile })));
  if (state.looseModes) rows.push(sshWarning(t("ssh.keys.looseModes")));

  const input = document.createElement("input");
  input.type = "text";
  input.id = "setssh-key";
  input.className = "mono";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.placeholder = t("ssh.keys.add.placeholder");
  input.value = ssh.draftKey;
  input.disabled = Boolean(ssh.action) || !state.keysManaged;
  input.addEventListener("input", () => {
    ssh.draftKey = input.value;
    ssh.fieldErrors.key = "";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void addSshKeyNow();
    }
  });
  const add = document.createElement("button");
  add.type = "button";
  add.className = "secondary";
  add.textContent = t("common.add");
  add.disabled = input.disabled;
  add.addEventListener("click", () => void addSshKeyNow());
  const field = document.createElement("span");
  field.className = "ssh-key-add";
  field.append(input, add);
  rows.push(pluginOptionRow({ title: t("ssh.keys.add"), help: t("ssh.keys.add.help"), control: field }));

  const generate = document.createElement("button");
  generate.type = "button";
  generate.className = "secondary";
  generate.textContent = t("ssh.generate.open");
  generate.disabled = Boolean(ssh.action) || !state.keysManaged;
  generate.addEventListener("click", openSshKeyModal);
  rows.push(pluginOptionRow({ title: t("ssh.generate.title"), help: t("ssh.generate.help"), control: generate }));
  return netGroup(t("ssh.keys.title", { user: state.user }), rows);
}

/** Draws the section. A field being typed in gets back its focus and its
 *  caret. */
function renderSsh() {
  const container = document.getElementById("settings-ssh-panel");
  if (!container || !sshSectionShown()) return;
  const active = document.activeElement;
  const focusId = active && container.contains(active) ? active.id : "";
  const caret = focusId && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  if (!ssh.state) {
    const status = document.createElement("p");
    status.className = "net-status";
    status.textContent = ssh.error ? t("ssh.loadFailed", { message: ssh.error }) : t("common.loading");
    container.replaceChildren(status);
    return;
  }
  const groups = [sshServerGroup(ssh.state)];
  if (ssh.state.installed) groups.push(sshSettingsGroup(ssh.state));
  groups.push(sshKeysGroup(ssh.state));
  container.replaceChildren(...groups);
  for (const [field, message] of Object.entries(ssh.fieldErrors)) {
    if (message) setFieldError(document.getElementById(field === "password" ? "setssh-password-switch" : `setssh-${field}`), message);
  }
  if (!focusId) return;
  const again = document.getElementById(focusId);
  if (!again || again.disabled) return;
  again.focus();
  if (caret) {
    try {
      again.setSelectionRange(caret[0], caret[1]);
    } catch {
      // Not a text field.
    }
  }
}

// ---- What the user does ----

/** The refusals that are about the setting sent: shown under its field. */
const SSH_FIELD_REFUSALS = ["refused", "last-way-in", "port-busy", "server-silent"];

/** Sends settings of the server; `field` takes a refusal under it. */
async function saveSshSettings(patch, field) {
  ssh.action = "settings";
  renderSsh();
  try {
    const answer = await api("/api/ssh/settings", { method: "PUT", body: JSON.stringify(patch) });
    ssh.state = answer.ssh;
    const later = answer.reloaded === "none" || answer.reloaded === "manual";
    if (later) showToast(t("ssh.toast.savedLater"));
    else if (patch.closeOldPorts) showToast(t("ssh.toast.oldClosed", { port: sshPort(answer.ssh) }));
    else if (patch.port !== undefined && answer.keptPorts?.length) showToast(t("ssh.toast.portAdded", { port: patch.port }));
    else showToast(t("ssh.toast.saved"));
  } catch (err) {
    if (SSH_FIELD_REFUSALS.includes(err.code) && field) ssh.fieldErrors[field] = err.message;
    else showToast(err.message, "ko");
  } finally {
    ssh.action = "";
    renderSsh();
  }
}

async function changeSshPort(input) {
  const value = Number(input.value);
  const current = sshPort(ssh.state);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    ssh.fieldErrors.port = t("ssh.port.invalid");
    renderSsh();
    return;
  }
  if (value === current) return;
  const ok = await appConfirm({
    title: t("ssh.port.confirm.title"),
    text: t("ssh.port.confirm.text", { port: value }),
    okLabel: t("ssh.port.confirm.ok"),
  });
  if (!ok) {
    renderSsh();
    return;
  }
  await saveSshSettings({ port: value }, "port");
}

/** Closes the ports of before a change of port, once the new one worked. */
async function closeSshOldPorts() {
  const state = ssh.state;
  const kept = state.managed.keepPorts ?? [];
  if (!kept.length) return;
  const ok = await appConfirm({
    title: tn("ssh.port.old.confirm.title", kept.length, { ports: kept.join(", ") }),
    text: t("ssh.port.old.confirm.text", { port: sshPort(state) }),
    okLabel: t("ssh.port.old.confirm.ok"),
    danger: true,
  });
  if (!ok) return;
  await saveSshSettings({ closeOldPorts: true }, "port");
}

async function changeSshPassword(on) {
  const state = ssh.state;
  ssh.fieldErrors.password = "";
  // The password is the one way in left: the server would refuse; said at once.
  if (!on && state.lastWayIn === "password") {
    ssh.fieldErrors.password = t("ssh.password.lastWay", { user: state.user });
    renderSsh();
    return;
  }
  const noKey = state.keys.length === 0;
  const ok = await appConfirm(
    on
      ? { title: t("ssh.password.on.title"), text: t("ssh.password.on.text"), okLabel: t("ssh.password.on.ok"), danger: true }
      : {
          title: t("ssh.password.off.title"),
          text: [noKey ? t("ssh.password.off.noKey", { user: state.user }) : t("ssh.password.off.text"), t("ssh.sessionsStay")].join("\n\n"),
          okLabel: t("ssh.password.off.ok"),
          danger: noKey,
        },
  );
  if (!ok) {
    renderSsh();
    return;
  }
  await saveSshSettings({ password: on }, "password");
}

async function changeSshRoot(select) {
  const value = select.value;
  if (value === "yes") {
    const ok = await appConfirm({ title: t("ssh.root.yes.title"), text: t("ssh.root.yes.text"), okLabel: t("ssh.root.yes.ok"), danger: true });
    if (!ok) {
      renderSsh();
      return;
    }
  }
  await saveSshSettings({ root: value }, "root");
}

async function addSshKeyNow() {
  const line = ssh.draftKey.trim();
  if (!line) {
    ssh.fieldErrors.key = t("ssh.keys.add.required");
    renderSsh();
    return;
  }
  ssh.action = "add";
  renderSsh();
  try {
    const answer = await api("/api/ssh/keys", { method: "POST", body: JSON.stringify({ key: line }) });
    ssh.state = answer.ssh;
    ssh.draftKey = "";
    showToast(t("ssh.toast.added"));
  } catch (err) {
    if (err.code === "invalid-key" || err.code === "duplicate-key") ssh.fieldErrors.key = err.message;
    else showToast(err.message, "ko");
  } finally {
    ssh.action = "";
    renderSsh();
  }
}

async function removeSshKeyNow(key) {
  const state = ssh.state;
  const name = key.comment || key.fingerprint;
  // The last key, and the keys are the one way in left: the server would refuse.
  if (state.keys.length === 1 && state.lastWayIn === "keys") {
    showToast(t("ssh.keys.remove.lastWay", { user: state.user }), "ko");
    return;
  }
  const last = state.keys.length === 1 && state.effective && !state.effective.password;
  const ok = await appConfirm({
    title: t("ssh.keys.remove.title"),
    text: [t("ssh.keys.remove.text", { name, user: state.user }), ...(last ? [t("ssh.keys.remove.last", { user: state.user })] : [])].join("\n\n"),
    okLabel: t("ssh.keys.remove"),
    danger: true,
  });
  if (!ok) return;
  ssh.action = "remove";
  renderSsh();
  try {
    const answer = await api(`/api/ssh/keys?fingerprint=${encodeURIComponent(key.fingerprint)}`, { method: "DELETE" });
    ssh.state = answer.ssh;
    showToast(t("ssh.toast.removed"));
  } catch (err) {
    showToast(err.message, "ko");
  } finally {
    ssh.action = "";
    renderSsh();
  }
}

// ---- The window of a new pair ----

function sshKeyModalOpen() {
  return !el("ssh-key-modal").classList.contains("hidden");
}

function sshFootButton(label, onClick, { secondary = false, cancel = false } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = [secondary ? "secondary" : "", cancel ? "modal-cancel" : ""].filter(Boolean).join(" ");
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

/** First step: the name of the key — what the list will show. */
function renderSshKeyAsk() {
  const input = document.createElement("input");
  input.type = "text";
  input.id = "sshk-comment";
  input.maxLength = 100;
  input.autocomplete = "off";
  input.placeholder = t("ssh.generate.name.placeholder");
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void generateSshKeyNow(input.value);
    }
  });
  const card = document.createElement("div");
  card.className = "set-card set-card--list";
  card.append(pluginOptionRow({ title: t("ssh.generate.name"), help: t("ssh.generate.name.help"), control: input, forId: input.id }));
  const intro = document.createElement("p");
  intro.className = "sshk-intro";
  intro.textContent = t("ssh.generate.intro", { user: ssh.state.user });
  el("sshk-body").replaceChildren(intro, card);
  const create = sshFootButton(ssh.action === "generate" ? t("ssh.generate.running") : t("ssh.generate.create"), () => void generateSshKeyNow(input.value));
  create.disabled = ssh.action === "generate";
  el("sshk-foot").replaceChildren(sshFootButton(t("common.cancel"), closeSshKeyModal, { secondary: true, cancel: true }), create);
  requestAnimationFrame(() => input.focus());
}

function saveSshPrivateKey() {
  const { privateKey, fileName } = ssh.generated;
  const url = URL.createObjectURL(new Blob([privateKey], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  ssh.generated.saved = true;
}

/** Second step: the private half, once — to download or copy — and how to
 *  use it. */
function renderSshKeyResult() {
  const { privateKey, fileName, key } = ssh.generated;
  const state = ssh.state;
  const file = `~/.ssh/${fileName}`;
  const once = document.createElement("p");
  once.className = "sshk-once";
  once.textContent = t("ssh.generate.once");
  const pre = document.createElement("pre");
  pre.className = "sshk-private";
  pre.textContent = privateKey;
  const download = sshFootButton(t("ssh.generate.download"), saveSshPrivateKey);
  const copy = sshFootButton(t("common.copy"), async () => {
    if (await copyToClipboard(copy, privateKey)) ssh.generated.saved = true;
    else showToast(t("network.copyFailed"), "ko");
  }, { secondary: true });
  const actions = document.createElement("div");
  actions.className = "sshk-actions";
  actions.append(download, copy);
  const card = document.createElement("div");
  card.className = "set-card set-card--list";
  const [first] = sshAddresses(state);
  card.append(
    pluginOptionRow({ title: t("ssh.generate.allowed"), note: `${key.comment} · ${key.fingerprint}` }),
    pluginOptionRow({ title: t("ssh.generate.use"), note: [t("ssh.generate.use.note", { file }), netCommand(`chmod 600 ${file}`), netCommand(sshCommand(state, first.address, file))] }),
    pluginOptionRow({ title: t("ssh.generate.passphrase"), note: [t("ssh.generate.passphrase.note"), netCommand(`ssh-keygen -p -f ${file}`)] }),
  );
  el("sshk-body").replaceChildren(once, pre, actions, card);
  el("sshk-foot").replaceChildren(sshFootButton(t("ssh.generate.done"), closeSshKeyModal));
}

function openSshKeyModal() {
  ssh.generated = null;
  el("ssh-key-modal").classList.remove("hidden");
  renderSshKeyAsk();
}

async function generateSshKeyNow(comment) {
  if (ssh.action) return;
  ssh.action = "generate";
  renderSshKeyAsk();
  renderSsh();
  try {
    const answer = await api("/api/ssh/keys/generate", { method: "POST", body: JSON.stringify({ comment: comment.trim() }) });
    ssh.state = answer.ssh;
    ssh.generated = { privateKey: answer.privateKey, fileName: answer.fileName, key: answer.key, saved: false };
    ssh.action = "";
    renderSshKeyResult();
  } catch (err) {
    ssh.action = "";
    showToast(err.message, "ko");
    renderSshKeyAsk();
  } finally {
    renderSsh();
  }
}

/** Closing forgets the private half: once neither downloaded nor copied, it
 *  is lost — asked first. */
async function closeSshKeyModal() {
  if (ssh.action === "generate") return;
  if (ssh.generated && !ssh.generated.saved) {
    const ok = await appConfirm({ title: t("ssh.generate.lost.title"), text: t("ssh.generate.lost.text"), okLabel: t("ssh.generate.lost.ok"), danger: true });
    if (!ok) return;
  }
  ssh.generated = null;
  el("sshk-body").replaceChildren();
  el("ssh-key-modal").classList.add("hidden");
}

// ---- Where it opens ----

/** Settings › Network and SSH is shown (switchSettingsSection, app.js). */
function showSshSection() {
  renderSsh();
  void refreshSsh();
}

onModalDismiss(el("ssh-key-modal"), () => void closeSshKeyModal());
el("ssh-key-modal").addEventListener("mousedown", (e) => {
  if (e.target === el("ssh-key-modal")) void closeSshKeyModal();
});
// Escape closes it — unless a confirmation or a help bubble is in front; the
// settings under it stay open.
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key !== "Escape" || !sshKeyModalOpen() || helpOwner || !el("app-dialog").classList.contains("hidden")) return;
    e.stopPropagation();
    void closeSshKeyModal();
  },
  true,
);
