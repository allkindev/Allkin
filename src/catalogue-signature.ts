/**
 * Signature of the catalogues of Allkin's own repositories.
 *
 * A catalogue lists the files of every plugin with their SHA-256, and Allkin
 * refuses a file that does not match. But the hashes travel with the files:
 * whoever can write to the repository — a stolen account, a host that answers
 * in its place — rewrites both, and what they wrote is installed and run. So
 * the catalogue of each of the four repositories Allkin is built with is
 * signed (Ed25519), with a key that never leaves the owner's machine, and checked
 * here against the public half below. The signature covers the bytes of
 * `catalogue.json`, hence the hash of every plugin file, the definitions of
 * the services and the validation statuses.
 *
 *   catalogue.json.sig   next to catalogue.json: the signature, base64
 *
 * Written by `scripts/catalogue.mjs` of the repositories, which reads the
 * private key from `~/.allkin-signing/catalogue.key`. A repository added by
 * the user is not signed with this key and is not checked: it is theirs to
 * trust, and nothing from it is ever shown as validated (see repoValidates).
 *
 * Changing the key: replace the constant, and sign the four catalogues with
 * the new private key before releasing the version that carries it.
 */
import { createPublicKey, verify } from "node:crypto";

/** Ed25519 public key, SubjectPublicKeyInfo (DER) in base64. */
const CATALOGUE_PUBLIC_KEY = "MCowBQYDK2VwAyEAVyrJSbeVS7qHsA7k7prO4ceOHN33gC4SVa8iEN+hDhk=";

export const CATALOGUE_SIGNATURE_SUFFIX = ".sig";

/** Is `signature` (base64, as the file holds it) the owner's signature of these bytes? */
export function isCatalogueSignatureValid(catalogue: Buffer, signature: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(CATALOGUE_PUBLIC_KEY, "base64"), format: "der", type: "spki" });
    const raw = Buffer.from(signature.trim(), "base64");
    return raw.length === 64 && verify(null, catalogue, key, raw);
  } catch {
    return false;
  }
}
