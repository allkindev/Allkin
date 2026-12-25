#!/usr/bin/env node
/**
 * Checks the translation dictionaries: those of the web interface
 * (web/locales/) and those of the server (src/locales/).
 *
 *   node scripts/check-locales.mjs
 *
 * Exit code 1 when:
 *   · a dictionary misses a key that English has, or carries one English lacks;
 *   · an entry does not use the same {variables} as its English counterpart;
 *   · a key used in web/index.html or one of the scripts of web/ (app.js, explorer.js,
 *     home-widgets.js, skills.js, shortcuts.js, network.js, ssh.js, journal.js, system.js,
 *     icon-picker.js, action-page.js, chat-images.js, goal.js, audio-player.js, updates.js) exists in no
 *     dictionary.
 *
 *   · a server entry is not written on one line as  "key": "text",  or does not
 *     start with the name of its domain, or changes {variables} between
 *     languages.
 *
 * English is the reference: it is the default language and the fallback of
 * every other one. No dependency.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LANGUAGES = ["en", "fr", "es", "de"];
const errors = [];

/** Loads a dictionary by running it against a minimal I18n.register(). */
function load(language) {
  let entries = {};
  const source = readFileSync(join(ROOT, "web", "locales", `${language}.js`), "utf-8");
  new Function("I18n", source)({ register: (_code, dictionary) => (entries = dictionary) });
  return entries;
}

const variables = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

const dictionaries = Object.fromEntries(LANGUAGES.map((language) => [language, load(language)]));
const reference = dictionaries.en;

for (const language of LANGUAGES.filter((l) => l !== "en")) {
  const own = dictionaries[language];
  for (const key of Object.keys(reference)) {
    if (!(key in own)) errors.push(`${language}: missing "${key}"`);
    else if (variables(own[key]) !== variables(reference[key])) {
      errors.push(`${language}: "${key}" uses {${variables(own[key])}}, English uses {${variables(reference[key])}}`);
    }
  }
  for (const key of Object.keys(own)) {
    if (!(key in reference)) errors.push(`${language}: "${key}" does not exist in English`);
  }
}

// Keys the interface asks for.
const used = new Set();
const html = readFileSync(join(ROOT, "web", "index.html"), "utf-8");
for (const match of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) used.add(match[1]);
const script = ["app.js", "explorer.js", "home-widgets.js", "skills.js", "shortcuts.js", "network.js", "ssh.js", "journal.js", "system.js", "icon-picker.js", "action-page.js", "action-house.js", "chat-images.js", "goal.js", "audio-player.js", "updates.js"].map((file) => readFileSync(join(ROOT, "web", file), "utf-8")).join("\n");
for (const match of script.matchAll(/\bt\(\s*"([^"]+)"/g)) used.add(match[1]);
// tn("key", count) reads "key.one" or "key.other": both must exist.
for (const match of script.matchAll(/\btn\(\s*"([^"]+)"/g)) {
  used.add(`${match[1]}.one`);
  used.add(`${match[1]}.other`);
}
for (const key of used) {
  if (!(key in reference)) errors.push(`used but not translated: "${key}"`);
}

// ---- Server dictionaries: src/locales/<language>/<domain>.ts ----
// TypeScript already guarantees that every language has every key. What it
// cannot see: the format of an entry (one per line, JSON strings) and the
// {variables}, which must be the same in the four languages.
const ENTRY = /^ {2}("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*"),$/;
const SERVER_DIR = join(ROOT, "src", "locales");
let serverKeys = 0;

function loadDomain(language, file) {
  const entries = {};
  const lines = readFileSync(join(SERVER_DIR, language, file), "utf-8").split("\n");
  lines.forEach((line, index) => {
    const entry = ENTRY.exec(line);
    if (entry) {
      const key = JSON.parse(entry[1]);
      if (key in entries) errors.push(`src/locales/${language}/${file}:${index + 1}: "${key}" is defined twice`);
      entries[key] = JSON.parse(entry[2]);
    } else if (/^ {2}"/.test(line)) {
      errors.push(`src/locales/${language}/${file}:${index + 1}: not written as  "key": "text",`);
    }
  });
  return entries;
}

for (const file of readdirSync(join(SERVER_DIR, "en")).filter((name) => name.endsWith(".ts")).sort()) {
  const domain = file.replace(/\.ts$/, "");
  const english = loadDomain("en", file);
  serverKeys += Object.keys(english).length;
  for (const key of Object.keys(english)) {
    if (!key.startsWith(`${domain}.`)) errors.push(`src/locales/en/${file}: "${key}" does not start with "${domain}."`);
  }
  for (const language of LANGUAGES.filter((l) => l !== "en")) {
    const own = loadDomain(language, file);
    for (const key of Object.keys(english)) {
      if (!(key in own)) errors.push(`src/locales/${language}/${file}: missing "${key}"`);
      else if (variables(own[key]) !== variables(english[key])) {
        errors.push(`src/locales/${language}/${file}: "${key}" uses {${variables(own[key])}}, English uses {${variables(english[key])}}`);
      }
    }
    for (const key of Object.keys(own)) {
      if (!(key in english)) errors.push(`src/locales/${language}/${file}: "${key}" does not exist in English`);
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\n${errors.length} problem(s).`);
  process.exit(1);
}
console.log(
  `Locales OK: ${LANGUAGES.length} languages — interface: ${Object.keys(reference).length} keys, ${used.size} used; server: ${serverKeys} keys.`,
);
