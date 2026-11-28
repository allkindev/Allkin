/**
 * Translation layer of the server.
 *
 * Every text the server writes for the user — API errors, labels, progress
 * messages, notifications — goes through t(). The web interface has its own
 * layer (web/i18n.js); both follow the same single setting (see language.ts).
 *
 *   t("missions.gone")
 *   t("auth.login.tooManyAttempts", { seconds: waitFor })
 *   tn("cron.deleted", count)           reads "cron.deleted.one" / ".other"
 *
 * WHICH LANGUAGE
 * The one of the request when the interface declares it (header
 * X-Allkin-Language, read by the first middleware of server/http.ts, sent by
 * web/i18n.js with every call to the API): a page never
 * receives a message in another language than the one it is drawn in, even on
 * the entry screens, where the user may pick a language before the server
 * knows it. Otherwise the language in force for the installation.
 *
 * NEVER AT MODULE LEVEL
 * The language can change while the server runs. A translated text kept in a
 * constant would stay in the language the server started with: call t() where
 * the text is used, or expose it through a function or a getter.
 *
 * Dictionaries live in src/locales/<language>/<domain>.ts. English is the
 * reference: its keys are the type of every other dictionary, so a missing
 * or misspelt key does not compile.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { readConfig } from "./config.js";
import { DEFAULT_LANGUAGE, isLanguage, resolveLanguage, systemLanguage, type Language } from "./language.js";
import en, { type MessageKey } from "./locales/en.js";
import fr from "./locales/fr.js";
import es from "./locales/es.js";
import de from "./locales/de.js";

export type { MessageKey };

const DICTIONARIES: Record<Language, Record<MessageKey, string>> = { en, fr, es, de };

const scope = new AsyncLocalStorage<Language>();

/** How long the language read from config.json is trusted, in milliseconds. */
const CACHE_MS = 2000;
let cached: { language: Language; at: number } | undefined;

/** Runs `fn` with `language` in force for every t() it calls, however deep. */
export function withLanguage<T>(language: Language, fn: () => T): T {
  return scope.run(language, fn);
}

/** To call when the setting has just been written: the next t() reads it. */
export function forgetLanguage(): void {
  cached = undefined;
}

export function currentLanguage(): Language {
  const scoped = scope.getStore();
  if (scoped) return scoped;
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.language;
  let language: Language;
  try {
    language = resolveLanguage(readConfig());
  } catch {
    // No config.json yet (first start, command line): the system decides.
    language = systemLanguage();
  }
  cached = { language, at: now };
  return language;
}

export type MessageVars = Record<string, string | number | undefined | null>;

/** The text of `key` in the language in force, with its {variables} filled in. */
export function t(key: MessageKey, vars?: MessageVars, language: Language = currentLanguage()): string {
  const text = DICTIONARIES[language]?.[key] ?? DICTIONARIES[DEFAULT_LANGUAGE][key] ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (_whole, name: string) => {
    const value = vars[name];
    return value === undefined || value === null ? "" : String(value);
  });
}

/** Keys that exist in the two forms "<key>.one" and "<key>.other". */
type PluralKey = MessageKey extends infer K ? (K extends `${infer Base}.other` ? Base : never) : never;

/** The plural form `count` calls for; hands {count} to the text. */
export function tn(key: PluralKey, count: number, vars?: MessageVars, language: Language = currentLanguage()): string {
  let form = "other";
  try {
    form = new Intl.PluralRules(language).select(count);
  } catch {
    // Unknown locale for this runtime: "other" is always there.
  }
  const full = `${key}.${form}`;
  const exists = Object.prototype.hasOwnProperty.call(DICTIONARIES[DEFAULT_LANGUAGE], full);
  return t((exists ? full : `${key}.other`) as MessageKey, { count, ...vars }, language);
}

/** The language a request header names, if Allkin ships it. */
export function languageOfHeader(value: unknown): Language | undefined {
  const code = typeof value === "string" ? value.trim().slice(0, 2).toLowerCase() : "";
  return isLanguage(code) ? code : undefined;
}
