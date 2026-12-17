/**
 * The files an agent downloads: where they land (`Downloads/` of its data/
 * folder), under which name, and the download of a PDF by its address
 * (pdf-tool.ts, 2026-12-16).
 *
 * The address is judged like the browser's (browser/address-judge.ts), at
 * each redirect, and the connection goes to the address that was judged: a
 * name that changes its answer between the check and the connection gains
 * nothing. What comes back is kept only when it is a PDF, whatever its
 * server calls it; a PDF already there, byte for byte, is not kept twice.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, copyFileSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { basename, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { Transform } from "node:stream";
import { judgeConnection } from "./browser/address-judge.js";

export const DOWNLOADS_DIR_NAME = "Downloads";
export const DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024;

const MAX_REDIRECTS = 8;
/** Without a byte for that long, the server is taken as gone. */
const SILENCE_MS = 30_000;
const WHOLE_MS = 5 * 60_000;

export function safeFileName(name: string): string {
  const base = basename(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  if (!base || base === "." || base === "..") return "download";
  const ext = extname(base).slice(0, 20);
  return base.length <= 120 ? base : `${base.slice(0, 120 - ext.length)}${ext}`;
}

export function freeName(dir: string, name: string): string {
  if (!existsSync(join(dir, name))) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!existsSync(join(dir, candidate))) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}

/** Why a download did not happen. `reason` is a code, for the journal. */
export class DownloadError extends Error {
  constructor(readonly reason: "address" | "forbidden-site" | "blocked-network" | "unresolved" | "refused" | "unreachable" | "too-large" | "not-a-pdf", message: string) {
    super(message);
  }
}

/** A PDF is known by its first bytes: some writers put a few before them. */
export function isPdfFile(path: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(1024);
    return head.subarray(0, readSync(fd, head, 0, head.length, 0)).includes("%PDF-");
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The file of `dir` that already holds these very bytes under that name, or a numbered one. */
function sameFile(dir: string, name: string, path: string): string | null {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  const size = statSync(path).size;
  let mine: string | null = null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || (entry.name !== name && !(entry.name.startsWith(`${stem} (`) && entry.name.endsWith(ext)))) continue;
    const there = join(dir, entry.name);
    if (statSync(there).size !== size) continue;
    mine ??= digest(path);
    if (digest(there) === mine) return entry.name;
  }
  return null;
}

export interface SavedDownload {
  /** Its name in the folder. */
  name: string;
  bytes: number;
  /** It was already there, byte for byte: nothing new was written. */
  known: boolean;
}

/** Puts a file the machine already holds (a temporary one) in `dir`. */
export function keepFile(dir: string, wanted: string, path: string, move: boolean): SavedDownload {
  const bytes = statSync(path).size;
  const there = sameFile(dir, wanted, path);
  if (there) {
    if (move) rmSync(path, { force: true });
    return { name: there, bytes, known: true };
  }
  const name = freeName(dir, wanted);
  if (move) renameSync(path, join(dir, name));
  else copyFileSync(path, join(dir, name));
  return { name, bytes, known: false };
}

const pdfName = (name: string) => {
  const safe = safeFileName(name).replace(/^\.+/, "");
  return /\.pdf$/i.test(safe) ? safe : `${safe || "document"}.pdf`;
};

/** A copy, in the agent's folder, of a PDF the engine saved in its own. */
export function adoptPdf(path: string, dir: string, name: string): SavedDownload {
  mkdirSync(dir, { recursive: true });
  return keepFile(dir, pdfName(name), path, false);
}

/** The name a server gives a file (RFC 6266), or the last part of its address. */
export function remoteFileName(disposition: string | undefined, url: URL): string {
  const given = disposition ?? "";
  const extended = /filename\*\s*=\s*([\w-]+)'[^']*'([^;]+)/i.exec(given);
  if (extended) {
    try {
      return extended[1]!.toLowerCase() === "utf-8" ? decodeURIComponent(extended[2]!.trim()) : unescape(extended[2]!.trim());
    } catch {
      // Badly written: the plain name, or the address.
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(given);
  // A header travels as Latin-1: a name sent as raw UTF-8 is read back as such.
  if (plain) {
    const raw = (plain[1]?.replace(/\\(.)/g, "$1") ?? plain[2] ?? "").trim();
    const utf8 = Buffer.from(raw, "latin1").toString("utf-8");
    if (raw) return utf8.includes("�") ? raw : utf8;
  }
  const last = url.pathname.split("/").filter(Boolean).pop() ?? url.hostname;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

async function ask(url: URL): Promise<IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const verdict = await judgeConnection(host);
  if (!verdict.ok) {
    const reason = verdict.reason === "forbidden-site" || verdict.reason === "unresolved" ? verdict.reason : "blocked-network";
    throw new DownloadError(
      reason,
      reason === "forbidden-site"
        ? `${host} is on the list of forbidden sites: it is the user's setting, not a failure to work around.`
        : reason === "unresolved"
          ? `${host} does not exist, or cannot be found from here.`
          : `${host} belongs to the machine's own network, which is out of reach.`,
    );
  }
  const secure = url.protocol === "https:";
  return new Promise((resolve, reject) => {
    const req = (secure ? httpsRequest : httpRequest)(
      {
        host: verdict.address,
        family: isIP(verdict.address) || undefined,
        port: url.port ? Number(url.port) : secure ? 443 : 80,
        ...(secure && !isIP(host) ? { servername: host } : {}),
        path: url.pathname + url.search,
        headers: { host: url.host, "user-agent": "Mozilla/5.0 (compatible; Allkin)", accept: "application/pdf,*/*;q=0.8", "accept-encoding": "identity" },
        agent: false,
      },
      resolve,
    );
    req.setTimeout(SILENCE_MS, () => req.destroy(new Error("no answer in time")));
    req.on("error", (error) => reject(new DownloadError("unreachable", `${host} could not be reached: ${error.message}.`)));
    req.end();
  });
}

/** Downloads the PDF at `address` into `dir`. Throws a DownloadError. */
export async function downloadPdf(address: string, dir: string): Promise<SavedDownload & { url: string }> {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
  } catch {
    throw new DownloadError("address", `Not an address: ${address}`);
  }
  let answer: IncomingMessage;
  for (let hop = 0; ; hop++) {
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new DownloadError("address", `Only http and https addresses are downloaded, not ${url.protocol}`);
    answer = await ask(url);
    const status = answer.statusCode ?? 0;
    const location = answer.headers.location;
    if (status >= 300 && status < 400 && location) {
      answer.destroy();
      if (hop >= MAX_REDIRECTS) throw new DownloadError("refused", `${url.hostname} redirects without end.`);
      try {
        url = new URL(location, url);
      } catch {
        throw new DownloadError("refused", `${url.hostname} redirects to something that is not an address.`);
      }
      continue;
    }
    if (status < 200 || status >= 300) {
      answer.destroy();
      throw new DownloadError("refused", `${url.hostname} answered HTTP ${status} instead of the file.`);
    }
    break;
  }
  if (Number(answer.headers["content-length"] ?? 0) > DOWNLOAD_MAX_BYTES) {
    answer.destroy();
    throw new DownloadError("too-large", `The file is larger than ${DOWNLOAD_MAX_BYTES / 1024 / 1024} MB.`);
  }
  mkdirSync(dir, { recursive: true });
  const partial = join(dir, `.${randomBytes(8).toString("hex")}.part`);
  let bytes = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > DOWNLOAD_MAX_BYTES) done(new DownloadError("too-large", `The file is larger than ${DOWNLOAD_MAX_BYTES / 1024 / 1024} MB.`));
      else done(null, chunk);
    },
  });
  // Asked not to compress, some servers do all the same.
  const encoding = String(answer.headers["content-encoding"] ?? "").toLowerCase();
  const plain = encoding === "gzip" ? createGunzip() : encoding === "br" ? createBrotliDecompress() : encoding === "deflate" ? createInflate() : null;
  const signal = AbortSignal.timeout(WHOLE_MS);
  try {
    const file = createWriteStream(partial, { mode: 0o600 });
    if (plain) await pipeline(answer, plain, limit, file, { signal });
    else await pipeline(answer, limit, file, { signal });
    if (!isPdfFile(partial)) {
      const type = String(answer.headers["content-type"] ?? "").split(";")[0]!.trim();
      throw new DownloadError("not-a-pdf", `${url.href.slice(0, 300)} is not a PDF${type ? ` (${type})` : ""}.`);
    }
    return { ...keepFile(dir, pdfName(remoteFileName(answer.headers["content-disposition"], url)), partial, true), url: url.href };
  } catch (error) {
    rmSync(partial, { force: true });
    if (error instanceof DownloadError) throw error;
    throw new DownloadError("unreachable", `The download from ${url.hostname} was cut: ${error instanceof Error ? error.message : String(error)}.`);
  }
}
