import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { currentLanguage, t } from "../i18n.js";

const SCRYPT_KEYLEN = 64;

export function hashSecret(secret: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(secret, salt, SCRYPT_KEYLEN).toString("hex");
  return `${salt}:${hash}`;
}

export function verifySecret(secret: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(secret, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(hash, "hex");
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

/* ============================================================================
   Politique de mot de passe
   ----------------------------------------------------------------------------
   Allkin s'expose sur le réseau : ce mot de passe est la seule chose entre un
   inconnu et une machine qui exécute des commandes. La règle suit le NIST
   800-63B — la longueur prime sur la complexité — avec un garde-fou pour les
   mots de passe courts :

   - 12 caractères minimum, 128 maximum (au-delà, scrypt travaille pour rien) ;
   - moins de 20 caractères => au moins 3 des 4 familles (minuscule, majuscule,
     chiffre, symbole). À partir de 20, la longueur suffit : une phrase de
     passe tout en minuscules est plus solide qu'un « P@ssw0rd! » ;
   - ni mot de passe courant, ni suite (« abcd », « 1234 »), ni répétition
     (« aaaa »), ni le mot « allkin ».

   Les règles sont exportées comme liste parce que l'interface web les affiche
   en direct pendant la saisie (voir PASSWORD_RULES côté web/app.js, qui en est
   le miroir — le serveur reste seul juge).
   ========================================================================== */

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
/** Longueur à partir de laquelle la variété de caractères n'est plus exigée. */
export const PASSPHRASE_LENGTH = 20;

// Volontairement courte : elle n'a pas vocation à remplacer une vraie liste de
// fuites, seulement à écarter les choix réflexes.
const COMMON_PASSWORDS = [
  "password", "motdepasse", "azerty", "qwerty", "123456", "12345678", "123456789",
  "1234567890", "iloveyou", "admin", "administrateur", "welcome", "bienvenue",
  "letmein", "monkey", "dragon", "soleil", "chocolat", "changeme", "secret",
  "abc123", "passw0rd", "p@ssw0rd", "qwertyuiop", "azertyuiop", "loulou",
  "doudou", "sunshine", "princess", "football", "baseball", "superman",
];

function hasSequence(value: string, minRun: number): boolean {
  const lower = value.toLowerCase();
  let ascending = 1;
  let descending = 1;
  for (let i = 1; i < lower.length; i++) {
    const delta = lower.charCodeAt(i) - lower.charCodeAt(i - 1);
    ascending = delta === 1 ? ascending + 1 : 1;
    descending = delta === -1 ? descending + 1 : 1;
    if (ascending >= minRun || descending >= minRun) return true;
  }
  return false;
}

function hasRepeat(value: string, minRun: number): boolean {
  let run = 1;
  for (let i = 1; i < value.length; i++) {
    run = value[i] === value[i - 1] ? run + 1 : 1;
    if (run >= minRun) return true;
  }
  return false;
}

function characterClasses(value: string): number {
  let classes = 0;
  if (/[a-z]/.test(value)) classes++;
  if (/[A-Z]/.test(value)) classes++;
  if (/[0-9]/.test(value)) classes++;
  if (/[^a-zA-Z0-9]/.test(value)) classes++;
  return classes;
}

export interface PolicyRule {
  id: string;
  /** Read when it is shown: the language may change while the server runs. */
  readonly label: string;
  test(value: string): boolean;
}

export const PASSWORD_RULES: PolicyRule[] = [
  {
    id: "length",
    get label() {
      return t("auth.password.rule.length", { min: PASSWORD_MIN_LENGTH });
    },
    test: (v) => v.length >= PASSWORD_MIN_LENGTH && v.length <= PASSWORD_MAX_LENGTH,
  },
  {
    id: "variety",
    get label() {
      return t("auth.password.rule.variety", { length: PASSPHRASE_LENGTH });
    },
    test: (v) => v.length >= PASSPHRASE_LENGTH || characterClasses(v) >= 3,
  },
  {
    id: "common",
    get label() {
      return t("auth.password.rule.common");
    },
    test: (v) => {
      const lower = v.toLowerCase();
      if (lower.includes("allkin")) return false;
      return !COMMON_PASSWORDS.some((common) => lower.includes(common));
    },
  },
  {
    id: "patterns",
    get label() {
      return t("auth.password.rule.patterns");
    },
    test: (v) => !hasSequence(v, 4) && !hasRepeat(v, 4),
  },
];

/** A label quoted inside a sentence: its first letter in lower case — except
 *  in German, where a noun keeps its capital wherever it stands. */
function inSentence(label: string): string {
  return currentLanguage() === "de" ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

/** French sets a space before a semicolon; the other languages do not. */
function listSeparator(): string {
  return currentLanguage() === "fr" ? " ; " : "; ";
}

/** null = accepted; otherwise the message to show as it is. */
export function validatePassword(password: string): string | null {
  if (typeof password !== "string" || password.length === 0) {
    return t("auth.password.required");
  }
  if (password !== password.trim()) {
    return t("auth.password.noOuterSpace");
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return t("auth.password.tooLong", { max: PASSWORD_MAX_LENGTH });
  }
  const failed = PASSWORD_RULES.filter((rule) => !rule.test(password));
  if (failed.length === 0) return null;
  return t("auth.password.refused", { reasons: failed.map((rule) => inSentence(rule.label)).join(listSeparator()) });
}

/* ============================================================================
   Politique de code PIN
   ----------------------------------------------------------------------------
   6 chiffres, c'est un million de combinaisons : dérisoire hors ligne, très
   suffisant en ligne PARCE QUE le serveur compte les essais et révoque
   l'appareil au bout de PIN_MAX_ATTEMPTS (voir session-store.ts). Le seul rôle
   de ces règles est d'écarter les codes qu'on devine sans compter : 123456,
   111111, 121212.
   ========================================================================== */

export const PIN_LENGTH = 6;

const COMMON_PINS = ["123456", "654321", "111111", "000000", "121212", "123123", "112233", "102030", "696969", "159753"];

export const PIN_RULES: PolicyRule[] = [
  {
    id: "digits",
    get label() {
      return t("auth.pin.rule.digits", { length: PIN_LENGTH });
    },
    test: (v) => new RegExp(`^\\d{${PIN_LENGTH}}$`).test(v),
  },
  {
    id: "common",
    get label() {
      return t("auth.pin.rule.common");
    },
    test: (v) => !COMMON_PINS.includes(v),
  },
  {
    id: "patterns",
    get label() {
      return t("auth.pin.rule.patterns");
    },
    test: (v) => {
      if (hasSequence(v, 3) || hasRepeat(v, 3)) return false;
      // 121212 / 123123: the code is only a short pattern, repeated.
      return !(v.slice(0, 2) === v.slice(2, 4) && v.slice(2, 4) === v.slice(4, 6)) && v.slice(0, 3) !== v.slice(3, 6);
    },
  },
];

/** null = accepted; otherwise the message to show as it is. */
export function validatePin(pin: string): string | null {
  if (typeof pin !== "string" || pin.length === 0) return t("auth.pin.required");
  const failed = PIN_RULES.filter((rule) => !rule.test(pin));
  if (failed.length === 0) return null;
  if (failed.some((rule) => rule.id === "digits")) return t("auth.pin.length", { length: PIN_LENGTH });
  return t("auth.pin.predictable");
}
