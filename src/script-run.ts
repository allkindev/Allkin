import { openSync, readSync, closeSync, statSync, existsSync, appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { userInfo } from "node:os";
import { randomUUID } from "node:crypto";
import { agentDir } from "./agents-store.js";
import { DataPathError, resolveDataPath } from "./agent-data.js";
import { ALLKIN_SCOPE } from "./allkin-files.js";
import { t } from "./i18n.js";
import { ALLKIN_DIR } from "./config.js";
import { SHARE_SCOPE } from "./share.js";
import { lancer, type Execution, type FinDExecution } from "./shell-run.js";

/**
 * Exécution d'un script depuis l'explorateur de fichiers.
 *
 * QUI EXÉCUTE, ET AVEC QUELS DROITS
 * ---------------------------------
 * L'UTILISATEUR, depuis son interface, avec les droits du serveur Allkin. Ce
 * n'est pas une action d'agent et ça ne passe par aucun droit d'agent : un
 * agent n'a jamais accès à cette route, il n'a pas d'interface. L'explorateur
 * est l'outil de l'utilisateur sur sa propre machine, au même titre qu'un
 * gestionnaire de fichiers.
 *
 * What stands guard is therefore no permission but a GESTURE: the right
 * click, then "Run" in the window that asks for the arguments and says where
 * the script will run, with whose rights. The window showed the content of
 * the script before a run until 2026-11-15; the owner took it out — a script
 * is read in the editor, like any file — and put the arguments in its place
 * (script-args.ts: the line cut by no shell, and the history per script).
 *
 * TROIS BORNES, QUI NE SONT PAS DES PERMISSIONS
 * --------------------------------------------
 *   · le chemin doit rester sous le data/ de l'agent affiché (resolveDataPath),
 *     sans quoi l'explorateur deviendrait un lanceur pour toute la machine ;
 *   · aucun shell n'interprète le nom du fichier : on donne l'interpréteur et
 *     le chemin en arguments séparés, donc un fichier nommé
 *     `rapport ; rm -rf ~.sh` n'est qu'un nom bizarre ;
 *   · la sortie est plafonnée et le processus borné dans le temps (shell-run.ts),
 *     parce qu'une boucle sans fin remplirait la mémoire du serveur comme celle
 *     du navigateur.
 *
 * CE QUI RESTE ÉCRIT
 * ------------------
 * Chaque exécution laisse une ligne dans `script-runs.jsonl`, à côté des
 * sessions de l'agent. Une commande lancée par un agent laisse une trace ; il
 * serait étrange que celle lancée à la main n'en laisse aucune — c'est la même
 * machine, et c'est en relisant qu'on comprend ce qui s'est passé.
 */

/** Extensions qu'on propose d'exécuter. La liste est courte à dessein : elle
 *  décrit ce que l'interface OFFRE, pas ce que la machine sait faire. */
const EXTENSIONS_SCRIPTS = [".sh", ".bash"];

export function estUnScript(nom: string): boolean {
  const bas = (nom ?? "").toLowerCase();
  return EXTENSIONS_SCRIPTS.some((e) => bas.endsWith(e));
}

/** Plafond de sortie d'un script lancé à la main. Généreux pour un `make`
 *  bavard, très en deçà de ce qui gênerait un navigateur. */
const MAX_OCTETS = 2_000_000;

export class ScriptError extends Error {}

export interface ScriptPret {
  runId: string;
  /** Ce qui va réellement être lancé, argument par argument. Montré tel quel :
   *  l'utilisateur doit pouvoir vérifier que ce n'est pas autre chose. */
  argv: string[];
  /** Répertoire de travail — celui du script, pas la racine de data/ : un
   *  script qui lit `./config.json` doit le trouver là où il est posé. */
  cwd: string;
  utilisateur: string;
  nom: string;
}

/**
 * Comment lancer ce fichier.
 *
 * Le shebang fait foi quand il y en a un : c'est le fichier lui-même qui dit
 * avec quoi il veut être lu, et le contredire ferait passer du Python pour du
 * bash — erreur muette, dont la sortie n'aiderait personne. Sans shebang, bash,
 * qui est ce que l'entrée de menu promet.
 *
 * Aucun shell n'intervient : le shebang est découpé en arguments et passé tel
 * quel. Une ligne `#!/usr/bin/env python3` donne bien deux arguments, et un
 * shebang farfelu ne peut rien exécuter d'autre que ce qu'il nomme.
 */
function interpreteurDe(cheminAbsolu: string): string[] {
  let premiere = "";
  try {
    const fd = openSync(cheminAbsolu, "r");
    try {
      const tampon = Buffer.alloc(256);
      const lus = readSync(fd, tampon, 0, 256, 0);
      premiere = tampon.subarray(0, lus).toString("utf8").split("\n")[0];
    } finally {
      closeSync(fd);
    }
  } catch {
    // Illisible : on tranchera plus bas, à l'ouverture réelle.
  }

  if (premiere.startsWith("#!")) {
    const morceaux = premiere
      .slice(2)
      .replace(/\r$/, "")
      .trim()
      // Trois au maximum : au-delà, ce n'est plus un shebang mais une ligne de
      // commande déguisée, et le noyau n'en lirait pas davantage non plus.
      .split(/\s+/)
      .filter((m) => m.length > 0)
      .slice(0, 3);
    if (morceaux.length > 0 && morceaux[0].startsWith("/") && existsSync(morceaux[0])) {
      return morceaux;
    }
  }
  /* Sans shebang, l'extension dit avec quoi lire le fichier (un script qu'un
     agent a laissé pour un raccourci, le plus souvent) ; un interpréteur
     introuvable sur la machine ramène à bash, dont la sortie dira le reste. */
  const bas = cheminAbsolu.toLowerCase();
  if (bas.endsWith(".py")) {
    const python = programmeSurLePath("python3") ?? programmeSurLePath("python");
    if (python) return [python];
  } else if (bas.endsWith(".js") || bas.endsWith(".mjs") || bas.endsWith(".cjs")) {
    return [process.execPath];
  } else if (bas.endsWith(".rb")) {
    const ruby = programmeSurLePath("ruby");
    if (ruby) return [ruby];
  } else if (bas.endsWith(".pl")) {
    const perl = programmeSurLePath("perl");
    if (perl) return [perl];
  }
  return ["/bin/bash"];
}

/** Le chemin absolu d'un programme du PATH, ou undefined. */
function programmeSurLePath(nom: string): string | undefined {
  for (const dossier of (process.env.PATH ?? "/usr/bin:/bin").split(":")) {
    if (!dossier) continue;
    const candidat = join(dossier, nom);
    try {
      if (statSync(candidat).isFile()) return candidat;
    } catch {
      // Pas là : dossier suivant.
    }
  }
  return undefined;
}

/** Les exécutions en cours, pour pouvoir les arrêter. Une entrée y vit le temps
 *  du processus et pas une seconde de plus : un identifiant qui survivrait à sa
 *  course permettrait d'« arrêter » un voisin qui aurait hérité du même. */
const enCours = new Map<string, Execution>();

export interface OptionsLancement {
  agentId: string;
  /** Chemin relatif dans le data/ de l'agent, tel que l'explorateur l'affiche. */
  chemin: string;
  /** The arguments the script receives, already cut (script-args.ts): each
   *  one goes to the process as it is, no shell reads them. */
  args?: string[];
  onSortie: (flux: "out" | "err", texte: string) => void;
  onFin: (fin: FinDExecution) => void;
}

/**
 * Vérifie, lance, et rend de quoi suivre et arrêter.
 *
 * Lève une ScriptError avant tout lancement si le chemin ne désigne pas un
 * fichier ordinaire sous le data/ de cet agent : mieux vaut un refus net qu'un
 * processus lancé sur une hypothèse.
 */
export function lancerScript(options: OptionsLancement): ScriptPret {
  // ~/.allkin is no agent's folder: nothing runs from it (allkin-files.ts).
  if (options.agentId === ALLKIN_SCOPE) throw new DataPathError(t("data.allkin.noRun"));
  const absolu = resolveDataPath(options.agentId, options.chemin);

  let stat;
  try {
    stat = statSync(absolu);
  } catch {
    throw new ScriptError("Ce fichier n'existe plus.");
  }
  if (!stat.isFile()) throw new ScriptError("Seul un fichier peut être exécuté.");

  const argv = [...interpreteurDe(absolu), absolu, ...(options.args ?? [])];
  const cwd = dirname(absolu);
  const runId = randomUUID();
  const debut = new Date().toISOString();

  /* La sortie est consignée en même temps qu'elle est diffusée, mais BORNÉE :
     le journal doit rester relisible, et il n'a pas vocation à remplacer la
     fenêtre d'exécution. */
  let journal = "";
  const MAX_JOURNAL = 4000;

  const execution = lancer({
    programme: argv[0],
    arguments: argv.slice(1),
    cwd,
    maxOctets: MAX_OCTETS,
    onSortie: (flux, texte) => {
      if (journal.length < MAX_JOURNAL) journal += texte.slice(0, MAX_JOURNAL - journal.length);
      options.onSortie(flux, texte);
    },
    onFin: (fin) => {
      enCours.delete(runId);
      ecrireTrace(options.agentId, {
        timestamp: debut,
        chemin: options.chemin,
        argv,
        cwd,
        utilisateur: userInfo().username,
        exitCode: fin.exitCode,
        cause: fin.cause,
        dureeMs: fin.dureeMs,
        sortie: journal,
      });
      options.onFin(fin);
    },
  });

  enCours.set(runId, execution);
  return { runId, argv, cwd, utilisateur: userInfo().username, nom: basename(absolu) };
}

/** Arrête une exécution. Rend faux si elle n'existe pas (ou plus). */
export function arreterScript(runId: string): boolean {
  const execution = enCours.get(runId);
  if (!execution) return false;
  execution.arreter();
  return true;
}

interface TraceExecution {
  timestamp: string;
  chemin: string;
  argv: string[];
  cwd: string;
  utilisateur: string;
  exitCode: number | null;
  cause: string;
  dureeMs: number;
  sortie: string;
}

/** À côté des sessions de l'agent, et non dedans : ce n'est la conversation de
 *  personne. L'afficher dans un fil laisserait croire qu'un agent l'a fait. */
export function cheminDesTraces(agentId: string): string {
  // The shared folder is no agent's: its traces sit beside it, outside it.
  if (agentId === SHARE_SCOPE) return join(ALLKIN_DIR, "share-script-runs.jsonl");
  return join(agentDir(agentId), "script-runs.jsonl");
}

function ecrireTrace(agentId: string, trace: TraceExecution): void {
  try {
    appendFileSync(cheminDesTraces(agentId), JSON.stringify(trace) + "\n");
  } catch {
    /* Une trace qu'on n'arrive pas à écrire ne doit pas faire échouer une
       exécution déjà terminée : l'utilisateur a vu la sortie, c'est elle qui
       compte sur le moment. */
  }
}
