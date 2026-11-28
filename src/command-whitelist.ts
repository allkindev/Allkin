/**
 * Liste blanche de commandes shell pré-approuvées pour un agent : un motif
 * (jokers `*` = n'importe quelle suite de caractères, `?` = un seul caractère)
 * qui, une fois la commande proposée par l'agent comparée à lui, dispense de
 * validation humaine avant exécution — voir validate-command-hook.ts.
 *
 * Comparaison ancrée sur la chaîne entière, jamais une recherche de
 * sous-chaîne : un motif "git status" ne doit jamais laisser passer
 * "git status; rm -rf /".
 *
 * Two readings of a wildcard, because the two lists do opposite jobs:
 *
 *   · "any" — a list that REFUSES (forbidden commands), and the rules on the
 *     paths of services. A wildcard takes everything, line breaks included:
 *     `*rm -rf*` must also catch the `rm -rf` hidden on the second line.
 *
 *   · "contained" — a list that APPROVES without asking. The command goes to
 *     a shell, so a wildcard never swallows what chains another command to
 *     it: ; & | $ ( ) < >, the backquote and line breaks. `git status*` approves
 *     `git status --short`, not `git status; rm -rf /` nor
 *     `git status $(…)`. A pattern that wants a pipe writes it:
 *     `journalctl * | tail *`.
 */
export function createCommandMatcher(
  patterns: string[],
  wildcard: "any" | "contained" = "any"
): (command: string) => boolean {
  const compiled = patterns
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern.length > 0)
    .map((pattern) => globToRegExp(pattern, wildcard));

  return (command: string): boolean => {
    const trimmed = command.trim();
    return compiled.some((regexp) => regexp.test(trimmed));
  };
}

function globToRegExp(pattern: string, wildcard: "any" | "contained"): RegExp {
  const one = wildcard === "contained" ? "[^;&|`$()<>\\n\\r]" : "[\\s\\S]";
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withWildcards = escaped.replace(/\\\*/g, `${one}*`).replace(/\\\?/g, one);
  return new RegExp(`^${withWildcards}$`);
}

/** The longest pattern accepted from an approval card. */
const MAX_PATTERN_LENGTH = 500;

/**
 * A pattern sent by the interface, ready to be added to an agent's list — or
 * null when it cannot be one: empty, too long, or on several lines (one line
 * of the list is one pattern).
 */
export function cleanApprovalPattern(pattern: unknown): string | null {
  if (typeof pattern !== "string") return null;
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > MAX_PATTERN_LENGTH || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}
