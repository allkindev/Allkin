/* ===========================================================================
   The Forum tab (2026-11-02) and the Documentation tab (2026-11-23): two
   sites of the distribution (src/distribution.ts, "support" — the
   community's, `communityUrl`, forum.allk.in by default; the documentation,
   `docsUrl`, docs.allk.in by default), read from GET /api/support and shown
   inside Allkin, each in a frame under its page bar, edge to edge like an
   integration's web page. The server lets those two origins into its frame
   policy (src/server/http.ts, `frame-src`); a site that refuses to be framed
   shows the browser's own refusal, and "Open in the browser" is the way out.
   The Forum is opened from the System window, the quick switcher and the
   Help page's bar; the Documentation from the quick switcher and the Help
   page's bar. One tab each, kept alive while it is open, its frame dropped
   when it closes. The bar names the site and offers its home and the
   browser: the frame is another origin, so nothing of what it shows is read
   here.

   Loaded after app.js, before system-launcher.js, which opens the Forum.
   =========================================================================== */

const FORUM_ICON =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g class="ph-light" transform="scale(0.09375)" fill="#0ea5e9" stroke="none"><path d="M168.16,74.42A78,78,0,0,0,18,104v64a14,14,0,0,0,14,14H88a78.15,78.15,0,0,0,72,48h64a14,14,0,0,0,14-14V152A78,78,0,0,0,168.16,74.42ZM30,168V104a66,66,0,1,1,66,66H32A2,2,0,0,1,30,168Zm196,48a2,2,0,0,1-2,2H160a66.13,66.13,0,0,1-58.89-36.19,77.92,77.92,0,0,0,71-94.68A66,66,0,0,1,226,152Z"/></g><g class="ph-duo" transform="scale(0.09375)" fill="#0ea5e9" stroke="none"><path d="M232,152v64a8,8,0,0,1-8,8H160a72,72,0,0,1-67.9-48H96a72,72,0,0,0,72-72h0a71.83,71.83,0,0,0-4.07-23.88h0A72,72,0,0,1,232,152Z" opacity="0.2"/><path d="M169.57,72.59A80,80,0,0,0,16,104v64a16,16,0,0,0,16,16H86.67A80.15,80.15,0,0,0,160,232h64a16,16,0,0,0,16-16V152A80,80,0,0,0,169.57,72.59ZM32,104a64,64,0,1,1,64,64H32ZM224,216H160a64.14,64.14,0,0,1-55.68-32.43A79.93,79.93,0,0,0,174.7,89.71,64,64,0,0,1,224,152Z"/></g></svg>';

/* Phosphor "book", light and duotone. */
const DOCS_ICON =
  '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g class="ph-light" transform="scale(0.09375)" fill="#6366f1" stroke="none"><path d="M208,26H72A30,30,0,0,0,42,56V224a6,6,0,0,0,6,6H192a6,6,0,0,0,0-12H54v-2a18,18,0,0,1,18-18H208a6,6,0,0,0,6-6V32A6,6,0,0,0,208,26Zm-6,160H72a29.87,29.87,0,0,0-18,6V56A18,18,0,0,1,72,38H202Z"/></g><g class="ph-duo" transform="scale(0.09375)" fill="#6366f1" stroke="none"><path d="M208,32V192H72a24,24,0,0,0-24,24V56A24,24,0,0,1,72,32Z" opacity="0.2"/><path d="M208,24H72A32,32,0,0,0,40,56V224a8,8,0,0,0,8,8H192a8,8,0,0,0,0-16H56a16,16,0,0,1,16-16H208a8,8,0,0,0,8-8V32A8,8,0,0,0,208,24Zm-8,160H72a31.82,31.82,0,0,0-16,4.29V56A16,16,0,0,1,72,40H200Z"/></g></svg>';

/** The addresses of the distribution, asked once for both tabs. */
const siteTabs = { support: null, loading: null };
function siteSupport() {
  if (siteTabs.support) return Promise.resolve(siteTabs.support);
  if (!siteTabs.loading) {
    siteTabs.loading = api("/api/support")
      .then((support) => (siteTabs.support = support ?? {}))
      .catch(() => ({})) // Asked again at the next visit.
      .finally(() => (siteTabs.loading = null));
  }
  return siteTabs.loading;
}

/** The host of an address, as the bar names the site. */
function siteHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * A tab that shows one site of the distribution. `kind` is the tab kind and
 * the head of its ids in index.html (<kind>-view, -frames, -bar-host,
 * -home-btn, -open-btn, -none); `field` the address in GET /api/support.
 */
function registerSiteTab({ kind, field, icon, label }) {
  const part = (name) => el(`${kind}-${name}`);
  let shown = "";

  async function render() {
    const support = await trackPageLoad(siteSupport());
    if (state.view !== kind) return;
    const url = typeof support[field] === "string" ? support[field] : "";
    shown = url;
    part("bar-host").textContent = url ? siteHost(url) : "";
    part("home-btn").classList.toggle("hidden", !url);
    part("open-btn").classList.toggle("hidden", !url);
    part("none").classList.toggle("hidden", Boolean(url));
    if (!url) return;
    const frames = part("frames");
    if (!frames.querySelector("iframe")) {
      const frame = document.createElement("iframe");
      frame.className = "forum-frame";
      frame.title = t(label);
      frame.allow = "clipboard-read; clipboard-write; fullscreen";
      frame.src = url;
      frames.appendChild(frame);
    }
  }

  window.Allkin.registerTabKind(kind, {
    panels: [`${kind}-view`],
    icon,
    label: () => t(label),
    activate: () => void render(),
    // The frame goes with the tab: a page kept alive out of sight serves nobody.
    beforeClose: () => part("frames").replaceChildren(),
  });

  /* The bar's buttons. The frame is another origin: where it stands cannot
     be read, so "home" loads the site's address again, and the browser opens
     that same address. */
  part("home-btn").addEventListener("click", () => {
    const frame = part("frames").querySelector("iframe");
    if (frame && shown) frame.src = shown;
  });
  part("open-btn").addEventListener("click", () => {
    if (shown) window.open(shown, "_blank", "noopener");
  });
}

registerSiteTab({ kind: "forum", field: "communityUrl", icon: FORUM_ICON, label: "nav.forum" });
registerSiteTab({ kind: "docs", field: "docsUrl", icon: DOCS_ICON, label: "nav.docs" });

function openForumView() {
  openTab(null, "forum");
}

function openDocsView() {
  openTab(null, "docs");
}
