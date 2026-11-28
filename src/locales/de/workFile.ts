import type en from "../en/workFile.js";

const de: Record<keyof typeof en, string> = {
  "workFile.scope": "Dieser Agent erreicht diese Datei nicht: Er arbeitet nur in seinem eigenen Ordner und im gemeinsamen Ordner.",
  "workFile.officeSkill": "Dieser Agent hat die Fähigkeit „Word- und Excel-Dokumente“ nicht: Geben Sie sie ihm in seinen Einstellungen, damit er an diesem Dokument arbeiten kann.",
  "workFile.unsupported": "Eine Arbeitsdatei ist eine Datei im Ordner eines Agenten oder im gemeinsamen Ordner.",
  "workFile.notFile": "Das ist keine Datei.",
  "workFile.notText": "Eine Arbeitsdatei ist eine Textdatei oder ein Word- oder Excel-Dokument.",
  "workFile.tooLarge": "Diese Datei ist zu groß für eine Arbeitsdatei (höchstens {max}).",
  "workFile.locked": "{agent} arbeitet an dieser Datei: Sie kann gelesen, aber erst danach geändert werden.",
  "workFile.lockedOther": "Ein anderes Gespräch arbeitet an dieser Datei: Warten Sie, bis es fertig ist.",
  "workFile.noUndo": "Es gibt keine Änderung eines Agenten an dieser Datei, die rückgängig zu machen wäre.",
};
export default de;
