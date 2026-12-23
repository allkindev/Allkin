/* The gallery of avatars (2026-12-22): the characters the repositories offer
   (`/api/avatars`), for an agent's picture and for the user's. One window in
   three panes: the libraries, their characters, then what is chosen — large,
   at the sizes Allkin shows it, and the ground to put behind it: a scene, a
   colour, or each character's own. What is chosen is drawn here and handed
   over as a picture file, stored like an imported one: a picture kept does
   not change with the gallery. */

const AVATAR_COLORS = ["#dbe4f5", "#b9cdf0", "#c9c2f2", "#f2c3d6", "#f4c9a4", "#f1dd9a", "#b5dcc0", "#8fcfd0", "#46557a", "#1b2440"];
const AVATAR_SIZE = 512;

/** The character on its ground — a colour, or the address of a scene —, as a file the avatar routes take. */
async function avatarFile(character, ground) {
  const load = async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return img;
  };
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = AVATAR_SIZE;
  const ctx = canvas.getContext("2d");
  if (ground.startsWith("#")) {
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
  } else {
    ctx.drawImage(await load(ground), 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  }
  ctx.drawImage(await load(character.url), 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error(t("image.unreadable"));
  return new File([blob], "avatar.jpg", { type: "image/jpeg" });
}

/** What `item` stands on by itself: its colour, or its scene among `scenes`. */
function avatarOwnGround(item, scenes) {
  if (item.ground?.startsWith("#")) return item.ground;
  return scenes.find((s) => s.id === item.ground)?.url ?? AVATAR_COLORS[0];
}

const avatarScenes = (libraries) => libraries.filter((l) => l.kind === "grounds").flatMap((l) => l.items);

/** A character of the gallery at random, on its own ground, as a picture file;
 *  null when the repositories offer none. */
async function randomAvatar() {
  const { libraries } = await api("/api/avatars");
  const items = libraries.filter((l) => l.kind === "characters").flatMap((l) => l.items);
  if (!items.length) return null;
  const item = items[Math.floor(Math.random() * items.length)];
  return avatarFile(item, avatarOwnGround(item, avatarScenes(libraries)));
}

/** Opens the gallery; `onUse(file)` is awaited once an avatar is chosen, and
 *  the window closes when it succeeds. */
function openAvatarGallery(onUse) {
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    if (tag === "button") node.type = "button";
    return node;
  };
  const opener = document.activeElement;
  const backdrop = make("div", "modal-backdrop avg-backdrop");
  const modal = make("div", "modal avg");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "avg-title");
  const head = make("div", "modal-head");
  const title = make("h2", "modal-title", t("avatars.title"));
  title.id = "avg-title";
  head.append(title, modalCloseButton());
  const body = make("div", "modal-body");
  const foot = make("div", "modal-foot");
  const cancel = make("button", "secondary modal-cancel", t("common.cancel"));
  const use = make("button", "", t("avatars.use"));
  foot.append(cancel, use);
  modal.append(head, body, foot);
  backdrop.append(modal);

  let scenes = []; // the items of the libraries of grounds
  let chosen = null; // { item, library }
  let ground = null; // null: each character's own; else a colour or a scene's address
  let busy = false;

  /** What `item` stands on: the ground chosen, else its own. */
  const groundOf = (item) => {
    return ground ?? avatarOwnGround(item, scenes);
  };
  const groundName = () => {
    const url = groundOf(chosen.item);
    return scenes.find((s) => s.url === url)?.name ?? t("avatars.ground.color", { number: AVATAR_COLORS.indexOf(url) + 1 });
  };
  const dress = (node, value) => {
    node.style.backgroundColor = value.startsWith("#") ? value : "";
    node.style.backgroundImage = value.startsWith("#") ? "none" : `url("${value}")`;
  };
  const picture = (item, className) => {
    const box = make("span", `avg-pic ${className}`);
    const img = make("img");
    img.src = item.url;
    img.alt = "";
    img.draggable = false;
    box.append(img);
    return box;
  };

  const libs = make("div", "avg-libs");
  const list = make("div", "avg-list");
  const side = make("div", "avg-side");
  const preview = make("div", "avg-preview");
  const paint = () => {
    use.disabled = busy || !chosen;
    if (!chosen) return;
    for (const tile of list.querySelectorAll(".avg-tile")) {
      dress(tile.firstChild, groundOf(tile.item));
      tile.setAttribute("aria-pressed", String(tile.item === chosen.item));
    }
    for (const b of side.querySelectorAll(".avg-ground")) b.setAttribute("aria-pressed", String(b.ground === ground));
    const value = groundOf(chosen.item);
    const sizes = make("div", "avg-sizes");
    for (const size of [64, 40, 28, 20]) {
      const box = picture(chosen.item, "");
      box.style.width = box.style.height = `${size}px`;
      dress(box, value);
      sizes.append(box);
    }
    const big = picture(chosen.item, "avg-big");
    dress(big, value);
    preview.replaceChildren(big, make("div", "avg-name", chosen.item.name), make("div", "avg-sub", `${chosen.library.name} · ${groundName()}`), sizes);
  };

  const save = async () => {
    if (!chosen || busy) return;
    busy = true;
    paint();
    try {
      await onUse(await avatarFile(chosen.item, groundOf(chosen.item)));
      close();
    } catch (err) {
      showToast(err.message, "ko");
      busy = false;
      paint();
    }
  };

  const groundButton = (value, name, className) => {
    const b = make("button", `avg-ground ${className}`);
    b.ground = value;
    b.title = name;
    b.setAttribute("aria-label", name);
    if (value) dress(b, value);
    b.addEventListener("click", () => {
      ground = value;
      paint();
    });
    return b;
  };

  /** The library whose characters are on screen, marked in the list. */
  const mark = (id) => {
    for (const b of libs.querySelectorAll(".avg-lib")) {
      const on = b.dataset.library === id;
      if (on && b.getAttribute("aria-current") !== "true" && libs.scrollWidth > libs.clientWidth) libs.scrollLeft = b.offsetLeft - 12;
      b.setAttribute("aria-current", String(on));
    }
  };

  const fill = (libraries) => {
    const characters = libraries.filter((l) => l.kind === "characters");
    scenes = avatarScenes(libraries);
    if (!characters.length) {
      body.replaceChildren(make("p", "avg-empty", t("avatars.empty")));
      return;
    }
    libs.append(make("h3", "avg-title", t("avatars.libraries")));
    const sections = [];
    // A click marks its own library, even one too low to reach the top.
    let held = false;
    for (const library of characters) {
      const section = make("section", "avg-section");
      const grid = make("div", "avg-grid");
      for (const item of library.items) {
        const tile = make("button", "avg-tile");
        tile.item = item;
        tile.dataset.id = item.id;
        tile.title = item.name;
        tile.setAttribute("aria-label", item.name);
        tile.append(picture(item, ""));
        tile.addEventListener("click", () => {
          chosen = { item, library };
          paint();
        });
        tile.addEventListener("dblclick", () => void save());
        grid.append(tile);
      }
      section.append(make("h3", "avg-title", library.name), grid);
      sections.push([library.id, section]);
      list.append(section);

      const row = make("button", "avg-lib");
      row.dataset.library = library.id;
      const face = picture(library.items[0], "");
      dress(face, groundOf(library.items[0]));
      row.append(face, make("span", "avg-lib-name", library.name), make("span", "avg-lib-count", String(library.items.length)));
      row.addEventListener("click", () => {
        // On a phone the whole body scrolls, elsewhere the characters alone.
        const scroller = list.scrollHeight > list.clientHeight + 1 ? list : body;
        const before = scroller.scrollTop;
        scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (scroller === body ? libs.offsetHeight : 0);
        held = scroller.scrollTop !== before;
        mark(library.id);
      });
      libs.append(row);
    }
    const follow = (e) => {
      if (held) {
        held = false;
        return;
      }
      const top = e.currentTarget.getBoundingClientRect().top + 80;
      mark((sections.findLast(([, s]) => s.getBoundingClientRect().top <= top) ?? sections[0])[0]);
    };
    list.addEventListener("scroll", follow, { passive: true });
    body.addEventListener("scroll", follow, { passive: true });

    const sceneGrid = make("div", "avg-scenes");
    for (const s of scenes) sceneGrid.append(groundButton(s.url, s.name, "avg-scene"));
    const colors = make("div", "avg-colors");
    colors.append(groundButton(null, t("avatars.ground.varied"), "avg-color is-varied"));
    AVATAR_COLORS.forEach((c, i) => colors.append(groundButton(c, t("avatars.ground.color", { number: i + 1 }), "avg-color")));
    side.append(preview);
    // The colours first: they are few, the scenes are as many as the libraries bring.
    side.append(make("h3", "avg-title", t("avatars.colors")), colors);
    if (scenes.length) side.append(make("h3", "avg-title", t("avatars.scenes")), sceneGrid);

    chosen = { item: characters[0].items[0], library: characters[0] };
    body.replaceChildren(libs, list, side);
    mark(characters[0].id);
    paint();
    list.querySelector(".avg-tile").focus({ preventScroll: true });
  };

  const close = () => {
    window.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  // On the window, before the document: Escape closes the gallery alone, not
  // the window it was opened from.
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  window.addEventListener("keydown", onKey, true);
  onModalDismiss(modal, close);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });
  use.addEventListener("click", () => void save());
  paint();
  body.append(make("p", "avg-empty", t("common.loading")));
  document.body.append(backdrop);
  api("/api/avatars")
    .then(({ libraries }) => fill(libraries))
    .catch((err) => body.replaceChildren(make("p", "avg-empty", err.message)));
}
