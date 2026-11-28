/**
 * How much each external service is used: calls made by agents, failed ones,
 * and the last one. Shown on the Services page, never sent to a model.
 *
 * One small file (~/.allkin/service-usage.json), written after each call. A
 * call is counted by the call tool (service-call-tool.ts); losing a count to a
 * crash is harmless, so the file is written in place.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR, ensureAllkinDir } from "./config.js";

const USAGE_PATH = join(ALLKIN_DIR, "service-usage.json");

export interface ServiceUsage {
  calls: number;
  failures: number;
  /** ISO date of the last call. */
  lastUsedAt?: string;
  lastOk?: boolean;
}

function readUsage(): Record<string, ServiceUsage> {
  try {
    const parsed = JSON.parse(readFileSync(USAGE_PATH, "utf-8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeUsage(usage: Record<string, ServiceUsage>): void {
  ensureAllkinDir();
  writeFileSync(USAGE_PATH, JSON.stringify(usage, null, 2) + "\n", { mode: 0o600 });
}

/** The usage of every service that has been called at least once. */
export function serviceUsage(): Record<string, ServiceUsage> {
  return readUsage();
}

export function recordServiceCall(serviceId: string, ok: boolean): void {
  try {
    const usage = readUsage();
    const entry = usage[serviceId] ?? { calls: 0, failures: 0 };
    entry.calls += 1;
    if (!ok) entry.failures += 1;
    entry.lastUsedAt = new Date().toISOString();
    entry.lastOk = ok;
    usage[serviceId] = entry;
    writeUsage(usage);
  } catch {
    // Counting must never break the call itself.
  }
}

export function forgetServiceUsage(serviceId: string): void {
  const usage = readUsage();
  if (!(serviceId in usage)) return;
  delete usage[serviceId];
  writeUsage(usage);
}
