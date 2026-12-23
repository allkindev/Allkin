/**
 * What an archive holds, without extracting it (2026-12-21; in the route of
 * the machine's explorer until then): names and sizes, for the explorer and
 * for the preview of an attached file.
 *
 *  - zip and what is one (jar, Office documents…): the central directory,
 *    read by zip-reader.ts;
 *  - tar, compressed or not: the system's tar, which only lists;
 *  - a lone .gz: the one file it holds.
 *
 * Capped: thousands of entries are counted, the first ones named. 7z and rar
 * have no reader here: refused, never guessed.
 */
import { execFile } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";
import { t } from "./i18n.js";
import { readZipEntries, ZipError } from "./zip-reader.js";

export const ARCHIVE_ENTRIES_MAX = 2000;

export interface ArchiveEntry {
  name: string;
  size: number;
  dir: boolean;
}

export interface ArchiveListing {
  format: "zip" | "tar" | "gz";
  total: number;
  truncated: boolean;
  /** What the files weigh once extracted, all of them. */
  size: number;
  /** Some of it is locked by a password: named, not readable. */
  encrypted: boolean;
  entries: ArchiveEntry[];
}

/** Refused, with the status of the answer. */
export class ArchiveListingError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const ZIP_NAMES = /\.(zip|allkin|jar|docx|xlsx|pptx|odt|ods|odp)$/;
const TAR_NAMES = /\.(tar|tgz|tbz2|txz|tar\.gz|tar\.bz2|tar\.xz)$/;

function listTar(filePath: string): Promise<ArchiveEntry[]> {
  return new Promise((resolve, reject) => {
    execFile(
      "tar",
      ["--numeric-owner", "--quoting-style=literal", "-tvf", filePath],
      { maxBuffer: 16 * 1024 * 1024, timeout: 30_000 },
      (error, stdout) => {
        if (error) {
          // Tar's own words name the path on the disk: for the log alone.
          console.warn(`[archive] tar: ${error.message.split("\n")[0]}`);
          reject(new ArchiveListingError(t("http.files.archiveUnreadable"), 422));
          return;
        }
        const entries: ArchiveEntry[] = [];
        // drwxr-xr-x 1000/1000     size date time name
        for (const line of String(stdout).split("\n")) {
          const m = line.match(/^(\S)\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.+)$/);
          if (m) entries.push({ name: m[3] as string, size: Number(m[2]), dir: m[1] === "d" });
        }
        resolve(entries);
      },
    );
  });
}

/** The file of a lone .gz: its name without the suffix; its size, the last
 *  four bytes of the file (the length modulo 4 GB, which is all it keeps). */
function listGzip(filePath: string): ArchiveEntry[] {
  const fd = openSync(filePath, "r");
  try {
    const { size } = fstatSync(fd);
    const head = Buffer.alloc(2);
    const tail = Buffer.alloc(4);
    readSync(fd, head, 0, 2, 0);
    if (size < 18 || head[0] !== 0x1f || head[1] !== 0x8b) throw new ArchiveListingError(t("http.files.archiveUnreadable"), 422);
    readSync(fd, tail, 0, 4, size - 4);
    return [{ name: basename(filePath).replace(/\.gz$/i, ""), size: tail.readUInt32LE(0), dir: false }];
  } finally {
    closeSync(fd);
  }
}

export async function listArchive(filePath: string): Promise<ArchiveListing> {
  const lower = filePath.toLowerCase();
  let format: ArchiveListing["format"];
  let entries: ArchiveEntry[];
  let encrypted = false;
  if (ZIP_NAMES.test(lower)) {
    format = "zip";
    try {
      const zip = readZipEntries(filePath);
      encrypted = zip.some((entry) => entry.encrypted);
      entries = zip.map((entry) => ({ name: entry.name, size: entry.size, dir: entry.isDirectory }));
    } catch (error) {
      if (error instanceof ZipError) throw new ArchiveListingError(error.message, 422);
      throw error;
    }
  } else if (TAR_NAMES.test(lower)) {
    format = "tar";
    entries = await listTar(filePath);
  } else if (lower.endsWith(".gz")) {
    format = "gz";
    entries = listGzip(filePath);
  } else throw new ArchiveListingError(t("http.files.archiveUnsupported"), 415);
  return {
    format,
    total: entries.length,
    truncated: entries.length > ARCHIVE_ENTRIES_MAX,
    size: entries.reduce((sum, entry) => sum + entry.size, 0),
    encrypted,
    entries: entries.slice(0, ARCHIVE_ENTRIES_MAX),
  };
}
