/**
 * The pictures of the shortcuts (2026-10-22): a web link shows the icon of its
 * site — its favicon, looked for by the server when the link is saved —, and
 * any shortcut may wear a picture the user chose and framed instead (the
 * cropper of the agents' pictures, web/shortcuts.js).
 *
 * The files live in ~/.allkin/shortcut-pictures/, `<id>.favicon.<ext>` and
 * `<id>.custom.<ext>`; the shortcut says which exist (`favicon`, `picture` in
 * shortcuts-store.ts), with a stamp the interface puts in the address.
 *
 * Looking for a favicon goes to the site, and only there — never a service
 * that would learn which sites the user keeps: its page is read for the icons
 * it declares (an apple-touch-icon first, then the largest PNG), then
 * /favicon.ico is tried. Only a picture whose first bytes say PNG, JPEG, GIF,
 * WebP or ICO is kept — an SVG could carry a script —, and it is served with
 * nosniff.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR } from "./config.js";

export const PICTURES_DIR = join(ALLKIN_DIR, "shortcut-pictures");

export type PictureKind = "favicon" | "custom";

/** The largest picture kept: an icon, not a photo. */
export const PICTURE_MAX_BYTES = 512 * 1024;
/** The largest page read to find the icons it declares. */
const PAGE_MAX_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 6000;

const TYPES: Record<string, { type: string; ext: string }> = {
  png: { type: "image/png", ext: "png" },
  jpeg: { type: "image/jpeg", ext: "jpg" },
  gif: { type: "image/gif", ext: "gif" },
  webp: { type: "image/webp", ext: "webp" },
  ico: { type: "image/x-icon", ext: "ico" },
};

/** What a picture is, by its first bytes — never by what a server says. */
export function sniffPicture(bytes: Buffer): { type: string; ext: string } | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes.subarray(1, 4).toString("latin1") === "PNG") return TYPES.png!;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return TYPES.jpeg!;
  if (bytes.subarray(0, 4).toString("latin1") === "GIF8") return TYPES.gif!;
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return TYPES.webp!;
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return TYPES.ico!;
  return null;
}

const ID_PATTERN = /^s-[a-f0-9]{10}$/;

function filesOf(id: string, kind: PictureKind): string[] {
  if (!ID_PATTERN.test(id) || !existsSync(PICTURES_DIR)) return [];
  const prefix = `${id}.${kind}.`;
  return readdirSync(PICTURES_DIR).filter((name) => name.startsWith(prefix));
}

/** The picture of this kind kept for a shortcut, with its type. */
export function readPicture(id: string, kind: PictureKind): { bytes: Buffer; type: string } | null {
  const name = filesOf(id, kind)[0];
  if (!name) return null;
  try {
    const bytes = readFileSync(join(PICTURES_DIR, name));
    const sniffed = sniffPicture(bytes);
    return sniffed ? { bytes, type: sniffed.type } : null;
  } catch {
    return null;
  }
}

/** Keeps a picture for a shortcut, in place of the one of the same kind;
 *  returns its stamp, or null when the bytes are no picture it keeps. */
export function savePicture(id: string, kind: PictureKind, bytes: Buffer): string | null {
  if (!ID_PATTERN.test(id) || bytes.length > PICTURE_MAX_BYTES) return null;
  const sniffed = sniffPicture(bytes);
  if (!sniffed) return null;
  mkdirSync(PICTURES_DIR, { recursive: true, mode: 0o700 });
  removePictures(id, kind);
  writeFileSync(join(PICTURES_DIR, `${id}.${kind}.${sniffed.ext}`), bytes, { mode: 0o600 });
  return Date.now().toString(36);
}

/** Forgets the pictures of a shortcut: one kind, or both. */
export function removePictures(id: string, kind?: PictureKind): void {
  for (const k of kind ? [kind] : (["favicon", "custom"] as PictureKind[])) {
    for (const name of filesOf(id, k)) rmSync(join(PICTURES_DIR, name), { force: true });
  }
}

/* ---- Looking for a site's icon ---- */

/** Reads at most `max` bytes of a response; null when there are more. */
async function readCapped(response: Response, max: number): Promise<Buffer | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function get(url: string, accept: string): Promise<Response | null> {
  try {
    const response = await fetch(url, {
      headers: { Accept: accept, "User-Agent": "Mozilla/5.0 (compatible; Allkin)" },
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    return response.ok ? response : null;
  } catch {
    return null;
  }
}

/** The icons a page declares, the best first: an apple-touch-icon (180 px,
 *  made for a home screen), then by size; never an SVG. */
export function declaredIcons(html: string, base: string): string[] {
  const found: { href: string; score: number }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const value = (name: string) => {
      const m = attr(name);
      return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() : "";
    };
    const rel = value("rel").toLowerCase();
    if (!/\b(icon|apple-touch-icon(-precomposed)?)\b/.test(rel)) continue;
    const href = value("href");
    const type = value("type").toLowerCase();
    if (!href || href.startsWith("data:") || type.includes("svg") || /\.svg(\?|#|$)/i.test(href)) continue;
    const sizes = value("sizes").match(/(\d+)x\d+/i);
    let score = sizes ? Number(sizes[1]) : 32;
    if (rel.includes("apple-touch-icon")) score = Math.max(score, 180) + 1000;
    try {
      found.push({ href: new URL(href, base).toString(), score });
    } catch {
      // A broken address: the next one.
    }
  }
  return found.sort((a, b) => b.score - a.score).map((f) => f.href);
}

/** The icon of the site of `pageUrl`, or null when it has none it keeps. */
export async function fetchFavicon(pageUrl: string): Promise<Buffer | null> {
  const candidates: string[] = [];
  const page = await get(pageUrl, "text/html,application/xhtml+xml");
  let base = pageUrl;
  if (page && (page.headers.get("content-type") ?? "").includes("html")) {
    base = page.url || pageUrl;
    const html = await readCapped(page, PAGE_MAX_BYTES);
    if (html) candidates.push(...declaredIcons(html.toString("utf-8"), base));
  } else {
    await page?.body?.cancel().catch(() => {});
  }
  try {
    candidates.push(new URL("/favicon.ico", base).toString());
  } catch {
    return null;
  }
  for (const url of [...new Set(candidates)].slice(0, 6)) {
    const response = await get(url, "image/*");
    if (!response) continue;
    const bytes = await readCapped(response, PICTURE_MAX_BYTES);
    if (bytes && sniffPicture(bytes)) return bytes;
  }
  return null;
}
