import { copyFileSync, readFileSync, statSync } from "node:fs";
import type { ContentBlockParam } from "@anthropic-ai/sdk/resources/messages";
import { reserveUploadPath } from "./agent-data.js";
import type { MessageFile } from "./history.js";

export interface Attachment {
  path: string;
  filename: string;
  mimeType: string;
  /** Its copy in the agent's `data/` folder, relative to it (`Upload/<name>`),
   *  once staged (stageAttachments): the path the agent's own tools reach. */
  agentPath?: string;
}

/**
 * Puts a copy of each attachment in the agent's `Upload/` folder (2026-11-02:
 * an image given to the model as pixels only was out of the agent's reach —
 * "I see it but cannot read it as a file"). The original stays where the
 * upload put it (`~/.allkin/uploads`, deleted with the conversation); the copy
 * is the agent's, named without collision, and the model is told its path. A
 * copy that fails leaves the attachment as it was: the model still gets it.
 */
export function stageAttachments(agentId: string, attachments: Attachment[]): Attachment[] {
  return attachments.map((attachment) => {
    try {
      const target = reserveUploadPath(agentId, attachment.filename);
      copyFileSync(attachment.path, target.absolutePath);
      return { ...attachment, agentPath: target.relativePath };
    } catch (error) {
      console.error(`[attachments] not staged in Upload/: ${error instanceof Error ? error.message : error}`);
      return attachment;
    }
  });
}

/** What the thread keeps of the attachments: the staged ones, by their copy
 *  in Upload/ — an attachment that was not staged has nothing to open. */
export function messageFiles(attachments: Attachment[]): MessageFile[] {
  const files: MessageFile[] = [];
  for (const attachment of attachments) {
    if (!attachment.agentPath) continue;
    let size = 0;
    try {
      size = statSync(attachment.path).size;
    } catch {
      // Gone already: the line stays, without its size.
    }
    files.push({ name: attachment.filename, path: attachment.agentPath, mimeType: attachment.mimeType, size });
  }
  return files;
}

/** Where the model is told the file is: in the agent's folder when staged. */
function locationNote(attachment: Attachment): string {
  return attachment.agentPath
    ? `saved in your data/ folder at ${attachment.agentPath}`
    : `available on disk at ${attachment.path}`;
}

const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/** The blocks of one attachment: what the model can look at (an image, a PDF)
 *  and, always, a line saying where the file is for its tools. */
function attachmentToBlocks(attachment: Attachment): ContentBlockParam[] {
  const note: ContentBlockParam = {
    type: "text",
    text: `[Attached file: ${attachment.filename} (${attachment.mimeType}), ${locationNote(attachment)}]`,
  };
  if (IMAGE_MIME_TYPES.has(attachment.mimeType)) {
    return [
      {
        type: "image",
        source: {
          type: "base64",
          media_type: attachment.mimeType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
          data: readFileSync(attachment.path).toString("base64"),
        },
      },
      note,
    ];
  }

  if (attachment.mimeType === "application/pdf") {
    return [
      {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: readFileSync(attachment.path).toString("base64"),
        },
        title: attachment.filename,
      },
      note,
    ];
  }

  // Not shown to the model directly: the file is named, its tools read it.
  return [note];
}

export function buildContentBlocks(text: string, attachments: Attachment[]): ContentBlockParam[] {
  const blocks: ContentBlockParam[] = attachments.flatMap(attachmentToBlocks);
  if (text.trim()) {
    blocks.push({ type: "text", text });
  }
  return blocks;
}
