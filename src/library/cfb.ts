/**
 * The Compound File Binary format (2026-12-20): the container of the Office
 * documents of before 2007 — .doc, .xls, .ppt, .msg — and of an Office Open
 * XML document protected by a password. A small file system in one file:
 * sectors, a table of chains (the FAT), a directory of storages and streams.
 *
 * Read only, the whole file in memory (the library takes 64 MB at most), every
 * chain bounded by the number of sectors the file holds: a damaged or crafted
 * file ends in a CfbError, never in a loop.
 */

export class CfbError extends Error {}

const SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const END_OF_CHAIN = 0xfffffffe;
const FREE = 0xffffffff;
const NO_STREAM = 0xffffffff;

export interface CfbEntry {
  /** The path from the root, "/" between storages: "WordDocument", "__attach_version1.0_#00000000/__substg1.0_3707001F". */
  path: string;
  name: string;
  kind: "storage" | "stream" | "root";
  size: number;
  start: number;
}

export function isCfb(bytes: Buffer): boolean {
  return bytes.length >= 512 && bytes.subarray(0, 8).equals(SIGNATURE);
}

export class CfbFile {
  private readonly sectorSize: number;
  private readonly miniSectorSize: number;
  private readonly miniCutoff: number;
  private readonly fat: Uint32Array;
  private readonly miniFat: Uint32Array;
  private readonly miniStream: Buffer;
  readonly entries: CfbEntry[];

  constructor(private readonly bytes: Buffer) {
    if (!isCfb(bytes)) throw new CfbError("Not a compound file.");
    const shift = bytes.readUInt16LE(0x1e);
    const miniShift = bytes.readUInt16LE(0x20);
    if (shift !== 9 && shift !== 12) throw new CfbError("Unknown sector size.");
    this.sectorSize = 1 << shift;
    this.miniSectorSize = 1 << miniShift;
    this.miniCutoff = bytes.readUInt32LE(0x38) || 4096;
    const sectorCount = Math.floor((bytes.length - this.sectorSize) / this.sectorSize) + 1;

    // The FAT's own sectors: 109 named in the header, the rest in a chain of DIFAT sectors.
    const fatSectors: number[] = [];
    for (let i = 0; i < 109; i++) {
      const id = bytes.readUInt32LE(0x4c + i * 4);
      if (id === FREE || id === END_OF_CHAIN) break;
      fatSectors.push(id);
    }
    let difat = bytes.readUInt32LE(0x44);
    const perDifat = this.sectorSize / 4 - 1;
    for (let guard = 0; difat !== END_OF_CHAIN && difat !== FREE && guard < sectorCount; guard++) {
      const at = this.offset(difat);
      for (let i = 0; i < perDifat; i++) {
        const id = bytes.readUInt32LE(at + i * 4);
        if (id !== FREE && id !== END_OF_CHAIN) fatSectors.push(id);
      }
      difat = bytes.readUInt32LE(at + perDifat * 4);
    }
    const perSector = this.sectorSize / 4;
    this.fat = new Uint32Array(fatSectors.length * perSector);
    fatSectors.forEach((sector, n) => {
      const at = this.offset(sector);
      for (let i = 0; i < perSector; i++) this.fat[n * perSector + i] = bytes.readUInt32LE(at + i * 4);
    });

    const directory = this.chain(bytes.readUInt32LE(0x30));
    const miniFatBytes = this.chain(bytes.readUInt32LE(0x3c));
    this.miniFat = new Uint32Array(Math.floor(miniFatBytes.length / 4));
    for (let i = 0; i < this.miniFat.length; i++) this.miniFat[i] = miniFatBytes.readUInt32LE(i * 4);

    const raw: { name: string; type: number; left: number; right: number; child: number; start: number; size: number }[] = [];
    for (let at = 0; at + 128 <= directory.length; at += 128) {
      const nameLength = Math.min(64, directory.readUInt16LE(at + 0x40));
      const name = directory.toString("utf16le", at, at + Math.max(0, nameLength - 2));
      raw.push({
        name,
        type: directory[at + 0x42]!,
        left: directory.readUInt32LE(at + 0x44),
        right: directory.readUInt32LE(at + 0x48),
        child: directory.readUInt32LE(at + 0x4c),
        start: directory.readUInt32LE(at + 0x74),
        // The high half is zero in version 3 files and in every file this reader takes.
        size: directory.readUInt32LE(at + 0x78),
      });
    }
    const root = raw[0];
    if (!root || root.type !== 5) throw new CfbError("The directory has no root.");
    this.miniStream = this.chain(root.start, root.size);

    // The directory is a tree of red-black trees: each storage's children hang from `child`.
    this.entries = [{ path: "", name: root.name, kind: "root", size: root.size, start: root.start }];
    const seen = new Set<number>([0]);
    const walk = (index: number, parent: string) => {
      const stack = [index];
      while (stack.length) {
        const id = stack.pop()!;
        if (id === NO_STREAM || id >= raw.length || seen.has(id)) continue;
        seen.add(id);
        const e = raw[id]!;
        stack.push(e.left, e.right);
        if (e.type !== 1 && e.type !== 2) continue;
        const path = parent ? `${parent}/${e.name}` : e.name;
        this.entries.push({ path, name: e.name, kind: e.type === 1 ? "storage" : "stream", size: e.size, start: e.start });
        if (e.type === 1) walk(e.child, path);
      }
    };
    walk(root.child, "");
  }

  private offset(sector: number): number {
    const at = (sector + 1) * this.sectorSize;
    if (at + this.sectorSize > this.bytes.length) throw new CfbError("A sector lies past the end of the file.");
    return at;
  }

  /** The bytes of a chain of sectors, cut at `size` when it is known. */
  private chain(start: number, size?: number): Buffer {
    const parts: Buffer[] = [];
    let total = 0;
    let sector = start;
    for (let guard = 0; sector !== END_OF_CHAIN && sector !== FREE; guard++) {
      if (guard > this.fat.length || sector >= this.fat.length) throw new CfbError("A chain of sectors is broken.");
      const at = this.offset(sector);
      parts.push(this.bytes.subarray(at, at + this.sectorSize));
      total += this.sectorSize;
      if (size !== undefined && total >= size) break;
      sector = this.fat[sector]!;
    }
    const whole = Buffer.concat(parts);
    return size === undefined ? whole : whole.subarray(0, size);
  }

  private miniChain(start: number, size: number): Buffer {
    const parts: Buffer[] = [];
    let total = 0;
    let sector = start;
    for (let guard = 0; sector !== END_OF_CHAIN && sector !== FREE && total < size; guard++) {
      if (guard > this.miniFat.length || sector >= this.miniFat.length) throw new CfbError("A chain of the mini stream is broken.");
      const at = sector * this.miniSectorSize;
      if (at + this.miniSectorSize > this.miniStream.length) throw new CfbError("A mini sector lies past the mini stream.");
      parts.push(this.miniStream.subarray(at, at + this.miniSectorSize));
      total += this.miniSectorSize;
      sector = this.miniFat[sector]!;
    }
    return Buffer.concat(parts).subarray(0, size);
  }

  find(path: string): CfbEntry | undefined {
    const wanted = path.toLowerCase();
    return this.entries.find((e) => e.kind === "stream" && e.path.toLowerCase() === wanted);
  }

  has(path: string): boolean {
    return Boolean(this.find(path));
  }

  /** A stream's bytes, or null when the file has no such stream. */
  stream(path: string): Buffer | null {
    const entry = this.find(path);
    if (!entry) return null;
    return entry.size < this.miniCutoff ? this.miniChain(entry.start, entry.size) : this.chain(entry.start, entry.size);
  }

  /** The code page the document's summary names (PID_CODEPAGE), when it names one. */
  codePage(): number | null {
    const summary = this.stream("\u0005SummaryInformation");
    if (!summary || summary.length < 48) return null;
    try {
      const section = summary.readUInt32LE(44);
      const count = summary.readUInt32LE(section + 4);
      for (let i = 0; i < Math.min(count, 256); i++) {
        const id = summary.readUInt32LE(section + 8 + i * 8);
        const at = section + summary.readUInt32LE(section + 12 + i * 8);
        if (id === 1 && summary.readUInt16LE(at) === 2) return summary.readUInt16LE(at + 4);
      }
    } catch {
      // A summary that lies about its offsets says nothing.
    }
    return null;
  }
}

/** A decoder for a Windows code page, Windows-1252 when Node does not know it. */
export function codePageDecoder(codePage: number | null): TextDecoder {
  const label =
    codePage === 65001 ? "utf-8" : codePage === 950 ? "big5" : codePage === 936 ? "gbk" : codePage === 932 ? "shift_jis" : codePage === 949 ? "euc-kr" : codePage && codePage >= 874 && codePage <= 1258 ? `windows-${codePage}` : "windows-1252";
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder("windows-1252");
  }
}
