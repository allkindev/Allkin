/* ===========================================================================
   The windows of the tab bar's tools (2026-10-21, reshaped on 2026-10-28).

   Three tools of the tab bar open a small window under their button:
     · Missions — the missions in progress (a click opens one), a new one,
       and the way to the history (the Missions window, on the sent ones);
     · Folders — the shared folder, the private one (~/private, out of reach
       of the agents: src/private-dir.ts), Allkin's own (~/.allkin) and the
       folder of each agent;
     · Network — the machine's name, its public address (green when Allkin
       answers from the Internet, red when it does not, checked again on
       demand), its local one, Tailscale, and the rules of Allkin's firewall.
   Bubbles of their own (style B) from 2026-10-21;
   since 2026-10-28 they take the style of the System window, at the owner's
   request: the same window under its button (openAnchoredWindow, app.js),
   an entry per line — its icon, its name, a pill at its right, the rest in
   its tooltip —, two columns for the folders, and the actions in a row under
   a rule. It shows, it switches nothing: Tailscale and the firewall are
   changed in the Network window only — Tailscale never from here (the
   owner's rule: while the firewall closes the Internet, it is the way in).
   Ctrl+J still opens the Missions window.

   Loaded after app.js and network.js, whose helpers it uses.
   =========================================================================== */

const HB_BUTTONS = { missions: "missions-btn", folders: "header-share-btn", network: "header-network-btn" };

/** Phosphor glyphs, light weight. */
const HB_GLYPHS = {
  plus: "M222,128a6,6,0,0,1-6,6H134v82a6,6,0,0,1-12,0V134H40a6,6,0,0,1,0-12h82V40a6,6,0,0,1,12,0v82h82A6,6,0,0,1,222,128Z",
  history: "M134,80v44.6l37.09,22.25a6,6,0,0,1-6.18,10.3l-40-24A6,6,0,0,1,122,128V80a6,6,0,0,1,12,0Zm-6-46A93.4,93.4,0,0,0,61.51,61.56c-8.58,8.68-16,17-23.51,25.8V64a6,6,0,0,0-12,0v40a6,6,0,0,0,6,6H72a6,6,0,0,0,0-12H44.73C52.86,88.29,60.79,79.35,70,70a82,82,0,1,1,1.7,117.62,6,6,0,1,0-8.24,8.72A94,94,0,1,0,128,34Z",
  caret: "M180.24,132.24l-80,80a6,6,0,0,1-8.48-8.48L167.51,128,91.76,52.24a6,6,0,0,1,8.48-8.48l80,80A6,6,0,0,1,180.24,132.24Z",
  folder: "M216,74H130L101.73,52.8a14,14,0,0,0-8.4-2.8H40A14,14,0,0,0,26,64V200a14,14,0,0,0,14,14H216.89A13.12,13.12,0,0,0,230,200.89V88A14,14,0,0,0,216,74Zm2,126.89a1.11,1.11,0,0,1-1.11,1.11H40a2,2,0,0,1-2-2V64a2,2,0,0,1,2-2H93.33a2,2,0,0,1,1.2.4L124.4,84.8A6,6,0,0,0,128,86h88a2,2,0,0,1,2,2Z",
  folderLock: "M224,162H214v-6a26,26,0,0,0-52,0v6H152a6,6,0,0,0-6,6v40a6,6,0,0,0,6,6h72a6,6,0,0,0,6-6V168A6,6,0,0,0,224,162Zm-50-6a14,14,0,0,1,28,0v6H174Zm44,46H158V174h60ZM216,74H130.49l-27.9-27.9a13.94,13.94,0,0,0-9.9-4.1H40A14,14,0,0,0,26,56V200.62A13.39,13.39,0,0,0,39.38,214h73.18a6,6,0,0,0,0-12H39.38A1.4,1.4,0,0,1,38,200.62V86H216a2,2,0,0,1,2,2v16a6,6,0,0,0,12,0V88A14,14,0,0,0,216,74ZM40,54H92.69a2,2,0,0,1,1.41.59L113.51,74H38V56A2,2,0,0,1,40,54Z",
  gear: "M128,82a46,46,0,1,0,46,46A46.06,46.06,0,0,0,128,82Zm0,80a34,34,0,1,1,34-34A34,34,0,0,1,128,162Zm108-54.4a6,6,0,0,0-2.92-4L202.64,86.22l-.42-.71L202.1,51.2A6,6,0,0,0,200,46.64a110.12,110.12,0,0,0-36.07-20.31,6,6,0,0,0-4.84.45L128.46,43.86h-1L96.91,26.76a6,6,0,0,0-4.86-.44A109.92,109.92,0,0,0,56,46.68a6,6,0,0,0-2.12,4.55l-.16,34.34c-.14.23-.28.47-.41.71L22.91,103.57A6,6,0,0,0,20,107.62a104.81,104.81,0,0,0,0,40.78,6,6,0,0,0,2.92,4l30.42,17.33.42.71.12,34.31A6,6,0,0,0,56,209.36a110.12,110.12,0,0,0,36.07,20.31,6,6,0,0,0,4.84-.45l30.61-17.08h1l30.56,17.1A6.09,6.09,0,0,0,162,230a5.83,5.83,0,0,0,1.93-.32,109.92,109.92,0,0,0,36-20.36,6,6,0,0,0,2.12-4.55l.16-34.34c.14-.23.28-.47.41-.71l30.42-17.29a6,6,0,0,0,2.92-4.05A104.81,104.81,0,0,0,236,107.6Zm-11.25,35.79L195.32,160.1a6.07,6.07,0,0,0-2.28,2.3c-.59,1-1.21,2.11-1.86,3.14a6,6,0,0,0-.91,3.16l-.16,33.21a98.15,98.15,0,0,1-27.52,15.53L133,200.88a6,6,0,0,0-2.93-.77h-.14c-1.24,0-2.5,0-3.74,0a6,6,0,0,0-3.07.76L93.45,217.43a98,98,0,0,1-27.56-15.49l-.12-33.17a6,6,0,0,0-.91-3.16c-.64-1-1.27-2.08-1.86-3.14a6,6,0,0,0-2.27-2.3L31.3,143.4a93,93,0,0,1,0-30.79L60.68,95.9A6.07,6.07,0,0,0,63,93.6c.59-1,1.21-2.11,1.86-3.14a6,6,0,0,0,.91-3.16l.16-33.21A98.15,98.15,0,0,1,93.41,38.56L123,55.12a5.81,5.81,0,0,0,3.07.76c1.24,0,2.5,0,3.74,0a6,6,0,0,0,3.07-.76l29.65-16.56a98,98,0,0,1,27.56,15.49l.12,33.17a6,6,0,0,0,.91,3.16c.64,1,1.27,2.08,1.86,3.14a6,6,0,0,0,2.27,2.3L224.7,112.6A93,93,0,0,1,224.73,143.39Z",
  globe: "M128,26A102,102,0,1,0,230,128,102.12,102.12,0,0,0,128,26Zm81.57,64H169.19a132.58,132.58,0,0,0-25.73-50.67A90.29,90.29,0,0,1,209.57,90ZM218,128a89.7,89.7,0,0,1-3.83,26H171.81a155.43,155.43,0,0,0,0-52h42.36A89.7,89.7,0,0,1,218,128Zm-90,87.83a110,110,0,0,1-15.19-19.45A124.24,124.24,0,0,1,99.35,166h57.3a124.24,124.24,0,0,1-13.46,30.38A110,110,0,0,1,128,215.83ZM96.45,154a139.18,139.18,0,0,1,0-52h63.1a139.18,139.18,0,0,1,0,52ZM38,128a89.7,89.7,0,0,1,3.83-26H84.19a155.43,155.43,0,0,0,0,52H41.83A89.7,89.7,0,0,1,38,128Zm90-87.83a110,110,0,0,1,15.19,19.45A124.24,124.24,0,0,1,156.65,90H99.35a124.24,124.24,0,0,1,13.46-30.38A110,110,0,0,1,128,40.17Zm-15.46-.84A132.58,132.58,0,0,0,86.81,90H46.43A90.29,90.29,0,0,1,112.54,39.33ZM46.43,166H86.81a132.58,132.58,0,0,0,25.73,50.67A90.29,90.29,0,0,1,46.43,166Zm97,50.67A132.58,132.58,0,0,0,169.19,166h40.38A90.29,90.29,0,0,1,143.46,216.67Z",
  house: "M240,210H222V131.17l5.76,5.76a6,6,0,0,0,8.48-8.49L137.9,30.09a14,14,0,0,0-19.8,0L19.76,128.44a6,6,0,0,0,8.48,8.49L34,131.17V210H16a6,6,0,0,0,0,12H240a6,6,0,0,0,0-12ZM46,119.17l80.58-80.59a2,2,0,0,1,2.84,0L210,119.17V210H158V152a6,6,0,0,0-6-6H104a6,6,0,0,0-6,6v58H46ZM146,210H110V158h36Z",
  tailscale: "M232,114H134V86h10a14,14,0,0,0,14-14V40a14,14,0,0,0-14-14H112A14,14,0,0,0,98,40V72a14,14,0,0,0,14,14h10v28H24a6,6,0,0,0,0,12H58v36H48a14,14,0,0,0-14,14v32a14,14,0,0,0,14,14H80a14,14,0,0,0,14-14V176a14,14,0,0,0-14-14H70V126H186v36H176a14,14,0,0,0-14,14v32a14,14,0,0,0,14,14h32a14,14,0,0,0,14-14V176a14,14,0,0,0-14-14H198V126h34a6,6,0,0,0,0-12ZM110,72V40a2,2,0,0,1,2-2h32a2,2,0,0,1,2,2V72a2,2,0,0,1-2,2H112A2,2,0,0,1,110,72ZM82,176v32a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V176a2,2,0,0,1,2-2H80A2,2,0,0,1,82,176Zm128,0v32a2,2,0,0,1-2,2H176a2,2,0,0,1-2-2V176a2,2,0,0,1,2-2h32A2,2,0,0,1,210,176Z",
  wall: "M224,50H32a6,6,0,0,0-6,6V200a6,6,0,0,0,6,6H224a6,6,0,0,0,6-6V56A6,6,0,0,0,224,50ZM86,146V110h84v36Zm-48,0V110H74v36Zm144-36h36v36H182Zm36-12H134V62h84ZM122,62V98H38V62ZM38,158h84v36H38Zm96,36V158h84v36Z",
  shield: "M208,42H48A14,14,0,0,0,34,56v56c0,51.94,25.12,83.4,46.2,100.64,22.73,18.6,45.27,24.89,46.22,25.15a6,6,0,0,0,3.16,0c.95-.26,23.49-6.55,46.22-25.15C196.88,195.4,222,163.94,222,112V56A14,14,0,0,0,208,42Zm2,70c0,37.76-13.94,68.39-41.44,91.06A131.17,131.17,0,0,1,128,225.72a130.94,130.94,0,0,1-40.56-22.66C59.94,180.39,46,149.76,46,112V56a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2ZM172.24,99.76a6,6,0,0,1,0,8.48l-56,56a6,6,0,0,1-8.48,0l-24-24a6,6,0,0,1,8.48-8.48L112,151.51l51.76-51.75A6,6,0,0,1,172.24,99.76Z",
  refresh: "M238,56v48a6,6,0,0,1-6,6H184a6,6,0,0,1,0-12h32.55l-30.38-27.8c-.06-.06-.12-.13-.19-.19a82,82,0,1,0-1.7,117.65,6,6,0,0,1,8.24,8.73A93.46,93.46,0,0,1,128,222h-1.28A94,94,0,1,1,194.37,61.4L226,90.35V56a6,6,0,1,1,12,0Z",
  sliders: "M40,86H74.6a30,30,0,0,0,58.8,0H216a6,6,0,0,0,0-12H133.4a30,30,0,0,0-58.8,0H40a6,6,0,0,0,0,12Zm64-24A18,18,0,1,1,86,80,18,18,0,0,1,104,62ZM216,170H197.4a30,30,0,0,0-58.8,0H40a6,6,0,0,0,0,12h98.6a30,30,0,0,0,58.8,0H216a6,6,0,0,0,0-12Zm-48,24a18,18,0,1,1,18-18A18,18,0,0,1,168,194Z",
};

function hbIcon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="${HB_GLYPHS[name]}"/></g></svg>`;
}

const HB_TITLES = { missions: () => t("nav.missions"), folders: () => t("bubble.folders.title"), network: () => t("network.title") };

/** Opens the window of a tool, or closes it when it is the one shown. */
function hbOpen(tool) {
  if (anchoredWindowOpen(tool)) {
    closeAnchoredWindow();
    return;
  }
  const button = el(HB_BUTTONS[tool]);
  const shown = openAnchoredWindow({ key: tool, button, title: HB_TITLES[tool](), icon: button.querySelector("svg")?.outerHTML ?? "" });
  if (!shown) return;
  if (tool === "missions") void hbMissions(shown);
  else if (tool === "folders") hbFolders(shown);
  else void hbNetwork(shown);
}

/** Still the window on screen: an answer that comes back after it closed, or
 *  after another one took its place, is dropped. */
function hbShown(tool, body) {
  return anchoredWindowOpen(tool) && body.isConnected;
}

// ---- Pieces ----

function hbEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/* The entries that are things — a folder, the configuration, the Internet,
   the local network, the firewall — wear their object icon (style B,
   2026-11-04, web/object-icons.js), Tailscale the network's. */
const HB_OBJECTS = {
  folder: ["folder", "sky"], folderLock: ["folderLock", "slate"], gear: ["gear", "slate"],
  globe: ["globe", "blue"], house: ["house", "cyan"], wall: ["wall", "orange"], shield: ["shield", "lime"],
  tailscale: ["network", "indigo"],
};

/** The icon of an entry: its object, a glyph, or an agent's picture. */
function hbGlyph(name) {
  const icon = hbEl("span", "anchored-glyph");
  const object = HB_OBJECTS[name];
  icon.innerHTML = object ? objectIconMarkup(object[0], OBJECT_FAMILIES[object[1]], `bubble-${name}`) : hbIcon(name);
  return icon;
}

function hbAvatar(agent) {
  const icon = hbEl("span", "anchored-avatar");
  renderTabRowAvatar(icon, agent);
  return icon;
}

function hbPill(kind, text) {
  return hbEl("span", `anchored-pill is-${kind}`, text);
}

/** A button of the row of actions; the window closes first, unless it acts
 *  in place (`stay`). */
function hbAction(glyph, label, onClick, { lit = false, stay = false } = {}) {
  const button = hbEl("button", lit ? "" : "secondary");
  button.type = "button";
  button.innerHTML = hbIcon(glyph);
  button.append(label);
  button.addEventListener("click", () => {
    if (!stay) closeAnchoredWindow();
    onClick();
  });
  return button;
}

/** The first entry takes the focus: the arrows go on from it. */
function hbFocusFirst(body) {
  body.querySelector("button.anchored-item, .anchored-strip button")?.focus({ preventScroll: true });
}

// ---- Missions ----

async function hbMissions({ body }) {
  const note = hbEl("p", "anchored-note", t("common.loading"));
  const list = hbEl("div", "anchored-items");
  const strip = hbEl("div", "anchored-strip");
  const history = hbAction("history", t("bubble.missions.history"), () => openMissionsView({ history: true }));
  strip.append(hbAction("plus", t("bubble.missions.new"), () => void createMissionAndOpen(), { lit: true }), history);
  body.append(note, list, strip);
  placeAnchoredWindow();
  hbFocusFirst(body);

  const [missions, sent] = await Promise.allSettled([api("/api/missions"), api("/api/missions/history?limit=1")]);
  if (!hbShown("missions", body)) return;
  if (missions.status === "rejected") {
    note.textContent = t("bubble.loadFailed", { message: missions.reason.message });
    note.classList.add("is-error");
  } else {
    const items = missions.value.missions ?? [];
    if (items.length === 0) note.textContent = t("mission.none");
    else note.replaceWith(hbEl("div", "anchored-label", t("mission.inProgress", { length: items.length })));
    for (const mission of items) {
      const agents = missionAgentIds(mission).map(missionAgent).filter(Boolean);
      const agent = agents[0] ?? null;
      const parts = [agents.length ? agentNamesList(agents) : t("mission.noAgent"), formatRelativeTime(mission.updatedAt)];
      if (mission.fileCount) parts.push(tn("mission.files", mission.fileCount));
      let icon = null;
      if (agent) icon = hbAvatar(agent);
      else {
        icon = hbEl("span", "anchored-glyph");
        icon.innerHTML = objectIcon("tab:mission");
      }
      const name = missionLabel(mission);
      list.appendChild(anchoredItem({ icon, name, tip: `${name} — ${parts.join(" · ")}`, onClick: () => openMissionTab(mission) }));
    }
  }
  const last = sent.status === "fulfilled" ? sent.value.entries?.[0] : null;
  history.title = last ? t("bubble.missions.lastSent", { when: formatRelativeTime(last.sentAt) }) : "";
  placeAnchoredWindow();
  hbFocusFirst(body);
}

// ---- Folders ----

/** Allkin's agents, then the tools' agents, then the system ones. */
function hbAgentsInOrder() {
  const rank = (agent) => (agent.plugin ? 1 : 0);
  return [...state.agents].sort((a, b) => rank(a) - rank(b));
}

function hbFolders({ body }) {
  const own = hbEl("div", "anchored-items is-two");
  own.append(
    anchoredItem({
      icon: hbGlyph("folder"),
      name: t("share.name"),
      tip: `${t("bubble.folders.shared.note")} · ~/.allkin/share`,
      onClick: () => openTab(SHARE_SCOPE, "files"),
    }),
    anchoredItem({
      icon: hbGlyph("folderLock"),
      name: t("bubble.folders.private"),
      tip: `${t("bubble.folders.private.note")} · ~/private`,
      onClick: () => openAllkinFolder("~/private"),
    }),
    anchoredItem({
      icon: hbGlyph("gear"),
      name: t("bubble.folders.config"),
      tip: `${t("bubble.folders.config.note")} · ~/.allkin`,
      onClick: () => openAllkinFolder("~/.allkin"),
    }),
  );
  body.appendChild(own);
  const agents = hbAgentsInOrder();
  if (agents.length && TAB_VIEWS.has("files")) {
    const list = hbEl("div", "anchored-items is-two");
    for (const agent of agents) {
      const tag = agent.plugin ? t("bubble.folders.tool") : "";
      list.appendChild(anchoredItem({ icon: hbAvatar(agent), name: agent.name, tip: tag ? `${agent.name} · ${tag}` : agent.name, onClick: () => openTab(agent.id, "files") }));
    }
    body.append(hbEl("div", "anchored-label", t("bubble.folders.agents")), list);
  }
  placeAnchoredWindow();
  hbFocusFirst(body);
}

// ---- Network ----

/** The public address: green when Allkin answers from the Internet, red when
 *  it does not, neutral while unknown; when it was checked, in its tooltip. */
function hbFillOutside(item, outside, failure = "") {
  const name = item.querySelector(".anchored-name");
  const pill = item.querySelector(".anchored-pill");
  const address = outside?.ipv4 || outside?.ipv6;
  name.textContent = outside ? address || t("network.outside.public.none") : t("network.outside.checking");
  const kind = outside?.reachable === "yes" ? "on" : outside?.reachable === "no" ? "off" : "idle";
  name.classList.toggle("is-on", kind === "on");
  name.classList.toggle("is-off", kind === "off");
  pill.className = `anchored-pill is-${kind}`;
  pill.textContent = !outside
    ? "…"
    : kind === "on"
      ? t("bubble.network.reachable")
      : kind === "off"
        ? t("bubble.network.unreachable")
        : t("network.outside.unknown");
  const checked = outside?.checkedAt ? t("bubble.network.checked", { when: formatRelativeTime(outside.checkedAt) }) : "";
  item.title = [t("bubble.network.public"), failure || checked].filter(Boolean).join(" · ");
}

async function hbNetwork({ head, body }) {
  const machine = head.querySelector(".modal-head-meta");
  const list = hbEl("div", "anchored-items");
  const outsideItem = anchoredItem({ icon: hbGlyph("globe"), name: t("network.outside.checking"), side: hbPill("idle", "…"), tip: t("bubble.network.public") });
  const localItem = anchoredItem({ icon: hbGlyph("house"), name: "…", tip: t("bubble.network.local") });
  const tailscaleItem = anchoredItem({ icon: hbGlyph("tailscale"), name: t("network.tailscale.title"), side: hbPill("idle", "…") });
  const rules = hbEl("div", "anchored-items");
  const firewallItem = anchoredItem({ icon: hbGlyph("wall"), name: "…", tip: t("network.firewall.title") });
  list.append(outsideItem, localItem, tailscaleItem);
  rules.appendChild(firewallItem);
  const strip = hbEl("div", "anchored-strip");
  const check = hbAction("refresh", t("network.outside.check"), () => void readOutside(true), { stay: true });
  strip.append(check, hbAction("sliders", t("bubble.network.settings"), () => openNetworkModal()));
  body.append(list, hbEl("div", "anchored-label", t("bubble.network.rules")), rules, strip);
  placeAnchoredWindow();
  hbFocusFirst(body);

  // Busy, the button stays enabled — disabled, it would drop the focus out of
  // the window —, and a second press waits for the first.
  let reading = false;
  async function readOutside(refresh) {
    if (reading) return;
    reading = true;
    check.setAttribute("aria-busy", "true");
    check.classList.add("is-busy");
    hbFillOutside(outsideItem, null);
    try {
      const outside = await api(`/api/network/outside${refresh ? "?refresh=1" : ""}`);
      if (!hbShown("network", body)) return;
      hbFillOutside(outsideItem, outside);
    } catch (err) {
      if (!hbShown("network", body)) return;
      hbFillOutside(outsideItem, { reachable: "unknown" }, t("network.outside.failed", { message: err.message }));
    } finally {
      reading = false;
      check.removeAttribute("aria-busy");
      check.classList.remove("is-busy");
    }
  }
  void readOutside(false);

  const [info, firewall] = await Promise.allSettled([api("/api/network"), api("/api/network/firewall")]);
  if (!hbShown("network", body)) return;
  if (info.status === "fulfilled") {
    const network = info.value;
    machine.textContent = network.hostname ?? "";
    const lan = (network.addresses ?? []).find((a) => a.kind === "lan");
    localItem.querySelector(".anchored-name").textContent = lan ? lan.address : "—";
    if (lan) localItem.title = `${t("bubble.network.local")} · ${lan.name}`;
    const ts = network.tailscale;
    const view = tailscaleView(ts);
    const on = view === "connected";
    tailscaleItem.title = on ? [t("network.tailscale.title"), ts.self?.ips?.[0], ts.tailnet].filter(Boolean).join(" · ") : t(`network.tailscale.state.${view}`);
    tailscaleItem.querySelector(".anchored-pill").replaceWith(hbPill(on ? "on" : "idle", on ? t("bubble.network.on") : t("bubble.network.off")));
    if (firewall.status === "fulfilled" && firewall.value.choice.mode === "off") {
      rules.appendChild(
        anchoredItem({
          icon: hbGlyph("globe"),
          name: t("bubble.network.web", { port: network.listening?.port ?? "" }),
          tip: network.listening?.host === "127.0.0.1" ? t("settings.network.host.local") : t("settings.network.host.all"),
        }),
      );
    }
  } else {
    localItem.querySelector(".anchored-name").textContent = "—";
    localItem.title = t("bubble.loadFailed", { message: info.reason.message });
  }
  if (firewall.status === "fulfilled") {
    const state = firewall.value;
    const mode = state.choice.mode;
    firewallItem.querySelector(".anchored-name").textContent =
      mode === "allkin" ? t("bubble.network.firewall.allkin") : mode === "machine" ? t("bubble.network.firewall.machine") : t("network.firewall.mode.off");
    if (mode !== "off") {
      const dropped = state.live?.dropped;
      rules.appendChild(
        anchoredItem({
          icon: hbGlyph("shield"),
          name: state.choice.lan ? t("bubble.network.open.lan") : t("bubble.network.open.noLan"),
          tip: dropped != null ? tn("bubble.network.dropped", dropped, { count: dropped.toLocaleString(I18n.locale) }) : "",
        }),
      );
    }
  } else {
    firewallItem.querySelector(".anchored-name").textContent = t("network.firewall.title");
    firewallItem.title = t("bubble.loadFailed", { message: firewall.reason.message });
  }
  placeAnchoredWindow();
}

// ---- Wiring ----

for (const [tool, id] of Object.entries(HB_BUTTONS)) {
  const button = el(id);
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => hbOpen(tool));
}
