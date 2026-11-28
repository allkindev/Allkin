import { spawn } from "node:child_process";
import { t, tn } from "./i18n.js";

/**
 * Exécution d'un processus, en flux.
 *
 * POURQUOI CE FICHIER EXISTE
 * --------------------------
 * `runShellCommand` (run-command-tool.ts) savait déjà tout faire — groupe de
 * processus, double délai, arrêt en deux temps — sauf deux choses : rendre la
 * sortie AU FUR ET À MESURE, et se laisser interrompre de l'extérieur. Les deux
 * manquaient pour la même raison : elle rend une promesse, donc elle ne parle
 * qu'une fois, à la fin.
 *
 * Or c'est exactement ce qu'il faut à un script lancé depuis l'explorateur :
 * on veut voir défiler, et pouvoir dire stop. Plutôt que d'écrire un second
 * lanceur à côté du premier — deux endroits à corriger le jour où l'un des
 * délais se révèle mal réglé — c'est celui-ci qui exécute, et
 * `runShellCommand` n'est plus qu'un accumulateur posé dessus.
 *
 * DEUX DÉLAIS, ET LE PLUS UTILE EST CELUI DU SILENCE
 * --------------------------------------------------
 * Une durée totale seule fait le mauvais tri : elle tue une compilation de
 * trente minutes qui progresse très bien, et laisse vivre un processus bloqué
 * tant qu'il n'a pas atteint le plafond. Le bon signe n'est pas « ça dure »,
 * c'est « ça n'écrit plus rien ». Un processus qui travaille parle ; un
 * processus qui attend une saisie impossible se tait, et se tait pour toujours.
 *
 * Constaté en vrai : `tailscale up` sans clé affiche son URL, puis plus rien —
 * l'agent a attendu 5 h 17.
 */

/** Pourquoi le processus s'est arrêté. "" = il a fini tout seul. */
export type CauseArret = "" | "silence" | "total" | "arret" | "plafond";

export interface FinDExecution {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  cause: CauseArret;
  /** Durée réelle, en millisecondes. */
  dureeMs: number;
}

export interface OptionsExecution {
  /** Soit une ligne de commande passée à bash, soit un programme et ses
   *  arguments. La seconde forme ne passe par aucun shell : un nom de fichier
   *  avec une espace, une apostrophe ou un `$` n'a alors rien à casser. */
  commande?: string;
  programme?: string;
  arguments?: string[];
  cwd?: string;
  /** Variables ajoutées à l'environnement hérité. */
  env?: Record<string, string>;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  /** Au-delà, on arrête : une boucle qui écrit sans fin remplirait la mémoire
   *  du serveur comme celle du navigateur. 0 = pas de plafond. */
  maxOctets?: number;
  onSortie?: (flux: "out" | "err", texte: string) => void;
  onFin: (fin: FinDExecution) => void;
}

export interface Execution {
  /** Arrête le processus et tout son groupe. Sans effet s'il est déjà fini. */
  arreter(): void;
}

export const IDLE_TIMEOUT_MS = 3 * 60_000;
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;
/** Plafond de la durée totale, même si l'appelant demande davantage. */
export const MAX_TIMEOUT_MS = 2 * 60 * 60_000;

/** Ce qu'on ajoute à stderr pour expliquer un arrêt qui ne vient pas du
 *  processus lui-même. Le dire dans le flux, et pas seulement par un code de
 *  retour : c'est ce que lit celui qui regarde, agent ou humain. */
export function messageDArret(cause: CauseArret, delaiMs: number, idleMs: number): string {
  // In the user's language (2026-10-20): the user reads them in a script's
  // window, an agent in the result of its command.
  const duree = (ms: number) =>
    ms >= 60_000 ? tn("server.shell.minutes", Math.round(ms / 60_000)) : tn("server.shell.seconds", Math.round(ms / 1000));

  if (cause === "silence") return `\n[Allkin] ${t("server.shell.stopped.silence", { duration: duree(idleMs) })}`;
  if (cause === "total") return `\n[Allkin] ${t("server.shell.stopped.total", { duration: duree(delaiMs) })}`;
  if (cause === "plafond") return `\n[Allkin] ${t("server.shell.stopped.cap")}`;
  if (cause === "arret") return `\n[Allkin] ${t("server.shell.stopped.byUser")}`;
  return "";
}

/**
 * Lance un processus et rend la main tout de suite.
 *
 * `onSortie` est appelé à chaque morceau reçu, `onFin` une seule fois — y
 * compris quand le processus n'a pas pu démarrer, auquel cas l'erreur passe
 * d'abord par `onSortie("err", …)`. Un appelant n'a donc jamais deux chemins de
 * sortie à traiter.
 */
export function lancer(options: OptionsExecution): Execution {
  const delai = Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const idle = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const plafond = options.maxOctets ?? 0;
  const debut = Date.now();

  const child = options.commande !== undefined
    ? spawn(options.commande, {
        shell: "/bin/bash",
        stdio: ["ignore", "pipe", "pipe"],
        cwd: options.cwd,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        // Un groupe de processus à part : `ssh` lancé par `sshpass`, ou tout
        // programme qui en engendre d'autres, ne meurt pas quand on tue le
        // parent. C'est tout le groupe qu'il faut arrêter, sinon l'orphelin
        // continue à tenir la ligne — c'est exactement ce qui s'est produit.
        detached: true,
      })
    : spawn(options.programme!, options.arguments ?? [], {
        stdio: ["ignore", "pipe", "pipe"],
        cwd: options.cwd,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        detached: true,
      });

  let cause: CauseArret = "";
  let fini = false;
  let octets = 0;

  const tuer = (raison: CauseArret) => {
    if (cause || fini) return;
    cause = raison;
    try {
      // Négatif = tout le groupe.
      process.kill(-child.pid!, "SIGTERM");
      setTimeout(() => {
        try { process.kill(-child.pid!, "SIGKILL"); } catch { /* déjà mort */ }
      }, 5_000);
    } catch { /* déjà mort */ }
  };

  const total = setTimeout(() => tuer("total"), delai);

  /* Réarmé à chaque octet : tant que ça écrit, ça vit. */
  let silence: NodeJS.Timeout;
  const relancerSilence = () => {
    clearTimeout(silence);
    silence = setTimeout(() => tuer("silence"), idle);
  };
  relancerSilence();

  const recevoir = (flux: "out" | "err") => (chunk: Buffer) => {
    relancerSilence();
    if (cause === "plafond") return;
    let texte = chunk.toString();
    if (plafond > 0) {
      const reste = plafond - octets;
      if (reste <= 0) { tuer("plafond"); return; }
      if (texte.length > reste) { texte = texte.slice(0, reste); tuer("plafond"); }
    }
    octets += texte.length;
    options.onSortie?.(flux, texte);
  };
  child.stdout?.on("data", recevoir("out"));
  child.stderr?.on("data", recevoir("err"));

  const terminer = (exitCode: number | null, signal: NodeJS.Signals | null) => {
    if (fini) return;
    fini = true;
    clearTimeout(total);
    clearTimeout(silence);
    const explication = messageDArret(cause, delai, idle);
    if (explication) options.onSortie?.("err", explication);
    options.onFin({ exitCode, signal, cause, dureeMs: Date.now() - debut });
  };

  /* Un programme introuvable n'est pas une exception à part : c'est une
     exécution qui finit mal, et l'appelant la traite comme les autres. */
  child.on("error", (error) => {
    options.onSortie?.("err", `[Allkin] Impossible de lancer : ${error.message}`);
    terminer(null, null);
  });
  child.on("close", (code, signal) => terminer(code, signal));

  return { arreter: () => tuer("arret") };
}
