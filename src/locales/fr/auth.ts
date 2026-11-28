import type en from "../en/auth.js";

const fr: Record<keyof typeof en, string> = {
  "auth.password.rule.length": "Au moins {min} caractères",
  "auth.password.rule.variety": "Minuscule, majuscule, chiffre, symbole — 3 sur 4 (inutile dès {length} caractères)",
  "auth.password.rule.common": "Ne contient pas un mot de passe courant, ni « allkin »",
  "auth.password.rule.patterns": "Ni suite (« abcd », « 1234 ») ni caractère répété 4 fois",
  "auth.password.required": "Mot de passe requis.",
  "auth.password.noOuterSpace": "Le mot de passe ne doit pas commencer ni finir par une espace.",
  "auth.password.tooLong": "Le mot de passe ne doit pas dépasser {max} caractères.",
  "auth.password.refused": "Mot de passe refusé — {reasons}.",
  "auth.pin.rule.digits": "Exactement {length} chiffres",
  "auth.pin.rule.common": "Pas un code trop connu (123456, 111111…)",
  "auth.pin.rule.patterns": "Ni suite, ni chiffre répété 3 fois, ni motif répété",
  "auth.pin.required": "Code PIN requis.",
  "auth.pin.length": "Le code PIN doit faire exactement {length} chiffres.",
  "auth.pin.predictable": "Code PIN trop prévisible — évitez les suites, les répétitions et les motifs (123456, 111111, 121212).",
};
export default fr;
