/**
 * SSH keys, for Settings › Network and SSH (2026-10-21): a pair made by Allkin, the keys
 * allowed to sign in (the `authorized_keys` file), and the fingerprint that
 * names a key. Pure: nothing read or written here (see ssh-server.ts).
 *
 * A pair is Ed25519, made by node's own crypto, the private half written in
 * OpenSSH's own format ("openssh-key-v1", without a passphrase: Allkin hands
 * it over once and keeps nothing of it). The person can add a passphrase on
 * their own computer (`ssh-keygen -p -f <file>`).
 */
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";

/** The kinds of key an SSH server takes today. DSA is gone from OpenSSH. */
const KEY_TYPES = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
]);

/** A comment: one line of printable characters, short. */
const COMMENT_MAX = 100;

export interface PublicKey {
  type: string;
  /** The key itself, as the wire carries it. */
  blob: Buffer;
  comment: string;
}

export interface AuthorizedKey {
  type: string;
  comment: string;
  /** "SHA256:…", as ssh-keygen -l prints it. */
  fingerprint: string;
  /** The size, for RSA (2048, 4096…); null when the kind fixes it. */
  bits: number | null;
  /** The line restricts the key (from=, command=…): Allkin shows it, and
   *  never writes such a line itself. */
  options: boolean;
}

// ---- The wire format: a string is its length on four bytes, then its bytes ----

function sshString(data: Buffer | string): Buffer {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

/** The strings of a blob, one after the other; null when it is cut short. */
function readStrings(blob: Buffer, count: number): Buffer[] | null {
  const strings: Buffer[] = [];
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + 4 > blob.length) return null;
    const length = blob.readUInt32BE(at);
    at += 4;
    if (at + length > blob.length) return null;
    strings.push(blob.subarray(at, at + length));
    at += length;
  }
  return strings;
}

export function cleanComment(text: string): string {
  return text.replace(/[^\x20-\x7e -￿]/g, " ").replace(/\s+/g, " ").trim().slice(0, COMMENT_MAX);
}

export function fingerprint(blob: Buffer): string {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

/** The size of an RSA key: its modulus, in bits. */
function rsaBits(blob: Buffer): number | null {
  const parts = readStrings(blob, 3);
  if (!parts) return null;
  let modulus = parts[2];
  // An mpint starts with a zero byte when its first bit is set.
  while (modulus.length > 0 && modulus[0] === 0) modulus = modulus.subarray(1);
  if (modulus.length === 0) return null;
  return (modulus.length - 1) * 8 + (32 - Math.clz32(modulus[0]));
}

/** "ssh-ed25519 AAAA… comment", checked: a known kind, a blob that says the
 *  same kind. Null for anything else — a private key pasted by mistake,
 *  options in front, a line cut short. */
export function parsePublicKey(line: string): PublicKey | null {
  const text = line.trim();
  if (!text || text.includes("\n")) return null;
  const [type, data, ...rest] = text.split(/\s+/);
  if (!KEY_TYPES.has(type) || !data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const blob = Buffer.from(data, "base64");
  const head = readStrings(blob, 1);
  if (!head || head[0].toString("latin1") !== type || blob.length < 4 + type.length + 16) return null;
  return { type, blob, comment: cleanComment(rest.join(" ")) };
}

export function publicKeyLine(key: PublicKey): string {
  return `${key.type} ${key.blob.toString("base64")}${key.comment ? ` ${key.comment}` : ""}`;
}

/** One line of an authorized_keys file: its options, if any, then the key.
 *  Null for an empty line, a comment, or what is not a key. */
export function parseAuthorizedLine(line: string): { key: PublicKey; options: boolean } | null {
  const text = line.trim();
  if (!text || text.startsWith("#")) return null;
  const direct = parsePublicKey(text);
  if (direct) return { key: direct, options: false };
  // Options come first, comma-separated, quotes allowed: the key starts at
  // the first known kind that stands alone outside quotes.
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"' && text[i - 1] !== "\\") inQuotes = !inQuotes;
    if (inQuotes || (char !== " " && char !== "\t")) continue;
    const key = parsePublicKey(text.slice(i + 1));
    if (key) return { key, options: true };
  }
  return null;
}

export function describeKey(key: PublicKey, options: boolean): AuthorizedKey {
  return {
    type: key.type,
    comment: key.comment,
    fingerprint: fingerprint(key.blob),
    bits: key.type === "ssh-rsa" ? rsaBits(key.blob) : null,
    options,
  };
}

/** The keys an authorized_keys file allows, in its order. */
export function listAuthorizedKeys(text: string): AuthorizedKey[] {
  return text
    .split("\n")
    .map(parseAuthorizedLine)
    .filter((entry): entry is { key: PublicKey; options: boolean } => entry !== null)
    .map((entry) => describeKey(entry.key, entry.options));
}

/** The file without the key of that fingerprint: every other line kept as it was. */
export function withoutKey(text: string, print: string): { text: string; removed: number } {
  let removed = 0;
  const lines = text.split("\n").filter((line) => {
    const entry = parseAuthorizedLine(line);
    if (entry && fingerprint(entry.key.blob) === print) {
      removed += 1;
      return false;
    }
    return true;
  });
  return { text: lines.join("\n"), removed };
}

/** The file with one more key, on a line of its own. */
export function withKey(text: string, key: PublicKey): string {
  const body = text.length > 0 && !text.endsWith("\n") ? `${text}\n` : text;
  return `${body}${publicKeyLine(key)}\n`;
}

/** Is that key in the file already (by its fingerprint)? */
export function hasKey(text: string, key: PublicKey): boolean {
  const print = fingerprint(key.blob);
  return listAuthorizedKeys(text).some((entry) => entry.fingerprint === print);
}

// ---- A new pair ----

export interface KeyPair {
  /** The private half, in OpenSSH's format, ready to save as a file. */
  privateKey: string;
  publicKey: PublicKey;
  fingerprint: string;
}

/** An Ed25519 pair. The private half in OpenSSH's own format, unencrypted:
 *  "openssh-key-v1", no cipher, no key derivation, one key — its public
 *  blob, then a section padded to 8 bytes: a check number twice, the kind,
 *  the public half, the private one (seed and public half), the comment. */
export function generateEd25519(comment: string): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url");
  const seed = Buffer.from(privateKey.export({ format: "jwk" }).d ?? "", "base64url");
  if (pub.length !== 32 || seed.length !== 32) throw new Error("unexpected Ed25519 key length");
  const type = "ssh-ed25519";
  const blob = Buffer.concat([sshString(type), sshString(pub)]);
  const note = cleanComment(comment);
  const check = randomBytes(4);
  let section = Buffer.concat([check, check, sshString(type), sshString(pub), sshString(Buffer.concat([seed, pub])), sshString(note)]);
  const padding: number[] = [];
  for (let i = 1; (section.length + padding.length) % 8 !== 0; i += 1) padding.push(i);
  section = Buffer.concat([section, Buffer.from(padding)]);
  const body = Buffer.concat([
    Buffer.from("openssh-key-v1\0", "latin1"),
    sshString("none"),
    sshString("none"),
    sshString(""),
    Buffer.from([0, 0, 0, 1]),
    sshString(blob),
    sshString(section),
  ]);
  const lines = body.toString("base64").match(/.{1,70}/g) ?? [];
  return {
    privateKey: ["-----BEGIN OPENSSH PRIVATE KEY-----", ...lines, "-----END OPENSSH PRIVATE KEY-----", ""].join("\n"),
    publicKey: { type, blob, comment: note },
    fingerprint: fingerprint(blob),
  };
}
