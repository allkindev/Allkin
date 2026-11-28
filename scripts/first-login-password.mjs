#!/usr/bin/env node
/**
 * Makes sure a fresh Allkin install can be logged into — called by
 * scripts/install.sh right after the build, before the service starts.
 *
 *   node scripts/first-login-password.mjs            (install.sh)
 *   node scripts/first-login-password.mjs --reset    reset access on a configured machine
 *
 * With --reset, a first-login password is created even if a password has
 * already been chosen: it wins over it at the next login (see /api/login), and
 * every open session is dropped.
 *
 * If no web password exists yet (no config.json, or a config.json without
 * one), a random first-login password is generated and stored as
 * `webInitialPassword`. The server already knows that field: it accepts it at
 * the login screen, then forces the user to pick a real password, and deletes
 * it from disk as soon as they have (see /api/login and /api/settings/password
 * in src/server/http.ts).
 *
 * Nothing is ever overwritten: an existing password — chosen by the user, or a
 * first-login password from an earlier run — is left untouched and never
 * printed.
 *
 * The password is exactly 6 characters, uppercase letters and digits — the
 * format the web interface's six boxes accept, and the only one /api/login
 * accepts for a first-login password.
 *
 * Output, one line on stdout, read by install.sh:
 *   created <password>   a first-login password was just generated
 *   initial              a first-login password already exists (not shown)
 *   set                  the user has already chosen their password
 *
 * It goes through dist/config.js rather than writing the JSON by hand, so the
 * file gets the same defaults, permissions (600) and legacy-directory
 * migration as when the server creates it.
 */
import { randomInt } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { configExists, ensureAllkinDir, migrateLegacyHomeDirIfNeeded, readConfig, writeConfig } = await import(
  pathToFileURL(join(root, "dist", "config.js")).href
);

// Uppercase letters and digits, minus the look-alikes (O/0, I/1): the password
// is read off a terminal and typed on another device.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LENGTH = 6;

function generatePassword() {
  let password = "";
  for (let i = 0; i < LENGTH; i++) password += ALPHABET[randomInt(ALPHABET.length)];
  return password;
}

migrateLegacyHomeDirIfNeeded();
ensureAllkinDir();

const config = configExists() ? readConfig() : { authMode: "env", createdAt: new Date().toISOString() };

// A first-login password wins over a chosen one: it means "this machine
// waits for its owner" (or has been reset), see /api/login.
if (config.webInitialPassword) {
  console.log("initial");
} else if (config.webPasswordHash && !process.argv.includes("--reset")) {
  console.log("set");
} else {
  const password = generatePassword();
  config.webInitialPassword = password;
  config.webInitialPasswordAt = new Date().toISOString();
  writeConfig(config);
  console.log(`created ${password}`);
}
