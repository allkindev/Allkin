/* ===========================================================================
   Object icons, style B « Aplats superposés » (decided on 2026-11-04, among
   eleven styles).

   Every object is drawn once here, on a 64 grid, as layers:
     body    the back of the object      — gradient mid → deep of its family
     front   what stands before it       — gradient light → mid
     detail  small parts (pins, a stand) — the deep hue, flat
     hole    what is cut into it         — the light hue mixed with white
   A layer with `stroke` is a line of that width instead of a fill. No outline,
   no white, no black; the shadow comes from the stylesheet (.nav-ico, or
   .plugin-glyph for an integration's icon.svg, made from these drawings).

   Loaded before app.js and the scripts that draw object icons.
   =========================================================================== */

const OBJECT_ICON_DRAWINGS = (() => {
  const R = (x, y, w, h, r, role) => ({ t: "rect", x, y, w, h, r, role });
  const C = (cx, cy, r, role) => ({ t: "circle", cx, cy, r, role });
  const P = (d, role, stroke) => ({ t: "path", d, role, stroke });
  const at = (cx, cy, r, deg) => {
    const a = (deg * Math.PI) / 180;
    return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  };
  const gear = (cx, cy, outer, inner, teeth) => {
    const step = 360 / teeth, pts = [];
    for (let i = 0; i < teeth; i++) {
      const a = i * step - 90;
      pts.push(at(cx, cy, inner, a - step * 0.3), at(cx, cy, outer, a - step * 0.17), at(cx, cy, outer, a + step * 0.17), at(cx, cy, inner, a + step * 0.3));
    }
    return `M${pts.join(" L")} Z`;
  };
  const star = (cx, cy, outer, inner) => {
    const pts = [];
    for (let i = 0; i < 10; i++) pts.push(at(cx, cy, i % 2 ? inner : outer, i * 36 - 90));
    return `M${pts.join(" L")} Z`;
  };
  const line = (x, y, w, role = "hole") => R(x, y, w, 3.5, 1.75, role);
  const sparkle = (cx, cy, r) => {
    const k = r * 0.12;
    return `M${cx} ${cy - r} Q${cx + k} ${cy - k} ${cx + r} ${cy} Q${cx + k} ${cy + k} ${cx} ${cy + r} Q${cx - k} ${cy + k} ${cx - r} ${cy} Q${cx - k} ${cy - k} ${cx} ${cy - r} Z`;
  };

  return {
    // Kinds of files (the file explorer's rows, 2026-11-04).
    bin: [
      R(25, 5, 14, 8, 3, "detail"), P("M14 20 h36 l-3 34 a5 5 0 0 1 -5 4.5 h-20 a5 5 0 0 1 -5 -4.5 z", "body"), R(8, 11, 48, 9, 4.5, "front"),
      R(25, 28, 3.5, 20, 1.75, "hole"), R(35.5, 28, 3.5, 20, 1.75, "hole"),
    ],
    tray: [R(6, 30, 52, 26, 6, "body"), R(12, 36, 40, 14, 4, "front"), P("M32 6 v20 M23 18 l9 9 l9 -9", "detail", 5)],
    folderUp: [P("M6 16 a5 5 0 0 1 5 -5 h14 l6 6 h22 a5 5 0 0 1 5 5 v8 h-52 z", "body"), R(6, 24, 52, 32, 5, "front"), P("M32 49 v-16 M25 39 l7 -7 l7 7", "hole", 4)],
    film: [
      R(6, 10, 52, 44, 7, "body"), R(16, 16, 32, 32, 3, "front"),
      ...[16, 26, 36, 46].flatMap((y) => [R(9, y - 1, 4, 5, 1.5, "hole"), R(51, y - 1, 4, 5, 1.5, "hole")]),
    ],
    music: [R(23, 15, 5, 32, 2.5, "body"), R(49, 9, 5, 32, 2.5, "body"), P("M23 13 L54 5 V15 L23 23 Z", "body"), C(19, 47, 8, "front"), C(45, 41, 8, "front")],
    code: [
      P("M14 4 h24 l16 16 v34 a6 6 0 0 1 -6 6 h-34 a6 6 0 0 1 -6 -6 v-44 a6 6 0 0 1 6 -6 z", "body"),
      P("M38 4 l16 16 h-11 a5 5 0 0 1 -5 -5 z", "front"),
      P("M25 33 l-7 7 l7 7", "hole", 4), P("M39 33 l7 7 l-7 7", "hole", 4),
    ],
    sheet: [R(6, 8, 52, 48, 6, "body"), R(6, 8, 52, 12, 6, "front"), line(10, 30, 44), line(10, 41, 44), R(25, 22, 3.5, 31, 1.75, "hole")],
    checklist: [
      R(10, 6, 44, 52, 7, "body"), R(15, 11, 34, 42, 4, "front"),
      ...[20, 32, 44].flatMap((y) => [P(`M19.5 ${y} l3 3 l5.5 -6`, "hole", 3), line(32, y - 0.25, 12)]),
    ],
    folderLock: [
      P("M6 16 a5 5 0 0 1 5 -5 h14 l6 6 h22 a5 5 0 0 1 5 5 v8 h-52 z", "body"), R(6, 24, 52, 32, 5, "front"),
      P("M27.5 38 v-4 a4.5 4.5 0 0 1 9 0 v4", "hole", 3), R(24, 37, 16, 12, 3, "hole"),
    ],
    wall: [
      R(6, 10, 52, 44, 6, "body"), R(6, 10, 52, 14, 6, "front"),
      line(6, 23.5, 52), line(6, 37.5, 52), R(30, 10, 3.5, 14, 1.75, "hole"), R(19, 24, 3.5, 14, 1.75, "hole"), R(41, 24, 3.5, 14, 1.75, "hole"), R(30, 38, 3.5, 16, 1.75, "hole"),
    ],
    sliders: [R(6, 14, 52, 5, 2.5, "body"), R(6, 30, 52, 5, 2.5, "body"), R(6, 46, 52, 5, 2.5, "body"), C(22, 16.5, 7.5, "front"), C(42, 32.5, 7.5, "front"), C(28, 48.5, 7.5, "front")],
    sparkle: [P(sparkle(27, 35, 24), "body"), P(sparkle(49, 13, 9), "front"), P(sparkle(51, 50, 6), "detail")],
    lock: [P("M20 28 v-8 a12 12 0 0 1 24 0 v8", "detail", 5.5), R(10, 26, 44, 32, 7, "body"), R(16, 32, 32, 20, 4, "front"), C(32, 40, 4.5, "hole"), R(30, 41, 4, 8, 2, "hole")],
    bell: [
      P("M32 8 c-11 0 -18 8 -18 19 v10 l-5 8 h46 l-5 -8 v-10 c0 -11 -7 -19 -18 -19 z", "body"),
      P("M32 14 c-7.5 0 -12 5.5 -12 13 v10 h24 v-10 c0 -7.5 -4.5 -13 -12 -13 z", "front"),
      C(32, 51, 6, "detail"), C(32, 7, 3.5, "detail"),
    ],
    palette: [
      P("M32 6 c15 0 27 10 27 23 c0 9 -7 12 -13 12 h-5 a5 5 0 0 0 -4 8 a5 5 0 0 1 -4 9 c-15 0 -28 -11 -28 -26 s12 -26 27 -26 z", "body"),
      C(19, 25, 5, "front"), C(31, 16, 5, "front"), C(44, 22, 5, "front"), C(18, 39, 5, "hole"),
    ],
    tag: [P("M8 12 a4 4 0 0 1 4 -4 h20 l26 26 a4 4 0 0 1 0 5.6 l-18.4 18.4 a4 4 0 0 1 -5.6 0 l-26 -26 z", "body"), C(20, 20, 8, "front"), C(20, 20, 3.5, "hole")],
    key: [R(28, 28, 28, 8, 3, "body"), R(44, 34, 5, 10, 2, "body"), R(51, 34, 5, 8, 2, "body"), C(20, 32, 14, "front"), C(20, 32, 5.5, "hole")],
    network: [P("M32 22 v10 M16 42 v-6 h32 v6", "detail", 4), R(22, 6, 20, 16, 4, "body"), R(6, 42, 20, 16, 4, "front"), R(38, 42, 20, 16, 4, "front")],
    monitor: [R(4, 8, 56, 38, 6, "body"), R(9, 13, 46, 28, 3, "front"), R(28, 45, 8, 9, 0, "detail"), R(18, 52, 28, 5, 2.5, "detail")],
    info: [C(32, 32, 27, "body"), C(32, 32, 20, "front"), C(32, 21, 3.5, "hole"), R(29, 28, 6, 17, 3, "hole")],
    idcard: [R(4, 12, 56, 40, 7, "body"), R(10, 19, 18, 26, 4, "front"), line(34, 24, 20), line(34, 32, 16), line(34, 40, 12)],
    gear: [P(gear(32, 32, 27, 21, 8), "body"), C(32, 32, 13, "front"), C(32, 32, 5.5, "hole")],
    cpu: [
      ...[20, 28, 36, 44].flatMap((v) => [R(v - 2, 6, 4, 10, 2, "detail"), R(v - 2, 48, 4, 10, 2, "detail"), R(6, v - 2, 10, 4, 2, "detail"), R(48, v - 2, 10, 4, 2, "detail")]),
      R(12, 12, 40, 40, 8, "body"), R(21, 21, 22, 22, 4, "front"), C(27, 27, 2, "hole"),
    ],
    archive: [R(10, 26, 44, 30, 5, "body"), R(6, 12, 52, 16, 5, "front"), R(25, 34, 14, 6, 3, "hole")],
    clock: [C(32, 33, 26, "body"), C(32, 33, 19, "front"), R(30, 18, 4, 17, 2, "hole"), R(30.5, 31, 14, 4, 2, "hole"), C(32, 33, 3.5, "detail")],
    star: [P(star(32, 34, 28, 13), "body"), P(star(32, 34, 15, 7), "front")],
    question: [C(32, 32, 27, "body"), C(32, 32, 20, "front"), P("M24.5 26 a7.5 7.5 0 1 1 10.6 6.8 c-2 1 -3.1 2.4 -3.1 4.6 v1.6", "hole", 5), C(32, 46, 3.2, "hole")],
    puzzle: [
      P("M10 22 a4 4 0 0 1 4 -4 h9 a7 7 0 1 1 14 0 h9 a4 4 0 0 1 4 4 v9 a7 7 0 1 1 0 14 v9 a4 4 0 0 1 -4 4 h-32 a4 4 0 0 1 -4 -4 z", "body"),
      R(16, 24, 14, 14, 3, "front"),
    ],
    plug: [R(23, 6, 6, 16, 3, "detail"), R(35, 6, 6, 16, 3, "detail"), R(29, 44, 6, 15, 3, "detail"), R(16, 18, 32, 28, 8, "body"), R(22, 24, 20, 8, 4, "front"), C(32, 38, 2.5, "hole")],
    cap: [P("M16 30 v12 c0 8 32 8 32 0 v-12 l-16 8 z", "body"), P("M32 10 L60 24 L32 38 L4 24 Z", "front"), P("M52 28 v15", "detail", 3), C(52, 45, 3.5, "detail")],
    people: [
      C(43, 20, 8, "body"), P("M30 50 c0 -12 6 -18 13 -18 s14 6 14 18 z", "body"),
      C(24, 22, 10, "front"), P("M6 56 c0 -14 8 -20 18 -20 s18 6 18 20 z", "front"),
    ],
    chats: [
      P("M14 8 h24 a8 8 0 0 1 8 8 v12 a8 8 0 0 1 -8 8 h-14 l-9 7 v-7.5 a8 8 0 0 1 -9 -7.5 v-12 a8 8 0 0 1 8 -8 z", "body"),
      P("M28 24 h24 a8 8 0 0 1 8 8 v12 a8 8 0 0 1 -6 7.7 v8.3 l-10 -8 h-16 a8 8 0 0 1 -8 -8 v-12 a8 8 0 0 1 8 -8 z", "front"),
      C(33, 38, 2.6, "hole"), C(40, 38, 2.6, "hole"), C(47, 38, 2.6, "hole"),
    ],
    forum: [
      P("M26 6 h24 a8 8 0 0 1 8 8 v12 a8 8 0 0 1 -5 7.4 v7.6 l-9 -7 h-18 a8 8 0 0 1 -8 -8 v-12 a8 8 0 0 1 8 -8 z", "body"),
      P("M12 22 h26 a8 8 0 0 1 8 8 v14 a8 8 0 0 1 -8 8 h-16 l-11 8 v-8.6 a8 8 0 0 1 -7 -7.4 v-14 a8 8 0 0 1 8 -8 z", "front"),
      line(13, 31, 22), line(13, 39, 15),
    ],
    folder: [P("M6 16 a5 5 0 0 1 5 -5 h14 l6 6 h22 a5 5 0 0 1 5 5 v8 h-52 z", "body"), R(6, 24, 52, 32, 5, "front")],
    notebook: [
      R(14, 6, 40, 52, 6, "body"), R(20, 6, 34, 52, 6, "front"),
      line(27, 18, 20), line(27, 27, 20), line(27, 36, 13),
      C(14, 16, 3.5, "detail"), C(14, 32, 3.5, "detail"), C(14, 48, 3.5, "detail"),
    ],
    journal: [
      R(8, 6, 48, 52, 8, "body"), R(14, 12, 36, 40, 4, "front"),
      ...[22, 32, 42].flatMap((y) => [C(21, y, 2.6, "hole"), line(27, y - 1.75, 17)]),
    ],
    terminal: [
      R(6, 10, 52, 44, 7, "body"), R(10, 20, 44, 30, 4, "front"), P("M17 29 l7 6 l-7 6", "hole", 3.6), line(28, 39.5, 14),
      C(13, 15, 1.8, "detail"), C(19, 15, 1.8, "detail"), C(25, 15, 1.8, "detail"),
    ],
    image: [R(6, 10, 52, 44, 7, "body"), P("M6 46 l15 -16 l11 11 l7 -7 l19 17 v3 a7 7 0 0 1 -7 7 h-38 a7 7 0 0 1 -7 -7 z", "front"), C(44, 22, 5, "detail")],
    chart: [R(12, 30, 10, 22, 3, "body"), R(42, 12, 10, 40, 3, "body"), R(27, 21, 10, 31, 3, "front"), R(6, 51, 52, 5, 2.5, "detail")],
    brain: [
      P("M30 9 a9 9 0 0 0 -11 6 a9 9 0 0 0 -8 13 a10 10 0 0 0 0 14 a9 9 0 0 0 8 12 a9 9 0 0 0 11 2 z", "body"),
      P("M34 9 a9 9 0 0 1 11 6 a9 9 0 0 1 8 13 a10 10 0 0 1 0 14 a9 9 0 0 1 -8 12 a9 9 0 0 1 -11 2 z", "front"),
      P("M19 25 c4 0 6 3 6 6", "hole", 3), P("M20 42 c3 -3 6 -3 9 -1", "hole", 3),
      P("M45 25 c-4 0 -6 3 -6 6", "hole", 3), P("M44 42 c-3 -3 -6 -3 -9 -1", "hole", 3),
    ],
    scroll: [R(12, 10, 38, 44, 4, "body"), R(6, 6, 44, 11, 5.5, "front"), R(14, 47, 44, 11, 5.5, "front"), line(19, 25, 24), line(19, 33, 24), line(19, 41, 15)],
    shield: [
      P("M32 4 l24 9 v17 c0 15 -10 25 -24 30 c-14 -5 -24 -15 -24 -30 v-17 z", "body"),
      P("M32 11 l17 6.5 v13 c0 11 -7 18.5 -17 22.5 c-10 -4 -17 -11.5 -17 -22.5 v-13 z", "front"),
      P("M23.5 32 l6 6 l11.5 -12", "hole", 4.5),
    ],
    page: [
      P("M14 4 h24 l16 16 v34 a6 6 0 0 1 -6 6 h-34 a6 6 0 0 1 -6 -6 v-44 a6 6 0 0 1 6 -6 z", "body"),
      P("M38 4 l16 16 h-11 a5 5 0 0 1 -5 -5 z", "front"),
      line(17, 30, 28), line(17, 38, 28), line(17, 46, 18),
    ],
    markdown: [R(4, 13, 56, 38, 8, "body"), R(9, 18, 46, 28, 4, "front"), P("M15 40 v-16 l7 8 l7 -8 v16", "hole", 4), P("M44 24 v15 M37.5 33 l6.5 6.5 l6.5 -6.5", "hole", 4)],
    microphone: [
      P("M15 30 a17 17 0 0 0 34 0", "detail", 4.5), R(29.5, 46, 5, 10, 2.5, "detail"), R(21, 53, 22, 5, 2.5, "detail"),
      R(20, 4, 24, 38, 12, "body"), R(25, 9, 14, 28, 7, "front"),
    ],
    plane: [P("M58 8 L44 56 L26 38 Z", "body"), P("M6 29 L58 8 L26 38 Z", "front"), P("M26 38 L24 55 L34 46 Z", "detail")],
    house: [P("M11 30 L32 12 L53 30 V54 a4 4 0 0 1 -4 4 H15 a4 4 0 0 1 -4 -4 Z", "body"), P("M6 31 L32 8 L58 31", "front", 6), R(26, 38, 12, 20, 3, "hole")],
    hammer: [R(27, 24, 10, 36, 4, "body"), P("M14 8 h26 l12 7 v12 h-38 a5 5 0 0 1 -5 -5 v-9 a5 5 0 0 1 5 -5 z", "front"), line(15, 15, 14)],
    clipboard: [
      R(12, 8, 40, 50, 6, "body"), R(18, 15, 28, 37, 3, "front"), R(22, 4, 20, 10, 4, "detail"),
      line(23, 24, 18), line(23, 32, 18), line(23, 40, 12),
    ],
    globe: [
      C(32, 32, 27, "body"), C(32, 32, 27, "front"),
      P("M32 5 c-11 9 -11 45 0 54 M32 5 c11 9 11 45 0 54", "hole", 3), P("M5.5 32 h53 M9.5 19 h45 M9.5 45 h45", "hole", 3),
    ],
    magnifier: [P("M40 40 L54 54", "body", 10), C(27, 27, 21, "front"), C(27, 27, 12.5, "hole")],
  };
})();

let objectIconSeq = 0;

/** Mixes two #rrggbb colours, t from 0 (a) to 1 (b). */
function objectIconMix(a, b, t) {
  const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const A = rgb(a), B = rgb(b);
  return `#${A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

/** The inside of an object icon — gradients and layers — for a viewBox of
 *  0 0 64 64; `id` prefixes its gradients' ids, which must be unique in the page. */
function objectIconInner(drawing, [light, mid, deep], id) {
  const shapes = OBJECT_ICON_DRAWINGS[drawing];
  if (!shapes) return "";
  const paint = { body: `url(#${id}-b)`, front: `url(#${id}-f)`, detail: deep, hole: objectIconMix(light, "#ffffff", 0.55) };
  const layer = (s) => {
    const colour = paint[s.role];
    const look = s.stroke
      ? `fill="none" stroke="${colour}" stroke-width="${s.stroke}" stroke-linecap="round" stroke-linejoin="round"`
      : `fill="${colour}"`;
    if (s.t === "rect") return `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="${s.r}" ${look}/>`;
    if (s.t === "circle") return `<circle cx="${s.cx}" cy="${s.cy}" r="${s.r}" ${look}/>`;
    return `<path d="${s.d}" ${look}/>`;
  };
  return `<defs><linearGradient id="${id}-b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${deep}"/></linearGradient>`
    + `<linearGradient id="${id}-f" x1="0" y1="0" x2=".4" y2="1"><stop offset="0" stop-color="${objectIconMix(light, "#ffffff", 0.2)}"/><stop offset="1" stop-color="${mid}"/></linearGradient></defs>`
    + `<g transform="translate(32 32) scale(.9) translate(-32 -32)">${shapes.map(layer).join("")}</g>`;
}

/** An object icon as an <svg> string: `drawing` a key of OBJECT_ICON_DRAWINGS,
 *  `family` its three hues [light, mid, deep]; `name` only makes the ids readable. */
function objectIconMarkup(drawing, family, name = drawing) {
  const id = `nav-ico-${name}-${++objectIconSeq}`;
  return `<svg class="icon nav-ico" style="--ico-shade: ${family[2]}" viewBox="0 0 64 64" aria-hidden="true">${objectIconInner(drawing, family, id)}</svg>`;
}


/* ---- The objects of Allkin ----
   Each place, page or section that wears an object icon, by its name: its
   drawing and its family [light, mid, deep].
   The tabs (`tab:<kind>`), the Settings' sections (`settings:<section>`)
   and the Agent page's (`agent:<section>`) read it, so a kind of thing looks
   the same everywhere. */
const OBJECT_FAMILIES = {
  slate: ["#cbd5e1", "#64748b", "#334155"], purple: ["#d8b4fe", "#9333ea", "#581c87"],
  green: ["#86efac", "#16a34a", "#166534"], teal: ["#5eead4", "#0d9488", "#115e59"],
  amber: ["#fde68a", "#f59e0b", "#b45309"], violet: ["#c4b5fd", "#7c3aed", "#4c1d95"],
  blue: ["#93c5fd", "#2563eb", "#1e3a8a"], orange: ["#fdba74", "#ea580c", "#9a3412"],
  pink: ["#f9a8d4", "#db2777", "#9d174d"], cyan: ["#67e8f9", "#0891b2", "#155e75"],
  indigo: ["#a5b4fc", "#4f46e5", "#312e81"], sky: ["#7dd3fc", "#0284c7", "#075985"],
  yellow: ["#fde047", "#ca8a04", "#854d0e"], red: ["#fca5a5", "#dc2626", "#7f1d1d"],
  rose: ["#fda4af", "#e11d48", "#9f1239"], lime: ["#bef264", "#65a30d", "#3f6212"],
  emerald: ["#6ee7b7", "#059669", "#064e3b"], zinc: ["#a1a1aa", "#3f3f46", "#27272a"],
  fuchsia: ["#f0abfc", "#c026d3", "#86198f"], stone: ["#d6d3d1", "#78716c", "#44403c"],
  forum: ["#7dd3fc", "#0284c7", "#0c4a6e"],
};
const OBJECTS = {
  // Pages and windows (the tab bar, the quick switcher, the split screen).
  "tab:overview": ["house", "cyan"],
  "tab:services": ["plug", "orange"],
  "tab:cron": ["clock", "teal"],
  "tab:action": ["clock", "teal"],
  "tab:usage": ["chart", "red"],
  "tab:help": ["question", "violet"],
  "tab:backup": ["archive", "green"],
  "tab:network": ["network", "blue"],
  "tab:system": ["cpu", "purple"],
  "tab:plugins": ["puzzle", "blue"],
  "tab:plugin-web": ["puzzle", "blue"],
  "tab:shortcuts": ["star", "amber"],
  "tab:skills": ["cap", "pink"],
  "tab:forum": ["forum", "forum"],
  "tab:docs": ["notebook", "indigo"],
  "tab:missions": ["clipboard", "lime"],
  "tab:mission": ["clipboard", "lime"],
  "tab:settings": ["gear", "slate"],
  // The Settings' sections.
  "settings:account": ["idcard", "slate"],
  "settings:device": ["monitor", "indigo"],
  "settings:notifications": ["bell", "amber"],
  "settings:provider": ["sparkle", "fuchsia"],
  "settings:agents": ["people", "cyan"],
  "settings:access": ["globe", "zinc"],
  "settings:network": ["network", "blue"],
  "settings:system": ["cpu", "purple"],
  // The Agent page's sections, in the families of the profile's branches.
  "agent:identity": ["idcard", "teal"],
  "agent:role": ["scroll", "emerald"],
  "agent:rights": ["shield", "lime"],
  "agent:reach": ["people", "cyan"],
  "agent:services": ["plug", "orange"],
  "agent:skills": ["cap", "pink"],
  "agent:integrations": ["puzzle", "blue"],
  "agent:advanced": ["sliders", "slate"],
  // The categories of the competences (2026-11-18): a competence wears its
  // own drawing (`drawing` of its skill.json) in the family of its category,
  // or that category's drawing.
  "skills:writing": ["page", "violet"],
  "skills:code": ["code", "blue"],
  "skills:analysis": ["chart", "emerald"],
  "skills:communication": ["chats", "sky"],
  "skills:organisation": ["checklist", "amber"],
  "skills:operations": ["terminal", "teal"],
  "skills:other": ["cap", "pink"],
};

/** The object icon of a thing of OBJECTS by its name ("tab:cron"), as a
 *  fresh <svg> string — its ids unique —, or "" for an unknown name. */
function objectIcon(name) {
  const object = OBJECTS[name];
  return object ? objectIconMarkup(object[0], OBJECT_FAMILIES[object[1]], name.replace(":", "-")) : "";
}

/* ---- An object icon chosen by the user ----
   Kept as text, "object:<drawing>:<family>" (a category of agents, since
   2026-11-04): web/icon-picker.js writes it, objectIconFromValue draws it. */

/** The drawing and the family of a chosen icon, or null when `value` is not one. */
function parseObjectIconValue(value) {
  const match = typeof value === "string" ? /^object:([A-Za-z]+):([a-z]+)$/.exec(value) : null;
  if (!match || !OBJECT_ICON_DRAWINGS[match[1]] || !OBJECT_FAMILIES[match[2]]) return null;
  return { drawing: match[1], family: match[2] };
}

/** The value of a chosen icon. */
function objectIconValue(drawing, family) {
  return `object:${drawing}:${family}`;
}

/** A chosen icon as fresh <svg> markup, or "" when `value` is not one. */
function objectIconFromValue(value, name = "chosen") {
  const icon = parseObjectIconValue(value);
  return icon ? objectIconMarkup(icon.drawing, OBJECT_FAMILIES[icon.family], name) : "";
}
