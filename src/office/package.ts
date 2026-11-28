/**
 * An Office Open XML package (.docx, .xlsx) opened for a surgical change
 * (2026-10-30, the agent's office_* tools, see office-tool.ts).
 *
 * The rule of these tools: never damage the user's file. A package is a zip
 * of XML parts; only the parts a change touches are parsed, changed and
 * written back — every other part (styles, pictures, charts, comments,
 * pivot tables, properties) leaves exactly as it came. Nothing reads the
 * whole document into a model of its own to write it out again. Saving
 * checks the result (every changed part parses again, the zip opens) before
 * it replaces the file, in one rename.
 */
import AdmZip from "adm-zip";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { randomBytes } from "node:crypto";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

export const NS = {
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  s: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  rels: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
  xml: "http://www.w3.org/XML/1998/namespace",
} as const;

/** Past this, a document is not for these tools. */
export const OFFICE_MAX_BYTES = 20 * 1024 * 1024;

export class OfficeError extends Error {}

/* xmldom's own types are not the DOM's: what these tools touch, by name. */
export type XDoc = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type XEl = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export function parseXml(text: string, name: string): XDoc {
  return new DOMParser({
    onError: (level: string, message: string) => {
      if (level !== "warning") throw new OfficeError(`${name}: ${message}`);
    },
  }).parseFromString(text, "text/xml");
}

export const serializeXml = (doc: XDoc): string => new XMLSerializer().serializeToString(doc);

/** The element children of `el`, of a namespace and a local name when given. */
export function kids(el: XEl, ns?: string, local?: string): XEl[] {
  const out: XEl[] = [];
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;
    if (ns && n.namespaceURI !== ns) continue;
    if (local && n.localName !== local) continue;
    out.push(n);
  }
  return out;
}
export const kid = (el: XEl, ns: string, local: string): XEl | null => kids(el, ns, local)[0] ?? null;
/** Every descendant of a namespace and a local name, in the document's order. */
export const descendants = (el: XEl, ns: string, local: string): XEl[] => Array.from(el.getElementsByTagNameNS(ns, local) as ArrayLike<XEl>);

/** A new element in `ns`, written with the prefix the document already uses for it. */
export function make(doc: XDoc, ns: string, local: string): XEl {
  const prefix = doc.documentElement.lookupPrefix(ns);
  return doc.createElementNS(ns, prefix ? `${prefix}:${local}` : local);
}
/** An attribute in the element's own namespace (w:val), or without one (r="A1"). */
export function attrNs(el: XEl, ns: string, local: string): string | null {
  const v = el.getAttributeNS(ns, local);
  return v === "" && !el.hasAttributeNS(ns, local) ? null : v;
}
export function setAttrNs(el: XEl, ns: string, local: string, value: string): void {
  const prefix = el.ownerDocument.documentElement.lookupPrefix(ns);
  el.setAttributeNS(ns, prefix ? `${prefix}:${local}` : local, value);
}

/** The part a relationship points to, from the part that holds it. */
export function resolveTarget(fromPart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  return posix.normalize(posix.join(posix.dirname(fromPart), target));
}
export const relsPathOf = (part: string): string => posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`);

export class OfficePackage {
  private readonly zip: AdmZip;
  private readonly parsed = new Map<string, XDoc>();
  private readonly changed = new Set<string>();
  private readonly removed = new Set<string>();
  private readonly added = new Map<string, string>();

  private constructor(
    readonly file: string,
    zip: AdmZip,
  ) {
    this.zip = zip;
  }

  static open(file: string): OfficePackage {
    let size: number;
    try {
      const stat = statSync(file);
      if (!stat.isFile()) throw new Error();
      size = stat.size;
    } catch {
      throw new OfficeError(`Not a file: ${file}`);
    }
    if (size > OFFICE_MAX_BYTES) throw new OfficeError(`The document is too large for these tools (${OFFICE_MAX_BYTES / 1024 / 1024} MB at most).`);
    const bytes = readFileSync(file);
    // An encrypted Office document is an OLE container, not a zip.
    if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) {
      throw new OfficeError("Not an Office Open XML document, or a document protected by a password: it cannot be read here.");
    }
    let zip: AdmZip;
    try {
      zip = new AdmZip(bytes);
    } catch (error) {
      throw new OfficeError(`The document's archive is damaged: ${error instanceof Error ? error.message : error}`);
    }
    const pkg = new OfficePackage(file, zip);
    if (!pkg.has("[Content_Types].xml")) throw new OfficeError("Not an Office Open XML document (no [Content_Types].xml).");
    return pkg;
  }

  has(name: string): boolean {
    if (this.removed.has(name)) return false;
    return this.added.has(name) || Boolean(this.zip.getEntry(name));
  }

  partNames(): string[] {
    const names = this.zip.getEntries().map((e) => e.entryName).filter((n) => !this.removed.has(n));
    return [...new Set([...names, ...this.added.keys()])];
  }

  text(name: string): string {
    if (this.added.has(name)) return this.added.get(name)!;
    const entry = this.zip.getEntry(name);
    if (!entry || this.removed.has(name)) throw new OfficeError(`Missing part: ${name}`);
    return entry.getData().toString("utf-8");
  }

  /** The part, parsed once; `touch` marks it to be written back. */
  xml(name: string, touch = false): XDoc {
    let doc = this.parsed.get(name);
    if (!doc) {
      doc = parseXml(this.text(name), name);
      this.parsed.set(name, doc);
    }
    if (touch) this.changed.add(name);
    return doc;
  }

  touch(name: string): void {
    this.changed.add(name);
  }

  /** A new part, written as given. */
  add(name: string, xmlText: string): void {
    this.removed.delete(name);
    this.added.set(name, xmlText);
    this.parsed.delete(name);
  }

  remove(name: string): void {
    this.removed.add(name);
    this.added.delete(name);
    this.parsed.delete(name);
    this.changed.delete(name);
  }

  /** The relationships of a part: id → { type, target part }. */
  rels(part: string): Map<string, { type: string; target: string; external: boolean; el: XEl }> {
    const out = new Map<string, { type: string; target: string; external: boolean; el: XEl }>();
    const path = relsPathOf(part);
    if (!this.has(path)) return out;
    for (const rel of kids(this.xml(path).documentElement, NS.rels, "Relationship")) {
      const external = rel.getAttribute("TargetMode") === "External";
      const target = rel.getAttribute("Target");
      out.set(rel.getAttribute("Id"), { type: rel.getAttribute("Type"), target: external ? target : resolveTarget(part, target), external, el: rel });
    }
    return out;
  }

  /** The main part of the package (word/document.xml, xl/workbook.xml). */
  mainPart(): string {
    for (const rel of this.rels("").values()) {
      if (rel.type.endsWith("/officeDocument")) {
        if (rel.type.startsWith("http://purl.oclc.org/")) throw new OfficeError("Strict Open XML documents are not supported: save the document as a standard .docx/.xlsx.");
        return rel.target;
      }
    }
    throw new OfficeError("The document has no main part.");
  }

  /**
   * Written back: the changed parts serialized, the new ones added, the
   * removed ones dropped, everything else as it was. The result is read again
   * before it replaces the file, in one rename.
   */
  save(): void {
    for (const name of this.removed) this.zip.deleteFile(name);
    const written = new Map<string, string>();
    for (const name of this.changed) {
      if (this.removed.has(name) || this.added.has(name)) continue;
      written.set(name, serializeXml(this.parsed.get(name)));
    }
    // A new part changed since it was added: what it has become.
    for (const [name, text] of this.added) written.set(name, this.parsed.has(name) ? serializeXml(this.parsed.get(name)) : text);
    for (const [name, text] of written) {
      const data = Buffer.from(text, "utf-8");
      if (this.zip.getEntry(name)) this.zip.updateFile(name, data);
      else this.zip.addFile(name, data);
    }
    const bytes = this.zip.toBuffer();
    // Checked before anything is replaced: the archive opens, every part written parses.
    const check = new AdmZip(bytes);
    for (const name of written.keys()) {
      const entry = check.getEntry(name);
      if (!entry) throw new OfficeError(`Not written: ${name}`);
      if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(entry.getData().toString("utf-8"), name);
    }
    const temp = join(dirname(this.file), `.${basename(this.file)}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      writeFileSync(temp, bytes, { mode: statSync(this.file).mode & 0o777 });
      renameSync(temp, this.file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
}
