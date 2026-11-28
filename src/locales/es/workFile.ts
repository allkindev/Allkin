import type en from "../en/workFile.js";

const es: Record<keyof typeof en, string> = {
  "workFile.scope": "Este agente no llega a este archivo: solo trabaja en su propia carpeta y en la carpeta compartida.",
  "workFile.officeSkill": "Este agente no tiene la competencia «Documentos Word y Excel»: désela, en sus ajustes, para que trabaje en este documento.",
  "workFile.unsupported": "Un archivo de trabajo es un archivo de la carpeta de un agente o de la carpeta compartida.",
  "workFile.notFile": "No es un archivo.",
  "workFile.notText": "Un archivo de trabajo es un archivo de texto, o un documento de Word o Excel.",
  "workFile.tooLarge": "Este archivo es demasiado grande para ser un archivo de trabajo ({max} como máximo).",
  "workFile.locked": "{agent} está trabajando en este archivo: se puede leer, pero no modificar hasta que termine.",
  "workFile.lockedOther": "Otra conversación está trabajando en este archivo: espere a que termine.",
  "workFile.noUndo": "No hay ninguna modificación de un agente que deshacer en este archivo.",
};
export default es;
