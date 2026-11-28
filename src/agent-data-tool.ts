import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { isAbsolute } from "node:path";
import { deleteDataEntry, TRASH_DIR_NAME } from "./agent-data.js";
import { confinePath } from "./file-tools-hook.js";
import { ensureShareDir, SHARE_SCOPE, sharePath } from "./share.js";

export const DELETE_DATA_FILE_TOOL_NAME = "mcp__allkin-data__delete_data_file";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createDeleteDataFileTool(selfAgentId: string) {
  return tool(
    "delete_data_file",
    "Moves a file or folder to the bin instead of erasing it: nothing is lost, the item can be taken " +
      "out again. An item already in the bin is erased for good. No approval needed. Works in your " +
      "data/ folder (path relative to data/, bin data/Trash/) and in the shared folder (its absolute " +
      "path, bin Trash/ of the shared folder).",
    {
      path: z
        .string()
        .describe("The file or folder to delete: relative to data/, or the absolute path of an item of the shared folder"),
    },
    async (args) => {
      try {
        // An absolute path in the shared folder is the shared folder's;
        // anything else is read relative to data/, as before.
        const shared = isAbsolute(args.path) ? confinePath(ensureShareDir(), args.path) : null;
        const inShare = shared ? sharePath(shared) : null;
        if (inShare !== null) {
          const erased = inShare.split("/")[0] === TRASH_DIR_NAME;
          deleteDataEntry(SHARE_SCOPE, inShare);
          return {
            content: [{ type: "text" as const, text: erased ? `Erased for good: ${args.path}` : `Moved to the shared Trash/: ${args.path}` }],
          };
        }
        deleteDataEntry(selfAgentId, args.path);
        const definitive = args.path.split("/")[0] === TRASH_DIR_NAME;
        return {
          content: [
            {
              type: "text" as const,
              text: definitive ? `Erased for good: ${args.path}` : `Moved to ${TRASH_DIR_NAME}/: ${args.path}`,
            },
          ],
        };
      } catch (error) {
        return { content: [{ type: "text" as const, text: errorText(error) }], isError: true };
      }
    }
  );
}

/**
 * Allkin's own file tool: deleting, which moves to the bin instead of erasing.
 * Everything else — reading, writing, editing, searching — is done with the
 * SDK's tools, confined to the agent's folder and the shared one (see
 * file-tools-hook.ts).
 */
export function createAgentDataMcpServer(selfAgentId: string) {
  return createSdkMcpServer({
    name: "allkin-data",
    version: "0.2.0",
    tools: [createDeleteDataFileTool(selfAgentId)],
  });
}
