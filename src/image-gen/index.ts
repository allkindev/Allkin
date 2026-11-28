/**
 * Génération d'images : un point d'entrée, des fournisseurs derrière.
 *
 * Since 2026-10-14 the registry lives in src/capabilities/ ("image.generate"
 * is one capability among others): this file keeps the names the rest of the
 * code calls, and the request types of the image providers (types.ts).
 *
 * Ajouter un fournisseur : un fichier à côté de cloudflare.ts, une entrée dans
 * PROVIDERS of src/capabilities/index.ts, clé = `provider` du service.
 */
import { capableProviderIds, providerFor, resolveCapability, type ResolvedCapability } from "../capabilities/index.js";
import type { ImageProvider } from "./types.js";

export * from "./types.js";

export function imageProviderFor(provider: string): ImageProvider | undefined {
  return providerFor("image.generate", provider);
}

export function imageCapableProviders(): string[] {
  return capableProviderIds("image.generate");
}

export type ResolvedImageGen = ResolvedCapability<"image.generate">;

/** Le générateur réglé, prêt à servir — ou null s'il manque quelque chose. */
export function resolveImageGen(): ResolvedImageGen | null {
  return resolveCapability("image.generate");
}
