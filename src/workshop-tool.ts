/**
 * The workshop tools — what an agent that writes integrations, services or
 * competences gets to check what it writes, since the competence gives it no
 * shell and it installs nothing itself:
 *   - list_projects: the projects of its workshop, with their check;
 *   - check_project: the issues of one project against the standard, as the
 *     installation finds them (workshop.ts);
 *   - read_tool_log: the end of the service log of an integration of its
 *     workshop installed in this Allkin, to debug it with the user.
 * Read-only and confined to that folder: nothing is installed, started or
 * changed here. Mounted by agent-worker.ts for an agent that holds a workshop
 * competence (agent-workshop.ts, 2026-11-14 — Coder, the system agent, until
 * then) — its `workshop/` folder — and for an integration's agent whose
 * workspace is a repository (manifest `repository: true`).
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { RepoSource } from "./repos.js";
import { lintProject, listProjects, type ProjectKind } from "./workshop.js";
import { isValidPluginId, loadPlugin, pluginDataDir } from "./plugins-store.js";

export const WORKSHOP_SERVER_NAME = "allkin-workshop";
export const LIST_PROJECTS_TOOL_NAME = `mcp__${WORKSHOP_SERVER_NAME}__list_projects`;
export const CHECK_PROJECT_TOOL_NAME = `mcp__${WORKSHOP_SERVER_NAME}__check_project`;
export const READ_TOOL_LOG_TOOL_NAME = `mcp__${WORKSHOP_SERVER_NAME}__read_tool_log`;
export const WORKSHOP_TOOL_NAMES = [LIST_PROJECTS_TOOL_NAME, CHECK_PROJECT_TOOL_NAME, READ_TOOL_LOG_TOOL_NAME];

const PROJECT_KINDS = ["plugin", "service", "skill"] as const;
const LOG_MAX_BYTES = 16_000;

function text(value: string) {
  return { content: [{ type: "text" as const, text: value }] };
}

function failure(value: string) {
  return { content: [{ type: "text" as const, text: value }], isError: true };
}

/** The last bytes of a file, from the first whole line. */
function tail(path: string, maxBytes: number): string | null {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fd = openSync(path, "r");
    readSync(fd, buffer, 0, length, size - length);
    const content = buffer.toString("utf-8");
    return size > maxBytes ? content.slice(content.indexOf("\n") + 1) : content;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function createWorkshopMcpServer(repo: RepoSource) {
  const listTool = tool(
    "list_projects",
    "Lists the projects of your workshop (plugins, services, skills) with their version, the version installed in this Allkin if any, and the count of errors and warnings of the standard check.",
    {},
    async () => {
      try {
        const projects = listProjects(repo);
        if (!projects.length) return text("The repository holds no project yet.");
        const lines = projects.map((p) => {
          const installed = p.kind === "plugin" ? ` installed: ${p.installedVersion ?? "no"}` : "";
          return `- ${p.kind} ${p.id} (${p.name}) version ${p.version ?? "?"}${installed} — ${p.errors} error(s), ${p.warnings} warning(s)`;
        });
        return text(lines.join("\n"));
      } catch (error) {
        return failure(`Unable to list the projects: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  );

  const checkTool = tool(
    "check_project",
    "Checks one project of your workshop against the Allkin standard and returns its issues: an error is what Allkin refuses or what breaks in use, a warning is what the standard asks for. Run it after every batch of changes and fix everything it reports.",
    {
      kind: z.enum(PROJECT_KINDS).describe("The kind of project: plugin (a tool), service or skill."),
      id: z.string().describe("The id of the project: the name of its folder."),
    },
    async ({ kind, id }) => {
      if (!isValidPluginId(id)) return failure(`"${id}" is not a valid id (lowercase letters, digits and dashes).`);
      try {
        const issues = lintProject(repo, kind as ProjectKind, id);
        if (!issues.length) return text(`${kind} ${id}: no issue — the project follows the standard.`);
        const lines = issues.map((i) => `- ${i.level}${i.file ? ` [${i.file}]` : ""} (${i.code}): ${i.detail}`);
        const errors = issues.filter((i) => i.level === "error").length;
        return text(`${kind} ${id}: ${errors} error(s), ${issues.length - errors} warning(s)\n${lines.join("\n")}`);
      } catch (error) {
        return failure(`Unable to check ${kind} ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  );

  const logTool = tool(
    "read_tool_log",
    "Returns the end of the service log of an integration of your workshop that is installed in this Allkin (its process output, errors included). It must be installed and its service started by the user; an empty answer means it has not written anything yet.",
    {
      id: z.string().describe("The id of the integration (the name of its folder in plugins/)."),
    },
    async ({ id }) => {
      if (!isValidPluginId(id)) return failure(`"${id}" is not a valid id.`);
      const mine = listProjects(repo).some((p) => p.kind === "plugin" && p.id === id);
      if (!mine) return failure(`${id} is not a project of your workshop.`);
      if (!loadPlugin(id)) return text(`${id} is not installed in this Allkin: ask the user to install it from the Integrations page, with the Add button (your workshop is one of its sources).`);
      const content = tail(join(pluginDataDir(id), "service.log"), LOG_MAX_BYTES);
      if (content === null || !content.trim()) return text(`${id}: the service log is empty (no service, or not started yet).`);
      return text(`Service log of ${id} (last ${LOG_MAX_BYTES} bytes at most):\n${content}`);
    }
  );

  return createSdkMcpServer({ name: WORKSHOP_SERVER_NAME, version: "0.1.0", tools: [listTool, checkTool, logTool] });
}
