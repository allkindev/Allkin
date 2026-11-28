/**
 * The language Allkin speaks — one setting for the whole installation.
 *
 * It drives three things that must always agree: the web interface, the
 * language agents answer in, and the prompts shown to the user. A user who
 * reads English must never be answered in French by an agent, nor the reverse.
 *
 * Resolution order:
 *   1. `language` in config.json — an explicit choice, made at first launch or
 *      in Settings › System;
 *   2. the language of the system Allkin runs on (LC_ALL, LC_MESSAGES, LANG);
 *   3. English, the default and the fallback for anything not shipped.
 */
import type { AllkinConfig } from "./config.js";

export const LANGUAGES = ["en", "fr", "es", "de"] as const;
export type Language = (typeof LANGUAGES)[number];

export const DEFAULT_LANGUAGE: Language = "en";

/** English names: they are written into agent prompts, which are in English. */
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  fr: "French",
  es: "Spanish",
  de: "German",
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

/** "fr_FR.UTF-8" -> "fr". Anything Allkin does not ship gives undefined. */
function languageOfLocale(locale: string | undefined): Language | undefined {
  const code = locale?.trim().slice(0, 2).toLowerCase();
  return isLanguage(code) ? code : undefined;
}

/** The language of the machine, as its environment declares it. */
export function systemLanguage(env: NodeJS.ProcessEnv = process.env): Language {
  // Same precedence as the C library: LC_ALL overrides everything, LANG is
  // the last resort.
  return (
    languageOfLocale(env.LC_ALL) ??
    languageOfLocale(env.LC_MESSAGES) ??
    languageOfLocale(env.LANG) ??
    DEFAULT_LANGUAGE
  );
}

/** The language in force: the user's choice, else the system's. */
export function resolveLanguage(config: Pick<AllkinConfig, "language"> | undefined): Language {
  return isLanguage(config?.language) ? config.language : systemLanguage();
}
