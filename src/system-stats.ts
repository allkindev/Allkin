/**
 * Métriques système pour la page « Système » de l'interface web : charge CPU,
 * mémoire, disque, et liste des processus. Aucune dépendance externe — tout
 * repose sur `node:os`, `fs.statfsSync` et `ps` (déjà utilisé en lecture par
 * src/read-system-tool.ts), volontairement pour ne pas ajouter de paquet à
 * maintenir pour une poignée de nombres.
 *
 * Module pur : il ne connaît ni la liste des agents ni le superviseur — c'est
 * à l'appelant (src/server/http.ts) de croiser les PID d'agents avec
 * `sampleSpecificPids()`.
 */
import { execFile } from "node:child_process";
import { existsSync, statfsSync } from "node:fs";
import { cpus, homedir, totalmem, freemem } from "node:os";
import { promisify } from "node:util";
import { ALLKIN_DIR } from "./config.js";

const execFileAsync = promisify(execFile);

export interface CpuInfo {
  percent: number;
}

export interface MemInfo {
  totalBytes: number;
  usedBytes: number;
  percent: number;
}

export interface DiskInfo {
  totalBytes: number;
  usedBytes: number;
  percent: number;
  path: string;
}

export interface ProcessInfo {
  pid: number;
  ppid: number;
  user: string;
  /** Percent of one core (200 = two cores busy), as `ps` counts. */
  cpu: number;
  /** Percent of the memory. */
  mem: number;
  /** Resident memory, in bytes. */
  rss: number;
  threads: number;
  /** The state letter of `ps` (R running, S sleeping, D waiting on a disk,
   *  Z zombie, T stopped, I idle). */
  state: string;
  etimeSeconds: number;
  command: string;
}

export interface PidStats {
  cpu: number;
  mem: number;
  etimeSeconds: number;
}

/** A ceiling, against a machine gone mad: the window of the processes sorts
 *  them by memory too, so the list is whole up to there. */
const MAX_PROCESSES = 3000;

function cpuSnapshot(): Array<{ idle: number; total: number }> {
  return cpus().map((c) => {
    const t = c.times;
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
  });
}

/** % CPU global de la machine, par deux relevés de `os.cpus()` espacés de
 *  `sampleMs` — la seule façon d'obtenir une charge instantanée, `os.cpus()`
 *  seul ne donnant que des compteurs cumulés depuis le démarrage. */
export async function cpuUsagePercent(sampleMs = 150): Promise<number> {
  const before = cpuSnapshot();
  await new Promise((resolve) => setTimeout(resolve, sampleMs));
  const after = cpuSnapshot();

  let idleDelta = 0;
  let totalDelta = 0;
  for (let i = 0; i < before.length; i++) {
    idleDelta += after[i].idle - before[i].idle;
    totalDelta += after[i].total - before[i].total;
  }
  if (totalDelta <= 0) return 0;
  return Math.max(0, Math.min(100, (1 - idleDelta / totalDelta) * 100));
}

export function memoryInfo(): MemInfo {
  const totalBytes = totalmem();
  const usedBytes = totalBytes - freemem();
  return { totalBytes, usedBytes, percent: totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0 };
}

/** Espace disque du volume qui porte ~/.allkin — c'est lui qui compte pour
 *  Allkin, pas forcément la racine `/`. Repli sur le dossier personnel si
 *  ~/.allkin n'existe pas encore (avant le tout premier `dennis bootstrap`). */
export function diskInfo(): DiskInfo {
  const path = existsSync(ALLKIN_DIR) ? ALLKIN_DIR : homedir();
  const stats = statfsSync(path);
  const totalBytes = stats.bsize * stats.blocks;
  // bavail (espace disponible hors réserve root) plutôt que bfree : c'est ce
  // qu'un utilisateur normal peut réellement encore écrire.
  const freeBytes = stats.bsize * stats.bavail;
  const usedBytes = totalBytes - freeBytes;
  return { totalBytes, usedBytes, percent: totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0, path };
}

/**
 * Découpe une sortie tabulaire `ps` en lignes de champs. Les colonnes sont
 * connues et dans un ordre fixe ; seule la dernière peut en théorie contenir
 * des espaces (nom de commande), donc elle récupère tout le surplus plutôt
 * que d'être coupée au premier espace.
 */
function parsePsTable(stdout: string, fieldCount: number): string[][] {
  const lines = stdout.trim().split("\n");
  lines.shift(); // en-tête
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s+/);
      if (parts.length <= fieldCount) return parts;
      return [...parts.slice(0, fieldCount - 1), parts.slice(fieldCount - 1).join(" ")];
    });
}

/** Tous les processus de la machine, triés par CPU décroissant. `comm` (nom
 *  court) plutôt que `args` : la ligne de commande complète peut porter des
 *  secrets passés en argument, que cette page n'a pas à afficher. */
export async function listAllProcesses(): Promise<ProcessInfo[]> {
  const { stdout } = await execFileAsync(
    "ps",
    ["-eo", "pid,ppid,user:20,pcpu,pmem,rss,nlwp,stat,etimes,comm", "--sort=-pcpu"],
    { maxBuffer: 10 * 1024 * 1024 }
  );
  return parsePsTable(stdout, 10)
    .map(([pid, ppid, user, pcpu, pmem, rss, nlwp, stat, etimes, comm]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      user,
      cpu: Number(pcpu),
      mem: Number(pmem),
      rss: (Number(rss) || 0) * 1024,
      threads: Number(nlwp) || 0,
      state: (stat ?? "").charAt(0),
      etimeSeconds: Number(etimes),
      command: comm ?? "",
    }))
    .filter((p) => Number.isFinite(p.pid))
    .slice(0, MAX_PROCESSES);
}

/**
 * Relevé ciblé pour une poignée de PID connus (le serveur Allkin et ses
 * process d'agent) — plus léger qu'un `listAllProcesses()` complet, appelé
 * toutes les 2 s par le canal temps réel.
 */
export async function sampleSpecificPids(pids: number[]): Promise<Map<number, PidStats>> {
  const result = new Map<number, PidStats>();
  const uniquePids = [...new Set(pids)].filter((p) => Number.isFinite(p) && p > 0);
  if (uniquePids.length === 0) return result;

  let stdout: string;
  try {
    ({ stdout } = await execFileAsync("ps", ["-o", "pid,pcpu,pmem,etimes", "-p", uniquePids.join(",")]));
  } catch {
    // `ps -p` sort en erreur si aucun des PID visés n'existe plus (agent
    // arrêté juste après le relevé) : un instantané vide est la bonne
    // réponse, pas une panne du canal temps réel.
    return result;
  }

  for (const [pid, pcpu, pmem, etimes] of parsePsTable(stdout, 4)) {
    result.set(Number(pid), { cpu: Number(pcpu), mem: Number(pmem), etimeSeconds: Number(etimes) });
  }
  return result;
}
