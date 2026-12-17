/**
 * The reading of a PDF, asked from anywhere: one thread per reading
 * (pdf-worker.ts), ended at its deadline. What comes back are facts — the
 * pages, their text, their pictures —; the words for the model are the
 * tool's (pdf-tool.ts).
 */
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

export interface PdfRequest {
  path: string;
  password?: string;
  /** The pages wanted, from 1; all of them otherwise, as far as the budget goes. */
  pages?: number[];
  /** Where to take up the first page, when it is longer than one answer. */
  offset?: number;
  /** Text (a page without any as its picture), or every page as a picture. */
  as: "text" | "images";
  /** The lines that hold these words, in the whole document, instead of the pages. */
  find?: string;
  maxMatches: number;
  /** A page without text comes as its picture. */
  pictures: boolean;
  maxPictures: number;
  /** About how many tokens an answer may weigh. */
  budget: number;
}

export interface PdfField {
  name: string;
  value: string;
}

export interface PdfPage {
  number: number;
  text: string;
  /** `picture`: nothing to read in it, a scan or a drawing. */
  state: "text" | "picture" | "blank" | "damaged";
  /** It has a text, in a font that does not say which characters it draws. */
  unreadable?: true;
  fields?: PdfField[];
  notes?: string[];
}

export interface PdfPicture {
  page: number;
  part?: number;
  parts?: number;
  /** JPEG, base64. */
  data: string;
}

export interface PdfMatch {
  page: number;
  line: string;
  before: string;
  after: string;
}

export type PdfAnswer =
  | {
      ok: true;
      total: number;
      title?: string;
      pages: PdfPage[];
      pictures: PdfPicture[];
      matches?: PdfMatch[];
      found?: number;
      /** Where the next call takes up the reading. */
      next?: { page: number; offset?: number };
      attached?: string[];
      /** A form of Adobe's own kind (XFA): its content is not in its pages. */
      dynamicForm?: true;
    }
  | { ok: false; reason: "password" | "damaged" | "timeout" | "failed"; detail: string };

const DEADLINE_MS = 90_000;
const compiled = import.meta.url.endsWith(".js");
const WORKER = fileURLToPath(new URL(compiled ? "./pdf-worker.js" : "./pdf-worker.ts", import.meta.url));

export function readPdf(request: PdfRequest): Promise<PdfAnswer> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER, { workerData: request, env: {}, stdout: true, stderr: true, ...(compiled ? {} : { execArgv: ["--import", "tsx"] }) });
    const end = (answer: PdfAnswer) => {
      clearTimeout(timer);
      resolve(answer);
      void worker.terminate();
    };
    const timer = setTimeout(() => end({ ok: false, reason: "timeout", detail: `not read within ${DEADLINE_MS / 1000} seconds` }), DEADLINE_MS);
    worker.once("message", (answer: PdfAnswer) => end(answer));
    worker.once("error", (error) => end({ ok: false, reason: "failed", detail: error.message }));
    worker.once("exit", (code) => end({ ok: false, reason: "failed", detail: `the reader stopped (${code})` }));
  });
}
