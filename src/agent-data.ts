/**
 * Espace de travail libre par agent (~/.allkin/agents/<id>/data/) : l'agent y
 * lit/écrit/supprime sans passer par la validation de commande (contrairement
 * à run_command). Toute la logique de résolution de chemin vit ici, réutilisée
 * à la fois par l'outil MCP (agent-data-tool.ts) et les routes HTTP du
 * navigateur de fichiers web (server/http.ts) — une seule source de vérité
 * pour ne jamais laisser cette validation diverger entre les deux appelants.
 */
import { cp, lstat, readdir, rename, rm } from "node:fs/promises";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { agentDir, getAgent } from "./agents-store.js";
import { adminAvailable, adminRun } from "./allkin-admin.js";
import {
  ALLKIN_BIN,
  ALLKIN_ROOT,
  ALLKIN_SCOPE,
  allkinLocker,
  allkinRefusal,
  logAllkinChange,
  systemRefusesWriting,
  type AllkinChange,
  type AllkinEntryLock,
} from "./allkin-files.js";
import { t } from "./i18n.js";
import { ensureShareDir, isPluginShareFolder, SHARE_DIR, SHARE_SCOPE } from "./share.js";

export class DataPathError extends Error {}

/* ---- Dossiers réservés ------------------------------------------------------
   Deux sous-dossiers de data/ appartiennent à Allkin et non à l'agent :

   - Trash/  : toute suppression y déplace l'élément au lieu de l'effacer. Rien
               n'est donc perdu par mégarde — ni par l'agent, ni depuis le
               navigateur de fichiers, les deux passant par deleteDataEntry().
               Supprimer un élément DÉJÀ dans Trash/, en revanche, l'efface
               pour de bon : c'est le seul endroit où la suppression est
               définitive, et c'est ce qui empêche la corbeille de se vider
               dans elle-même indéfiniment.
   - Upload/ : point d'arrivée des fichiers déposés de l'extérieur par webhook
               (voir server/webhook.ts). Un dossier ordinaire pour l'agent, qui
               y lit, déplace et supprime comme ailleurs.

   Ni l'un ni l'autre ne peut être supprimé, déplacé ou renommé : ce sont des
   points fixes, sur lesquels le prompt système et le webhook s'appuient. */

export const TRASH_DIR_NAME = "Trash";
export const UPLOAD_DIR_NAME = "Upload";
const RESERVED_DIR_NAMES = [TRASH_DIR_NAME, UPLOAD_DIR_NAME];

export interface DataEntry {
  name: string;
  type: "file" | "dir";
  size: number;
  createdAt: string;
  modifiedAt: string;
  /** On the machine (ALLKIN_SCOPE): what keeps the item out of reach, or
   *  "noRead" when the system refuses to read it (allkin-files.ts). */
  lock?: AllkinEntryLock;
  /** On the machine, where "Edit as root" is possible: a file the system does
   *  not let Allkin's user write (allkin-admin.ts). */
  noWrite?: true;
}

const MAX_READ_CHARS = 100_000;

export function agentDataDir(agentId: string): string {
  // The shared folder is handled as a data/ of its own (see share.ts), and so
  // is the whole file system, by the explorer in normal mode (allkin-files.ts).
  if (agentId === SHARE_SCOPE) return SHARE_DIR;
  if (agentId === ALLKIN_SCOPE) return ALLKIN_ROOT;
  // A plugin's agent may work in a folder that outlives it (AgentMeta.dataDir).
  return getAgent(agentId)?.dataDir ?? join(agentDir(agentId), "data");
}

export function ensureAgentDataDir(agentId: string): string {
  // The shared folder has a bin, no Upload/. The file system is there; the
  // explorer's bin, ~/.allkin/Trash/, is made by its first deletion.
  if (agentId === SHARE_SCOPE) return ensureShareDir();
  if (agentId === ALLKIN_SCOPE) return ALLKIN_ROOT;
  const dir = agentDataDir(agentId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Créés ici plutôt qu'à la création de l'agent : toute opération sur data/
  // passe par cette fonction, les agents déjà existants les obtiennent donc
  // sans migration dédiée.
  for (const reserved of RESERVED_DIR_NAMES) {
    mkdirSync(join(dir, reserved), { recursive: true, mode: 0o700 });
  }
  return dir;
}

export function agentTrashDir(agentId: string): string {
  // The explorer's bin is not at the root of what it shows (the file system).
  if (agentId === ALLKIN_SCOPE) return ALLKIN_BIN;
  return join(agentDataDir(agentId), TRASH_DIR_NAME);
}

/** The bin, as a path relative to the root of its folder. */
export function trashRelativePath(agentId: string): string {
  return relative(agentDataDir(agentId), agentTrashDir(agentId)).split(sep).join("/");
}

export function agentUploadDir(agentId: string): string {
  return join(agentDataDir(agentId), UPLOAD_DIR_NAME);
}

/** Segments du chemin d'un élément relativement à la racine de data/ (tableau
 *  vide pour la racine elle-même). `absolutePath` doit déjà être passé par
 *  resolveDataPath — c'est lui qui garantit qu'on est bien sous la racine. */
function dataSegments(agentId: string, absolutePath: string): string[] {
  const root = agentDataDir(agentId);
  if (absolutePath === root) return [];
  // The root of the file system ends with its separator already.
  return absolutePath.slice(root.endsWith(sep) ? root.length : root.length + 1).split(sep);
}

function reservedRootName(agentId: string, absolutePath: string): string | undefined {
  // The explorer's bin stays where it is, deep in the file system.
  if (agentId === ALLKIN_SCOPE) return absolutePath === agentTrashDir(agentId) ? TRASH_DIR_NAME : undefined;
  const segments = dataSegments(agentId, absolutePath);
  if (segments.length !== 1) return undefined;
  if (agentId === SHARE_SCOPE) return segments[0] === TRASH_DIR_NAME ? segments[0] : undefined;
  return RESERVED_DIR_NAMES.includes(segments[0]) ? segments[0] : undefined;
}

/** In the shared folder, the folder of an installed plugin stays where the
 *  plugin expects it: its content changes, the folder itself does not go. */
function assertNotPluginShareFolder(agentId: string, absolutePath: string): void {
  if (agentId !== SHARE_SCOPE) return;
  const segments = dataSegments(agentId, absolutePath);
  if (segments.length === 1 && isPluginShareFolder(segments[0]!)) {
    throw new DataPathError(t("data.files.delete.pluginShare", { name: segments[0]! }));
  }
}

function isInsideTrash(agentId: string, absolutePath: string): boolean {
  if (agentId === ALLKIN_SCOPE) return absolutePath.startsWith(agentTrashDir(agentId) + sep);
  return dataSegments(agentId, absolutePath)[0] === TRASH_DIR_NAME;
}

/**
 * Nom libre dans `dir` à partir de `name`, en suffixant « (2) », « (3) »… avant
 * l'extension. Deux suppressions successives d'un même `notes.md` doivent
 * toutes deux se retrouver dans la corbeille : écraser la première reviendrait
 * à perdre ce qu'on prétend justement conserver.
 */
function freeName(dir: string, name: string, keepExtension: boolean): string {
  if (!existsSync(join(dir, name))) return name;
  const ext = keepExtension ? extname(name) : "";
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!existsSync(join(dir, candidate))) return candidate;
  }
}

/**
 * Résout un chemin relatif fourni par l'agent/le client web à l'intérieur du
 * data/ de cet agent. `path.join` normalise déjà les segments ".." dans le
 * résultat ; on vérifie ensuite que le chemin obtenu reste bien sous la racine
 * — ce qui bloque aussi bien la traversée ("../../etc/passwd") qu'un chemin
 * absolu fourni tel quel (join ne l'interprète jamais comme une ancre système).
 *
 * Then the same question is asked of the disk: a name that stays under data/
 * may go through a link that leaves it (left there by an extracted archive, an
 * imported agent, an administrator agent). The folder the path lands in is
 * resolved, links followed, and must still be under the root; so must the
 * target of the entry itself when it is a link.
 *
 * `entry`: the caller acts on the entry itself and never on what it points to
 * (deleting, moving) — a link that leads outside can then be named, which is
 * the only way to get rid of it.
 *
 * In the explorer's scope (ALLKIN_SCOPE, the whole file system), the path is
 * also asked what it may be used for (allkinRefusal, allkin-files.ts):
 * `change` names what the caller changes there — a change needs the normal
 * mode of the explorer, and a refused one is written in the journal —,
 * `names` says it only reads names and sizes, `whole` that it takes the item
 * with all it holds (a copy, an archive, a move, a deletion).
 */
export function resolveDataPath(
  agentId: string,
  relativePath: string,
  {
    entry = false,
    change,
    names = false,
    whole = false,
  }: { entry?: boolean; change?: AllkinChange; names?: boolean; whole?: boolean } = {},
): string {
  const root = agentDataDir(agentId);
  const cleaned = (relativePath ?? "").trim();
  if (cleaned.includes("\0")) throw new DataPathError(t("data.files.invalidPath"));

  const resolved = join(root, cleaned);
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new DataPathError(t("data.files.outsideData", { path: relativePath }));
  }
  if (resolved !== root && existsSync(root)) {
    const realRoot = realpathSync(root);
    // The root of the file system ends with its separator already.
    const inside = (path: string): boolean => path === realRoot || path.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep);
    // The nearest folder that exists: what is not created yet cannot be a link.
    let parent = dirname(resolved);
    while (parent.length > root.length && !existsSync(parent)) parent = dirname(parent);
    let stays = inside(realpathSync(parent));
    if (stays && !entry) {
      try {
        if (lstatSync(resolved).isSymbolicLink()) stays = inside(realpathSync(resolved));
      } catch {
        // Nothing there yet, or a link to nothing: nothing to follow.
      }
    }
    if (!stays) throw new DataPathError(t("data.files.outsideData", { path: relativePath }));
  }
  if (agentId === ALLKIN_SCOPE) {
    const refused = allkinRefusal(resolved, { entry, change, names, whole });
    if (refused) throw new DataPathError(refused);
  }
  return resolved;
}

/** What an error of the disk says to the user: a refusal of the system in
 *  their words, anything else as it came. */
export function dataErrorText(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "EACCES" || code === "EPERM") return t("data.files.noAccess");
  if (code === "EROFS") return t("data.files.readOnlyDisk");
  // "Edit as root" (allkin-admin.ts): sudo refused, or not a file.
  if (code === "ENOSUDO") return t("data.allkin.noRoot");
  if (code === "ESPECIAL") return t("data.allkin.special");
  return error instanceof Error ? error.message : String(error);
}

/** A refusal of the system, which root does not get. */
export function isSystemRefusal(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EACCES" || code === "EPERM";
}

/* ---- "Edit as root" (2026-10-20) -------------------------------------------
   One file of the machine, read and saved as root through sudo, when the user
   asks for it (allkin-admin.ts). Root sees into folders Allkin's user may not
   enter, where a link could lead to a secret: what root works on is the place
   root sees, asked again what it may be used for. */

/** Where root reads or writes a file of the machine — the place root sees,
 *  links followed —, asked again what it may be used for (allkinRefusal). */
export async function adminPlace(absolute: string, { change }: { change?: AllkinChange } = {}): Promise<string> {
  const place = await adminRun<string>("place", [absolute]);
  const refused = allkinRefusal(place, { change, entry: true });
  if (refused) throw new DataPathError(refused);
  return place;
}

/** Saves a file of the machine opened as root: as Allkin's user where the
 *  system lets it, as root where it refuses. Answers when it was written. */
export async function writeMachineFileAsRoot(relativePath: string, content: string): Promise<string> {
  let written = false;
  try {
    writeDataFile(ALLKIN_SCOPE, relativePath, content);
    written = true;
  } catch (error) {
    if (!isSystemRefusal(error)) throw error;
  }
  if (written) return statSync(resolveDataPath(ALLKIN_SCOPE, relativePath)).mtime.toISOString();
  const filePath = resolveDataPath(ALLKIN_SCOPE, relativePath, { change: "write" });
  const place = await adminPlace(filePath, { change: "write" });
  const { mtime } = await adminRun<{ mtime: string }>("write", [place], content);
  logAllkinChange("write", place, { root: true });
  return mtime;
}

export function listDataEntries(agentId: string, relativePath = ""): DataEntry[] {
  ensureAgentDataDir(agentId);
  const dirPath = resolveDataPath(agentId, relativePath, { names: true });

  let stat;
  try {
    stat = statSync(dirPath);
  } catch {
    throw new DataPathError(t("data.files.folderNotFound"));
  }
  if (!stat.isDirectory()) throw new DataPathError(t("data.files.notAFolder"));

  let found;
  try {
    found = readdirSync(dirPath, { withFileTypes: true });
  } catch (error) {
    throw new DataPathError(dataErrorText(error));
  }
  // In the explorer, the lock of each item; the places out of reach read once.
  const lockOf = agentId === ALLKIN_SCOPE ? allkinLocker() : null;
  // Where "Edit as root" is possible, the files it would open for writing.
  const rootWrites = agentId === ALLKIN_SCOPE && adminAvailable();
  return found
    .flatMap((entry): DataEntry[] => {
      const path = join(dirPath, entry.name);
      // A link to nothing is listed as itself, so that it can be deleted; an
      // item gone since the folder was read is not listed.
      let entryStat;
      try {
        entryStat = statSync(path);
      } catch {
        try {
          entryStat = lstatSync(path);
        } catch {
          return [];
        }
      }
      // A link to a folder is a folder (/bin, /var/run on the machine).
      const isDir = entryStat.isDirectory();
      const lock = lockOf?.(path, isDir) ?? null;
      const noWrite = rootWrites && !isDir && !lock && systemRefusesWriting(path);
      return [
        {
          name: entry.name,
          type: isDir ? "dir" : "file",
          size: entryStat.size,
          createdAt: entryStat.birthtime.toISOString(),
          modifiedAt: entryStat.mtime.toISOString(),
          ...(lock ? { lock } : {}),
          ...(noWrite ? { noWrite: true as const } : {}),
        },
      ];
    })
    .sort((a, b) => (a.type !== b.type ? (a.type === "dir" ? -1 : 1) : a.name.localeCompare(b.name)));
}

/** A recently created or changed file or folder of the agent's data. */
export interface RecentDataEntry {
  path: string;
  name: string;
  type: "file" | "dir";
  modifiedAt: string;
}

const RECENT_WALK_DEPTH = 4;
const RECENT_WALK_CAP = 4000;

/**
 * The files and folders touched last (2026-10-14, the profile's card): the
 * data folder walked a few levels down, the trash, the uploads and hidden
 * entries left out, the newest first. Bounded, so a huge folder costs a
 * bounded walk.
 */
export function recentDataEntries(agentId: string, limit = 8): RecentDataEntry[] {
  const root = ensureAgentDataDir(agentId);
  const found: RecentDataEntry[] = [];
  let seen = 0;
  const walk = (dir: string, relative: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen++ > RECENT_WALK_CAP) return;
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      if (!relative && (RESERVED_DIR_NAMES as readonly string[]).includes(entry.name)) continue;
      const full = join(dir, entry.name);
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      found.push({ path, name: entry.name, type: entry.isDirectory() ? "dir" : "file", modifiedAt: stat.mtime.toISOString() });
      if (entry.isDirectory() && depth < RECENT_WALK_DEPTH) walk(full, path, depth + 1);
    }
  };
  walk(root, "", 1);
  return found.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, limit);
}

export function readDataFile(agentId: string, relativePath: string): string {
  const filePath = resolveDataPath(agentId, relativePath);

  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    throw new DataPathError(t("data.files.fileNotFound"));
  }
  if (!stat.isFile()) throw new DataPathError(t("data.files.notAFile"));

  const buffer = readFileSync(filePath);
  if (buffer.includes(0)) {
    return `[Fichier binaire (${buffer.length} octets) — non lisible tel quel. Utilise le navigateur de fichiers web pour le consulter.]`;
  }

  const text = buffer.toString("utf-8");
  if (text.length > MAX_READ_CHARS) {
    return `${text.slice(0, MAX_READ_CHARS)}\n\n[... tronqué, ${text.length} caractères au total ...]`;
  }
  return text;
}

export function writeDataFile(agentId: string, relativePath: string, content: string): void {
  const filePath = resolveDataPath(agentId, relativePath, { change: "write" });
  if (filePath === agentDataDir(agentId)) {
    throw new DataPathError(t("data.files.fileNameRequired"));
  }
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, content, { mode: 0o600 });
  if (agentId === ALLKIN_SCOPE) logAllkinChange("write", filePath);
}

/**
 * Remplace une portion précise d'un fichier, sans le réécrire en entier.
 *
 * writeDataFile écrase tout : pour changer une ligne dans un fichier de mille,
 * l'agent devait le relire, le recomposer et le renvoyer complet — coûteux en
 * tokens, et une occasion de perdre le reste du fichier en cours de route.
 *
 * L'ancien texte doit apparaître **exactement une fois**. Zéro occurrence, et
 * la modification ne veut rien dire ; plusieurs, et on ne sait pas laquelle
 * l'agent visait — dans les deux cas on refuse plutôt que de deviner, et le
 * message dit ce qu'il faut faire (élargir l'extrait pour le rendre unique).
 */
export function editDataFile(agentId: string, relativePath: string, oldText: string, newText: string): number {
  const filePath = resolveDataPath(agentId, relativePath, { change: "write" });

  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    throw new DataPathError(t("data.files.fileNotFound"));
  }
  if (!stat.isFile()) throw new DataPathError(t("data.files.notAFile"));
  if (oldText === "") throw new DataPathError(t("data.files.edit.emptyOldText"));
  if (oldText === newText) throw new DataPathError(t("data.files.edit.sameText"));

  const buffer = readFileSync(filePath);
  if (buffer.includes(0)) throw new DataPathError(t("data.files.edit.binary"));
  const text = buffer.toString("utf-8");

  const first = text.indexOf(oldText);
  if (first === -1) throw new DataPathError(t("data.files.edit.textNotFound"));
  if (text.indexOf(oldText, first + 1) !== -1) {
    const total = text.split(oldText).length - 1;
    throw new DataPathError(t("data.files.edit.ambiguous", { count: total }));
  }

  const updated = text.slice(0, first) + newText + text.slice(first + oldText.length);
  writeFileSync(filePath, updated, { mode: 0o600 });
  // Numéro de ligne du remplacement : de quoi situer la modification dans la
  // réponse rendue à l'agent, sans qu'il ait à relire le fichier pour vérifier.
  return text.slice(0, first).split("\n").length;
}

export interface DataSearchHit {
  path: string;
  line: number;
  text: string;
}

/** Au-delà, on rend la main : une recherche qui ramène tout le dossier
 *  n'apprend rien à l'agent et lui coûte son contexte. */
const MAX_SEARCH_HITS = 100;
/** Les fichiers plus gros ne sont pas fouillés : ce sont des données, pas du
 *  texte qu'on relit. Le message de retour le dit, plutôt que de les ignorer
 *  en silence. */
const MAX_SEARCH_FILE_BYTES = 2_000_000;
const MAX_SEARCH_LINE_CHARS = 300;

/**
 * Cherche un texte dans les fichiers de data/, récursivement.
 *
 * Le manque le plus criant de la boîte à outils : sans ça, un agent qui a
 * accumulé cinquante fichiers ne peut retrouver une information qu'en les
 * relisant un par un. Recherche littérale et insensible à la casse — pas
 * d'expression régulière : la syntaxe se discute, l'échappement se rate, et
 * chercher un bout de texte couvre le besoin réel.
 */
export function searchDataFiles(
  agentId: string,
  query: string,
  relativePath = ""
): { hits: DataSearchHit[]; truncated: boolean; skipped: string[] } {
  ensureAgentDataDir(agentId);
  const needle = query.trim();
  if (!needle) throw new DataPathError(t("data.files.search.emptyNeedle"));

  const root = agentDataDir(agentId);
  const start = resolveDataPath(agentId, relativePath);
  const lower = needle.toLowerCase();
  const hits: DataSearchHit[] = [];
  const skipped: string[] = [];
  let truncated = false;

  const walk = (dir: string): void => {
    if (truncated) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      const full = join(dir, entry.name);
      const relative = full.slice(root.length + 1);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;

      let size = 0;
      try {
        size = statSync(full).size;
      } catch {
        continue;
      }
      if (size > MAX_SEARCH_FILE_BYTES) {
        skipped.push(relative);
        continue;
      }

      let buffer;
      try {
        buffer = readFileSync(full);
      } catch {
        continue;
      }
      if (buffer.includes(0)) continue; // binaire

      const lines = buffer.toString("utf-8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!line.toLowerCase().includes(lower)) continue;
        if (hits.length >= MAX_SEARCH_HITS) {
          truncated = true;
          return;
        }
        const trimmed = line.trim();
        hits.push({
          path: relative,
          line: i + 1,
          text: trimmed.length > MAX_SEARCH_LINE_CHARS ? `${trimmed.slice(0, MAX_SEARCH_LINE_CHARS)}…` : trimmed,
        });
      }
    }
  };

  let stat;
  try {
    stat = statSync(start);
  } catch {
    throw new DataPathError(t("data.files.folderNotFound"));
  }
  if (!stat.isDirectory()) throw new DataPathError(t("data.files.notAFolder"));
  walk(start);

  return { hits, truncated, skipped };
}

/**
 * Supprime au sens de l'utilisateur : l'élément part dans Trash/ et reste
 * récupérable (le remettre en place = un simple déplacement, moveDataEntry).
 * Depuis Trash/, en revanche, la suppression est définitive — c'est le seul
 * endroit où quelque chose disparaît vraiment.
 *
 * What deleting an item means, its guards passed: erasing it (it is in the
 * bin already), or moving it to the bin under a free name.
 */
function planDeletion(agentId: string, relativePath: string): { targetPath: string; binPath: string | null } {
  ensureAgentDataDir(agentId);
  const root = agentDataDir(agentId);
  const targetPath = resolveDataPath(agentId, relativePath, { entry: true, change: "delete", whole: true });
  if (targetPath === root) {
    throw new DataPathError(
      t(agentId === SHARE_SCOPE ? "data.files.delete.shareRoot" : agentId === ALLKIN_SCOPE ? "data.allkin.deleteRoot" : "data.files.delete.root"),
    );
  }
  const reserved = reservedRootName(agentId, targetPath);
  if (reserved) throw new DataPathError(t("data.files.delete.reserved", { name: reserved }));
  assertNotPluginShareFolder(agentId, targetPath);
  // lstat: a link to nothing is there all the same, and can be deleted.
  let entryStat;
  try {
    entryStat = lstatSync(targetPath);
  } catch {
    throw new DataPathError(t("data.files.pathNotFound"));
  }
  if (isInsideTrash(agentId, targetPath)) return { targetPath, binPath: null };

  const trash = agentTrashDir(agentId);
  // The explorer's bin is made by its first deletion.
  mkdirSync(trash, { recursive: true, mode: 0o700 });
  // lstat: a link is moved to the bin as the entry it is, whatever it points to.
  const name = freeName(trash, basename(targetPath), !entryStat.isDirectory());
  return { targetPath, binPath: join(trash, name) };
}

function logDeletion(agentId: string, targetPath: string, binPath: string | null): void {
  if (agentId !== ALLKIN_SCOPE) return;
  if (binPath) logAllkinChange("bin", targetPath, { binned: binPath });
  else logAllkinChange("erase", targetPath);
}

export function deleteDataEntry(agentId: string, relativePath: string): void {
  const { targetPath, binPath } = planDeletion(agentId, relativePath);
  if (binPath) renameSync(targetPath, binPath);
  else rmSync(targetPath, { recursive: true, force: true });
  logDeletion(agentId, targetPath, binPath);
}

/**
 * The same, for the routes of the interface: in the explorer an item may sit
 * on another disk than the bin, where it cannot be renamed into it — it is
 * then copied into the bin and removed, without holding the server up for
 * the time of the copy.
 */
export async function deleteDataEntryAsync(agentId: string, relativePath: string): Promise<void> {
  const { targetPath, binPath } = planDeletion(agentId, relativePath);
  if (!binPath) {
    await rm(targetPath, { recursive: true, force: true });
  } else {
    try {
      await rename(targetPath, binPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      await cp(targetPath, binPath, { recursive: true, errorOnExist: true, verbatimSymlinks: true });
      await rm(targetPath, { recursive: true, force: true });
    }
  }
  logDeletion(agentId, targetPath, binPath);
}

/** Vide Trash/ d'un coup, définitivement. Le dossier lui-même survit : il doit
 *  rester présent, la suppression suivante y écrit sans le recréer. */
export function emptyTrash(agentId: string): number {
  ensureAgentDataDir(agentId);
  const trash = resolveDataPath(agentId, trashRelativePath(agentId), { change: "empty" });
  // The explorer has no bin until its first deletion.
  if (!existsSync(trash)) return 0;
  const entries = readdirSync(trash);
  for (const entry of entries) rmSync(join(trash, entry), { recursive: true, force: true });
  if (agentId === ALLKIN_SCOPE && entries.length) logAllkinChange("empty", trash, { items: entries.length });
  return entries.length;
}

/** Version groupée de deleteDataEntry — donc à la corbeille, elle aussi.
 *  N'interrompt pas au premier échec, pour qu'une seule ligne invalide dans
 *  une sélection ne bloque pas la suppression du reste. */
export async function deleteDataEntries(agentId: string, relativePaths: string[]): Promise<{ deleted: string[]; errors: Record<string, string> }> {
  const deleted: string[] = [];
  const errors: Record<string, string> = {};
  for (const path of relativePaths) {
    try {
      await deleteDataEntryAsync(agentId, path);
      deleted.push(path);
    } catch (error) {
      errors[path] = dataErrorText(error);
    }
  }
  return { deleted, errors };
}

export function createDataDir(agentId: string, relativePath: string): void {
  const root = ensureAgentDataDir(agentId);
  const dirPath = resolveDataPath(agentId, relativePath, { change: "mkdir" });
  if (dirPath === root) throw new DataPathError(t("data.files.folderNameRequired"));
  if (existsSync(dirPath)) throw new DataPathError(t("data.files.alreadyExists"));
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (agentId === ALLKIN_SCOPE) logAllkinChange("mkdir", dirPath);
}

/** Résout deux chemins (source + destination) pour une copie/déplacement,
 *  avec les garanties communes aux deux : source existante, destination libre
 *  — un renameSync/cpSync écraserait sinon silencieusement une destination déjà
 *  occupée. */
function resolveMoveOrCopy(agentId: string, fromRelative: string, toRelative: string, mode: "copy" | "move"): { from: string; to: string } {
  const root = ensureAgentDataDir(agentId);
  // A copy only reads its source; a move changes it. Both take it whole.
  const from = resolveDataPath(agentId, fromRelative, mode === "move" ? { change: "move", whole: true } : { whole: true });
  const to = resolveDataPath(agentId, toRelative, { change: mode });
  if (from === root) throw new DataPathError(t("data.files.move.root"));
  const reserved = reservedRootName(agentId, from);
  if (reserved) throw new DataPathError(t("data.files.move.reserved", { name: reserved }));
  assertNotPluginShareFolder(agentId, from);
  if (!existsSync(from)) throw new DataPathError(t("data.files.move.sourceNotFound"));
  if (existsSync(to)) throw new DataPathError(t("data.files.alreadyExists"));
  return { from, to };
}

/**
 * Copie, en ASYNCHRONE — et c'est le point.
 *
 * `cpSync` bloque la boucle d'événements le temps de la copie : dupliquer un
 * dossier de quelques gigaoctets figeait tout le serveur, agents compris, sans
 * que rien ne l'explique. Personne ne s'en apercevait tant que data/ ne
 * contenait que des notes ; un explorateur avec copier-coller invite justement
 * à y déplacer des volumes.
 *
 * Le déplacement, lui, reste synchrone : `renameSync` sur le même système de
 * fichiers ne recopie rien, c'est une écriture d'entrée de répertoire.
 */
export async function copyDataEntry(agentId: string, fromRelative: string, toRelative: string): Promise<void> {
  const { from, to } = resolveMoveOrCopy(agentId, fromRelative, toRelative, "copy");
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  await cp(from, to, { recursive: true, errorOnExist: true });
  if (agentId === ALLKIN_SCOPE) logAllkinChange("copy", to, { from });
}

export function moveDataEntry(agentId: string, fromRelative: string, toRelative: string): void {
  const { from, to } = resolveMoveOrCopy(agentId, fromRelative, toRelative, "move");
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  renameSync(from, to);
  if (agentId === ALLKIN_SCOPE) logAllkinChange("move", to, { from });
}

/**
 * Copy or move from the folder of one scope to another — an agent's data/ to
 * the shared folder, and back. Same guarantees as within one folder: the
 * source exists and is not a fixed folder, the destination is free.
 */
export async function transferDataEntry(
  fromAgentId: string,
  fromRelative: string,
  toAgentId: string,
  toRelative: string,
  mode: "copy" | "move"
): Promise<void> {
  if (fromAgentId === toAgentId) {
    if (mode === "copy") await copyDataEntry(fromAgentId, fromRelative, toRelative);
    else moveDataEntry(fromAgentId, fromRelative, toRelative);
    return;
  }
  const fromRoot = ensureAgentDataDir(fromAgentId);
  ensureAgentDataDir(toAgentId);
  const from = resolveDataPath(fromAgentId, fromRelative, mode === "move" ? { change: "move", whole: true } : { whole: true });
  const to = resolveDataPath(toAgentId, toRelative, { change: mode });
  if (from === fromRoot) throw new DataPathError(t("data.files.move.root"));
  if (mode === "move") {
    const reserved = reservedRootName(fromAgentId, from);
    if (reserved) throw new DataPathError(t("data.files.move.reserved", { name: reserved }));
    assertNotPluginShareFolder(fromAgentId, from);
  }
  if (!existsSync(from)) throw new DataPathError(t("data.files.move.sourceNotFound"));
  if (existsSync(to)) throw new DataPathError(t("data.files.alreadyExists"));
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  await cp(from, to, { recursive: true, errorOnExist: true });
  if (mode === "move") rmSync(from, { recursive: true, force: true });
  // In the journal when ~/.allkin changed: what came in, or what left it.
  if (toAgentId === ALLKIN_SCOPE) logAllkinChange(mode, to, { from: fromRelative, fromScope: fromAgentId });
  else if (fromAgentId === ALLKIN_SCOPE && mode === "move") logAllkinChange("move", from, { to: toRelative, toScope: toAgentId });
}

/**
 * Dépose un fichier venu de l'extérieur dans Upload/ (webhook — voir
 * server/webhook.ts). Le nom proposé par l'expéditeur n'est jamais un chemin :
 * on n'en garde que le dernier segment, débarrassé de tout ce qui pourrait le
 * faire sortir du dossier, et on ne remplace jamais un fichier déjà là.
 * Retourne le chemin relatif à data/, celui que l'agent utilisera.
 */
export function saveUploadedFile(agentId: string, proposedName: string, content: Buffer): string {
  const target = reserveUploadPath(agentId, proposedName);
  writeFileSync(target.absolutePath, content, { mode: 0o600 });
  return target.relativePath;
}

/** Réserve une place dans Upload/ sans rien y écrire : pour les dépôts en
 *  streaming, qui écrivent le fichier eux-mêmes (multer) plutôt que de le
 *  garder en mémoire. */
export function reserveUploadPath(agentId: string, proposedName: string): { absolutePath: string; relativePath: string } {
  const name = reserveUploadName(agentId, proposedName);
  return { absolutePath: join(agentUploadDir(agentId), name), relativePath: `${UPLOAD_DIR_NAME}/${name}` };
}

/** Nom de fichier libre dans Upload/, assaini et sans collision. Crée le
 *  dossier au passage : l'appelant écrira dedans juste après. */
export function reserveUploadName(agentId: string, proposedName: string): string {
  ensureAgentDataDir(agentId);
  return freeName(agentUploadDir(agentId), safeUploadName(proposedName), true);
}

/** Nom de fichier utilisable tel quel : dernier segment, sans séparateur, sans
 *  octet nul, sans point initial (un « .bashrc » déposé par un inconnu n'a
 *  aucune raison de ressembler à un fichier caché), borné en longueur. */
export function safeUploadName(proposedName: string): string {
  const cleaned = basename((proposedName ?? "").replace(/\\/g, "/").trim())
    .replace(/[\0/]/g, "")
    .replace(/^\.+/, "")
    .slice(0, 120)
    .trim();
  return cleaned || `fichier-${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

/**
 * Écrit un fichier déposé, à un chemin RELATIF qui peut contenir des dossiers.
 *
 * C'est ce qui rend possible le dépôt d'un dossier entier depuis l'explorateur
 * du système : le navigateur ne sait rendre qu'une liste plate de fichiers,
 * chacun accompagné de son chemin dans l'arborescence d'origine. On recrée
 * l'arbre ici, segment par segment.
 *
 * Chaque segment est assaini par le même filtre que les noms d'un dépôt simple
 * — pas de séparateur clandestin, pas d'octet nul, pas de point initial — et le
 * chemin obtenu repasse par resolveDataPath, qui garantit qu'on reste sous
 * data/. Les deux ensemble : le premier empêche d'inventer des segments, le
 * second empêche d'en sortir.
 *
 * Rien n'est écrasé : un fichier déjà présent fait apparaître « (2) » à côté,
 * comme partout ailleurs dans data/. Un dépôt ne détruit pas ce qui existe.
 */
/**
 * Valide un chemin de dépôt et rend ses segments assainis.
 *
 * Partagé par le dépôt d'un fichier et par la création d'un dossier vide : les
 * deux arrivent du navigateur, donc avec la même exigence de méfiance, et il
 * n'y a aucune raison qu'ils refusent des choses différentes.
 */
function segmentsDeDepot(agentId: string, relativePath: string): { segments: string[]; cible: string } {
  const donne = (relativePath ?? "").replace(/\\/g, "/");
  // Un chemin absolu ou remontant est REFUSÉ, pas rafistolé. L'assainissement
  // de chaque segment le rendait inoffensif mais illisible : « ../../x.txt »
  // devenait deux dossiers horodatés imbriqués, que personne n'avait demandés
  // et que personne ne comprendrait en les trouvant. Un navigateur ne produit
  // jamais ces formes ; les voir signale une erreur, et une erreur se dit.
  if (donne.startsWith("/")) throw new DataPathError(t("data.files.upload.absolutePath"));
  const brut = donne.split("/").filter(Boolean);
  if (brut.length === 0) throw new DataPathError(t("data.files.upload.emptyPath"));
  if (brut.some((s) => s === "." || s === "..")) {
    throw new DataPathError(t("data.files.upload.escapes", { path: relativePath }));
  }

  const segments = brut.map(safeUploadName);
  const cible = resolveDataPath(agentId, segments.join("/"), { change: "upload" });
  // La corbeille n'est pas une destination : y déposer reviendrait à ranger
  // quelque chose dans ce qu'on s'apprête à vider.
  if (isInsideTrash(agentId, cible)) throw new DataPathError(t("data.files.upload.trash"));
  if (reservedRootName(agentId, cible)) throw new DataPathError(t("data.files.upload.reservedName"));
  return { segments, cible };
}

/**
 * Crée un dossier déposé, sans se plaindre s'il existe déjà.
 *
 * Un dossier VIDE n'a aucun fichier pour le faire naître : sans cette fonction,
 * il disparaissait du dépôt. C'était une erreur de jugement de ma part —
 * l'intention n'a rien à deviner, l'utilisateur a déposé l'arborescence qu'il
 * voulait, squelette compris. Un plan de classement se prépare souvent vide.
 *
 * Idempotent, contrairement à createDataDir : un dépôt crée les mêmes dossiers
 * plusieurs fois (une fois par branche), et échouer sur le deuxième passage
 * n'aiderait personne.
 */
export function createUploadDir(agentId: string, relativePath: string): string {
  ensureAgentDataDir(agentId);
  const { segments, cible } = segmentsDeDepot(agentId, relativePath);
  const existed = existsSync(cible);
  mkdirSync(cible, { recursive: true, mode: 0o700 });
  if (agentId === ALLKIN_SCOPE && !existed) logAllkinChange("mkdir", cible);
  return segments.join("/");
}

export function saveDataUpload(agentId: string, relativePath: string, content: Buffer): string {
  ensureAgentDataDir(agentId);
  const donne = (relativePath ?? "").replace(/\\/g, "/");
  // Un chemin absolu ou remontant est REFUSÉ, pas rafistolé. L'assainissement
  // de chaque segment le rendait inoffensif mais illisible : « ../../x.txt »
  // devenait deux dossiers horodatés imbriqués, que personne n'avait demandés
  // et que personne ne comprendrait en les trouvant. Un navigateur ne produit
  // jamais ces formes ; les voir signale une erreur, et une erreur se dit.
  const { segments } = segmentsDeDepot(agentId, donne);
  const dossiers = segments.slice(0, -1);
  const dossierCible = resolveDataPath(agentId, dossiers.join("/"), { change: "upload" });
  mkdirSync(dossierCible, { recursive: true, mode: 0o700 });

  const nom = freeName(dossierCible, segments[segments.length - 1], true);
  writeFileSync(join(dossierCible, nom), content, { mode: 0o600 });
  // One line per folder: the files of an upload into the same place add up.
  if (agentId === ALLKIN_SCOPE) logAllkinChange("upload", dossierCible, { name: nom });
  return [...dossiers, nom].join("/");
}

/**
 * Ce que pèse un élément, et ce qu'il contient.
 *
 * Un fichier connaît sa taille : `stat` suffit. Un DOSSIER, non — il faut le
 * parcourir. C'est ce que l'explorateur affiche « — » dans la colonne Taille,
 * faute d'avoir jamais fait ce calcul.
 *
 * Deux précautions, pour que ce parcours ne devienne pas un problème à lui
 * seul :
 *
 *   · ASYNCHRONE. Un `readdirSync` récursif sur une grosse arborescence fige la
 *     boucle d'événements, donc le serveur entier — la leçon de `cpSync`.
 *
 *   · BORNÉ. Au-delà de MAX_PARCOURS entrées, on s'arrête et on le dit
 *     (`partiel`). Mieux vaut annoncer « plus de 50 000 éléments » que faire
 *     attendre trente secondes pour un chiffre exact que personne ne lira.
 *
 * Les liens symboliques sont comptés comme des entrées mais jamais suivis :
 * les suivre ferait boucler sur un lien circulaire, et gonflerait le total de
 * données qui ne sont pas dans ce dossier.
 */
const MAX_PARCOURS = 50_000;

export interface DataStat {
  type: "file" | "dir";
  /** Fichiers contenus (récursif). Pour un fichier : 1. */
  files: number;
  /** Sous-dossiers contenus (récursif). */
  dirs: number;
  bytes: number;
  /** Vrai si le parcours s'est arrêté à la borne : les chiffres sont des
   *  minorants, pas des totaux. */
  partiel: boolean;
}

export async function statDataEntry(agentId: string, relativePath: string): Promise<DataStat> {
  ensureAgentDataDir(agentId);
  const abs = resolveDataPath(agentId, relativePath, { names: true });
  const info = await lstat(abs);
  if (!info.isDirectory()) {
    return { type: "file", files: 1, dirs: 0, bytes: info.size, partiel: false };
  }

  let files = 0;
  let dirs = 0;
  let bytes = 0;
  let vus = 0;
  let partiel = false;

  const descendre = async (dossier: string): Promise<void> => {
    if (partiel) return;
    const entrees = await readdir(dossier, { withFileTypes: true });
    for (const entree of entrees) {
      if (++vus > MAX_PARCOURS) {
        partiel = true;
        return;
      }
      const chemin = join(dossier, entree.name);
      if (entree.isSymbolicLink()) continue;
      if (entree.isDirectory()) {
        dirs += 1;
        await descendre(chemin);
        if (partiel) return;
      } else if (entree.isFile()) {
        files += 1;
        try {
          bytes += (await lstat(chemin)).size;
        } catch {
          // Fichier disparu pendant le parcours : il ne compte pas, et ce n'est
          // pas une erreur — un dossier vivant change pendant qu'on le lit.
        }
      }
    }
  };

  await descendre(abs);
  return { type: "dir", files, dirs, bytes, partiel };
}
