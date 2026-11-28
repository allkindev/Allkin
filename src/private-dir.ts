/**
 * The private folder (2026-10-21): ~/private, in the home of the user Allkin
 * runs as — the user's own, out of reach of the agents. Simple on purpose (the
 * owner's choice): Allkin's walls, no owner of its own, no encryption.
 *
 *   · the agents' file tools never reach it: they are kept in their own
 *     folders and in the shared one (file-tools-hook.ts);
 *   · a command that names it is refused to every agent, whatever its rights
 *     and its approvals (validate-command-hook.ts) — a command written to hide
 *     the path would still wait for the user's approval like any other;
 *   · the user opens it in the explorer of the machine, from the Folders
 *     bubble of the tab bar (web/bubbles.js).
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PRIVATE_DIR_NAME = "private";
export const PRIVATE_DIR = join(homedir(), PRIVATE_DIR_NAME);

/** Creates the folder when it is missing, open to its owner alone. */
export function ensurePrivateDir(): string {
  mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
  return PRIVATE_DIR;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a shell command names the private folder: by its absolute path,
 *  or from the home — ~/private, ~user/private, $HOME/private,
 *  ${HOME}/private —, followed by nothing, a slash, a space, a quote or an
 *  operator. */
export function namesPrivateDir(command: string): boolean {
  const homes = [escapeRegExp(homedir()), "~(?:[a-z_][a-z0-9_-]*)?", "\\$HOME", "\\$\\{HOME\\}"];
  const pattern = new RegExp(`(?:${homes.join("|")})/+${PRIVATE_DIR_NAME}(?=$|[/\\s'"\`;|&()<>])`);
  return pattern.test(command);
}
