/**
 * Validation status of a service or a plugin: whether the owner of Allkin has
 * checked it works.
 *
 * A service definition or a plugin is usable as soon as it exists — anyone can
 * connect it, with no guarantee. Only the owner turns it into a validated
 * one, by hand, in a file sitting in its folder:
 *
 *   plugins/<id>/validation.json
 *   { "status": "validated", "date": "2026-10-01", "by": "Anto" }
 *
 * A service carries no such file any more (2026-11-16): every definition
 * comes from a repository, and one of Allkin's own is validated by
 * construction (services-repo.ts).
 *
 * No file, or any other content, means "pending": a new folder starts
 * unvalidated by construction, nobody has to remember to say so. The file
 * travels with the plugin (catalogue and install copy every file), and the
 * catalogue script copies the status into catalogue.json so the gallery shows
 * it before the plugin is installed.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ValidationStatus = "pending" | "validated";

export interface Validation {
  status: ValidationStatus;
  /** ISO date of the validation, when the file names one. */
  date?: string;
  by?: string;
}

export const VALIDATION_FILE = "validation.json";

export const PENDING: Validation = { status: "pending" };

/** The status written in the folder, or pending when nothing readable says otherwise. */
export function readValidation(dir: string): Validation {
  const path = join(dir, VALIDATION_FILE);
  if (!existsSync(path)) return PENDING;
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
    return parseValidation(raw);
  } catch {
    return PENDING;
  }
}

/** The same, from an object already parsed (a catalogue entry). */
export function parseValidation(raw: unknown): Validation {
  if (!raw || typeof raw !== "object") return PENDING;
  const r = raw as Record<string, unknown>;
  if (r.status !== "validated") return PENDING;
  return {
    status: "validated",
    ...(typeof r.date === "string" ? { date: r.date } : {}),
    ...(typeof r.by === "string" ? { by: r.by } : {}),
  };
}
