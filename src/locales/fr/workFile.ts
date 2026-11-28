import type en from "../en/workFile.js";

const fr: Record<keyof typeof en, string> = {
  "workFile.scope": "Cet agent n'atteint pas ce fichier : il ne travaille que dans son propre dossier et dans le dossier partagé.",
  "workFile.officeSkill": "Cet agent n'a pas la compétence « Documents Word et Excel » : donnez-la-lui, dans ses réglages, pour qu'il travaille sur ce document.",
  "workFile.unsupported": "Un fichier de travail est un fichier du dossier d'un agent ou du dossier partagé.",
  "workFile.notFile": "Ce n'est pas un fichier.",
  "workFile.notText": "Un fichier de travail est un fichier texte, ou un document Word ou Excel.",
  "workFile.tooLarge": "Ce fichier est trop grand pour être un fichier de travail ({max} au plus).",
  "workFile.locked": "{agent} travaille sur ce fichier : il se lit, mais ne se modifie pas avant la fin.",
  "workFile.lockedOther": "Une autre conversation travaille sur ce fichier : attendez qu'elle ait fini.",
  "workFile.noUndo": "Il n'y a pas de modification d'un agent à annuler sur ce fichier.",
};
export default fr;
