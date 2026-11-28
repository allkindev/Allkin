/* ===========================================================================
   The icon picker (2026-11-04): choosing one of Allkin's object icons —
   style B « Aplats superposés », web/object-icons.js — for something the user
   names, a category of agents first. The one window under its button
   (openAnchoredWindow, app.js): a search at its head, the colours as round
   swatches (the families), the drawings in a grid in the colour chosen; a
   click on a drawing chooses it and closes the window. "Standard icon" in
   the foot gives the choice back. The value is "object:<drawing>:<family>"
   (objectIconValue).

   Loaded after app.js and object-icons.js.
   =========================================================================== */

/** The colours offered, in the order of the rainbow, the greys first. */
const ICON_PICKER_FAMILIES = [
  "slate", "stone", "zinc", "red", "rose", "orange", "amber", "yellow", "lime", "green",
  "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink",
];
/** The drawings offered: every one but the Forum's variant of the conversation. */
const ICON_PICKER_DRAWINGS = () => Object.keys(OBJECT_ICON_DRAWINGS).filter((name) => name !== "forum");
/** The colour of the grid when nothing is chosen yet. */
const ICON_PICKER_DEFAULT_FAMILY = "blue";

/**
 * Opens the picker under `button`.
 *   current        the value chosen now ("object:…"), or null
 *   onPick(value)  called with the value chosen, or null for the standard icon
 *   standard       offers "Standard icon" in the foot (default true)
 *   standardIcon   the markup of the standard icon, shown on that button
 */
function openIconPicker(button, { current = null, onPick, standard = true, standardIcon = "" } = {}) {
  const chosen = parseObjectIconValue(current);
  const pick = { family: chosen?.family ?? ICON_PICKER_DEFAULT_FAMILY, query: "" };
  const shown = openAnchoredWindow({
    key: "icon-picker",
    button,
    title: t("iconPicker.title"),
    icon: chosen ? objectIconFromValue(current, "picker-head") : "",
    className: "icon-picker-window",
  });
  if (!shown) return;
  // Above the window it is opened from (the categories' sits at 90).
  anchored.backdrop.style.zIndex = "95";
  anchored.arrow.style.zIndex = "96";
  const { modal, body } = shown;

  // The search of the forms: its glass at its head (a <div>: the windows lay
  // their labels out as a form's).
  const searchBox = document.createElement("div");
  searchBox.className = "hub-search icon-picker-search";
  searchBox.innerHTML = hubSvg("hwSearch");
  const search = document.createElement("input");
  search.type = "search";
  search.autocomplete = "off";
  search.placeholder = t("iconPicker.search");
  search.setAttribute("aria-label", t("iconPicker.search"));
  searchBox.appendChild(search);

  const swatches = document.createElement("div");
  swatches.className = "icon-picker-swatches";
  swatches.setAttribute("role", "radiogroup");
  swatches.setAttribute("aria-label", t("iconPicker.colour"));
  for (const family of ICON_PICKER_FAMILIES) {
    const [light, mid, deep] = OBJECT_FAMILIES[family];
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "icon-picker-swatch";
    swatch.dataset.family = family;
    swatch.setAttribute("role", "radio");
    swatch.title = t(`iconPicker.family.${family}`);
    swatch.setAttribute("aria-label", swatch.title);
    swatch.style.setProperty("--swatch", `linear-gradient(${light}, ${mid})`);
    swatch.style.setProperty("--swatch-ring", deep);
    swatch.addEventListener("click", () => {
      pick.family = family;
      renderSwatches();
      renderGrid();
    });
    swatches.appendChild(swatch);
  }

  const grid = document.createElement("div");
  grid.className = "icon-picker-grid";
  grid.setAttribute("role", "listbox");
  grid.setAttribute("aria-label", t("iconPicker.title"));
  const empty = document.createElement("p");
  empty.className = "icon-picker-empty hidden";
  empty.textContent = t("iconPicker.none");
  body.append(searchBox, swatches, grid, empty);

  if (standard) {
    const foot = document.createElement("div");
    foot.className = "modal-foot";
    const none = document.createElement("button");
    none.type = "button";
    none.className = "secondary icon-picker-standard";
    none.innerHTML = standardIcon;
    none.append(t("iconPicker.standard"));
    none.addEventListener("click", () => {
      closeAnchoredWindow({ focus: true });
      onPick?.(null);
    });
    foot.appendChild(none);
    modal.appendChild(foot);
  }

  function renderSwatches() {
    for (const swatch of swatches.children) {
      const on = swatch.dataset.family === pick.family;
      swatch.classList.toggle("is-on", on);
      swatch.setAttribute("aria-checked", String(on));
    }
  }

  function renderGrid() {
    const words = pick.query.trim().toLocaleLowerCase(I18n.locale);
    const names = ICON_PICKER_DRAWINGS().filter(
      (name) => !words || t(`iconPicker.drawing.${name}`).toLocaleLowerCase(I18n.locale).includes(words) || name.toLowerCase().includes(words),
    );
    const tiles = names.map((name) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "icon-picker-tile";
      tile.setAttribute("role", "option");
      const label = t(`iconPicker.drawing.${name}`);
      tile.title = label;
      tile.setAttribute("aria-label", label);
      const selected = chosen?.drawing === name && chosen?.family === pick.family;
      tile.classList.toggle("is-current", selected);
      tile.setAttribute("aria-selected", String(selected));
      tile.innerHTML = objectIconMarkup(name, OBJECT_FAMILIES[pick.family], `picker-${name}`);
      tile.addEventListener("click", () => {
        closeAnchoredWindow({ focus: true });
        onPick?.(objectIconValue(name, pick.family));
      });
      return tile;
    });
    grid.replaceChildren(...tiles);
    empty.classList.toggle("hidden", tiles.length > 0);
  }

  search.addEventListener("input", () => {
    pick.query = search.value;
    renderGrid();
  });
  // The arrows move between the drawings, as in a grid.
  grid.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    const tiles = [...grid.children];
    const at = tiles.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const perRow = Math.max(1, Math.round(grid.clientWidth / tiles[0].getBoundingClientRect().width));
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -perRow, ArrowDown: perRow }[e.key];
    tiles[Math.min(tiles.length - 1, Math.max(0, at + step))].focus();
  });

  renderSwatches();
  renderGrid();
  placeAnchoredWindow();
  (grid.querySelector(".is-current") ?? search).focus({ preventScroll: true });
}

/** Closes the picker if it is the window shown. */
function closeIconPicker() {
  if (anchoredWindowOpen("icon-picker")) closeAnchoredWindow();
}
