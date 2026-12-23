/* The preview of an attached file (2026-12-21): a click on a file of a
   message, of a mission or of the send box shows it in the one window, over
   what one was doing. A picture has its own viewer (web/chat-images.js),
   which zooms; everything else is here — a sound, a video, a PDF, a Word,
   Excel or PowerPoint document, an archive's list of files, a text of any
   kind. What cannot be shown is said, with the way to download it.

   A file is { name, mimeType, size } and where it is read from:
     agentId, path   a file of an agent's folder (a message sent);
     url             a file Allkin serves otherwise (a mission's sheet);
     file            one of this device, not sent yet (the send box);
                     archiveUrl, where the server lists it if it is an archive. */

const PREVIEW_TEXT_BYTES = 512 * 1024;
/** Past that, a text is shown without its colours. */
const PREVIEW_COLOUR_CHARS = 150_000;
const PREVIEW_VIDEO = new Set(["mp4", "m4v", "mov", "webm", "ogv"]);
const PREVIEW_OFFICE = {
  docx: { module: "docx", viewer: "DocxScrollViewer" },
  pptx: { module: "pptx", viewer: "PptxScrollViewer" },
  xlsx: { module: "xlsx", viewer: "XlsxViewer" },
};

/** What the server lists (src/archive-listing.ts), and what it says it cannot. */
const PREVIEW_ARCHIVE = new Set(["zip", "jar", "allkin", "tar", "tgz", "tbz2", "txz", "gz", "bz2", "xz", "7z", "rar"]);
/** Past that many entries, only the first level is unfolded at opening. */
const PREVIEW_UNFOLDED = 80;

/** The window shown: { close }, or null. One at a time. */
let filePreview = null;

const previewExtension = (name) => (String(name ?? "").includes(".") ? String(name).split(".").pop().toLowerCase() : "");

function previewKind(item) {
  const ext = previewExtension(item.name);
  const kind = fileKind(item.name, item.mimeType);
  if (kind === "image" || kind === "pdf") return kind;
  if (PREVIEW_OFFICE[ext]) return "office";
  if (PREVIEW_ARCHIVE.has(ext)) return "archive";
  if (kind === "audio") return "sound";
  if (PREVIEW_VIDEO.has(ext) || (item.mimeType || "").startsWith("video/")) return "video";
  // A text, whatever its extension — or not: its content says it.
  return "text";
}

/** Its bytes — all of them, or the first `limit`. */
async function previewBytes(item, url, limit = 0) {
  if (item.file) return (limit ? item.file.slice(0, limit) : item.file).arrayBuffer();
  const res = await fetch(url, limit ? { headers: { Range: `bytes=0-${limit - 1}` } } : {});
  // An empty file has no first byte to give.
  if (res.status === 416) return new ArrayBuffer(0);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || t("common.errorStatus", { status: res.status }));
  const bytes = await res.arrayBuffer();
  return limit ? bytes.slice(0, limit) : bytes;
}

function previewNote(text) {
  const note = document.createElement("p");
  note.className = "fp-note";
  note.textContent = text;
  return note;
}

/* ---- An archive: its folders and files, nothing extracted ---- */

function previewArchiveUrl(item) {
  if (item.agentId) return `/api/agents/${encodeURIComponent(item.agentId)}/data/archive?path=${encodeURIComponent(item.path)}`;
  return item.archiveUrl ?? (item.url ? `${item.url}/archive` : "");
}

/** The flat names of an archive ("a/b/c.txt") as folders holding files. */
function archiveTree(entries) {
  const root = { folders: new Map(), files: [] };
  for (const entry of entries) {
    const parts = entry.name.split("/").filter((part) => part && part !== ".");
    if (parts.length === 0) continue;
    const name = entry.dir ? null : parts.pop();
    let at = root;
    for (const part of parts) {
      if (!at.folders.has(part)) at.folders.set(part, { folders: new Map(), files: [] });
      at = at.folders.get(part);
    }
    if (name !== null) at.files.push({ name, size: entry.size });
  }
  return root;
}

function drawArchive(tree, unfolded, depth = 0) {
  const list = document.createElement("ul");
  list.className = "fp-tree";
  const byName = (a, b) => a.localeCompare(b, I18n.locale, { numeric: true, sensitivity: "base" });
  const line = (picture, name, size) => {
    const picto = document.createElement("span");
    picto.className = "fp-tree-ico";
    picto.innerHTML = picture;
    const label = document.createElement("span");
    label.className = "fp-tree-name";
    label.textContent = name;
    label.title = name;
    const weight = document.createElement("span");
    weight.className = "fp-tree-size";
    weight.textContent = size;
    return [picto, label, weight];
  };
  for (const [name, folder] of [...tree.folders].sort(([a], [b]) => byName(a, b))) {
    const item = document.createElement("li");
    const box = document.createElement("details");
    box.open = unfolded || depth === 0 && tree.folders.size === 1;
    const head = document.createElement("summary");
    head.append(...line(hubSvg("folder"), name, tn("filePreview.archive.items", folder.folders.size + folder.files.length)));
    box.append(head, drawArchive(folder, unfolded, depth + 1));
    item.append(box);
    list.append(item);
  }
  for (const file of tree.files.sort((a, b) => byName(a.name, b.name))) {
    const item = document.createElement("li");
    item.className = "fp-tree-file";
    item.append(...line(fileGlyph(fileKind(file.name)), file.name, formatSize(file.size)));
    list.append(item);
  }
  return list;
}

async function fillArchivePreview(body, item, alive) {
  const address = previewArchiveUrl(item);
  // Not on the server yet: nothing there to list.
  if (!address) throw new Error(t("chat.files.wait"));
  const { entries, total, truncated, size, encrypted } = await api(address);
  if (!alive()) return;
  const box = document.createElement("div");
  box.className = "fp-archive";
  const head = document.createElement("p");
  head.className = "fp-archive-head";
  head.textContent = [tn("filePreview.archive.items", total), t("filePreview.archive.size", { size: formatSize(size) }), encrypted ? t("filePreview.archive.locked") : ""].filter(Boolean).join(" · ");
  box.append(head, drawArchive(archiveTree(entries), entries.length <= PREVIEW_UNFOLDED));
  if (total === 0) box.replaceChildren(previewNote(t("filePreview.archive.empty")));
  if (truncated) box.append(previewNote(t("filePreview.archive.cut", { count: entries.length })));
  body.replaceChildren(box);
}

/** Fills `body` with the file; gives what must be undone when it closes. */
async function fillFilePreview(body, item, url, alive) {
  const kind = previewKind(item);
  body.dataset.kind = kind;
  if (kind === "pdf") {
    const frame = document.createElement("iframe");
    frame.className = "fp-frame";
    frame.title = item.name;
    frame.src = url;
    body.replaceChildren(frame);
    return null;
  }
  if (kind === "video") {
    const video = document.createElement("video");
    video.className = "fp-video";
    video.controls = true;
    video.playsInline = true;
    video.src = url;
    video.addEventListener("error", () => alive() && body.replaceChildren(previewNote(t("filePreview.unplayable"))));
    body.replaceChildren(video);
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }
  if (kind === "sound") {
    // The one engine of Allkin's sounds; closed, the preview goes silent.
    const track = item.agentId ? { agentId: item.agentId, path: item.path, name: item.name } : { agentId: "", path: url, name: item.name, url };
    body.replaceChildren();
    const player = mountSoundPlayer(body, { track, folder: false });
    return () => {
      player.destroy();
      if (soundEngine.isCurrent(track)) soundEngine.stop();
    };
  }
  if (kind === "archive") {
    await fillArchivePreview(body, item, alive);
    return null;
  }
  if (kind === "office") {
    const { module, viewer: Viewer } = PREVIEW_OFFICE[previewExtension(item.name)];
    const [library, bytes] = await Promise.all([import(`/vendor/ooxml/${module}.mjs`), previewBytes(item, url)]);
    if (!alive()) return null;
    const box = document.createElement("div");
    box.className = "fp-office";
    body.replaceChildren(box);
    const desk = getComputedStyle(body).getPropertyValue("--bg-alt").trim() || "#eef1f6";
    const viewer = new library[Viewer](box, module === "xlsx" ? { enableElementSelection: true } : { background: desk, enableTextSelection: true, gap: 16, pageShadow: "0 1px 3px rgba(15, 23, 42, 0.18)" });
    const destroy = () => {
      try {
        viewer.destroy?.();
      } catch {
        // Gone with its document.
      }
    };
    try {
      await viewer.load(bytes);
    } catch (err) {
      destroy();
      throw err;
    }
    return destroy;
  }
  const bytes = new Uint8Array(await previewBytes(item, url, PREVIEW_TEXT_BYTES));
  if (!alive()) return null;
  if (bytes.includes(0)) {
    body.dataset.kind = "none";
    body.replaceChildren(previewNote(t("filePreview.none")));
    return null;
  }
  const text = new TextDecoder().decode(bytes);
  const shown = document.createElement("div");
  if (["md", "markdown"].includes(previewExtension(item.name)) && window.renderMarkdown) {
    shown.className = "fp-text md-body";
    shown.innerHTML = window.renderMarkdown(text, item.agentId ? { agentFiles: item.agentId } : {});
  } else {
    shown.className = "fp-text";
    const code = document.createElement("pre");
    const colours = window.Allkin?.capability?.("code-highlight");
    const language = colours?.languageForFilename?.(item.name);
    if (language && text.length <= PREVIEW_COLOUR_CHARS) code.innerHTML = colours.highlight(text, language);
    else code.textContent = text;
    shown.append(code);
  }
  body.replaceChildren(shown);
  if (!text) body.replaceChildren(previewNote(t("filePreview.empty")));
  else if (bytes.length >= PREVIEW_TEXT_BYTES) shown.append(previewNote(t("filePreview.cut", { size: formatSize(PREVIEW_TEXT_BYTES) })));
  return null;
}

function openFilePreview(item) {
  filePreview?.close();
  // Of this device: an address that lives as long as the window.
  const local = item.file ? URL.createObjectURL(item.file) : "";
  const url = local || item.url || dataFileUrl(item.agentId, item.path);
  if (previewKind(item) === "image") {
    openImageViewer({ src: url, name: item.name, caption: item.name, ...(item.agentId ? { agentId: item.agentId, path: item.path } : { loose: true }), onClose: () => local && URL.revokeObjectURL(local) });
    return;
  }
  const previousFocus = document.activeElement;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const modal = document.createElement("div");
  modal.className = "modal modal-tall att-preview";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", item.name);
  modal.tabIndex = -1;
  modal.innerHTML = '<div class="modal-head"><span class="modal-icon" aria-hidden="true"></span><h2 class="modal-title"></h2><span class="modal-head-meta"></span></div><div class="modal-body"></div>';
  const head = modal.querySelector(".modal-head");
  modal.querySelector(".modal-icon").innerHTML = fileGlyph(fileKind(item.name, item.mimeType));
  modal.querySelector(".modal-title").textContent = item.name;
  modal.querySelector(".modal-title").title = item.path || item.name;
  modal.querySelector(".modal-head-meta").textContent = [typeDeFichier(item.name), item.size ? formatSize(item.size) : ""].filter(Boolean).join(" · ");
  head.append(modalCloseButton());
  const body = modal.querySelector(".modal-body");
  body.append(previewNote(t("common.loading")));

  let undo = null;
  const close = () => {
    if (filePreview?.close !== close) return;
    filePreview = null;
    window.removeEventListener("keydown", onKey, true);
    undo?.();
    backdrop.remove();
    if (local) URL.revokeObjectURL(local);
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
  };
  // On the window, before what is under it: Escape closes the preview alone.
  const onKey = (e) => {
    if (e.key !== "Escape" || hubMenuAnchor) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  if (!item.file) {
    const foot = document.createElement("div");
    foot.className = "modal-foot";
    if (item.agentId) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "secondary";
      tab.innerHTML = `${hubSvg("doc")}<span></span>`;
      tab.lastElementChild.textContent = t("chat.image.openTab");
      tab.addEventListener("click", () => {
        close();
        openMessageFile(item.agentId, item);
      });
      foot.append(tab);
    }
    const save = document.createElement("a");
    save.className = "secondary";
    save.href = item.agentId ? dataFileUrl(item.agentId, item.path, true) : `${url}?download=1`;
    save.download = item.name;
    save.innerHTML = `${hubSvg("update")}<span></span>`;
    save.lastElementChild.textContent = t("common.download");
    foot.append(save);
    modal.append(foot);
  }

  backdrop.append(modal);
  document.body.append(backdrop);
  filePreview = { close };
  window.addEventListener("keydown", onKey, true);
  onModalDismiss(modal, close);
  backdrop.addEventListener("mousedown", (e) => e.target === backdrop && close());
  modal.focus({ preventScroll: true });

  const alive = () => filePreview?.close === close;
  fillFilePreview(body, item, url, alive).then(
    (done) => {
      if (alive()) undo = done;
      else done?.();
    },
    (err) => alive() && body.replaceChildren(previewNote(t("filePreview.failed", { message: err?.message ?? String(err) }))),
  );
}
