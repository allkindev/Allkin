/** Types et utilitaires communs aux fournisseurs d'images (voir index.ts). */
import type { ServiceConnection } from "../services-store.js";

export type ImageShape = "square" | "portrait" | "landscape";

export interface ImageRequest {
  prompt: string;
  shape: ImageShape;
  negativePrompt?: string;
  seed?: number;
}

export interface GeneratedImage {
  bytes: Buffer;
  /** "png" | "jpg" | "webp", déduit des octets eux-mêmes. */
  ext: string;
}

export interface ImageProvider {
  /** Modèle utilisé quand la configuration n'en nomme aucun. */
  defaultModel: string;
  /** Modèles proposés dans les Paramètres ; un autre nom reste accepté. */
  models: { id: string; label: string }[];
  generate(service: ServiceConnection, model: string, request: ImageRequest): Promise<GeneratedImage>;
}

/** Le format réel d'une image, lu dans ses premiers octets : on ne se fie ni à
 *  l'en-tête HTTP ni à ce que le modèle est censé rendre. */
export function sniffImageExt(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

/**
 * L'image cachée dans une réponse JSON, décodée — ou null.
 *
 * Beaucoup d'API d'images ne rendent pas l'image brute mais du JSON qui la
 * porte en base64 : `{ result: { image } }` chez Cloudflare,
 * `{ data: [{ b64_json }] }` chez OpenAI, `{ artifacts: [{ base64 }] }` chez
 * Stability. Enregistré tel quel sous un nom en .jpg, ça donne un fichier
 * qu'aucune visionneuse n'ouvre. On cherche donc, à faible profondeur, la
 * première chaîne dont le décodage commence comme une image.
 */
export function extractEmbeddedImage(raw: Buffer): { bytes: Buffer; ext: string } | null {
  if (sniffImageExt(raw)) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf-8"));
  } catch {
    return null;
  }
  const visit = (value: unknown, depth: number): { bytes: Buffer; ext: string } | null => {
    if (depth > 4 || value == null) return null;
    if (typeof value === "string") {
      if (value.length < 200) return null;
      const b64 = value.replace(/^data:image\/[a-z+]+;base64,/, "");
      const bytes = Buffer.from(b64, "base64");
      const ext = sniffImageExt(bytes);
      return ext ? { bytes, ext } : null;
    }
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 8)) {
        const found = visit(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (typeof value === "object") {
      for (const item of Object.values(value as Record<string, unknown>)) {
        const found = visit(item, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(json, 0);
}
