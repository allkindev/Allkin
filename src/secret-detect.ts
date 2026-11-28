/**
 * Does a short text hold a secret? Used where a text is kept and read again
 * by every later conversation: an agent's memory, the shared file about the
 * user (agent-memory.ts). A secret written there would be repeated to the
 * model at every turn, and copied into every backup.
 *
 * Patterns, not intelligence: the keys and tokens of the usual providers, a
 * private key, a JSON Web Token, a password given with its value, credentials
 * in an address, a long random string, a card number (Luhn). A miss is
 * possible (a password made of plain words); the rule given to the agents
 * says the same thing, this is what makes it hold for the obvious cases.
 */

const PATTERNS: RegExp[] = [
  // Anthropic: API keys and OAuth tokens (sk-ant-api03-…, sk-ant-oat01-…).
  /\bsk-ant-[A-Za-z0-9_-]{8,}/,
  // OpenAI and the many endpoints that copied its format.
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/,
  // GitHub.
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  // AWS, Google, Slack, Stripe.
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  // A private key, whatever its kind.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // A JSON Web Token.
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  // An authorisation header.
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/,
  // Credentials in an address: scheme://user:password@host.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i,
];

/** A password, a PIN or a key given with its value, in the four languages
 *  of Allkin: "password: hunter2", "mot de passe = Azerty12", "PIN 4821". The
 *  value must look like one (a digit or a sign in it), so that "the password
 *  is in the safe" stays a sentence. */
const LABELLED =
  /\b(?:password|passwd|pwd|passphrase|passcode|mot de passe|mdp|code pin|pin|contrase(?:ñ|n)a|clave|passwort|kennwort|api[ _-]?key|cl[ée] d['’]api|secret|token|jeton)\s*(?:[:=]|est|is|es|ist)?\s*["'«]?\s*([^\s"'»]{4,})/i;

/** The value given after a label looks like a password: a digit or a sign in it. */
function labelledValue(raw: string): boolean {
  // Apostrophes and hyphens are words' ("d'accès", "peut-être"), not a password's.
  const value = raw.replace(/[.,;:!?)]+$/, "");
  return /\d/.test(value) || /[!@#$%^&*_+=~|<>{}[\]\\/]/.test(value);
}

function labelledSecret(text: string): boolean {
  const match = LABELLED.exec(text);
  return Boolean(match && labelledValue(match[1]));
}

const RANDOM_RUN = /[A-Za-z0-9_+/=-]{32,}/g;

/** A run of 32 characters or more, mixing upper case, lower case and digits:
 *  what a key looks like, and what no word does. A hash in lower-case hex and
 *  a UUID are let through: they name things, they open nothing. */
function isRandomRun(run: string): boolean {
  if (/^[0-9a-f-]+$/.test(run)) return false;
  return /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run);
}

function randomRun(text: string): boolean {
  for (const [run] of text.matchAll(RANDOM_RUN)) if (isRandomRun(run)) return true;
  return false;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const CARD_RUN = /\d(?:[ -]?\d){12,18}/g;

/** A payment card number: 13 to 19 digits, spaces or dashes between groups. */
function isCardNumber(run: string): boolean {
  const digits = run.replace(/\D/g, "");
  return digits.length >= 13 && digits.length <= 19 && luhn(digits);
}

function cardNumber(text: string): boolean {
  for (const [run] of text.matchAll(CARD_RUN)) if (isCardNumber(run)) return true;
  return false;
}

export function looksLikeSecret(text: string): boolean {
  return PATTERNS.some((pattern) => pattern.test(text)) || labelledSecret(text) || randomRun(text) || cardNumber(text);
}

/**
 * The text with what looks like a secret replaced by `mask`, and the rest
 * kept: for a text that must stay readable without carrying a key — a command
 * in the event log (journal.ts). The same patterns as looksLikeSecret.
 */
export function redactSecrets(text: string, mask: string): string {
  let out = text;
  for (const pattern of PATTERNS) out = out.replace(new RegExp(pattern.source, `${pattern.flags}g`), mask);
  out = out.replace(new RegExp(LABELLED.source, "gi"), (match: string, value: string) =>
    labelledValue(value) ? match.slice(0, match.length - value.length) + mask : match,
  );
  // A path is judged part by part: its folders strung together are long and
  // mixed, they are not a key ("…/avant-2026-10-19T13-25-41").
  out = out.replace(RANDOM_RUN, (run) =>
    run.includes("/") ? run.split("/").map((part) => (part.length >= 32 && isRandomRun(part) ? mask : part)).join("/") : isRandomRun(run) ? mask : run,
  );
  return out.replace(CARD_RUN, (run) => (isCardNumber(run) ? mask : run));
}
