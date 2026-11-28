#!/usr/bin/env node
/**
 * Génère les écrans de démarrage iOS — `web/splash/` — et réécrit le bloc de
 * balises correspondant dans `web/index.html`.
 *
 *   node scripts/generate-splash.mjs
 *
 * Pourquoi un générateur plutôt que des fichiers à la main : iOS est le seul
 * système qui refuse de composer l'écran de démarrage lui-même. Android, Chrome
 * et les navigateurs de bureau le fabriquent à partir du manifeste (nom,
 * background_color, icône 512) ; Safari, lui, ne connaît que
 * `apple-touch-startup-image`, et n'accepte qu'une image dont les dimensions
 * correspondent EXACTEMENT à l'écran de l'appareil, orientation comprise. Une
 * image absente ou d'un pixel à côté, et l'application démarre sur un écran
 * blanc. D'où une image par appareil et par orientation, et d'où ce script :
 * la liste est trop longue et trop mouvante pour être tenue à la main.
 *
 * The mark is not drawn here: it is `web/logo.webp`, the owner's picture cut
 * out of its ground by `scripts/generate-logo.py`, laid as it is on the ground
 * of each theme. A new logo: run that script, then this one.
 *
 * The grounds are `--bg` of `web/style.css`, copied below because a PNG cannot
 * read a CSS variable. The only place in the repository where they are
 * duplicated: if the theme changes, they are to be carried over here.
 */
import { chromium } from "playwright";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = join(ROOT, "web");
const SPLASH_DIR = join(WEB_DIR, "splash");
const INDEX_PATH = join(WEB_DIR, "index.html");

/* Marqueurs du bloc réécrit dans index.html. Tout ce qui se trouve entre les
   deux est remplacé à chaque exécution ; ne rien y écrire à la main. */
const MARQUEUR_DEBUT = "<!-- SPLASH:DEBUT — bloc généré par scripts/generate-splash.mjs, ne pas éditer à la main -->";
const MARQUEUR_FIN = "<!-- SPLASH:FIN -->";

/** Themes. The dark one is the fallback: see the order of the tags in lignesHtml(). */
const THEMES = {
  clair: { fond: "#f6f8f8" },
  sombre: { fond: "#232529" },
};

/**
 * Appareils iOS, en POINTS CSS (pas en pixels) — c'est l'unité des media
 * queries `device-width`/`device-height`. Le nombre de pixels réels de l'image
 * s'obtient en multipliant par `ratio`.
 *
 * Plusieurs appareils partagent la même définition (un 14 Pro et un 16 ont le
 * même écran) : le commentaire cite les modèles, une seule image les sert tous.
 */
const APPAREILS = [
  // — iPhone —
  { l: 320, h: 568, ratio: 2, note: "SE 1re génération, 5s" },
  { l: 375, h: 667, ratio: 2, note: "SE 2/3, 6/7/8" },
  { l: 414, h: 736, ratio: 3, note: "8 Plus" },
  { l: 375, h: 812, ratio: 3, note: "X, XS, 11 Pro, 12/13 mini" },
  { l: 414, h: 896, ratio: 2, note: "XR, 11" },
  { l: 414, h: 896, ratio: 3, note: "XS Max, 11 Pro Max" },
  { l: 390, h: 844, ratio: 3, note: "12, 13, 14" },
  { l: 428, h: 926, ratio: 3, note: "12/13 Pro Max, 14 Plus" },
  { l: 393, h: 852, ratio: 3, note: "14 Pro, 15, 15 Pro, 16" },
  { l: 430, h: 932, ratio: 3, note: "14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus" },
  { l: 402, h: 874, ratio: 3, note: "16 Pro" },
  { l: 440, h: 956, ratio: 3, note: "16 Pro Max" },
  // — iPad —
  { l: 744, h: 1133, ratio: 2, note: "mini 6" },
  { l: 768, h: 1024, ratio: 2, note: "mini 5, 9,7 pouces" },
  { l: 810, h: 1080, ratio: 2, note: "10,2 pouces" },
  { l: 820, h: 1180, ratio: 2, note: "Air 10,9 pouces" },
  { l: 834, h: 1112, ratio: 2, note: "Pro 10,5 pouces" },
  { l: 834, h: 1194, ratio: 2, note: "Pro 11 pouces" },
  { l: 1024, h: 1366, ratio: 2, note: "Pro 12,9 pouces" },
];

/** The mark, web/logo.webp, as a data URL: the captured page loads nothing. */
function imageMarque() {
  return `data:image/webp;base64,${readFileSync(join(WEB_DIR, "logo.webp")).toString("base64")}`;
}

/**
 * La page capturée. Fond plein, marque centrée, rien d'autre : un écran de
 * démarrage n'est pas une page d'accueil, il ne doit pas donner à lire.
 *
 * La marque occupe 28 % du plus petit côté — assez pour être reconnue, assez
 * peu pour rester juste en paysage sur un iPad comme en portrait sur un SE.
 */
function pageHtml({ largeurPx, hauteurPx, theme, image }) {
  const { fond } = THEMES[theme];
  const taille = Math.round(Math.min(largeurPx, hauteurPx) * 0.28);
  // The same box as .splash-mark in style.css: a square, the picture contained.
  return `<!doctype html>
<html><head><meta charset="utf-8" /><style>
  html, body { margin: 0; padding: 0; width: ${largeurPx}px; height: ${hauteurPx}px; overflow: hidden; }
  body { background: ${fond}; display: flex; align-items: center; justify-content: center; }
  img { width: ${taille}px; height: ${taille}px; object-fit: contain; display: block; }
</style></head><body>
<img src="${image}" alt="" />
</body></html>`;
}

function nomFichier({ l, h, ratio, orientation, theme }) {
  return `splash-${l}x${h}@${ratio}x-${orientation}-${theme}.png`;
}

/**
 * Les balises à poser dans index.html.
 *
 * L'ordre compte, et c'est le point délicat : iOS retient la PREMIÈRE balise
 * dont la media query correspond. On place donc le clair en premier, sous
 * condition `prefers-color-scheme: light`, et le sombre juste après SANS
 * condition de thème. Un iPhone en thème clair prend la première ; un iPhone en
 * sombre, comme un iOS trop ancien pour connaître prefers-color-scheme, tombe
 * sur la seconde. Aucun appareil ne se retrouve sans image — c'est-à-dire sans
 * écran blanc au lancement.
 */
function lignesHtml() {
  const lignes = [];
  for (const appareil of APPAREILS) {
    const { l, h, ratio, note } = appareil;
    lignes.push(`<!-- ${note} -->`);
    for (const orientation of ["portrait", "landscape"]) {
      // En paysage, l'appareil garde ses device-width/height : c'est
      // `orientation` qui distingue les deux, pas une inversion des nombres.
      const base = `(device-width: ${l}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: ${orientation})`;
      for (const theme of ["clair", "sombre"]) {
        const media = theme === "clair" ? `${base} and (prefers-color-scheme: light)` : base;
        const href = `/splash/${nomFichier({ l, h, ratio, orientation, theme })}`;
        lignes.push(`<link rel="apple-touch-startup-image" media="${media}" href="${href}" />`);
      }
    }
  }
  return lignes;
}

/** Remplace le bloc entre marqueurs, en conservant l'indentation d'origine. */
function reecrireIndex(lignes) {
  const source = readFileSync(INDEX_PATH, "utf-8");
  const debut = source.indexOf(MARQUEUR_DEBUT);
  const fin = source.indexOf(MARQUEUR_FIN);
  if (debut === -1 || fin === -1) {
    throw new Error(
      `Marqueurs SPLASH absents de web/index.html. Ajoute une fois à la main, dans <head> :\n  ${MARQUEUR_DEBUT}\n  ${MARQUEUR_FIN}`
    );
  }
  const bloc = [MARQUEUR_DEBUT, ...lignes, MARQUEUR_FIN].join("\n");
  writeFileSync(INDEX_PATH, source.slice(0, debut) + bloc + source.slice(fin + MARQUEUR_FIN.length), "utf-8");
}

async function main() {
  const image = imageMarque();

  // Table rase : une définition d'appareil retirée de la liste ne doit pas
  // laisser son PNG traîner dans le dépôt.
  rmSync(SPLASH_DIR, { recursive: true, force: true });
  mkdirSync(SPLASH_DIR, { recursive: true });

  const navigateur = await chromium.launch();
  let compte = 0;

  try {
    for (const { l, h, ratio, note } of APPAREILS) {
      for (const orientation of ["portrait", "landscape"]) {
        // Pixels réels de l'image : les points multipliés par la densité, et
        // les côtés échangés en paysage.
        const largeurPx = (orientation === "portrait" ? l : h) * ratio;
        const hauteurPx = (orientation === "portrait" ? h : l) * ratio;

        for (const theme of ["clair", "sombre"]) {
          const page = await navigateur.newPage({
            viewport: { width: largeurPx, height: hauteurPx },
            deviceScaleFactor: 1,
          });
          await page.setContent(pageHtml({ largeurPx, hauteurPx, theme, image }), { waitUntil: "load" });
          await page.screenshot({ path: join(SPLASH_DIR, nomFichier({ l, h, ratio, orientation, theme })) });
          await page.close();
          compte++;
        }
      }
      console.log(`  ${l}×${h} @${ratio}x — ${note}`);
    }
  } finally {
    await navigateur.close();
  }

  reecrireIndex(lignesHtml());
  console.log(`\n${compte} images écrites dans web/splash/, balises réécrites dans web/index.html.`);
}

main().catch((error) => {
  console.error(`[splash] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
