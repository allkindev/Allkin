/**
 * Avatar personnalisé par agent (~/.allkin/agents/<id>/avatar.jpg|png). Comme
 * CLAUDE.md, ce fichier n'est jamais référencé dans agent.json : sa présence
 * sur disque fait foi. Pas de redimensionnement ni de réencodage — le fichier
 * importé est stocké tel quel, seules sa taille et sa résolution sont
 * plafonnées à l'entrée.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "./agents-store.js";
import { ALLKIN_DIR } from "./config.js";
import { t } from "./i18n.js";

export type AvatarExt = "jpg" | "png";
const EXTENSIONS: AvatarExt[] = ["jpg", "png"];

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 Mo
export const MAX_AVATAR_DIMENSION = 1024; // px, largeur et hauteur

export class AvatarImageError extends Error {}

export function avatarExtForMimeType(mimeType: string): AvatarExt | undefined {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/png") return "png";
  return undefined;
}

export function agentAvatarPath(agentId: string, ext: AvatarExt): string {
  return join(agentDir(agentId), `avatar.${ext}`);
}

/**
 * The prompt for an avatar drawn by the image service (the agent's profile):
 * what the agent is for, then what the user asked for, if anything. Written
 * for the model, in English, once. No name in it: an image model tends to
 * paint a name as letters.
 */
export function avatarPrompt(agent: { description?: string }, wish: string): string {
  const role = (agent.description ?? "").trim().slice(0, 300);
  return [
    "Square profile picture (avatar) for an AI assistant.",
    role ? `What the assistant does: ${role}.` : "",
    wish ? `What the user wants: ${wish}` : "A friendly, distinctive character or emblem that suits this role.",
    "One centred subject, clean simple background, soft light, vivid colours, polished digital illustration.",
    "No text, no letters, no words, no watermark, no frame.",
  ]
    .filter(Boolean)
    .join(" ");
}

export function findAgentAvatar(agentId: string): { path: string; ext: AvatarExt } | null {
  for (const ext of EXTENSIONS) {
    const path = agentAvatarPath(agentId, ext);
    if (existsSync(path)) return { path, ext };
  }
  return null;
}

export function writeAgentAvatar(agentId: string, ext: AvatarExt, buffer: Buffer): void {
  // Un agent n'a qu'un avatar à la fois : l'autre extension est retirée avant
  // d'écrire, sinon un changement de format laisserait les deux coexister.
  for (const other of EXTENSIONS) {
    if (other !== ext) rmSync(agentAvatarPath(agentId, other), { force: true });
  }
  writeFileSync(agentAvatarPath(agentId, ext), buffer, { mode: 0o600 });
}

export function removeAgentAvatar(agentId: string): void {
  for (const ext of EXTENSIONS) rmSync(agentAvatarPath(agentId, ext), { force: true });
}

/* ---- The banner of an agent's profile (2026-10-14) ----
   The ground of the profile's head, ~/.allkin/agents/<id>/banner.jpg|png,
   kept like the avatar: as imported, its presence on disk the only record.
   Wider than an avatar, so its own caps. */
export const MAX_BANNER_BYTES = 6 * 1024 * 1024; // 6 MB
export const MAX_BANNER_DIMENSION = 3840; // px, width and height

export function agentBannerPath(agentId: string, ext: AvatarExt): string {
  return join(agentDir(agentId), `banner.${ext}`);
}

export function findAgentBanner(agentId: string): { path: string; ext: AvatarExt } | null {
  for (const ext of EXTENSIONS) {
    const path = agentBannerPath(agentId, ext);
    if (existsSync(path)) return { path, ext };
  }
  return null;
}

export function writeAgentBanner(agentId: string, ext: AvatarExt, buffer: Buffer): void {
  for (const other of EXTENSIONS) {
    if (other !== ext) rmSync(agentBannerPath(agentId, other), { force: true });
  }
  writeFileSync(agentBannerPath(agentId, ext), buffer, { mode: 0o600 });
}

export function removeAgentBanner(agentId: string): void {
  for (const ext of EXTENSIONS) rmSync(agentBannerPath(agentId, ext), { force: true });
}

/* ---- L'image de l'utilisateur ----
   Mêmes règles que pour un agent (format, poids, dimensions), rangée à la
   racine de ~/.allkin : elle suit l'installation, pas un agent. */

function userAvatarPath(ext: AvatarExt): string {
  return join(ALLKIN_DIR, `user-avatar.${ext}`);
}

export function findUserAvatar(): { path: string; ext: AvatarExt } | null {
  for (const ext of EXTENSIONS) {
    const path = userAvatarPath(ext);
    if (existsSync(path)) return { path, ext };
  }
  return null;
}

export function writeUserAvatar(ext: AvatarExt, buffer: Buffer): void {
  for (const other of EXTENSIONS) {
    if (other !== ext) rmSync(userAvatarPath(other), { force: true });
  }
  writeFileSync(userAvatarPath(ext), buffer, { mode: 0o600 });
}

export function removeUserAvatar(): void {
  for (const ext of EXTENSIONS) rmSync(userAvatarPath(ext), { force: true });
}

export interface ImageDimensions {
  width: number;
  height: number;
}

/**
 * Lit la résolution d'une image JPEG/PNG depuis ses seuls en-têtes, sans la
 * décoder — évite d'ajouter une dépendance (sharp/jimp/image-size) juste pour
 * valider une taille max à l'import.
 */
export function readImageDimensions(buffer: Buffer, ext: AvatarExt): ImageDimensions {
  return ext === "png" ? readPngDimensions(buffer) : readJpegDimensions(buffer);
}

const PNG_SIGNATURE = "89504e470d0a1a0a";

function readPngDimensions(buffer: Buffer): ImageDimensions {
  // Signature (8 octets) puis chunk IHDR : longueur(4) type(4) largeur(4) hauteur(4).
  if (buffer.length < 24 || buffer.toString("hex", 0, 8) !== PNG_SIGNATURE) {
    throw new AvatarImageError(t("data.avatar.invalidPng"));
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// Marqueurs SOFn porteurs de dimensions (start-of-frame) : 0xC0-0xCF, à
// l'exclusion des marqueurs qui ne sont pas des SOF (DHT=0xC4, JPG=0xC8,
// DAC=0xCC ne définissent pas de trame).
function isFrameStartMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readJpegDimensions(buffer: Buffer): ImageDimensions {
  if (buffer.length < 4 || buffer.readUInt16BE(0) !== 0xffd8) {
    throw new AvatarImageError(t("data.avatar.invalidJpeg"));
  }
  let offset = 2;
  while (offset + 9 <= buffer.length) {
    if (buffer[offset] !== 0xff) throw new AvatarImageError(t("data.avatar.invalidJpeg"));
    const marker = buffer[offset + 1];
    if (isFrameStartMarker(marker)) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    offset += 2 + segmentLength;
  }
  throw new AvatarImageError(t("data.avatar.jpegDimensions"));
}
