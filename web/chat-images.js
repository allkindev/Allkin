/* ---- The images of a conversation (2026-12-07) -----------------------------
   Three kinds of pictures stand in a thread: the cards of what an agent
   generated or captured (appendImageCard), the pictures of its folder shown
   in a message (markdown.js) and the pictures sent with a message
   (renderMessageFiles). Each is a file of an agent's folder, served by
   Allkin: where it lives is read from its address.

   · A click opens the viewer: the image as large as the window leaves it,
     zoomed with the wheel, a click, a pinch, the keyboard or its bar, and
     dragged once it is larger than the window.
   · A right click (a long press on a phone) opens its menu: enlarge, open
     in a tab, edit in the image editor, send to a conversation or to a
     mission, download. The viewer's "⋯" opens the same menu.

   Sending to a conversation puts the image in the tray of that
   conversation's send box (attachFiles): the user writes the message that
   goes with it. Sending to a mission attaches it to the sheet. Both copy the
   file, as picking it by hand would: no right is involved. */

const CHAT_IMAGE_HOLDERS = ".msg-image-thumb, img.md-img[data-zoom], img.md-img[data-remote], .msg-files-img";

/* A fourth kind since 2026-12-15: an image of another site an agent named in
   a message, shown once the user asked for it (markdown.js, mdRemoteImage).
   It is no file of Allkin's: the viewer enlarges it, and its menu holds what
   an address allows -- open it in the browser, copy it -- and nothing that
   needs a file (the editor, a conversation, a mission). */
function chatRemoteImage(img) {
  let url;
  try {
    url = new URL(img.currentSrc || img.src);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const name = decodeURIComponent(url.pathname.split("/").pop() || "") || url.host;
  return { src: url.href, remote: true, host: url.host, name, caption: img.alt || name };
}

/** The image an address of Allkin's serves: { src, agentId, path, name, caption }, or null. */
function chatImageFromSrc(src, caption = "") {
  let url;
  try {
    url = new URL(src, location.href);
  } catch {
    return null;
  }
  const match = /^\/api\/agents\/([^/]+)\/data\/file$/.exec(url.pathname);
  const path = url.searchParams.get("path");
  if (!match || !path || url.origin !== location.origin) return null;
  const agentId = decodeURIComponent(match[1]);
  const name = path.split("/").pop();
  return { src: dataFileUrl(agentId, path), agentId, path, name, caption: caption || name };
}

/** The image of a thread under `target`, with the element that holds it. */
function chatImageOf(target) {
  const node = target instanceof Element ? target : target?.parentElement;
  const holder = node?.closest?.(CHAT_IMAGE_HOLDERS);
  if (!holder) return null;
  const img = holder instanceof HTMLImageElement ? holder : holder.querySelector("img");
  const remote = img?.matches("img.md-img[data-remote]");
  const image = !img ? null : remote ? chatRemoteImage(img) : chatImageFromSrc(img.currentSrc || img.src, img.alt);
  return image ? { image, holder } : null;
}

/* ---- The viewer ---- */

const IMAGE_ZOOM_MAX = 8;
const IMAGE_ZOOM_STEP = 1.25;

const IMAGE_GLYPHS = {
  zoomIn: "M150,112a6,6,0,0,1-6,6H118v26a6,6,0,0,1-12,0V118H80a6,6,0,0,1,0-12h26V80a6,6,0,0,1,12,0v26h26A6,6,0,0,1,150,112Zm78.24,116.24a6,6,0,0,1-8.48,0l-51.38-51.38a86.15,86.15,0,1,1,8.48-8.48l51.38,51.38A6,6,0,0,1,228.24,228.24ZM112,186a74,74,0,1,0-74-74A74.09,74.09,0,0,0,112,186Z",
  zoomOut: "M150,112a6,6,0,0,1-6,6H80a6,6,0,0,1,0-12h64A6,6,0,0,1,150,112Zm78.24,116.24a6,6,0,0,1-8.48,0l-51.38-51.38a86.15,86.15,0,1,1,8.48-8.48l51.38,51.38A6,6,0,0,1,228.24,228.24ZM112,186a74,74,0,1,0-74-74A74.09,74.09,0,0,0,112,186Z",
  more: "M138,128a10,10,0,1,1-10-10A10,10,0,0,1,138,128ZM60,118a10,10,0,1,0,10,10A10,10,0,0,0,60,118Zm136,0a10,10,0,1,0,10,10A10,10,0,0,0,196,118Z",
  close: "M204.24,195.76a6,6,0,1,1-8.48,8.48L128,136.49,60.24,204.24a6,6,0,0,1-8.48-8.48L119.51,128,51.76,60.24a6,6,0,0,1,8.48-8.48L128,119.51l67.76-67.75a6,6,0,0,1,8.48,8.48L136.49,128Z",
};

/** The viewer on screen: { close }, or null. One at a time. */
let imageViewer = null;

function closeImageViewer() {
  imageViewer?.close();
}

/**
 * The image in large, over everything. Escape, the cross or a click beside
 * the image close it.
 *
 * `scale` is the size of the image against its own pixels (1 = 100 %); it
 * goes from the scale that fits the window (never above 100 %: a small image
 * is not blown up by itself) to IMAGE_ZOOM_MAX. `x` and `y` place the centre
 * of the image against the centre of the window, kept so that no edge of a
 * zoomed image leaves the part of the window its controls leave free.
 */
function openImageViewer(image) {
  if (!image?.src) return;
  closeImageViewer();
  const previousFocus = document.activeElement;

  const box = document.createElement("div");
  box.className = "image-lightbox";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", t("chat.image"));
  box.tabIndex = -1;

  const stage = document.createElement("div");
  stage.className = "image-lightbox-stage";
  const img = document.createElement("img");
  img.alt = image.caption ?? "";
  img.draggable = false;
  stage.appendChild(img);

  const legend = document.createElement("p");
  legend.className = "image-lightbox-caption";
  legend.textContent = image.caption ?? "";

  const bar = document.createElement("div");
  bar.className = "image-lightbox-bar";
  bar.setAttribute("role", "toolbar");
  const tool = (label, glyph, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    if (glyph) b.innerHTML = glyphSvg(glyph);
    b.addEventListener("click", onClick);
    bar.appendChild(b);
    return b;
  };
  const outButton = tool(t("chat.image.zoomOut"), IMAGE_GLYPHS.zoomOut, () => zoomBy(1 / IMAGE_ZOOM_STEP));
  const levelButton = tool("", "", () => toggleZoom(0, restY()));
  levelButton.className = "image-lightbox-level";
  const inButton = tool(t("chat.image.zoomIn"), IMAGE_GLYPHS.zoomIn, () => zoomBy(IMAGE_ZOOM_STEP));
  const rule = document.createElement("span");
  rule.className = "image-lightbox-rule";
  bar.appendChild(rule);
  const moreButton = tool(t("common.moreActions"), IMAGE_GLYPHS.more, (e) => {
    // The click must not reach the page, which closes a menu on a click beside it.
    e.stopPropagation();
    openChatImageMenu(image, moreButton, null, { viewer: true });
  });
  moreButton.setAttribute("aria-haspopup", "menu");

  const close = document.createElement("button");
  close.type = "button";
  close.className = "image-lightbox-close";
  close.title = t("common.close");
  close.setAttribute("aria-label", t("common.close"));
  close.innerHTML = glyphSvg(IMAGE_GLYPHS.close);

  box.append(stage, legend, bar, close);

  /* ---- Geometry ---- */
  const view = { scale: 1, x: 0, y: 0 };
  let natural = null;
  let fit = 1;
  // What the cross (above) and the bar with its caption (below) keep.
  const PAD_X = 16;
  const PAD_TOP = 60;
  const padBottom = () => 24 + bar.offsetHeight + (legend.textContent ? legend.offsetHeight + 8 : 0);
  const room = () => {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const bottom = padBottom();
    return { w: Math.max(40, width - 2 * PAD_X), h: Math.max(40, height - PAD_TOP - bottom), restY: (PAD_TOP - bottom) / 2 };
  };
  const restY = () => room().restY;
  const atFit = () => view.scale <= fit * 1.001;

  const apply = () => {
    if (!natural) return;
    const free = room();
    const w = natural.w * view.scale;
    const h = natural.h * view.scale;
    const overX = Math.max(0, (w - free.w) / 2);
    const overY = Math.max(0, (h - free.h) / 2);
    view.x = Math.min(overX, Math.max(-overX, view.x));
    view.y = Math.min(free.restY + overY, Math.max(free.restY - overY, view.y));
    img.style.transform = `translate(calc(-50% + ${view.x.toFixed(1)}px), calc(-50% + ${view.y.toFixed(1)}px)) scale(${view.scale.toFixed(4)})`;
    const zoomed = !atFit();
    box.classList.toggle("is-zoomed", zoomed);
    levelButton.textContent = t("chat.image.zoomLevel", { value: Math.round(view.scale * 100) });
    // What a press on the level does next: back to the window, the image's own size, or closer.
    const next = t(zoomed ? "chat.image.zoomFit" : fit < 0.95 ? "chat.image.zoomActual" : "chat.image.zoomIn");
    levelButton.title = next;
    levelButton.setAttribute("aria-label", next);
    outButton.disabled = !zoomed;
    inButton.disabled = view.scale >= IMAGE_ZOOM_MAX * 0.999;
  };

  /** Zooms to `next`, the point (cx, cy) of the window — against its centre — staying under the pointer. */
  const setScale = (next, cx = 0, cy = restY(), animate = false) => {
    if (!natural) return;
    const scale = Math.min(IMAGE_ZOOM_MAX, Math.max(fit, next));
    const k = scale / view.scale;
    view.x = cx - (cx - view.x) * k;
    view.y = cy - (cy - view.y) * k;
    view.scale = scale;
    box.classList.toggle("is-animating", animate);
    apply();
  };
  const zoomBy = (factor) => setScale(view.scale * factor, 0, restY(), true);
  /** Where a click on the image at rest goes: its own size, or twice the fit when it is there already. */
  const toggleTarget = () => (fit < 0.95 ? 1 : Math.min(IMAGE_ZOOM_MAX, fit * 2));
  const toggleZoom = (cx, cy) => setScale(atFit() ? toggleTarget() : fit, cx, cy, true);

  const measure = () => {
    if (!natural) return;
    const wasFit = atFit();
    const free = room();
    fit = Math.min(1, free.w / natural.w, free.h / natural.h);
    if (wasFit || view.scale < fit) view.scale = fit;
    box.classList.remove("is-animating");
    apply();
  };

  const ready = () => {
    // A vector image names no size of its own: a square to start from.
    natural = { w: img.naturalWidth || 512, h: img.naturalHeight || 512 };
    img.style.width = `${natural.w}px`;
    img.style.height = `${natural.h}px`;
    const free = room();
    fit = Math.min(1, free.w / natural.w, free.h / natural.h);
    view.scale = fit;
    view.x = 0;
    view.y = free.restY;
    box.classList.add("is-ready");
    apply();
  };
  img.addEventListener("load", ready, { once: true });
  img.addEventListener(
    "error",
    () => {
      box.classList.add("is-missing");
      legend.textContent = t("chat.image.notFound", { value: image.path });
    },
    { once: true },
  );

  /* ---- Pointer: a click zooms, a drag moves, two fingers pinch ---- */
  const point = (e) => {
    const rect = stage.getBoundingClientRect();
    return { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 };
  };
  const pointers = new Map();
  let gesture = null;

  stage.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // A press beside an open menu only closes the menu.
    const menuOpen = !el("hub-menu").classList.contains("hidden");
    pointers.set(e.pointerId, point(e));
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {
      // A pointer already gone: nothing to capture.
    }
    if (pointers.size === 1) {
      gesture = { kind: "tap", start: point(e), view: { ...view }, onImage: e.target === img, menuOpen };
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { kind: "pinch", dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: view.scale };
      box.classList.remove("is-animating");
    }
  });
  stage.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    const p = point(e);
    pointers.set(e.pointerId, p);
    if (gesture.kind === "pinch" && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      setScale((gesture.scale * Math.hypot(a.x - b.x, a.y - b.y)) / gesture.dist, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    if (gesture.kind === "tap" && Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) > 5) gesture.kind = "drag";
    if (gesture.kind === "drag") {
      box.classList.remove("is-animating");
      box.classList.add("is-dragging");
      view.x = gesture.view.x + p.x - gesture.start.x;
      view.y = gesture.view.y + p.y - gesture.start.y;
      apply();
    }
  });
  const release = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    const done = gesture;
    if (pointers.size > 0) {
      // One finger of a pinch lifted: the other one goes on, as a drag.
      const [rest] = [...pointers.values()];
      gesture = { kind: "drag", start: rest, view: { ...view } };
      return;
    }
    gesture = null;
    box.classList.remove("is-dragging");
    if (e.type !== "pointerup" || done?.kind !== "tap" || done.menuOpen) return;
    if (done.onImage && natural) toggleZoom(done.start.x, done.start.y);
    else if (!done.onImage) closeImageViewer();
  };
  stage.addEventListener("pointerup", release);
  stage.addEventListener("pointercancel", release);

  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (!natural) return;
      const p = point(e);
      // Lines (a mouse on Firefox) count as pixels do; a pinch on a trackpad comes as a fine wheel with Ctrl.
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      setScale(view.scale * Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y);
    },
    { passive: false },
  );

  stage.addEventListener("contextmenu", (e) => {
    if (e.shiftKey) return;
    e.preventDefault();
    if (e.target === img) openChatImageMenu(image, moreButton, { x: e.clientX, y: e.clientY }, { viewer: true });
  });

  /* ---- Keyboard ---- */
  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // A menu of the image is open: Escape closes it first.
    if (!el("hub-menu").classList.contains("hidden")) return;
    const pan = 80;
    const moves = { ArrowLeft: [pan, 0], ArrowRight: [-pan, 0], ArrowUp: [0, pan], ArrowDown: [0, -pan] };
    if (e.key === "Escape") closeImageViewer();
    else if (e.key === "+" || e.key === "=") zoomBy(IMAGE_ZOOM_STEP);
    else if (e.key === "-") zoomBy(1 / IMAGE_ZOOM_STEP);
    else if (e.key === "0") setScale(fit, 0, restY(), true);
    else if (e.key === "1") setScale(1, 0, restY(), true);
    else if (moves[e.key] && !atFit()) {
      view.x += moves[e.key][0];
      view.y += moves[e.key][1];
      box.classList.add("is-animating");
      apply();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", measure);
  close.addEventListener("click", closeImageViewer);

  imageViewer = {
    close() {
      imageViewer = null;
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", measure);
      // Its menu, if open, goes with it.
      if (hubMenuAnchor === moreButton) closeHubMenu();
      box.remove();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
      image.onClose?.();
    },
  };
  // Beside the menus of the page, in their stacking order: its own menu opens over it.
  (el("hub-menu").parentElement ?? document.body).appendChild(box);
  img.src = image.src;
  box.focus({ preventScroll: true });
}

/* ---- Its menu ---- */

function chatImageMenuItems(image, { viewer = false } = {}) {
  const editor = window.Allkin?.capability?.("image-editor");
  // What leaves the thread closes the viewer on its way.
  const leave = (action) => () => {
    closeImageViewer();
    action();
  };
  // A picture of a mission's sheet, or not sent yet: nothing of an agent's folder.
  if (image.loose) return [{ label: t("common.download"), icon: "update", onClick: () => downloadChatImage(image) }];
  if (image.remote) {
    return [
      !viewer && { label: t("chat.image.enlarge"), icon: "zoomIn", onClick: () => openImageViewer(image) },
      { label: t("chat.image.remote.open"), icon: "open", meta: image.host, onClick: () => window.open(image.src, "_blank", "noopener,noreferrer") },
      { label: t("chat.image.remote.copy"), icon: "copy", onClick: () => copyRemoteImageAddress(image) },
    ];
  }
  return [
    !viewer && { label: t("chat.image.enlarge"), icon: "zoomIn", onClick: () => openImageViewer(image) },
    { label: t("chat.image.openTab"), icon: "doc", onClick: leave(() => openMessageFile(image.agentId, image)) },
    "sep",
    editor?.canEdit(image.name) && { label: t("chat.image.edit"), icon: "edit", onClick: leave(() => editor.openFile(image.agentId, image.path, image.name)) },
    "sep",
    { label: t("chat.image.sendToChat"), icon: "chat", submenu: () => chatImageAgentEntries(image) },
    chatImageMissions() && { label: t("chat.image.sendToMission"), icon: "send", submenu: () => chatImageMissionEntries(image) },
    "sep",
    { label: t("common.download"), icon: "update", onClick: () => downloadChatImage(image) },
  ];
}

/** Whether missions can be written here: their sheets need the markdown editor. */
function chatImageMissions() {
  return TAB_VIEWS.has("mission") && Boolean(window.Allkin?.capability?.("markdown-editor"));
}

function openChatImageMenu(image, anchor, at = null, { viewer = false } = {}) {
  // The sheets to send, for the sub-menu of the missions: read while the menu opens.
  if (!missions.list && chatImageMissions()) void loadMissions();
  openHubMenu(anchor, chatImageMenuItems(image, { viewer }), { at, label: t("chat.image"), expands: !at });
}

/** The agents an image may be sent to: the one whose conversation is shown first. */
function chatImageAgentEntries(image) {
  const shown = visibleChatTab()?.agentId ?? null;
  const agents = state.agents
    .filter((agent) => !agent.disabled)
    .sort((a, b) => Number(b.id === shown) - Number(a.id === shown) || a.name.localeCompare(b.name, I18n.locale));
  return agents.map((agent) => ({
    label: agent.name,
    tab: { agentId: agent.id, kind: "chat", path: null, name: "" },
    meta: agent.id === shown ? t("chat.image.shownChat") : "",
    onClick: () => {
      closeImageViewer();
      void sendImageToConversation(image, agent);
    },
  }));
}

/** A new mission, then the sheets waiting to be sent. */
function chatImageMissionEntries(image) {
  const sheets = missions.list ?? [];
  const send = (mission) => () => {
    closeImageViewer();
    void sendImageToMission(image, mission);
  };
  return [
    { label: t("mission.new"), icon: "plus", onClick: send(null) },
    sheets.length ? "sep" : null,
    ...sheets.map((mission) => {
      const agents = missionAgentIds(mission).map(missionAgent).filter(Boolean);
      return { label: missionLabel(mission), iconHtml: glyphSvg(FILE_GLYPHS.text), meta: agents.length ? agentNamesList(agents) : "", onClick: send(mission) };
    }),
  ];
}

async function copyRemoteImageAddress(image) {
  try {
    await navigator.clipboard.writeText(image.src);
    showToast(t("chat.image.remote.copied"));
  } catch {
    // The clipboard is refused (a page served without https): the address is shown to be copied by hand.
    showToast(image.src, "ko");
  }
}

function downloadChatImage(image) {
  const a = document.createElement("a");
  a.href = image.loose ? image.src : dataFileUrl(image.agentId, image.path, true);
  a.download = image.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* ---- Sending it elsewhere ---- */

/** The image as a file of the browser, as if picked from the device. */
async function chatImageFile(image) {
  const res = await fetch(image.src);
  if (!res.ok) throw new Error(t("chat.file.notFound", { path: image.path }));
  const blob = await res.blob();
  return new File([blob], image.name, { type: blob.type || "application/octet-stream" });
}

/** Whether the conversation of `agentId` is on screen, loaded, its send box writing to it. */
function chatReadyFor(agentId) {
  const tab = activeTab();
  return (
    state.view === "chat" &&
    tab?.kind === "chat" &&
    tab.agentId === agentId &&
    state.currentAgentId === agentId &&
    Boolean(state.currentSessionId) &&
    renderedChat?.agentId === agentId &&
    renderedChat.sessionId === state.currentSessionId &&
    !document.getElementById("chat-loading")
  );
}

/** Shows the conversation of an agent and waits for it; false when it could not be shown. */
async function showChatFor(agentId) {
  if (chatReadyFor(agentId)) return true;
  openTab(agentId, "chat");
  const deadline = Date.now() + 10000;
  while (!chatReadyFor(agentId)) {
    const tab = activeTab();
    // Refused (the left half of a split screen shows it), or left meanwhile.
    if (tab?.kind !== "chat" || tab.agentId !== agentId || Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  return true;
}

/** Puts the image in the tray of an agent's send box: the user writes what goes with it. */
async function sendImageToConversation(image, agent) {
  try {
    const file = await chatImageFile(image);
    if (!(await showChatFor(agent.id))) throw new Error(t("chat.image.chatUnavailable", { name: agent.name }));
    await attachFiles([file]);
    el("chat-input").focus();
    showToast(t("chat.image.attached", { name: agent.name }));
  } catch (err) {
    showToast(t("chat.image.sendFailed", { message: err.message }), "ko");
  }
}

/** Attaches the image to a mission's sheet — a new one when `summary` is null — and shows the sheet. */
async function sendImageToMission(image, summary) {
  try {
    const file = await chatImageFile(image);
    const headers = { "X-Allkin-Client": MISSION_CLIENT_ID };
    const mission =
      summary ??
      (await api("/api/missions", { method: "POST", headers, body: JSON.stringify({ agentId: defaultMissionAgent(), newConversation: true }) }));
    if (!summary) upsertMissionSummary(mission);
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`/api/missions/${encodeURIComponent(mission.id)}/files`, { method: "POST", headers, body: form });
    const saved = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(saved.error || t("common.errorStatus", { status: res.status }));
    upsertMissionSummary(saved);
    // The sheet is the one loaded: its list of files follows without a reload.
    const doc = missionDoc;
    if (doc?.id === saved.id && doc.data) {
      doc.data.files = saved.files ?? doc.data.files;
      doc.data.revision = Math.max(doc.data.revision, saved.revision ?? 0);
      renderMissionFiles();
      renderMissionState();
    }
    openMissionTab(saved);
    showToast(t("mission.file.attached"));
  } catch (err) {
    showToast(t("mission.file.attachFailed", { name: image.name, message: err.message }), "ko");
  }
}

/* ---- Wiring: delegated, the messages come and are replayed all the time ---- */

// A long press opened the menu: the click the finger gives when it lifts is not one.
let chatImageSwallowClickUntil = 0;
window.addEventListener(
  "click",
  (e) => {
    if (Date.now() > chatImageSwallowClickUntil) return;
    chatImageSwallowClickUntil = 0;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);

document.addEventListener("click", (e) => {
  const found = chatImageOf(e.target);
  if (found) openImageViewer(found.image);
});

document.addEventListener("contextmenu", (e) => {
  // Shift keeps the browser's own menu, as everywhere in the app.
  if (e.defaultPrevented || e.shiftKey) return;
  const found = chatImageOf(e.target);
  if (!found) return;
  e.preventDefault();
  // A finger: the long press below opens the menu, the browser's stays away.
  if ((e.pointerType || lastPointerType) === "touch") return;
  const fromKeyboard = e.clientX === 0 && e.clientY === 0;
  openChatImageMenu(found.image, found.holder, fromKeyboard ? null : { x: e.clientX, y: e.clientY });
});

bindLongPress(document, (touch) => {
  const found = chatImageOf(touch.target);
  if (!found) return;
  chatImageSwallowClickUntil = Date.now() + 900;
  openChatImageMenu(found.image, found.holder, { x: touch.clientX, y: touch.clientY });
});
