/**
 * One pass at start (2026-10-16), when the "Models" page gave way to the
 * services' pages. Two things become explicit:
 *   · the setting of each capability: the image setting of before
 *     (`config.imageGen`) moves under `config.models`, and a capability that
 *     was served by default — by the one connected service able to — is
 *     written down as the choice it was;
 *   · the rights: the right to generate images and the list of capabilities,
 *     granted agent by agent until then, become the services that serve them.
 *     An agent keeps what it had by being allowed the service in force for
 *     each of its capabilities, and the two fields go. Said in the log,
 *     because allowing a service also opens its API to the agent.
 * Nothing changes for the agents on the day; nothing runs twice.
 */
import { writeFileSync } from "node:fs";
import { readConfig, writeConfig } from "./config.js";
import { agentMetaPath, listAgents, type AgentMeta } from "./agents-store.js";
import { listServices } from "./services-store.js";
import { CAPABILITY_IDS, isCapabilityId, modelChoice, providerFor, type CapabilityId } from "./capabilities/index.js";

export function migrateCapabilitySettings(): void {
  const config = readConfig();
  const models = { ...(config.models ?? {}) };
  const made: string[] = [];
  if (config.imageGen?.serviceId && !models["image.generate"]?.serviceId) {
    models["image.generate"] = config.imageGen;
    made.push(`image.generate ← ${config.imageGen.serviceId} (the image setting of before)`);
  }
  for (const capability of CAPABILITY_IDS) {
    if (models[capability]?.serviceId) continue;
    const candidates = listServices().filter((s) => s.status === "connected" && !s.paused && providerFor(capability, s.provider));
    if (candidates.length !== 1) continue;
    models[capability] = { serviceId: candidates[0].id };
    made.push(`${capability} ← ${candidates[0].id} (served by default until now)`);
  }
  if (made.length === 0 && !config.imageGen) return;
  delete config.imageGen;
  config.models = models;
  writeConfig(config);
  if (made.length) console.log(`[capabilities] settings written down: ${made.join(", ")}`);
}

export function migrateCapabilityRights(): void {
  for (const meta of listAgents()) {
    if (meta.canGenerateImages === undefined && meta.capabilities === undefined) continue;
    const wanted: CapabilityId[] = [...(meta.canGenerateImages ? (["image.generate"] as CapabilityId[]) : []), ...(meta.capabilities ?? []).filter(isCapabilityId)];
    const enabled = new Set(meta.enabledServiceIds ?? []);
    const added: string[] = [];
    for (const capability of wanted) {
      const serviceId = modelChoice(capability)?.serviceId;
      if (!serviceId || enabled.has(serviceId)) continue;
      enabled.add(serviceId);
      added.push(`${serviceId} (${capability})`);
    }
    const { canGenerateImages: _images, capabilities: _capabilities, ...rest } = meta;
    const updated: AgentMeta = { ...rest, ...(enabled.size ? { enabledServiceIds: [...enabled] } : {}) };
    writeFileSync(agentMetaPath(meta.id), JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
    console.log(`[agents] ${meta.id}: the capability rights are the services now${added.length ? ` — allowed from today: ${added.join(", ")}` : ""}`);
  }
}
