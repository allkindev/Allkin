/**
 * A folder of one of the user's computers as the work folder of a
 * conversation (2026-12-21): the agent works in it, and nowhere else on that
 * computer.
 *
 * The user chooses the folder in the window of their own system, opened by
 * Allkin Client, which keeps it as a `scope`: an opaque id bound to this
 * server. Every request on a file then carries that scope and a RELATIVE
 * path, and the client — native code, the wall that counts — opens the file
 * from the folder and refuses what leaves it.
 *
 * This file is the same rule on Allkin's side, applied before anything is
 * sent: a second wall, which never relies on the first nor replaces it. It
 * reads paths, not a disk: where a link leads is the client's to say.
 */
import { createHash } from "node:crypto";

export interface ComputerFolder {
  place: "computer";
  computer: { id: string; name: string };
  /** Given by the client: names the folder to it, says nothing by itself.
   *  Never shown to the model, never in the journal. */
  scope: string;
  /** The folder's name, and its whole path: for the eye only. */
  name: string;
  path: string;
  mode: "read" | "write";
  setAt: string;
}

/** What the tools and the card share: the folder of the moment, read at each
 *  call, and the writes the user has just approved. */
export interface ComputerFolderAccess {
  current(): ComputerFolder | null;
  /** The writes approved and not yet done, by writeKey: a folder changed
   *  while the card was open does not receive what was approved for another. */
  approvedWrites: Set<string>;
}

export function writeKey(folder: ComputerFolder, path: string, content: string): string {
  return `${folder.computer.id}\n${folder.scope}\n${path}\n${createHash("sha256").update(content).digest("hex")}`;
}

export type FolderPathRefusal = "outside" | "protected" | "protected-write";

/** Keys and passwords, wherever they are in the folder: neither read nor written. */
const SECRET_PARTS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".docker", ".netrc", ".pgpass", ".git-credentials", ".allkin-signing"]);
const SECRET_NAMES = [/^\.env(\..+)?$/, /^id_(rsa|dsa|ecdsa|ed25519)(_.+)?$/, /\.(pem|key|p12|pfx|kdbx|keychain|keychain-db)$/];
const SECRET_PATHS = [/(^|\/)\.config\/gh(\/|$)/, /(^|\/)\.claude\/\.credentials\.json$/];
/** What a system or a tool runs by itself: an agent that could write there
 *  would leave its folder by the hand of the user. Read, never written. */
const RUNS_BY_ITSELF = new Set([".git", ".vscode", ".idea", ".envrc", "autorun.inf", "desktop.ini"]);
const RUNS_BY_ITSELF_NAMES = /\.(lnk|url|desktop|command)$/;
/** Names Windows keeps for its devices, whatever their extension. */
const WINDOWS_DEVICES = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/;

function secret(parts: string[]): boolean {
  if (parts.length === 0) return false;
  const lower = parts.map((part) => part.toLowerCase());
  const name = lower[lower.length - 1]!;
  if (name === ".env.example" && !lower.slice(0, -1).some((part) => SECRET_PARTS.has(part))) return false;
  return lower.some((part) => SECRET_PARTS.has(part) || SECRET_NAMES.some((pattern) => pattern.test(part))) || SECRET_PATHS.some((pattern) => pattern.test(lower.join("/")));
}

/**
 * The path a call gives, inside the folder: relative, `/` between its parts,
 * "" for the folder itself — or why it is refused. An absolute path is taken
 * when it begins with the folder's own: what is sent is still relative.
 */
export function pathInComputerFolder(given: unknown, folder: Pick<ComputerFolder, "path">, os: string, write = false): { path: string } | { refused: FolderPathRefusal } {
  if (typeof given !== "string" || given.length > 4_096) return { refused: "outside" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(given)) return { refused: "outside" };
  const windows = os === "windows";
  let path = windows ? given.replace(/\\/g, "/") : given;
  if (path.includes("\\")) return { refused: "outside" };
  const root = (windows ? folder.path.replace(/\\/g, "/") : folder.path).replace(/\/+$/, "");
  const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (root) {
    if (same(path.replace(/\/+$/, ""), root)) path = "";
    else if (same(path.slice(0, root.length + 1), `${root}/`)) path = path.slice(root.length + 1);
  }
  // Absolute, a drive, a home: elsewhere on the computer.
  if (path.startsWith("/") || path.startsWith("~") || /^[A-Za-z]:/.test(path)) return { refused: "outside" };
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  for (const part of parts) {
    if (part === "..") return { refused: "outside" };
    if (windows && (/[:*?"<>|]/.test(part) || /[. ]$/.test(part) || WINDOWS_DEVICES.test(part.toLowerCase()))) return { refused: "outside" };
  }
  if (secret(parts)) return { refused: "protected" };
  if (write) {
    if (parts.length === 0) return { refused: "outside" };
    const lower = parts.map((part) => part.toLowerCase());
    if (lower.some((part) => RUNS_BY_ITSELF.has(part)) || RUNS_BY_ITSELF_NAMES.test(lower[lower.length - 1]!)) return { refused: "protected-write" };
  }
  return { path: parts.join("/") };
}

/** Folders too wide to be one piece of work, on any system: the disk, the
 *  homes, a home, the system and its programs. The client refuses them first. */
const TOO_WIDE = [
  /^$/,
  /^[a-z]:$/,
  /^([a-z]:)?\/(home|users|root)(\/[^/]+)?$/,
  /^\/(etc|usr|var|bin|sbin|lib|lib64|boot|dev|proc|sys|run|opt|srv|tmp|mnt|media|volumes|system|library|applications|private)$/,
  /^\/(system|library|etc|proc|sys|dev|boot)\//,
  /^\/(volumes|media|mnt)\/[^/]+$/,
  /^[a-z]:\/(windows|program files|program files \(x86\)|programdata)(\/|$)/,
  /^([a-z]:)?\/(home|users)\/[^/]+\/(library|appdata|\.config|\.local)(\/|$)/,
];

/** Why a folder of a computer may not be given to a conversation, or null. */
export function computerFolderRefusal(path: string, os: string): "not-absolute" | "too-wide" | "protected" | null {
  const slashes = os === "windows" ? path.replace(/\\/g, "/") : path;
  const network = os === "windows" && slashes.startsWith("//");
  if (!network && !(os === "windows" ? /^[A-Za-z]:\//.test(slashes) || /^[A-Za-z]:$/.test(slashes) : slashes.startsWith("/"))) return "not-absolute";
  const clean = slashes.replace(/\/+$/, "").toLowerCase();
  // A share of the network is the root of a disk: a folder inside it, not itself.
  if (network ? clean.split("/").filter(Boolean).length < 3 : TOO_WIDE.some((pattern) => pattern.test(clean))) return "too-wide";
  const parts = clean.split("/").filter(Boolean);
  if (parts.includes("..") || parts.some((_, i) => secret(parts.slice(0, i + 1)))) return "protected";
  return null;
}

/** How the card, the thread and the journal name a path of the folder. */
export function folderPathLabel(folder: ComputerFolder, path: string): string {
  return path ? `${folder.name}/${path}` : `${folder.name}/`;
}

/** Why a path is refused, for the model. */
export function explainFolderRefusal(folder: ComputerFolder, refused: FolderPathRefusal): string {
  const where = `the folder "${folder.name}" of the computer "${folder.computer.name}"`;
  if (refused === "outside") {
    return (
      `Refused by Allkin: that path leaves ${where}, the only place of that computer you reach in this conversation. ` +
      "Give a path relative to that folder (`src/main.ts`, or an empty path for the folder itself), without `..`. If the user needs something elsewhere, tell them: only they choose another folder."
    );
  }
  if (refused === "protected") return "Refused by Allkin: that is a place of keys or passwords, out of reach of every agent even inside the folder. Tell the user; never try another way.";
  return "Refused by Allkin: that file is one the system or a tool runs by itself (.git, the settings of an editor, a shortcut…). You may read it, never change it: tell the user what to change there.";
}
