/** The work file of a conversation (server/work-file.ts). */
export default {
  "workFile.scope": "This agent cannot reach this file: it works in its own folder and in the shared folder only.",
  "workFile.officeSkill": "This agent does not have the competence “Word and Excel documents”: give it to this agent, in its settings, to let it work on this document.",
  "workFile.unsupported": "A work file is a file of an agent's folder or of the shared folder.",
  "workFile.notFile": "This is not a file.",
  "workFile.notText": "A work file is a text file, or a Word or Excel document.",
  "workFile.tooLarge": "This file is too large to be a work file ({max} at most).",
  "workFile.locked": "{agent} is working on this file: it can be read, not changed, until it is done.",
  "workFile.lockedOther": "Another conversation is working on this file: wait for it to finish.",
  "workFile.noUndo": "There is no change of an agent to undo on this file.",
} as const;
