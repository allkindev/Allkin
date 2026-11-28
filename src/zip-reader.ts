/**
 * Lecture d'un ZIP par accès direct, fichier par fichier — sans jamais le
 * charger en mémoire.
 *
 * adm-zip lit l'archive entière dans un Buffer : acceptable pour un modèle
 * d'agent de quelques Mo, impossible pour une sauvegarde de plusieurs Go. Ici,
 * on lit le répertoire central (à la fin du fichier), puis chaque entrée est
 * décompressée en flux, de son emplacement sur le disque vers sa destination.
 *
 * Couvre ce qu'écrit archiver (voir backup.ts) et ce que produisent les outils
 * courants : méthodes STORE et DEFLATE, extension ZIP64 (au-delà de 4 Go ou de
 * 65 535 entrées). Refuse le reste — chiffrement, autres méthodes — plutôt que
 * d'écrire des fichiers faux. Chaque fichier extrait est vérifié par son CRC32.
 */
import { createReadStream, createWriteStream, openSync, readSync, closeSync, fstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { createInflateRaw, crc32 } from "node:zlib";
import { t } from "./i18n.js";

/** The central directory of the largest backup is a few megabytes. */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;

export class ZipError extends Error {}

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
  isDirectory: boolean;
  encrypted: boolean;
  /** True when the archive was made on a Unix and the file could be run by
   *  its owner there. */
  executable: boolean;
}

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, position + done);
    if (n === 0) break;
    done += n;
  }
  return done === length ? buf : buf.subarray(0, done);
}

/** Le sommaire de l'archive : la liste de ses entrées. */
export function readZipEntries(path: string): ZipEntry[] {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    // L'enregistrement de fin fait 22 octets, plus un commentaire d'au plus 64 Ko.
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError(t("data.zip.notZip"));

    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);

    // ZIP64 : les vraies valeurs sont dans un second enregistrement de fin.
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locPos = size - tailLen + eocd - 20;
      const loc = readAt(fd, locPos, 20);
      if (loc.readUInt32LE(0) !== ZIP64_LOCATOR_SIG) throw new ZipError(t("data.zip.zip64Locator"));
      const z64Pos = Number(loc.readBigUInt64LE(8));
      const z64 = readAt(fd, z64Pos, 56);
      if (z64.readUInt32LE(0) !== ZIP64_EOCD_SIG) throw new ZipError(t("data.zip.zip64"));
      count = Number(z64.readBigUInt64LE(32));
      cdSize = Number(z64.readBigUInt64LE(40));
      cdOffset = Number(z64.readBigUInt64LE(48));
    }

    // The size comes from the archive: not a reason to allocate whatever it says.
    if (cdSize > MAX_DIRECTORY_BYTES) throw new ZipError(t("data.zip.directoryDamaged"));
    const cd = readAt(fd, cdOffset, cdSize);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== CENTRAL_SIG) throw new ZipError(t("data.zip.directoryDamaged"));
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      let compressedSize = cd.readUInt32LE(p + 20);
      let uncompressed = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let localOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nameLen);
      // Champ ZIP64 : seules les valeurs saturées y figurent, dans cet ordre.
      let e = p + 46 + nameLen;
      const extraEnd = e + extraLen;
      while (e + 4 <= extraEnd) {
        const id = cd.readUInt16LE(e);
        const len = cd.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (uncompressed === 0xffffffff) (uncompressed = Number(cd.readBigUInt64LE(q))), (q += 8);
          if (compressedSize === 0xffffffff) (compressedSize = Number(cd.readBigUInt64LE(q))), (q += 8);
          if (localOffset === 0xffffffff) localOffset = Number(cd.readBigUInt64LE(q));
        }
        e += 4 + len;
      }
      entries.push({
        name,
        method,
        crc,
        compressedSize,
        size: uncompressed,
        localHeaderOffset: localOffset,
        isDirectory: name.endsWith("/"),
        encrypted: Boolean(flags & 0x1),
        // "Version made by": its high byte names the system (3 is Unix), whose
        // file mode is the high half of the external attributes.
        executable: cd.readUInt8(p + 5) === 3 && Boolean((cd.readUInt32LE(p + 38) >>> 16) & 0o100),
      });
      p = extraEnd + commentLen;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

/** Début des données d'une entrée : après son en-tête local, de longueur variable. */
function dataOffset(path: string, entry: ZipEntry): number {
  const fd = openSync(path, "r");
  try {
    const head = readAt(fd, entry.localHeaderOffset, 30);
    if (head.readUInt32LE(0) !== LOCAL_SIG) throw new ZipError(t("data.zip.headerDamaged", { name: entry.name }));
    return entry.localHeaderOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  } finally {
    closeSync(fd);
  }
}

/** Contenu d'une petite entrée (LISEZMOI, config.json…), en mémoire. */
export async function readZipEntryText(path: string, entry: ZipEntry, maxBytes = 1024 * 1024): Promise<string> {
  if (entry.compressedSize === 0) return "";
  if (entry.size > maxBytes) throw new ZipError(t("data.zip.entryTooLarge", { name: entry.name }));
  const chunks: Buffer[] = [];
  await streamEntry(path, entry, new Transform({
    transform(chunk, _enc, cb) {
      chunks.push(chunk as Buffer);
      cb();
    },
  }));
  return Buffer.concat(chunks).toString("utf-8");
}

/** Décompresse une entrée vers un fichier, en vérifiant sa taille et son CRC. */
export async function extractZipEntry(
  path: string,
  entry: ZipEntry,
  target: string,
  options: { keepExecutable?: boolean } = {},
): Promise<void> {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  // A file is its owner's alone; one that could be run stays so when asked
  // (a restore: the launcher of an integration, a script of an agent).
  const mode = options.keepExecutable && entry.executable ? 0o700 : 0o600;
  // Rien à lire pour un fichier vide rangé tel quel : il doit juste exister.
  if (entry.compressedSize === 0) return writeFileSync(target, "", { mode });
  await streamEntry(path, entry, createWriteStream(target, { mode }));
}

async function streamEntry(path: string, entry: ZipEntry, sink: NodeJS.WritableStream): Promise<void> {
  if (entry.encrypted) throw new ZipError(t("data.zip.encrypted", { name: entry.name }));
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipError(t("data.zip.method", { name: entry.name, method: entry.method }));
  }
  const start = dataOffset(path, entry);
  const source = createReadStream(path, { start, end: start + entry.compressedSize - 1 });
  let crc = 0;
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      // Stopped as soon as it lies: a few kilobytes that unfold without end
      // would otherwise be written in full before the size is compared.
      if (size > entry.size) {
        cb(new ZipError(t("data.zip.sizeMismatch", { name: entry.name, size, expected: entry.size })));
        return;
      }
      cb(null, chunk);
    },
    flush(cb) {
      if (size !== entry.size) cb(new ZipError(t("data.zip.sizeMismatch", { name: entry.name, size, expected: entry.size })));
      else if ((crc >>> 0) !== (entry.crc >>> 0)) cb(new ZipError(t("data.zip.crc", { name: entry.name })));
      else cb();
    },
  });
  if (entry.method === 0) await pipeline(source, check, sink);
  else await pipeline(source, createInflateRaw(), check, sink);
}
