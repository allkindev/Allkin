/**
 * The earlier versions of an agent's role. Before a role is replaced by an
 * agent — an agent that manages others regenerating one (agent-admin-tool.ts)
 * — the text in place is kept in `claude-md-versions/` of the agent's folder:
 * it may be the owner's own writing, and must be recoverable without a copy
 * of their own.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentClaudeMdPath, agentDir } from "./agents-store.js";

/** Enough to come back on a drift seen afterwards, without making the agent's
 *  folder an endless archive. */
const KEPT_VERSIONS = 10;

function versionsDir(agentId: string): string {
  return join(agentDir(agentId), "claude-md-versions");
}

/**
 * Archive le CLAUDE.md courant avant de l'écraser, et ne garde que les
 * dernières versions. Nommées par horodatage ISO (caractères de chemin
 * retirés) : elles se trient donc à l'affichage comme sur le disque.
 *
 * Le suffixe aléatoire n'est pas décoratif : l'horodatage s'arrête à la
 * milliseconde, et deux réécritures rapprochées se seraient écrasées l'une
 * l'autre — la version « archivée » aurait alors été perdue en silence,
 * ce qui est précisément ce que cette fonction promet d'éviter.
 */
export function archiveCurrentPrompt(agentId: string): void {
  if (!existsSync(agentClaudeMdPath(agentId))) return;
  const dir = versionsDir(agentId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const suffix = Math.random().toString(36).slice(2, 6);
  writeFileSync(join(dir, `${stamp}-${suffix}.md`), readFileSync(agentClaudeMdPath(agentId), "utf-8"), { mode: 0o600 });

  const kept = readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort();
  for (const name of kept.slice(0, Math.max(0, kept.length - KEPT_VERSIONS))) {
    rmSync(join(dir, name), { force: true });
  }
}
