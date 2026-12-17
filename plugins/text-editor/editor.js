"use strict";
/* ============================================================================
   Plugin « Éditeur de texte » — l'onglet fichier d'Allkin.
   ----------------------------------------------------------------------------
   Déclare la nature d'onglet « file » (un fichier du data/ d'un agent) et les
   capacités :

     Allkin.capability("text-editor").openFile(agentId, path, name)
     Allkin.capability("text-editor").openFileAsRoot(agentId, path, name)
     Allkin.capability("text-editor").canOpen(name)
     Allkin.capability("code-highlight").highlight(text, language) -> HTML
     Allkin.capability("code-highlight").languageForFilename(name)

   Markdown goes through the "Markdown editor" plugin when it is there. An
   HTML page opens on its view, in a sandboxed frame (see "An HTML page"
   below), its source a click away in the code editor. Every other text opens
   in the CODE EDITOR: line numbers, highlight.js colouring (hljs.js, 80
   languages, a bundle built from node_modules — see scripts/hljs-entry.mjs),
   language detected from the name of the file or its content, and correctable
   by hand; find and replace, go to line, comments, indentation, word wrap,
   font size, saving as you type.

   A file of the machine (the explorer's scope "allkin", src/allkin-files.ts)
   that may not be changed from here — the explorer read only, the event log,
   a file the user Allkin runs as may not write — opens read only: the server
   says so and why (X-Allkin-Read-Only), and the editor shows it, changes
   nothing and saves nothing. A page of the machine shows its source, never
   the page: its scripts would read what sits beside it.

   "Edit as root" (the explorer's right click, src/allkin-admin.ts): the tab
   reads and saves its file with root's rights (`root=1` on the routes of the
   file), says so with a badge, and forgets it on a reload — root is asked for
   each time, never kept.
   ========================================================================== */
(() => {
const {
  activeTab,
  applyScroll,
  copyToClipboard,
  dataFileUrl,
  el,
  openTab,
  persistTabs,
  renderTabBar,
  returnToActiveTab,
  state,
} = window.Allkin.core;
const core = window.Allkin.core;
const hljs = window.AllkinHljs ?? null;
const bulle = (message, kind = "ok") => core.toast?.(message, kind);
// Translation: the dictionaries are in locales.js, loaded before this script.
const t = window.Allkin.t;
const tn = window.Allkin.tn;

/* ---- Languages ------------------------------------------------------------
   Names are those of highlight.js; labels are what the selector shows. A
   language of the bundle without a label here takes the one of hljs. Names of
   languages are proper names; only descriptive labels are translated. */
const LANG_LABELS = {
  javascript: "JavaScript", typescript: "TypeScript", json: "JSON", css: "CSS", scss: "SCSS", less: "Less",
  xml: "HTML / XML", markdown: "Markdown", yaml: "YAML", bash: "Shell (bash)", shell: t("plugin.text-editor.lang.shell"),
  python: "Python", php: "PHP", "php-template": t("plugin.text-editor.lang.phpTemplate"), ini: "INI / TOML", sql: "SQL", pgsql: "PostgreSQL",
  c: "C", cpp: "C++", csharp: "C#", java: "Java", kotlin: "Kotlin", swift: "Swift", go: "Go", rust: "Rust",
  ruby: "Ruby", perl: "Perl", lua: "Lua", dart: "Dart", scala: "Scala", haskell: "Haskell", elixir: "Elixir",
  erlang: "Erlang", r: "R", julia: "Julia", matlab: "MATLAB", powershell: "PowerShell", dockerfile: "Dockerfile",
  nginx: "Nginx", apache: "Apache", makefile: "Makefile", cmake: "CMake", diff: "Diff / patch", http: "HTTP",
  protobuf: "Protocol Buffers", latex: "LaTeX", vim: "Vim script", plaintext: t("plugin.text-editor.lang.plaintext"), properties: "Properties",
  objectivec: "Objective-C", groovy: "Groovy", gradle: "Gradle", awk: "AWK", vbscript: "VBScript", x86asm: t("plugin.text-editor.lang.x86asm"),
  arduino: "Arduino", django: "Django", handlebars: "Handlebars", twig: "Twig", coffeescript: "CoffeeScript",
  clojure: "Clojure", lisp: "Lisp", scheme: "Scheme", ocaml: "OCaml", fsharp: "F#", elm: "Elm", crystal: "Crystal",
  nim: "Nim", d: "D", fortran: "Fortran", basic: "BASIC", vbnet: "VB.NET", delphi: "Delphi / Pascal", prolog: "Prolog",
  haxe: "Haxe", tcl: "Tcl", smalltalk: "Smalltalk", dns: t("plugin.text-editor.lang.dns"), ldif: "LDIF", accesslog: t("plugin.text-editor.lang.accesslog"),
};

/* Noms de fichiers sans extension parlante. */
const NAME_LANGUAGE = {
  dockerfile: "dockerfile", containerfile: "dockerfile", makefile: "makefile", gnumakefile: "makefile",
  "cmakelists.txt": "cmake", ".env": "bash", ".bashrc": "bash", ".zshrc": "bash", ".profile": "bash",
  ".bash_profile": "bash", "nginx.conf": "nginx", ".htaccess": "apache", ".gitignore": "plaintext",
  ".gitconfig": "ini", ".editorconfig": "ini", ".npmrc": "ini", "gemfile": "ruby", "rakefile": "ruby",
  "vagrantfile": "ruby", "jenkinsfile": "groovy", "caddyfile": "plaintext", "readme": "markdown", "license": "plaintext",
};

/** Le nom canonique d'un langage ou d'un alias (« rs » → « rust »), ou null. */
function canonicalLanguage(alias) {
  if (!hljs || !alias) return null;
  const def = hljs.getLanguage(String(alias).toLowerCase());
  if (!def) return null;
  return hljs.listLanguages().find((id) => hljs.getLanguage(id) === def) ?? null;
}

function langLabel(id) {
  return LANG_LABELS[id] ?? hljs?.getLanguage(id)?.name ?? id;
}

let languagesCache = null;
function allLanguages() {
  if (!hljs) return [];
  languagesCache ??= hljs
    .listLanguages()
    .filter((id) => id !== "plaintext")
    .map((id) => ({ id, label: langLabel(id) }))
    .sort((a, b) => a.label.localeCompare(b.label, window.Allkin.i18n.locale));
  return languagesCache;
}

/** Langage déduit du NOM du fichier, ou null. */
function languageForFilename(filename) {
  const name = String(filename ?? "").split("/").pop().toLowerCase();
  if (NAME_LANGUAGE[name]) return NAME_LANGUAGE[name];
  const ext = name.includes(".") ? name.split(".").pop() : "";
  if (!ext) return null;
  return canonicalLanguage(ext);
}

/** Langage deviné au CONTENU, quand le nom ne dit rien. Prudent : en dessous
 *  d'une certaine confiance, mieux vaut du texte brut qu'une coloration fausse. */
const SHEBANG = [
  [/python/, "python"], [/\b(?:bash|sh|zsh|ksh|dash)\b/, "bash"], [/\bnode\b|\bdeno\b|\bbun\b/, "javascript"],
  [/\bruby\b/, "ruby"], [/\bperl\b/, "perl"], [/\bphp\b/, "php"], [/\blua\b/, "lua"], [/\bpwsh|powershell\b/, "powershell"],
  [/\bRscript\b/, "r"], [/\bjulia\b/, "julia"], [/\bawk\b/, "awk"], [/\btclsh|wish\b/, "tcl"], [/\belixir\b/, "elixir"],
];

function guessLanguage(text) {
  if (!hljs || !text.trim()) return null;
  // Un shebang dit tout : « #!/usr/bin/env python3 » vaut une extension.
  const first = text.slice(0, 200).split("\n")[0];
  if (first.startsWith("#!")) {
    for (const [re, lang] of SHEBANG) if (re.test(first)) return lang;
  }
  if (/^<\?xml\b|^<!doctype html\b|^<html\b/i.test(text.trimStart())) return "xml";
  if (/^\s*[{[]/.test(text) && /[}\]]\s*$/.test(text)) {
    try {
      JSON.parse(text);
      return "json";
    } catch {
      // pas du JSON
    }
  }
  try {
    const r = hljs.highlightAuto(text.slice(0, 20_000));
    return r.language && r.relevance >= 6 ? r.language : null;
  } catch {
    return null;
  }
}

function highlightCode(text, language) {
  if (!hljs || !language || language === "plaintext") return escapeHtml(text);
  try {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(text);
  }
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/* Le préfixe de commentaire de ligne, ou le couple de bloc, par langage. */
const LINE_COMMENT = {
  "//": ["javascript", "typescript", "c", "cpp", "csharp", "java", "kotlin", "swift", "go", "rust", "dart", "scala", "php", "groovy", "gradle", "d", "haxe", "objectivec", "arduino", "protobuf"],
  "#": ["python", "bash", "shell", "yaml", "ruby", "perl", "r", "julia", "makefile", "dockerfile", "nginx", "ini", "properties", "powershell", "elixir", "crystal", "nim", "awk", "tcl", "cmake", "coffeescript", "apache", "plaintext"],
  "--": ["sql", "pgsql", "lua", "haskell", "elm"],
  "%": ["latex", "erlang", "matlab", "prolog"],
  ";": ["lisp", "scheme", "clojure", "x86asm"],
  '"': ["vim"],
  "'": ["vbscript", "vbnet", "basic"],
};
const BLOCK_COMMENT = { css: ["/* ", " */"], scss: ["/* ", " */"], less: ["/* ", " */"], xml: ["<!-- ", " -->"], markdown: ["<!-- ", " -->"], handlebars: ["<!-- ", " -->"], twig: ["{# ", " #}"], django: ["{# ", " #}"], ocaml: ["(* ", " *)"], fsharp: ["(* ", " *)"], delphi: ["{ ", " }"], smalltalk: ['" ', ' "'] };

function commentSyntax(language) {
  for (const [prefix, langs] of Object.entries(LINE_COMMENT)) if (langs.includes(language)) return { line: prefix };
  if (BLOCK_COMMENT[language]) return { block: BLOCK_COMMENT[language] };
  return null;
}

/* ---- Réglages retenus sur l'appareil ---------------------------------------
   Le langage choisi à la main et le retour à la ligne, par fichier ; la
   taille de police, pour tous. */
const PREFS_KEY = "allkin.textEditor.v1";
function readPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
}
function writePrefs(p) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // stockage indisponible : les réglages valent pour cette visite
  }
}
const fileKey = (tab) => `${tab.agentId}/${tab.path}`;
function filePref(tab) {
  return readPrefs().files?.[fileKey(tab)] ?? {};
}
function setFilePref(tab, patch) {
  const p = readPrefs();
  p.files ??= {};
  p.files[fileKey(tab)] = { ...p.files[fileKey(tab)], ...patch };
  // Bornée : au-delà, les plus anciennes entrées tombent.
  const keys = Object.keys(p.files);
  if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete p.files[k];
  writePrefs(p);
}
function fontSizePref() {
  const v = Number(readPrefs().fontSize);
  return Number.isFinite(v) && v >= 10 && v <= 24 ? v : 14;
}

/* ---- Nature d'un fichier ---------------------------------------------------
   Ce qui s'ouvre autrement que comme du code : le markdown (éditeur vivant),
   les images et les PDF (visionneuse). Le reste est du texte, coloré si l'on
   sait, brut sinon — une extension inconnue n'empêche plus d'ouvrir. Seuls
   les binaires connus restent fermés. */
const FILE_EXT = {
  markdown: ["md", "markdown", "mdown", "mkd"],
  html: ["html", "htm"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"],
  pdf: ["pdf"],
  // Word, Excel, PowerPoint: shown, never edited here — an agent changes them (2026-10-30).
  office: ["docx", "xlsx", "pptx"],
  // Played by Allkin's player (core.sound, 2026-12-17).
  sound: ["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "weba"],
};
const BINARY_EXT = new Set([
  "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "exe", "dll", "so", "dylib", "bin", "iso", "img", "dmg",
  "mp4", "mov", "webm", "mkv", "avi", "doc", "xls", "ppt",
  "odt", "ods", "odp", "ttf", "otf", "woff", "woff2", "eot", "sqlite", "db", "pyc", "class", "jar", "wasm",
  "heic", "psd", "ai",
]);

function fileKind(filename) {
  const ext = filename.includes(".") ? filename.split(".").pop().toLowerCase() : "";
  for (const [kind, exts] of Object.entries(FILE_EXT)) if (exts.includes(ext)) return kind;
  return BINARY_EXT.has(ext) ? "other" : "text";
}

function isEditableKind(kind) {
  return kind === "markdown" || kind === "html" || kind === "text";
}

/** Has a view and a source: the toggle of the header goes from one to the other. */
function hasView(kind) {
  return kind === "markdown" || kind === "html";
}

/* The source of a page is shown in mode "code", that of a markdown file in
   mode "edit". A tab saved before pages had a view (2026-10-19) says "edit"
   for an HTML file: it opens on the page. */
function isEditing(tab) {
  return tab.mode === "edit" || tab.mode === "code";
}

/** The files of the machine, as the explorer reaches them: no page view (the
 *  server refuses it, src/server/html-preview.ts). */
const MACHINE_SCOPE = "allkin";
const pageAllowed = (tab) => tab.agentId !== MACHINE_SCOPE;

/** The header's toggle between a view and its source: not on a read-only
 *  file (its view only, or its source only), nor on a page of the machine. */
function canToggle(tab, kind) {
  return hasView(kind) && !isReadOnly(tab) && (kind !== "html" || pageAllowed(tab));
}

/** The agent working on this file now — the work file of one of its
 *  conversations (web/work-file.js) —, or null. */
const fileLocks = () => window.Allkin.core.fileLocks;
const agentLock = (tab) => (tab.agentId && tab.agentId !== MACHINE_SCOPE ? fileLocks()?.lock(tab.agentId, tab.path) ?? null : null);

/** Read only: by the disk (tab.readOnly, the server's reason), or while an
 *  agent works on the file — read, searched, copied, never changed. */
const isReadOnly = (tab) => Boolean(tab.readOnly) || Boolean(agentLock(tab));

/** Why the tab is read only, in the user's words. */
const readOnlyText = (tab) =>
  tab.readOnly
    ? t(`plugin.text-editor.readOnly.${tab.readOnly}`)
    : t("plugin.text-editor.agent.working", { agent: fileLocks()?.agentName(agentLock(tab)?.agentId) ?? "" });

/** The address of the tab's file: as root when it was opened so ("Edit as
 *  root"), the routes of the file then reading and saving through sudo. */
function fileUrl(tab, download = false) {
  return dataFileUrl(tab.agentId, tab.path, download) + (tab.asRoot ? "&root=1" : "");
}

/** The tabs "Edit as root" opened, until they are shown: a tab learns it is
 *  root's before its file is read. Never kept: a reload asks again. */
const rootRequests = new Set();
const rootKey = (agentId, path) => `${agentId}\n${path}`;

function openFileAsRoot(agentId, path, name) {
  const open = state.tabs.find((t) => t.kind === "file" && t.agentId === agentId && t.path === path);
  // Read again, as root: what Allkin's user could read of it may be all there was.
  if (open && !open.dirty) {
    open.asRoot = true;
    open.loaded = false;
  } else if (!open) {
    rootRequests.add(rootKey(agentId, path));
  }
  openTab(agentId, "file", { path, name });
}

/** What the server says of a file of the machine: why it is read only, or
 *  null ("none", or a file of an agent, which says nothing). */
function readOnlyOf(res) {
  const reason = res.headers.get("X-Allkin-Read-Only");
  return reason && reason !== "none" ? reason : null;
}

/** The mode a loaded file may take: markdown read only shows formatted,
 *  never in its editor; the header's toggle only where it may go. */
function settleFileMode(tab, kind) {
  // An agent at work on it: the formatted view meanwhile, the editor back after.
  if (agentLock(tab) && kind === "markdown" && tab.mode === "edit") {
    tab.modeBeforeAgent = "edit";
    tab.mode = "preview";
  }
  if (tab.readOnly && kind === "markdown") tab.mode = "preview";
  el("file-mode-btn").classList.toggle("hidden", !canToggle(tab, kind));
}

/** A file is read again each time it is shown, and each time the server
 *  says it changed on the disk (an agent, a command, another
 *  device), behind what the tab shows; a file of the machine may also have
 *  changed its mode. What changed shows, where the reader was; nothing while
 *  it is being edited. */
async function refreshFile(tab) {
  // An edit made meanwhile wins, even saved already: the answer predates it.
  const edits = tab.edits ?? 0;
  let res;
  let content;
  try {
    res = await fetch(fileUrl(tab));
    if (!res.ok) return;
    content = await res.text();
  } catch {
    return;
  }
  const readOnly = readOnlyOf(res);
  if (tab.dirty || (tab.edits ?? 0) !== edits || (content === tab.content && readOnly === tab.readOnly)) return;
  tab.content = content;
  tab.readOnly = readOnly;
  if (activeTab() !== tab) return;
  redrawKeepingPlace(tab);
}

/** The tab drawn again, the reader's scroll where it was. */
function redrawKeepingPlace(tab) {
  const scroller = () => [ta(), el("file-live"), el("file-preview")].find((n) => n && !n.classList.contains("hidden") && !n.closest(".hidden"));
  const before = scroller();
  const top = before?.scrollTop ?? 0;
  settleFileMode(tab, fileKind(tab.name));
  applyFileMode(tab);
  const after = scroller();
  if (after) after.scrollTop = top;
  renderAgentStrip(tab);
}

/** A sound opened by a click plays at once; a tab only shown again, or brought
 *  back by a reload, waits for its button. */
function openFileTab(agentId, path, name) {
  openTab(agentId, "file", { path, name });
  if (fileKind(name) === "sound") core.sound?.play({ agentId, path, name });
}

/* ---- Affichage d'un onglet ----------------------------------------------- */

async function renderFileView(tab) {
  const kind = fileKind(tab.name);
  destroySoundPlayer();
  if (rootRequests.delete(rootKey(tab.agentId, tab.path))) {
    tab.asRoot = true;
    tab.loaded = false;
  }
  el("file-error").classList.add("hidden");
  renderRootBadge(tab);
  el("file-mode-btn").classList.toggle("hidden", !canToggle(tab, kind));
  el("file-copy-btn").classList.toggle("hidden", !isEditableKind(kind));
  if (kind === "html") {
    if (!pageAllowed(tab)) tab.mode = "code";
    else if (tab.mode !== "code") tab.mode = "preview";
  } else if (!tab.mode) {
    tab.mode = kind === "markdown" ? "preview" : "edit";
  }

  if (!isEditableKind(kind)) {
    renderAgentStrip(tab);
    renderFileMedia(tab, kind);
    return;
  }

  if (!tab.loaded) {
    el("file-editor-wrap").classList.add("hidden");
    el("file-html").classList.add("hidden");
    el("file-preview").classList.remove("hidden");
    el("file-preview").textContent = t("common.loading");
    try {
      const res = await fetch(fileUrl(tab));
      // The server's reason — refused, missing —, its status only without one.
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || t("common.errorStatus", { status: res.status }));
      const content = await res.text();
      tab.content = content;
      tab.readOnly = readOnlyOf(res);
      tab.loaded = true;
      // L'onglet a pu changer pendant le chargement.
      if (activeTab() !== tab) return;
    } catch (err) {
      showFileError(t("plugin.text-editor.load.failed", { message: err.message }));
      el("file-preview").textContent = "";
      return;
    }
  } else if (!tab.dirty) {
    void refreshFile(tab);
  }
  settleFileMode(tab, kind);
  applyFileMode(tab);
  renderAgentStrip(tab);
}

function renderFileMedia(tab, kind) {
  const mediaEl = el("file-media");
  // An Office viewer of the same file stays (its scroll, its sheet); another goes.
  if (kind === "office" && officeViewer?.tabId === tab.id && mediaEl.contains(officeViewer.box)) {
    mediaEl.classList.remove("hidden");
    hideTextPanes();
    return;
  }
  destroyOfficeViewer();
  mediaEl.classList.remove("is-office");
  mediaEl.innerHTML = "";
  mediaEl.classList.remove("hidden");
  hideTextPanes();

  const mediaUrl = fileUrl(tab);
  if (kind === "image") {
    const img = document.createElement("img");
    img.src = mediaUrl;
    img.alt = tab.name;
    img.className = "file-media-image";
    mediaEl.appendChild(img);
  } else if (kind === "pdf") {
    const iframe = document.createElement("iframe");
    iframe.src = mediaUrl;
    iframe.className = "file-media-frame";
    mediaEl.appendChild(iframe);
  } else if (kind === "office") {
    void mountOfficeViewer(tab, mediaEl);
  } else if (kind === "sound" && core.sound) {
    showSound(tab, mediaEl);
  } else {
    const note = document.createElement("p");
    note.className = "dim";
    note.textContent = t("plugin.text-editor.media.noPreview");
    mediaEl.appendChild(note);
  }
}

/* ---- A sound (2026-12-17) -------------------------------------------------------
   Played where it is, never downloaded first. The player is the core's
   (web/audio-player.js, core.sound): one sound at a time, that goes on when
   the tab is left, commanded from here and from the tool of the tab bar
   alike. The tab goes to the sound that takes the place of its own — before,
   after, or chosen in the folder's list. */
let soundPlayer = null;

const soundTrack = (tab) => ({ agentId: tab.agentId, path: tab.path, name: tab.name, root: Boolean(tab.asRoot) });

function destroySoundPlayer() {
  soundPlayer?.destroy();
  soundPlayer = null;
  el("file-view").classList.remove("is-sound");
  el("file-sound-head").classList.add("hidden");
  el("file-sound-download").classList.add("hidden");
}

function showSound(tab, host) {
  const track = soundTrack(tab);
  el("file-view").classList.add("is-sound");
  el("file-sound-head").classList.remove("hidden");
  el("file-sound-download").classList.remove("hidden");
  el("file-sound-name").textContent = tab.name;
  el("file-sound-name").title = tab.path;
  const format = tab.name.split(".").pop().toUpperCase();
  const meta = (size) => [format, size != null ? core.formatSize(size) : "", core.sound.place(track)].filter(Boolean).join(" · ");
  el("file-sound-meta").textContent = meta(null);
  soundPlayer = core.sound.mount(host, { track, onTrack: (next) => followSound(tab, next) });
  const mounted = soundPlayer;
  core.sound.siblings(track).then((list) => {
    const entry = list.find((item) => item.path === tab.path);
    if (entry && soundPlayer === mounted) el("file-sound-meta").textContent = meta(entry.size);
  }, () => {});
}

/** The tab shows the sound that took the place of its own — or gives way to
 *  the tab that has it already. */
function followSound(tab, next) {
  if (activeTab() !== tab) return;
  const open = state.tabs.find((other) => other !== tab && other.kind === "file" && other.agentId === next.agentId && other.path === next.path);
  if (!open) {
    tab.path = next.path;
    tab.name = next.name;
    tab.asRoot = false;
    persistTabs();
  }
  core.activateTab(open ?? tab);
}

/** What belongs to a text: hidden while a picture, a PDF or a document is shown. */
function hideTextPanes() {
  for (const id of ["file-preview", "file-live", "file-html", "file-reload-btn", "file-editor-wrap", "md-toolbar", "file-path-wrap", "file-fullscreen-btn", "code-toolbar", "code-find", "code-status"]) {
    el(id).classList.add("hidden");
  }
  unmountFileLiveEditor();
  setFileFullscreen(false);
  el("file-view").classList.remove("is-code", "is-page");
  el("file-save-state").textContent = "";
}

/* ---- Word, Excel, PowerPoint (2026-10-30) ---------------------------------------
   Shown, never edited here: an agent changes them (its office_* tools, the
   work file of a conversation). The viewer is @silurus/ooxml (MIT), a pinned dependency
   that Allkin serves at /vendor/ooxml/ — its parsers are WebAssembly, its
   pages canvases with a layer that lets the text be selected and copied.
   Loaded only when such a file is opened. The page shows the formulas'
   results as the file keeps them: nothing is computed again here. */
const OFFICE_VIEWERS = {
  docx: { module: "docx", viewer: "DocxScrollViewer" },
  pptx: { module: "pptx", viewer: "PptxScrollViewer" },
  xlsx: { module: "xlsx", viewer: "XlsxViewer" },
};
let officeViewer = null;
let officeLoads = 0;

function destroyOfficeViewer() {
  try {
    officeViewer?.viewer?.destroy?.();
  } catch {
    // Gone with its document.
  }
  officeViewer = null;
}

/** The desk behind the pages: the page's ground, so it follows the theme. */
const officeDesk = () => getComputedStyle(el("file-view")).getPropertyValue("--bg-alt").trim() || "#eef1f6";

async function readOfficeFile(tab) {
  const res = await fetch(fileUrl(tab));
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || t("common.errorStatus", { status: res.status }));
  return res.arrayBuffer();
}

async function mountOfficeViewer(tab, host) {
  const load = ++officeLoads;
  const ext = tab.name.split(".").pop().toLowerCase();
  const kind = OFFICE_VIEWERS[ext];
  host.classList.add("is-office");
  const box = document.createElement("div");
  box.className = "file-office";
  box.textContent = t("common.loading");
  host.appendChild(box);
  try {
    const [module, bytes] = await Promise.all([import(`/vendor/ooxml/${kind.module}.mjs`), readOfficeFile(tab)]);
    if (load !== officeLoads || activeTab() !== tab) return;
    box.textContent = "";
    const options =
      ext === "xlsx"
        ? { enableElementSelection: true }
        : { background: officeDesk(), enableTextSelection: true, gap: 16, pageShadow: "0 1px 3px rgba(15, 23, 42, 0.18)" };
    const viewer = new module[kind.viewer](box, options);
    officeViewer = { tabId: tab.id, viewer, box };
    await viewer.load(bytes);
  } catch (err) {
    if (load !== officeLoads) return;
    destroyOfficeViewer();
    showOfficeFailure(box, err);
  }
}

/** It could not be shown: said, with the way to open it elsewhere. */
function showOfficeFailure(box, err) {
  box.replaceChildren();
  box.classList.add("is-failed");
  const note = document.createElement("p");
  note.className = "dim";
  note.textContent = t("plugin.text-editor.office.failed", { message: err?.message ?? String(err) });
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = t("common.download");
  button.addEventListener("click", () => el("file-download-btn").click());
  box.append(note, button);
}

/** The file changed on the disk (an agent wrote it): read again, the viewer kept. */
async function reloadOfficeViewer(tab) {
  if (!officeViewer || officeViewer.tabId !== tab.id) return;
  const current = officeViewer;
  try {
    const bytes = await readOfficeFile(tab);
    if (officeViewer !== current) return;
    await current.viewer.load(bytes);
  } catch (err) {
    if (officeViewer === current) {
      destroyOfficeViewer();
      showOfficeFailure(current.box, err);
    }
  }
}

function applyFileMode(tab) {
  const editing = isEditing(tab);
  const kind = fileKind(tab.name);
  const live = editing && kind === "markdown" && Boolean(window.Allkin.capability("markdown-editor"));
  const code = editing && !live;
  const page = !editing && kind === "html";

  el("file-media").classList.add("hidden");
  el("md-toolbar").classList.toggle("hidden", !live);
  el("file-live").classList.toggle("hidden", !live);
  el("file-editor-wrap").classList.toggle("hidden", !code);
  el("file-preview").classList.toggle("hidden", editing || page);
  el("file-html").classList.toggle("hidden", !page);
  el("file-reload-btn").classList.toggle("hidden", !page);
  el("file-mode-btn").textContent = editing ? t("plugin.text-editor.mode.preview") : t("plugin.text-editor.mode.edit");
  el("code-toolbar").classList.toggle("hidden", !code);
  el("code-status").classList.toggle("hidden", !code);
  el("file-view").classList.toggle("is-code", code);
  el("file-view").classList.toggle("is-page", page);
  if (!code) closeFind();

  el("file-path-wrap").classList.toggle("hidden", editing);
  if (!editing) {
    el("file-path-text").textContent = tab.path;
    el("file-path-text").title = tab.path;
  }
  // Every text has it — written or read, code, markdown, a page —, and going
  // from a view to its source keeps the full screen.
  el("file-fullscreen-btn").classList.remove("hidden");

  if (live) mountFileLiveEditor(tab);
  else unmountFileLiveEditor();
  // Its source is being changed: the page it showed goes, scripts and all.
  if (editing && pageFrame?.tabId === tab.id) dropPageFrame();

  if (live) {
    // mountFileLiveEditor a déjà peint le document
  } else if (code) {
    mountCodeEditor(tab);
  } else if (page) {
    void showPage(tab);
  } else {
    el("file-preview").innerHTML = window.renderMarkdown ? window.renderMarkdown(tab.content, { agentFiles: tab.agentId }) : "";
  }
  renderFileSaveState(tab);
  applyScroll();
}

/* ---- An HTML page -------------------------------------------------------------
   Shown as a browser shows it, never in Allkin's origin: the frame is
   sandboxed without allow-same-origin, and its address comes from the server
   (src/server/html-preview.ts) with a ticket that also opens the files beside
   the page — the session cookie does not go with what a sandboxed page asks
   for. Its scripts run and reach nothing of Allkin. The frame stays while the
   tab is left and comes back as it was; the reload button, a return from the
   source or another page in its place load it again. */

const PAGE_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals";
/** The page shown: { tabId, content }; null when there is none. */
let pageFrame = null;
let pageRequest = 0;

function dropPageFrame() {
  pageFrame = null;
  el("file-html").replaceChildren();
}

async function showPage(tab, { reload = false } = {}) {
  if (!reload && pageFrame?.tabId === tab.id && pageFrame.content === tab.content) return;
  dropPageFrame();
  const request = ++pageRequest;
  const stillWanted = () => request === pageRequest && activeTab() === tab && tab.mode === "preview";
  // The frame reads the file on disk: an edit not written yet goes first.
  if (tab.dirty) await saveFileTab(tab);
  if (!stillWanted()) return;
  let url;
  try {
    ({ url } = await core.api(`/api/agents/${tab.agentId}/data/preview`, { method: "POST", body: JSON.stringify({ path: tab.path }) }));
  } catch (err) {
    if (stillWanted()) showFileError(t("plugin.text-editor.page.failed", { message: err.message }));
    return;
  }
  if (!stillWanted()) return;
  const frame = document.createElement("iframe");
  frame.className = "file-media-frame";
  frame.title = tab.name;
  frame.setAttribute("sandbox", PAGE_SANDBOX);
  frame.referrerPolicy = "no-referrer";
  frame.src = url;
  el("file-html").replaceChildren(frame);
  pageFrame = { tabId: tab.id, content: tab.content };
}

/* ---- L'éditeur vivant (markdown) ----------------------------------------- */

let fileLiveEditor = null;
let fileLiveEditorTabId = null;

const RASTER = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i;

function safeUploadName(name) {
  const dot = name.lastIndexOf(".");
  const clean = (part) => part.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "");
  const base = clean(dot > 0 ? name.slice(0, dot) : name) || "fichier";
  const ext = dot > 0 ? clean(name.slice(dot + 1)).toLowerCase() : "";
  return ext ? `${base}.${ext}` : base;
}

async function freeUploadName(agentId, folder, name) {
  let taken;
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/data?path=${encodeURIComponent(folder)}`);
    if (!res.ok) return name;
    taken = new Set(((await res.json()).entries ?? []).map((entry) => entry.name));
  } catch {
    return name;
  }
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let n = 2;
  while (taken.has(`${base}-${n}${ext}`)) n++;
  return `${base}-${n}${ext}`;
}

function liveEditorFiles(tab) {
  const folder = tab.path.includes("/") ? tab.path.slice(0, tab.path.lastIndexOf("/")) : "";
  return {
    async upload(file) {
      const target = [folder, /^image\//.test(file.type) ? "images" : "fichiers"].filter(Boolean).join("/");
      const name = await freeUploadName(tab.agentId, target, safeUploadName(file.name));
      const form = new FormData();
      form.append("path", `${target}/${name}`);
      form.append("file", file, name);
      const res = await fetch(`/api/agents/${encodeURIComponent(tab.agentId)}/data/upload`, { method: "POST", body: form });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload.path) throw new Error(payload.error || t("plugin.text-editor.upload.errorStatus", { status: res.status }));
      return { src: payload.path, name: file.name };
    },
    resolve(src, usage) {
      let path = String(src ?? "").trim();
      try {
        path = decodeURIComponent(path);
      } catch {
        // adresse mal encodée : prise telle quelle
      }
      path = path.replace(/^\.\//, "").replace(/^data\//, "");
      if (!path || path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "." || part === "")) return null;
      const inline = usage === "image" || RASTER.test(path) || /\.pdf$/i.test(path);
      return dataFileUrl(tab.agentId, path, !inline);
    },
  };
}

function mountFileLiveEditor(tab) {
  if (fileLiveEditor && fileLiveEditorTabId === tab.id) {
    fileLiveEditor.render();
    return;
  }
  unmountFileLiveEditor();
  fileLiveEditor = window.Allkin.capability("markdown-editor").create({
    host: el("file-live"),
    toolbar: el("md-toolbar"),
    spellcheck: false,
    // The file tab has its own full screen, the last button of its bar: the whole view goes.
    fullscreen: false,
    files: liveEditorFiles(tab),
    doc: {
      getContent: () => tab.content,
      setContent: (next) => {
        tab.content = next;
        markFileDirty(tab);
      },
      isActive: () => activeTab() === tab && tab.mode === "edit",
    },
  });
  fileLiveEditorTabId = tab.id;
  fileLiveEditor.render();
}

function unmountFileLiveEditor() {
  fileLiveEditor?.destroy();
  fileLiveEditor = null;
  fileLiveEditorTabId = null;
}

/* ---- L'éditeur de code --------------------------------------------------- */

const ta = () => el("file-editor");
const wrapEl = () => el("file-editor-wrap");

/** Le langage effectif d'un onglet : choisi à la main, sinon déduit du nom,
 *  sinon deviné au contenu, sinon texte brut. */
function effectiveLanguage(tab) {
  if (tab.language) return tab.language;
  if (tab.detectedLanguage === undefined) {
    tab.detectedLanguage = languageForFilename(tab.name) ?? guessLanguage(tab.content ?? "");
  }
  return tab.detectedLanguage ?? "plaintext";
}

/** Indentation du fichier : tabulation, ou n espaces (2 par défaut). */
function detectIndent(text) {
  let tabs = 0;
  const spaces = new Map();
  for (const line of text.split("\n").slice(0, 400)) {
    const m = /^( +|\t+)\S/.exec(line);
    if (!m) continue;
    if (m[1][0] === "\t") tabs++;
    else spaces.set(m[1].length, (spaces.get(m[1].length) ?? 0) + 1);
  }
  let best = 0;
  let bestCount = 0;
  for (const [n, c] of spaces) if (n <= 8 && c > bestCount) [best, bestCount] = [n, c];
  if (tabs > bestCount) return "\t";
  // Deux espaces gagnent souvent par accident (une ligne indentée de 4 en
  // compte aussi une de 2) : on garde la plus petite unité observée ≥ 2.
  const units = [...spaces.keys()].filter((n) => n >= 2 && n <= 8).sort((a, b) => a - b);
  return " ".repeat(units[0] ?? best ?? 2);
}

function mountCodeEditor(tab) {
  const textarea = ta();
  // Read only: looked at, searched, copied — never changed.
  const locked = isReadOnly(tab);
  textarea.readOnly = locked;
  el("code-comment-btn").classList.toggle("hidden", locked);
  el("code-find").querySelector(".code-find-replace").classList.toggle("hidden", locked);
  el("code-replace-one").classList.toggle("hidden", locked);
  el("code-replace-all").classList.toggle("hidden", locked);
  if (textarea.value !== tab.content) {
    textarea.value = tab.content;
    // A new text: the caret at its start (a value set puts it at the end, and
    // the focus given by the toggle would then scroll to the last line).
    textarea.setSelectionRange(0, 0);
  }
  const pref = filePref(tab);
  if (tab.language === undefined) tab.language = pref.language ?? null;
  const language = effectiveLanguage(tab);
  const kind = fileKind(tab.name);
  // Texte brut et markdown sans éditeur vivant : le retour à la ligne est
  // naturel ; le code, lui, garde ses lignes entières.
  if (tab.wrap === undefined) tab.wrap = pref.wrap ?? (language === "plaintext" || kind === "markdown");
  tab.indentUnit ??= detectIndent(tab.content ?? "");
  wrapEl().style.setProperty("--code-size", `${fontSizePref()}px`);
  wrapEl().classList.toggle("is-wrapping", Boolean(tab.wrap));
  wrapEl().classList.toggle("no-gutter", Boolean(tab.wrap));
  el("code-wrap-btn").classList.toggle("active", Boolean(tab.wrap));
  el("code-wrap-btn").setAttribute("aria-pressed", String(Boolean(tab.wrap)));
  renderLanguageSelect(tab);
  renderCodeLayer(tab);
  renderGutter(tab);
  renderStatus(tab);
}

function renderLanguageSelect(tab) {
  const select = el("code-lang");
  const detected = tab.detectedLanguage ?? "plaintext";
  select.replaceChildren();
  const auto = new Option(t("plugin.text-editor.language.auto", { language: langLabel(detected) }), "");
  select.add(auto);
  select.add(new Option(t("plugin.text-editor.lang.plaintext"), "plaintext"));
  for (const { id, label } of allLanguages()) select.add(new Option(label, id));
  select.value = tab.language ?? "";
  select.title = tab.language ? t("plugin.text-editor.language.chosen", { language: langLabel(tab.language) }) : t("plugin.text-editor.language.detected", { language: langLabel(detected) });
}

let layerTimer = null;
const HIGHLIGHT_MAX_BYTES = 400_000;

/** Repeint le calque coloré. Différé d'un souffle pendant la frappe : un gros
 *  fichier recoloré à chaque touche ferait bégayer la saisie. */
function renderCodeLayer(tab, { immediate = true } = {}) {
  clearTimeout(layerTimer);
  const paint = () => {
    const language = effectiveLanguage(tab);
    const text = ta().value;
    const colored = language !== "plaintext" && text.length <= HIGHLIGHT_MAX_BYTES;
    wrapEl().classList.toggle("has-highlight", colored);
    // Un « \n » de plus : une dernière ligne vide dans la zone de saisie doit
    // exister aussi dans le calque, sinon le fond s'arrête une ligne trop tôt.
    el("file-editor-highlight").innerHTML = colored ? highlightCode(text, language) + "\n" : "";
    syncScroll();
  };
  if (immediate) paint();
  else layerTimer = setTimeout(paint, 60);
}

function renderGutter(tab) {
  const gutter = el("file-editor-gutter");
  if (tab.wrap) {
    gutter.textContent = "";
    return;
  }
  const n = countLines(ta().value);
  if (gutter.dataset.lines === String(n)) return;
  gutter.dataset.lines = String(n);
  let s = "";
  for (let i = 1; i <= n; i++) s += i + "\n";
  gutter.textContent = s;
  syncScroll();
}

function countLines(text) {
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function syncScroll() {
  const textarea = ta();
  el("file-editor-highlight").scrollTop = textarea.scrollTop;
  el("file-editor-highlight").scrollLeft = textarea.scrollLeft;
  el("file-editor-gutter").scrollTop = textarea.scrollTop;
}
ta().addEventListener("scroll", syncScroll);

function renderStatus(tab) {
  const textarea = ta();
  const pos = textarea.selectionStart;
  const before = textarea.value.slice(0, pos);
  const line = countLines(before);
  const col = pos - before.lastIndexOf("\n");
  const sel = textarea.selectionEnd - textarea.selectionStart;
  el("code-status-pos").textContent = sel
    ? t("plugin.text-editor.status.positionSelection", { line, column: col, selected: sel })
    : t("plugin.text-editor.status.position", { line, column: col });
  const total = countLines(textarea.value);
  el("code-status-lines").textContent = tn("plugin.text-editor.status.lines", total);
  el("code-status-indent").textContent = tab.indentUnit === "\t" ? t("plugin.text-editor.status.tabs") : t("plugin.text-editor.status.spaces", { size: tab.indentUnit?.length ?? 2 });
  el("code-status-lang").textContent = langLabel(effectiveLanguage(tab));
}

function currentFileTab() {
  const tab = activeTab();
  return tab && tab.kind === "file" && !el("file-editor-wrap").classList.contains("hidden") ? tab : null;
}

el("code-lang").addEventListener("change", () => {
  const tab = currentFileTab();
  if (!tab) return;
  tab.language = el("code-lang").value || null;
  setFilePref(tab, { language: tab.language });
  // Un langage choisi à la main change le sens du retour à la ligne par défaut
  // seulement si l'utilisateur ne l'a pas réglé lui-même.
  renderLanguageSelect(tab);
  renderCodeLayer(tab);
  renderStatus(tab);
  bulle(tab.language ? t("plugin.text-editor.language.toastChosen", { language: langLabel(tab.language) }) : t("plugin.text-editor.language.toastAuto", { language: langLabel(effectiveLanguage(tab)) }));
});

el("code-wrap-btn").addEventListener("click", () => {
  const tab = currentFileTab();
  if (!tab) return;
  tab.wrap = !tab.wrap;
  setFilePref(tab, { wrap: tab.wrap });
  wrapEl().classList.toggle("is-wrapping", tab.wrap);
  wrapEl().classList.toggle("no-gutter", tab.wrap);
  el("code-wrap-btn").classList.toggle("active", tab.wrap);
  el("code-wrap-btn").setAttribute("aria-pressed", String(tab.wrap));
  el("file-editor-gutter").dataset.lines = "";
  renderGutter(tab);
  syncScroll();
});

for (const [id, delta] of [["code-font-minus-btn", -1], ["code-font-plus-btn", 1]]) {
  el(id).addEventListener("click", () => {
    const next = Math.min(24, Math.max(10, fontSizePref() + delta));
    writePrefs({ ...readPrefs(), fontSize: next });
    wrapEl().style.setProperty("--code-size", `${next}px`);
    syncScroll();
  });
}

/* ---- Édition : insertion qui respecte l'annulation native ---------------- */

/** Remplace [start, end[ par `text`, en gardant Ctrl+Z fonctionnel quand le
 *  navigateur le permet (execCommand), sinon directement. */
function replaceRange(start, end, text, selectStart = null, selectEnd = null) {
  const textarea = ta();
  // Every change of the tools goes through here: none on a read-only file.
  if (textarea.readOnly) return;
  textarea.focus();
  textarea.setSelectionRange(start, end);
  let done = false;
  try {
    done = document.execCommand("insertText", false, text);
  } catch {
    done = false;
  }
  if (!done || textarea.value.slice(start, start + text.length) !== text) {
    textarea.setRangeText(text, start, end, "end");
  }
  if (selectStart !== null) textarea.setSelectionRange(selectStart, selectEnd ?? selectStart);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Les bornes des lignes entières couvertes par la sélection. */
function selectedLines() {
  const textarea = ta();
  const value = textarea.value;
  const start = value.lastIndexOf("\n", textarea.selectionStart - 1) + 1;
  let end = value.indexOf("\n", Math.max(textarea.selectionEnd - (textarea.selectionEnd > textarea.selectionStart && value[textarea.selectionEnd - 1] === "\n" ? 1 : 0), textarea.selectionStart));
  if (end === -1) end = value.length;
  return { start, end, text: value.slice(start, end) };
}

function indentSelection(tab, outdent) {
  const unit = tab.indentUnit ?? "  ";
  const textarea = ta();
  const { start, end, text } = selectedLines();
  const single = textarea.selectionStart === textarea.selectionEnd;
  if (single && !outdent) {
    // Tab sans sélection : insère l'unité (jusqu'à la colonne suivante pour des espaces).
    const col = textarea.selectionStart - start;
    const ins = unit === "\t" ? "\t" : " ".repeat(unit.length - (col % unit.length));
    replaceRange(textarea.selectionStart, textarea.selectionStart, ins);
    return;
  }
  const lines = text.split("\n");
  const next = lines
    .map((l) => {
      if (outdent) {
        if (l.startsWith(unit)) return l.slice(unit.length);
        if (l.startsWith("\t")) return l.slice(1);
        return l.replace(/^ {1,4}/, "");
      }
      return l.length || lines.length === 1 ? unit + l : l;
    })
    .join("\n");
  replaceRange(start, end, next, start, start + next.length);
}

function toggleComment(tab) {
  const syntax = commentSyntax(effectiveLanguage(tab));
  if (!syntax) {
    bulle(t("plugin.text-editor.comment.unknown"), "ko");
    return;
  }
  const { start, end, text } = selectedLines();
  if (syntax.block) {
    const [open, close] = syntax.block;
    const trimmed = text.trim();
    if (trimmed.startsWith(open.trim()) && trimmed.endsWith(close.trim())) {
      const inner = text.replace(open.trim(), "").replace(new RegExp(close.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$"), "").replace(/^\s/, "");
      replaceRange(start, end, inner, start, start + inner.length);
    } else {
      const next = open + text + close;
      replaceRange(start, end, next, start, start + next.length);
    }
    return;
  }
  const prefix = syntax.line;
  const lines = text.split("\n");
  const meaningful = lines.filter((l) => l.trim());
  const allCommented = meaningful.length > 0 && meaningful.every((l) => l.trimStart().startsWith(prefix));
  const indent = Math.min(...meaningful.map((l) => l.length - l.trimStart().length), 0) || 0;
  const next = lines
    .map((l) => {
      if (!l.trim()) return l;
      if (allCommented) return l.replace(new RegExp(`^(\\s*)${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} ?`), "$1");
      return l.slice(0, indent) + prefix + " " + l.slice(indent);
    })
    .join("\n");
  replaceRange(start, end, next, start, start + next.length);
}

function newlineWithIndent(tab) {
  const textarea = ta();
  const value = textarea.value;
  const pos = textarea.selectionStart;
  const lineStart = value.lastIndexOf("\n", pos - 1) + 1;
  const line = value.slice(lineStart, pos);
  const lead = /^[ \t]*/.exec(line)[0];
  const unit = tab.indentUnit ?? "  ";
  // Ouvrir un bloc indente d'un cran ; « : » en Python aussi.
  const opens = /[{[(]\s*$/.test(line) || (effectiveLanguage(tab) === "python" && /:\s*$/.test(line));
  let ins = "\n" + lead + (opens ? unit : "");
  // Entre « { » et « } » : la fermante descend d'une ligne, alignée.
  const after = value.slice(textarea.selectionEnd);
  if (/^[{[(]\s*$/.test(line.trimStart().slice(-1)) === false && opens && /^[\]})]/.test(after)) ins += "\n" + lead;
  const caret = pos + 1 + lead.length + (opens ? unit.length : 0);
  replaceRange(pos, textarea.selectionEnd, ins, caret, caret);
}

ta().addEventListener("keydown", (e) => {
  const tab = currentFileTab();
  if (!tab) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === "Tab") {
    e.preventDefault();
    indentSelection(tab, e.shiftKey);
  } else if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    newlineWithIndent(tab);
  } else if (mod && e.key === "/") {
    e.preventDefault();
    toggleComment(tab);
  } else if (mod && !e.shiftKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (isReadOnly(tab)) bulle(readOnlyText(tab), "ko");
    else if (tab.dirty) saveFileTab(tab).then(() => bulle(t("common.saved")));
    else bulle(t("plugin.text-editor.save.already"));
  } else if (mod && e.key.toLowerCase() === "f") {
    e.preventDefault();
    openFind();
  } else if (mod && e.key.toLowerCase() === "h") {
    e.preventDefault();
    openFind({ replace: true });
  } else if (mod && e.key.toLowerCase() === "g") {
    e.preventDefault();
    void gotoLine(tab);
  } else if (mod && e.key.toLowerCase() === "d" && !e.shiftKey) {
    e.preventDefault();
    const { start, end, text } = selectedLines();
    replaceRange(end, end, "\n" + text, end + 1, end + 1 + text.length);
  }
});

for (const evt of ["keyup", "click", "select"]) {
  ta().addEventListener(evt, () => {
    const tab = currentFileTab();
    if (tab) renderStatus(tab);
  });
}

async function gotoLine(tab) {
  const total = countLines(ta().value);
  const raw = core.prompt
    ? await core.prompt({ title: t("plugin.text-editor.goto.title"), okLabel: t("plugin.text-editor.goto.ok"), input: { placeholder: t("plugin.text-editor.goto.range", { total }), maxLength: 8 } })
    : window.prompt(t("plugin.text-editor.goto.promptFallback", { total }));
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return;
  goToLineNumber(Math.min(n, total));
}

function goToLineNumber(n) {
  const textarea = ta();
  const value = textarea.value;
  let pos = 0;
  for (let i = 1; i < n; i++) {
    const nl = value.indexOf("\n", pos);
    if (nl === -1) break;
    pos = nl + 1;
  }
  // Le curseur en tête de ligne, sans la sélectionner : on vient y écrire.
  selectAndReveal(pos, pos, n);
}

/** Sélectionne [start, end[ et fait défiler pour le montrer (au tiers). */
function selectAndReveal(start, end, lineHint = null) {
  const textarea = ta();
  textarea.focus();
  textarea.setSelectionRange(start, end);
  const line = lineHint ?? countLines(textarea.value.slice(0, start));
  const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 20;
  textarea.scrollTop = Math.max(0, (line - 1) * lineHeight - textarea.clientHeight / 3);
  syncScroll();
  const tab = currentFileTab();
  if (tab) renderStatus(tab);
}

/* ---- Rechercher / remplacer ---------------------------------------------- */

const find = { open: false, caseSensitive: false, matches: [], index: -1 };

function openFind({ replace = false } = {}) {
  find.open = true;
  el("code-find").classList.remove("hidden");
  el("code-find-btn").classList.add("active");
  const textarea = ta();
  const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
  if (selected && !selected.includes("\n")) el("code-find-input").value = selected;
  runFind({ jump: false });
  (replace && !ta().readOnly ? el("code-replace-input") : el("code-find-input")).focus();
  el("code-find-input").select();
}

function closeFind() {
  if (!find.open) return;
  find.open = false;
  el("code-find").classList.add("hidden");
  el("code-find-btn").classList.remove("active");
  find.matches = [];
  find.index = -1;
}

function runFind({ jump = true, backwards = false } = {}) {
  const query = el("code-find-input").value;
  const count = el("code-find-count");
  find.matches = [];
  if (!query) {
    count.textContent = "";
    count.classList.remove("is-none");
    return;
  }
  const textarea = ta();
  const hay = find.caseSensitive ? textarea.value : textarea.value.toLowerCase();
  const needle = find.caseSensitive ? query : query.toLowerCase();
  let i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1 && find.matches.length < 5000) {
    find.matches.push(i);
    i += needle.length;
  }
  if (find.matches.length === 0) {
    count.textContent = "0";
    count.classList.add("is-none");
    find.index = -1;
    return;
  }
  count.classList.remove("is-none");
  if (jump) {
    const from = backwards ? textarea.selectionStart - 1 : textarea.selectionEnd;
    let idx = backwards
      ? find.matches.map((m, k) => [m, k]).filter(([m]) => m < from).pop()?.[1]
      : find.matches.findIndex((m) => m >= from);
    if (idx === undefined || idx === -1) idx = backwards ? find.matches.length - 1 : 0;
    find.index = idx;
    selectAndReveal(find.matches[idx], find.matches[idx] + query.length);
  } else {
    const cur = find.matches.indexOf(textarea.selectionStart);
    find.index = cur;
  }
  count.textContent = find.index >= 0 ? `${find.index + 1}/${find.matches.length}` : `${find.matches.length}`;
}

function replaceOne() {
  const query = el("code-find-input").value;
  if (!query) return;
  const textarea = ta();
  const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
  const same = find.caseSensitive ? selected === query : selected.toLowerCase() === query.toLowerCase();
  if (same) replaceRange(textarea.selectionStart, textarea.selectionEnd, el("code-replace-input").value);
  runFind();
}

function replaceAll() {
  const query = el("code-find-input").value;
  if (!query) return;
  const textarea = ta();
  const replacement = el("code-replace-input").value;
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), find.caseSensitive ? "g" : "gi");
  const before = textarea.value;
  const n = (before.match(re) ?? []).length;
  if (!n) {
    bulle(t("plugin.text-editor.find.none"), "ko");
    return;
  }
  replaceRange(0, before.length, before.replace(re, () => replacement), 0, 0);
  runFind({ jump: false });
  bulle(tn("plugin.text-editor.find.replaced", n));
}

el("code-find-btn").addEventListener("click", () => (find.open ? closeFind() : openFind()));
el("code-find-close").addEventListener("click", () => {
  closeFind();
  ta().focus();
});
el("code-find-input").addEventListener("input", () => runFind({ jump: true }));
el("code-find-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    runFind({ jump: true, backwards: e.shiftKey });
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeFind();
    ta().focus();
  }
});
el("code-replace-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    replaceOne();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeFind();
    ta().focus();
  }
});
el("code-find-next").addEventListener("click", () => runFind({ jump: true }));
el("code-find-prev").addEventListener("click", () => runFind({ jump: true, backwards: true }));
el("code-find-case").addEventListener("click", () => {
  find.caseSensitive = !find.caseSensitive;
  el("code-find-case").classList.toggle("active", find.caseSensitive);
  el("code-find-case").setAttribute("aria-pressed", String(find.caseSensitive));
  runFind({ jump: true });
});
el("code-replace-one").addEventListener("click", replaceOne);
el("code-replace-all").addEventListener("click", replaceAll);
el("code-goto-btn").addEventListener("click", () => {
  const tab = currentFileTab();
  if (tab) void gotoLine(tab);
});
el("code-comment-btn").addEventListener("click", () => {
  const tab = currentFileTab();
  if (tab) toggleComment(tab);
});

/* ---- Boutons de l'en-tête et du flottant --------------------------------- */

function showFileError(message) {
  const errorEl = el("file-error");
  errorEl.textContent = message;
  errorEl.classList.remove("hidden");
}

el("file-mode-btn").addEventListener("click", () => {
  const tab = activeTab();
  if (!tab || tab.kind !== "file") return;
  tab.mode = isEditing(tab) ? "preview" : fileKind(tab.name) === "html" ? "code" : "edit";
  applyFileMode(tab);
  persistTabs();
  if (!isEditing(tab)) return;
  // Without scrolling: the position applyFileMode gave back stays.
  if (el("file-live").classList.contains("hidden")) ta().focus({ preventScroll: true });
  else fileLiveEditor?.focus("start");
});

el("file-save-state").addEventListener("click", () => {
  const tab = activeTab();
  if (tab?.kind === "file" && isReadOnly(tab)) bulle(readOnlyText(tab), "ko");
});

/** "Edit as root": the badge says the tab reads and saves with root's
 *  rights — its tooltip why it matters, a tap on a phone. */
function renderRootBadge(tab) {
  el("file-root-badge").classList.toggle("hidden", !tab.asRoot);
}

el("file-root-badge").addEventListener("click", () => bulle(t("plugin.text-editor.root.title")));

el("file-reload-btn").addEventListener("click", () => {
  const tab = activeTab();
  if (tab?.kind === "file" && tab.mode === "preview") void showPage(tab, { reload: true });
});

el("file-sound-download").addEventListener("click", () => el("file-download-btn").click());

el("file-download-btn").addEventListener("click", () => {
  const tab = activeTab();
  if (!tab || tab.kind !== "file") return;
  window.open(fileUrl(tab, true), "_blank");
});

el("file-copy-btn").addEventListener("click", async (event) => {
  const tab = activeTab();
  if (!tab || tab.kind !== "file") return;
  const ok = await copyToClipboard(event.currentTarget, tab.content ?? "");
  if (!ok) bulle(t("plugin.text-editor.copy.refused"), "ko");
});

el("file-path-copy-btn").addEventListener("click", async (event) => {
  const tab = activeTab();
  if (!tab || tab.kind !== "file") return;
  const ok = await copyToClipboard(event.currentTarget, tab.path ?? "");
  if (!ok) bulle(t("plugin.text-editor.copy.refused"), "ko");
});

/* ---- Full screen ------------------------------------------------------------
   The last button of the bar, for every text of the file tab. The view then
   covers the whole window — the tab bar, the rail and the sidebar's panel
   included (editor.css, ".file-view.is-fullscreen") —; Escape, the button or
   leaving the tab brings the page back. Inside Allkin Client the bar of the
   view becomes the handle that moves the window, the tab bar being covered. */
const ICON_FULLSCREEN_ENTER =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="ph-light" transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M214,48V88a6,6,0,0,1-12,0V54H168a6,6,0,0,1,0-12h40A6,6,0,0,1,214,48ZM88,202H54V168a6,6,0,0,0-12,0v40a6,6,0,0,0,6,6H88a6,6,0,0,0,0-12Zm120-40a6,6,0,0,0-6,6v34H168a6,6,0,0,0,0,12h40a6,6,0,0,0,6-6V168A6,6,0,0,0,208,162ZM88,42H48a6,6,0,0,0-6,6V88a6,6,0,0,0,12,0V54H88a6,6,0,0,0,0-12Z"/></g><g class="ph-duo" transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M208,48V208H48V48Z" opacity="0.2"/><path d="M216,48V88a8,8,0,0,1-16,0V56H168a8,8,0,0,1,0-16h40A8,8,0,0,1,216,48ZM88,200H56V168a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H88a8,8,0,0,0,0-16Zm120-40a8,8,0,0,0-8,8v32H168a8,8,0,0,0,0,16h40a8,8,0,0,0,8-8V168A8,8,0,0,0,208,160ZM88,40H48a8,8,0,0,0-8,8V88a8,8,0,0,0,16,0V56H88a8,8,0,0,0,0-16Z"/></g></svg>';
const ICON_FULLSCREEN_EXIT =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="ph-light" transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M154,96V48a6,6,0,0,1,12,0V90h42a6,6,0,0,1,0,12H160A6,6,0,0,1,154,96ZM96,154H48a6,6,0,0,0,0,12H90v42a6,6,0,0,0,12,0V160A6,6,0,0,0,96,154Zm112,0H160a6,6,0,0,0-6,6v48a6,6,0,0,0,12,0V166h42a6,6,0,0,0,0-12ZM96,42a6,6,0,0,0-6,6V90H48a6,6,0,0,0,0,12H96a6,6,0,0,0,6-6V48A6,6,0,0,0,96,42Z"/></g><g class="ph-duo" transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M208,64V192a16,16,0,0,1-16,16H64a16,16,0,0,1-16-16V64A16,16,0,0,1,64,48H192A16,16,0,0,1,208,64Z" opacity="0.2"/><path d="M152,96V48a8,8,0,0,1,16,0V88h40a8,8,0,0,1,0,16H160A8,8,0,0,1,152,96ZM96,152H48a8,8,0,0,0,0,16H88v40a8,8,0,0,0,16,0V160A8,8,0,0,0,96,152Zm112,0H160a8,8,0,0,0-8,8v48a8,8,0,0,0,16,0V168h40a8,8,0,0,0,0-16ZM96,40a8,8,0,0,0-8,8V88H48a8,8,0,0,0,0,16H96a8,8,0,0,0,8-8V48A8,8,0,0,0,96,40Z"/></g></svg>';

function setFileFullscreen(on) {
  const fileView = el("file-view");
  if (fileView.classList.contains("is-fullscreen") === on) return;
  fileView.classList.toggle("is-fullscreen", on);
  const button = el("file-fullscreen-btn");
  button.innerHTML = on ? ICON_FULLSCREEN_EXIT : ICON_FULLSCREEN_ENTER;
  button.title = on ? t("plugin.text-editor.fullscreen.exit") : t("plugin.text-editor.fullscreen.enter");
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(on));
  // In the right half of a split screen the view only fills its frame: the
  // page that holds it spreads the pane over the window (an older core: no-op).
  window.Allkin.core.fillWindow?.(on);
  fileView.querySelector(".file-view-header").toggleAttribute("data-tauri-drag-region", on);
}

el("file-fullscreen-btn").addEventListener("click", () => {
  setFileFullscreen(!el("file-view").classList.contains("is-fullscreen"));
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (find.open && (document.activeElement === ta() || el("code-find").contains(document.activeElement))) {
    closeFind();
    ta().focus();
    return;
  }
  if (el("file-view").classList.contains("is-fullscreen")) setFileFullscreen(false);
  else if (state.view === "settings" || state.view === "config") returnToActiveTab();
});

/* ---- Enregistrement au fil de la frappe ---------------------------------- */

const FILE_SAVE_DELAY_MS = 700;

/** The padlock of a read-only file (Phosphor lock-simple, light), the
 *  explorer's: alone on a phone, where its label takes too much room. */
const ICON_READ_ONLY =
  '<svg class="icon icon-sm file-save-state-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M208,82H174V56a46,46,0,0,0-92,0V82H48A14,14,0,0,0,34,96V208a14,14,0,0,0,14,14H208a14,14,0,0,0,14-14V96A14,14,0,0,0,208,82ZM94,56a34,34,0,0,1,68,0V82H94ZM210,208a2,2,0,0,1-2,2H48a2,2,0,0,1-2-2V96a2,2,0,0,1,2-2H208a2,2,0,0,1,2,2Z"/></g></svg>';

function renderFileSaveState(tab) {
  const stateEl = el("file-save-state");
  stateEl.className = "file-save-state";
  stateEl.removeAttribute("title");
  if (isReadOnly(tab)) {
    // Where the state of saving shows: there is none, and why in the tooltip
    // — a tap says it on a phone, which has none.
    const label = document.createElement("span");
    label.className = "file-save-state-label";
    label.textContent = t("plugin.text-editor.readOnly.label");
    stateEl.innerHTML = ICON_READ_ONLY;
    stateEl.appendChild(label);
    stateEl.title = readOnlyText(tab);
    stateEl.classList.add("is-read-only");
  } else if (tab.saveState === "saving") {
    stateEl.textContent = t("common.saving");
  } else if (tab.saveState === "dirty") {
    stateEl.textContent = t("plugin.text-editor.save.pending");
    stateEl.classList.add("dirty");
  } else if (tab.saveState === "error") {
    stateEl.textContent = t("plugin.text-editor.save.failed");
    stateEl.classList.add("failed");
  } else if (tab.savedAt) {
    stateEl.textContent = t("plugin.text-editor.save.savedAt", { time: tab.savedAt });
    stateEl.classList.add("saved");
  } else {
    stateEl.textContent = "";
  }
}

function markFileDirty(tab) {
  if (isReadOnly(tab)) return;
  tab.edits = (tab.edits ?? 0) + 1;
  tab.dirty = true;
  tab.saveState = "dirty";
  if (activeTab() === tab) renderFileSaveState(tab);
  renderTabBar();
  clearTimeout(tab.saveTimer);
  tab.saveTimer = setTimeout(() => saveFileTab(tab), FILE_SAVE_DELAY_MS);
}

function noteEditorChange(tab) {
  tab.content = ta().value;
  renderCodeLayer(tab, { immediate: tab.content.length < 20_000 });
  renderGutter(tab);
  renderStatus(tab);
  if (find.open) runFind({ jump: false });
  markFileDirty(tab);
}

async function saveFileTab(tab, options = {}) {
  clearTimeout(tab.saveTimer);
  tab.saveTimer = null;
  if (!tab.dirty) return;
  const content = tab.content;
  tab.saveState = "saving";
  if (activeTab() === tab) renderFileSaveState(tab);
  try {
    const res = await fetch(fileUrl(tab), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
      keepalive: options.keepalive === true,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || t("common.errorStatus", { status: res.status }));
    }
    if (tab.content === content) {
      tab.dirty = false;
      tab.saveState = "saved";
      tab.savedAt = new Date().toLocaleTimeString(window.Allkin.i18n.locale, { hour: "2-digit", minute: "2-digit" });
    }
  } catch (err) {
    tab.saveState = "error";
    if (activeTab() === tab) bulle(t("common.saveFailed", { message: err.message }), "ko");
  }
  if (activeTab() === tab) renderFileSaveState(tab);
  renderTabBar();
}

function flushFileSave(tab, options) {
  if (tab.saveTimer) saveFileTab(tab, options);
}

window.addEventListener("beforeunload", () => {
  persistTabs();
  for (const tab of state.tabs) {
    if (tab.kind === "file" && tab.dirty) saveFileTab(tab, { keepalive: true });
  }
});

ta().addEventListener("input", () => {
  const tab = currentFileTab();
  if (tab) noteEditorChange(tab);
});

/* ---- Déclarations ------------------------------------------------------- */

window.Allkin.registerTabKind("file", {
  panels: ["file-view"],
  icon: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><g class="ph-light" transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M212.24,83.76l-56-56A6,6,0,0,0,152,26H56A14,14,0,0,0,42,40V216a14,14,0,0,0,14,14H200a14,14,0,0,0,14-14V88A6,6,0,0,0,212.24,83.76ZM158,46.48,193.52,82H158ZM200,218H56a2,2,0,0,1-2-2V40a2,2,0,0,1,2-2h90V88a6,6,0,0,0,6,6h50V216A2,2,0,0,1,200,218Z"/></g><g class="ph-duo" transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M208,88H152V32Z" opacity="0.2"/><path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Z"/></g></svg>',
  label: (tab) => tab.name,
  meta: t("file.type.file"),
  tooltip: (tab) => tab.path,
  byPath: true,
  maxPerAgent: 6,
  scroller: () =>
    el("file-editor-wrap").classList.contains("hidden")
      ? [el("file-live"), el("file-preview")].find((n) => !n.classList.contains("hidden"))
      : ta(),
  scrollKeySuffix: (tab) => tab.mode ?? "preview",
  /* What an agent may take as the work file of a conversation
     (web/work-file.js): a text, a Word or an Excel document of an agent's
     folder or of the shared folder — not the machine's, nor an image. */
  context: (tab) =>
    tab.agentId && tab.agentId !== MACHINE_SCOPE && (isEditableKind(fileKind(tab.name)) || ["docx", "xlsx"].includes(tab.name.split(".").pop().toLowerCase()))
      ? { scope: tab.agentId, path: tab.path, name: tab.name }
      : null,
  activate: (tab) => renderFileView(tab),
  leave: (tab, next) => {
    // The player goes, the sound goes on.
    destroySoundPlayer();
    // Another file in the same view: its own viewer; a page elsewhere: this one kept for the return.
    if (next?.kind === "file") destroyOfficeViewer();
    flushFileSave(tab);
    setFileFullscreen(false);
    closeFind();
  },
  beforeClose: (tab) => {
    if (officeViewer?.tabId === tab.id) destroyOfficeViewer();
    flushFileSave(tab);
    // A page left running in a closed tab would go on playing, unseen.
    if (pageFrame?.tabId === tab.id) dropPageFrame();
  },
});

window.Allkin.provide("text-editor", {
  openFile: openFileTab,
  openFileAsRoot,
  /** Saves what a tab holds not saved yet (the agent of a work file reads the disk). */
  flush: (tab) => saveFileTab(tab),
  canOpen: (name) => fileKind(name) !== "other",
});

/* La coloration, pour les autres plugins (l'explorateur montre un script
   avant de l'exécuter). Même contrat que window.highlightCode du cœur, avec
   bien plus de langages. */
window.Allkin.provide("code-highlight", {
  highlight: highlightCode,
  languageForFilename,
  languages: () => allLanguages().map((l) => l.id),
  label: langLabel,
});


/* ---- The agent at work on the file (2026-10-30; the work file, 2026-11-20) ------
   While an agent works on its conversation's work file (web/work-file.js,
   src/server/work-file.ts), its tab is read only — the server refuses a
   save anyway — and the strip says who, with "Take back". What the agent
   writes shows as it lands (file_changed); once done the editor comes back
   as it was, and what it changed may be undone from the strip. */

function renderAgentStrip(tab) {
  const strip = el("file-agent-strip");
  if (!strip) return;
  strip.replaceChildren();
  const lock = agentLock(tab);
  const undoable = !lock && tab.agentDone && fileLocks()?.undoable(tab.agentId, tab.path);
  strip.classList.toggle("hidden", !lock && !undoable);
  strip.classList.toggle("is-done", Boolean(undoable));
  if (!lock && !undoable) return;
  const text = document.createElement("span");
  text.className = "file-agent-text";
  const name = fileLocks()?.agentName((lock ?? tab.agentDone).agentId) ?? "";
  text.textContent = lock ? t("plugin.text-editor.agent.working", { agent: name }) : t("plugin.text-editor.agent.done", { agent: name });
  const icon = document.createElement("span");
  icon.className = lock ? "file-agent-spin" : "file-agent-check";
  icon.setAttribute("aria-hidden", "true");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = lock ? t("plugin.text-editor.agent.takeBack") : t("plugin.text-editor.agent.undo");
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      if (lock) {
        await fileLocks().takeBack(tab.agentId, tab.path);
      } else {
        await fileLocks().undo(tab.agentId, tab.path);
        tab.agentDone = null;
        bulle(t("plugin.text-editor.agent.undone"));
        if (fileKind(tab.name) === "office") await reloadOfficeViewer(tab);
        else await refreshFile(tab);
        renderAgentStrip(tab);
      }
    } catch (err) {
      bulle(err.message, "ko");
      button.disabled = false;
    }
  });
  strip.append(icon, text, button);
  if (!lock) {
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ghost file-agent-close";
    close.title = t("common.close");
    close.setAttribute("aria-label", t("common.close"));
    // Phosphor x, light.
    close.innerHTML = '<svg class="icon icon-sm" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M204.24,195.76a6,6,0,1,1-8.48,8.48L128,136.49,60.24,204.24a6,6,0,0,1-8.48-8.48L119.51,128,51.76,60.24a6,6,0,0,1,8.48-8.48L128,119.51l67.76-67.75a6,6,0,0,1,8.48,8.48L136.49,128Z"/></svg>';
    close.addEventListener("click", () => {
      tab.agentDone = null;
      renderAgentStrip(tab);
    });
    strip.appendChild(close);
  }
}

function onWorkFileEvent(msg) {
  if (msg.type === "locks_reset") {
    const tab = currentFileTab();
    if (tab && tab.loaded) redrawKeepingPlace(tab);
    return;
  }
  for (const tab of state.tabs) {
    if (tab.kind !== "file" || tab.agentId !== msg.scope || tab.path !== msg.path) continue;
    if (msg.type === "file_locked") {
      tab.agentDone = null;
    } else if (msg.type === "file_unlocked") {
      if (tab.modeBeforeAgent) {
        tab.mode = tab.modeBeforeAgent;
        delete tab.modeBeforeAgent;
      }
      tab.agentDone = msg.changed ? { agentId: msg.agentId } : null;
    }
    // A document of Office: read again by its viewer, the strip drawn again.
    if (fileKind(tab.name) === "office") {
      if (activeTab() !== tab) continue;
      if (msg.type === "file_changed" || msg.type === "file_unlocked") void reloadOfficeViewer(tab);
      renderAgentStrip(tab);
      continue;
    }
    if (!tab.loaded) continue;
    if (msg.type === "file_changed" || msg.type === "file_unlocked") void refreshFile(tab).then(() => activeTab() === tab && renderAgentStrip(tab));
    if (activeTab() === tab && msg.type !== "file_changed") redrawKeepingPlace(tab);
  }
}
fileLocks()?.onFileEvent(onWorkFileEvent);

})();
