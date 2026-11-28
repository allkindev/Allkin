import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename, dirname, join, relative, sep } from "node:path";
import { TarArchive, ZipArchive } from "archiver";
import AdmZip from "adm-zip";
import { DataPathError, agentDataDir, ensureAgentDataDir, resolveDataPath } from "./agent-data.js";
import { ALLKIN_SCOPE, logAllkinChange } from "./allkin-files.js";
import { t } from "./i18n.js";

/**
 * Archiver et désarchiver dans le dossier `data/` d'un agent.
 *
 * DEUX FORMATS, PAS DIX. `zip` se lit partout, y compris sous Windows sans rien
 * installer ; `tar.gz` est le standard des systèmes Unix et rend mieux les
 * arborescences profondes. 7z et rar demanderaient un binaire dont on n'a
 * aucune garantie qu'il soit là — proposer un format qui échoue une fois sur
 * deux est pire que ne pas le proposer.
 *
 * En LECTURE, on est plus large qu'en écriture : on ouvre aussi les .tar et les
 * .tgz, parce qu'on reçoit des archives qu'on n'a pas faites.
 *
 * CE QUI EST DANGEREUX ICI, ET COMMENT C'EST TENU
 * ----------------------------------------------
 * Une archive est un contenu hostile par défaut : elle vient d'ailleurs, et
 * elle décrit elle-même où ses fichiers doivent atterrir.
 *
 *   · TRAVERSÉE ("zip slip"). Une entrée nommée `../../.ssh/authorized_keys`
 *     écrirait hors de data/. Chaque entrée est donc résolue puis vérifiée
 *     comme n'importe quel chemin venu du dehors, et l'extraction s'arrête à la
 *     première qui sort. On ne l'ignore pas : une archive qui tente ça n'est
 *     pas une archive à extraire à moitié.
 *
 *   · BOMBE. Quelques kilo-octets peuvent se déplier en téraoctets. On borne le
 *     total décompressé et le nombre d'entrées, et on nettoie ce qui a déjà été
 *     écrit quand la borne saute.
 *
 *   · LIENS SYMBOLIQUES. Un lien vers `/etc` transformerait un dossier extrait
 *     en fenêtre sur le système. Ils sont ignorés silencieusement pour le zip
 *     (adm-zip ne les distingue pas) ; a tar that holds one is refused whole,
 *     before anything is written (see verifierTar).
 */

/** Formats offered at creation. The interface reads this list. The description
 *  is read when it is shown: the language may change while the server runs. */
export const ARCHIVE_FORMATS = [
  {
    value: "zip",
    label: "ZIP",
    extension: ".zip",
    get description() {
      return t("data.archive.format.zip");
    },
  },
  {
    value: "tar.gz",
    label: "TAR.GZ",
    extension: ".tar.gz",
    get description() {
      return t("data.archive.format.tarGz");
    },
  },
] as const;

export type ArchiveFormat = (typeof ARCHIVE_FORMATS)[number]["value"];

/** Extensions reconnues à l'ouverture, de la plus longue à la plus courte —
 *  « .tar.gz » doit être testé avant « .gz ». */
const EXTENSIONS_LUES = [".tar.gz", ".tgz", ".zip", ".tar"];

/** Au-delà, on refuse : une archive légitime dans data/ n'atteint pas ces
 *  ordres de grandeur, et une bombe les dépasse en quelques secondes. */
const MAX_DECOMPRESSE = 5 * 1024 * 1024 * 1024;
const MAX_ENTREES = 20_000;

export class ArchiveError extends Error {}

export function formatDeFichier(nom: string): string | undefined {
  const bas = nom.toLowerCase();
  return EXTENSIONS_LUES.find((e) => bas.endsWith(e));
}

/** Vrai si ce nom peut être ouvert par désarchivage. Sert à l'interface, qui
 *  n'affiche « Désarchiver » que là où ça a un sens. */
export function estUneArchive(nom: string): boolean {
  return formatDeFichier(nom) !== undefined;
}

/** Nom libre à côté des autres : on n'écrase jamais une archive existante. */
function nomLibre(dossier: string, base: string, extension: string): string {
  if (!existsSync(join(dossier, base + extension))) return base + extension;
  for (let n = 2; ; n++) {
    const candidat = `${base} (${n})${extension}`;
    if (!existsSync(join(dossier, candidat))) return candidat;
  }
}

/**
 * Fabrique une archive à partir de plusieurs éléments, dans le dossier indiqué.
 *
 * Le nom vient de l'élément unique quand il n'y en a qu'un — archiver `projet`
 * donne `projet.zip`, ce que tout le monde attend — et d'un nom générique
 * sinon.
 */
export async function createArchive(
  agentId: string,
  relativePaths: string[],
  destinationRelative: string,
  format: ArchiveFormat
): Promise<string> {
  ensureAgentDataDir(agentId);
  if (relativePaths.length === 0) throw new ArchiveError(t("data.archive.nothingToArchive"));
  const meta = ARCHIVE_FORMATS.find((f) => f.value === format);
  if (!meta) throw new ArchiveError(t("data.archive.unknownFormat", { format }));

  const sources = relativePaths.map((chemin) => {
    // Taken whole: in the explorer, never a folder that holds a secret (allkin-files.ts).
    const abs = resolveDataPath(agentId, chemin, { whole: true });
    if (!abs.startsWith(agentDataDir(agentId))) throw new DataPathError(t("data.files.outsideData", { path: chemin }));
    if (!existsSync(abs)) throw new ArchiveError(t("data.archive.notFound", { path: chemin }));
    return { abs, nom: basename(abs), estDossier: statSync(abs).isDirectory() };
  });

  const dossier = resolveDataPath(agentId, destinationRelative, { change: "archive" });
  const base = sources.length === 1 ? sources[0].nom.replace(/\.[^.]+$/, "") || sources[0].nom : "archive";
  const nom = nomLibre(dossier, base, meta.extension);
  const cible = join(dossier, nom);

  const archive = format === "zip" ? new ZipArchive() : new TarArchive({ gzip: true });
  const sortie = createWriteStream(cible, { mode: 0o600 });

  await new Promise<void>((resolve, reject) => {
    sortie.on("close", () => resolve());
    sortie.on("error", reject);
    archive.on("error", reject);
    archive.pipe(sortie);
    for (const s of sources) {
      if (s.estDossier) archive.directory(s.abs, s.nom);
      else archive.file(s.abs, { name: s.nom });
    }
    void archive.finalize();
  }).catch((erreur) => {
    // Une archive à moitié écrite n'est pas une archive : on ne la laisse pas
    // dans le dossier de l'utilisateur, qui la croirait valide.
    rmSync(cible, { force: true });
    throw erreur;
  });

  if (agentId === ALLKIN_SCOPE) logAllkinChange("archive", cible, { items: sources.length });
  return destinationRelative ? `${destinationRelative}/${nom}` : nom;
}

/** Chemin de sortie d'une extraction : le nom de l'archive sans son extension,
 *  dans le même dossier. Un dossier déjà pris fait apparaître « (2) ». */
function dossierDeSortie(agentId: string, archiveRelative: string): { abs: string; relatif: string } {
  const abs = resolveDataPath(agentId, archiveRelative);
  const ext = formatDeFichier(basename(abs));
  const base = ext ? basename(abs).slice(0, -ext.length) : basename(abs);
  const parent = dirname(abs);
  let nom = base || "archive";
  for (let n = 2; existsSync(join(parent, nom)); n++) nom = `${base} (${n})`;
  const racine = agentDataDir(agentId);
  const complet = join(parent, nom);
  // relative(), not a slice: the explorer's root is "/", which ends with its separator.
  const relatif = relative(racine, complet).split(sep).join("/");
  return { abs: complet, relatif };
}

/**
 * Vérifie qu'une entrée d'archive reste sous `racine`.
 *
 * `join` normalise les « .. » ; il reste à constater que le résultat n'est pas
 * sorti. Un nom absolu (« /etc/passwd ») ne peut pas non plus servir d'ancre :
 * `join` ne l'interprète jamais comme telle.
 */
function cheminSur(racine: string, entree: string): string {
  if (entree.includes("\0")) throw new ArchiveError(t("data.archive.entry.invalidName"));
  /* Un nom ABSOLU est refusé, pas ré-ancré. `join` le rendrait inoffensif —
     « /tmp/x » deviendrait « <sortie>/tmp/x » — mais l'utilisateur se
     retrouverait avec un dossier « tmp » qu'il n'a jamais demandé, sans
     comprendre d'où il sort. Une archive qui nomme des chemins absolus est mal
     formée : on le dit. */
  if (entree.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entree)) {
    throw new ArchiveError(t("data.archive.refused.absolutePath", { entry: entree }));
  }
  const resolu = join(racine, entree);
  const avecSep = racine.endsWith(sep) ? racine : racine + sep;
  if (resolu !== racine && !resolu.startsWith(avecSep)) {
    throw new ArchiveError(t("data.archive.refused.escapes", { entry: entree }));
  }
  return resolu;
}

/** Extraction d'un zip, entrée par entrée — jamais `extractAllTo`, qui décide
 *  seul d'où vont les fichiers. */
function extraireZip(archiveAbs: string, sortie: string): number {
  const zip = new AdmZip(archiveAbs);
  const entrees = zip.getEntries();
  if (entrees.length > MAX_ENTREES) {
    throw new ArchiveError(t("data.archive.refused.tooManyEntries", { count: entrees.length, max: MAX_ENTREES }));
  }
  let total = 0;
  let ecrites = 0;
  for (const entree of entrees) {
    const cible = cheminSur(sortie, entree.entryName);
    if (entree.isDirectory) {
      mkdirSync(cible, { recursive: true, mode: 0o700 });
      continue;
    }
    total += entree.header.size;
    if (total > MAX_DECOMPRESSE) {
      throw new ArchiveError(t("data.archive.refused.tooLarge"));
    }
    mkdirSync(dirname(cible), { recursive: true, mode: 0o700 });
    writeFileSync(cible, entree.getData(), { mode: 0o600 });
    ecrites += 1;
  }
  return ecrites;
}

/**
 * What a tar holds, read before anything is written: `tar -tv` gives the type
 * and the size of each entry. Only files and folders are accepted — a link
 * (symbolic or hard), a device or a pipe refuses the whole archive, as an
 * entry that climbs does for a zip — and the same bounds apply as for a zip.
 */
function verifierTar(archiveAbs: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn("tar", ["-tvf", archiveAbs], {
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LC_ALL: "C" },
    });
    let reste = "";
    let entrees = 0;
    let total = 0;
    let refus: ArchiveError | null = null;
    const lire = (ligne: string): void => {
      if (!ligne || refus) return;
      entrees += 1;
      // "-rw-r--r-- user/group    1234 2026-10-05 12:00 name"
      const lu = ligne.match(/^(\S)\S*\s+\S+\s+(\d+)\s/);
      if (!lu || (lu[1] !== "-" && lu[1] !== "d")) {
        refus = new ArchiveError(t("data.archive.refused.link"));
      } else if (entrees > MAX_ENTREES) {
        refus = new ArchiveError(t("data.archive.refused.tooManyEntries", { count: entrees, max: MAX_ENTREES }));
      } else if ((total += Number(lu[2])) > MAX_DECOMPRESSE) {
        refus = new ArchiveError(t("data.archive.refused.tooLarge"));
      }
      if (refus) proc.kill("SIGKILL");
    };
    proc.stdout.on("data", (c) => {
      const lignes = (reste + String(c)).split("\n");
      reste = lignes.pop() ?? "";
      lignes.forEach(lire);
    });
    proc.on("error", () => reject(new ArchiveError(t("data.archive.tarMissing"))));
    proc.on("close", (code) => {
      lire(reste);
      if (refus) reject(refus);
      else if (code === 0) resolve();
      else reject(new ArchiveError(t("data.archive.extractFailedCode", { code: String(code) })));
    });
  });
}

/** Extraction d'un tar via l'outil du système. `tar` est présent partout où
 *  Allkin tourne ; son absence est dite plutôt que devinée. */
async function extraireTar(archiveAbs: string, sortie: string): Promise<number> {
  await verifierTar(archiveAbs);
  return new Promise((resolve, reject) => {
    mkdirSync(sortie, { recursive: true, mode: 0o700 });
    /* `-x -f`: extract from this file — tar recognises the compression by
       itself, so a plain `.tar` is read as well as a `.tar.gz`; `-C`: into
       that folder. Owner and modes of the archive are not taken.

       Et surtout : PAS de `-P`. Sans cette option, tar retire lui-même les « / »
       de tête et refuse les remontées « .. » — c'est son comportement par
       défaut, documenté, et c'est ce qui protège de la traversée. J'avais
       d'abord ajouté `--no-absolute-names` pour « le dire explicitement » :
       l'option n'existe pas, et tar échouait sur toutes les archives. Le défaut
       est ici la garantie ; ne rien passer est le geste juste. */
    const proc = spawn("tar", ["-xf", archiveAbs, "-C", sortie, "--no-same-owner", "--no-same-permissions"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let erreur = "";
    proc.stderr.on("data", (c) => (erreur += String(c)));
    proc.on("error", () =>
      reject(new ArchiveError(t("data.archive.tarMissing")))
    );
    proc.on("close", (code) => {
      if (code === 0) {
        // On compte après coup : tar ne le dit pas sans mode verbeux.
        const compter = (d: string): number =>
          readdirSync(d, { withFileTypes: true }).reduce(
            (n, e) => n + (e.isDirectory() ? compter(join(d, e.name)) : 1),
            0
          );
        resolve(compter(sortie));
        return;
      }
      const detail = erreur.trim().slice(0, 200);
      reject(
        new ArchiveError(
          detail ? t("data.archive.extractFailed", { detail }) : t("data.archive.extractFailedCode", { code: String(code) })
        )
      );
    });
  });
}

/**
 * Extrait une archive dans un dossier voisin, portant son nom.
 *
 * Jamais « à plat » dans le dossier courant : une archive qui contient
 * cinquante fichiers à sa racine les répandrait au milieu de ceux de
 * l'utilisateur, sans moyen de distinguer les siens.
 */
export async function extractArchive(agentId: string, archiveRelative: string): Promise<{ path: string; files: number }> {
  ensureAgentDataDir(agentId);
  const archiveAbs = resolveDataPath(agentId, archiveRelative);
  if (!existsSync(archiveAbs) || statSync(archiveAbs).isDirectory()) {
    throw new ArchiveError(t("data.archive.notAnArchive"));
  }
  const ext = formatDeFichier(basename(archiveAbs));
  if (!ext) throw new ArchiveError(t("data.archive.unknownArchiveFormat"));

  const sortie = dossierDeSortie(agentId, archiveRelative);
  // The folder it makes is what changes: in ~/.allkin, the normal mode, and never the event log.
  resolveDataPath(agentId, sortie.relatif, { change: "extract" });
  try {
    const files = ext === ".zip" ? extraireZip(archiveAbs, sortie.abs) : await extraireTar(archiveAbs, sortie.abs);
    if (agentId === ALLKIN_SCOPE) logAllkinChange("extract", sortie.abs, { files });
    return { path: sortie.relatif, files };
  } catch (erreur) {
    // Une extraction interrompue laisse un dossier à moitié rempli, que
    // personne ne saurait distinguer d'une extraction réussie. On l'enlève.
    rmSync(sortie.abs, { recursive: true, force: true });
    throw erreur;
  }
}
