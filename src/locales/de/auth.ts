import type en from "../en/auth.js";

const de: Record<keyof typeof en, string> = {
  "auth.password.rule.length": "Mindestens {min} Zeichen",
  "auth.password.rule.variety": "Kleinbuchstabe, Großbuchstabe, Ziffer, Symbol – 3 von 4 (ab {length} Zeichen nicht nötig)",
  "auth.password.rule.common": "Enthält weder ein gängiges Passwort noch „allkin“",
  "auth.password.rule.patterns": "Weder eine Folge („abcd“, „1234“) noch ein 4-mal wiederholtes Zeichen",
  "auth.password.required": "Passwort erforderlich.",
  "auth.password.noOuterSpace": "Das Passwort darf weder mit einem Leerzeichen beginnen noch enden.",
  "auth.password.tooLong": "Das Passwort darf höchstens {max} Zeichen lang sein.",
  "auth.password.refused": "Passwort abgelehnt – {reasons}.",
  "auth.pin.rule.digits": "Genau {length} Ziffern",
  "auth.pin.rule.common": "Kein allzu bekannter Code (123456, 111111…)",
  "auth.pin.rule.patterns": "Weder Folge noch 3-mal wiederholte Ziffer noch wiederholtes Muster",
  "auth.pin.required": "Entsperrcode erforderlich.",
  "auth.pin.length": "Der Entsperrcode muss genau {length} Ziffern haben.",
  "auth.pin.predictable": "Entsperrcode zu vorhersehbar – vermeide Folgen, Wiederholungen und Muster (123456, 111111, 121212).",
};
export default de;
