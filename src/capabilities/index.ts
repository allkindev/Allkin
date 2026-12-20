/**
 * The registry of the capabilities (see types.ts): which provider serves
 * which capability for which service, and the one in force for each.
 *
 * A capability is set once for the whole instance (config.models, Settings ›
 * Models): the service and, optionally, the model. A right without a service
 * mounts no tool: that is what agent-worker.ts asks here.
 */
import { readConfig } from "../config.js";
import { cloudflare as cloudflareImages } from "../image-gen/cloudflare.js";
import { getService, type ServiceConnection } from "../services-store.js";
import { cloudflareTranscribe, cloudflareTts } from "./cloudflare.js";
import { deepgramTranscribe, deepgramTts } from "./deepgram.js";
import { elevenlabsTts } from "./elevenlabs.js";
import { mistralDocument } from "./mistral.js";
import { openaiImages, openaiTranscribe, openaiTts } from "./openai.js";
import { replicateVideo } from "./replicate.js";
import { sonioxTranscribe, sonioxTts } from "./soniox.js";
import { CAPABILITY_IDS, type CapabilityId, type ProvidersByCapability } from "./types.js";

export * from "./types.js";

/** Keyed by the `provider` of the service (`services/<id>/` in a repository). */
const PROVIDERS: { [C in CapabilityId]: Record<string, ProvidersByCapability[C]> } = {
  "image.generate": { "cloudflare-ai": cloudflareImages, openai: openaiImages },
  "video.generate": { replicate: replicateVideo },
  "speech.tts": { openai: openaiTts, elevenlabs: elevenlabsTts, deepgram: deepgramTts, "cloudflare-ai": cloudflareTts, soniox: sonioxTts },
  "speech.transcribe": { openai: openaiTranscribe, deepgram: deepgramTranscribe, "cloudflare-ai": cloudflareTranscribe, soniox: sonioxTranscribe },
  "document.read": { mistral: mistralDocument },
};

export function providerFor<C extends CapabilityId>(capability: C, provider: string): ProvidersByCapability[C] | undefined {
  return PROVIDERS[capability][provider];
}

/** The service providers (ids) that have a capability. */
export function capableProviderIds(capability: CapabilityId): string[] {
  return Object.keys(PROVIDERS[capability]);
}

/** The capabilities a service provider has. */
export function capabilitiesOfProvider(provider: string): CapabilityId[] {
  return CAPABILITY_IDS.filter((capability) => Boolean(PROVIDERS[capability][provider]));
}

export interface ModelChoice {
  serviceId: string;
  model?: string;
}

export type ModelChoices = Partial<Record<CapabilityId, ModelChoice>>;

/** What is set for a capability: `config.models`, with the image setting of
 *  before (`config.imageGen`) read as the choice for images. */
export function modelChoice(capability: CapabilityId): ModelChoice | undefined {
  const config = readConfig();
  const choice = config.models?.[capability];
  if (choice?.serviceId) return choice;
  if (capability === "image.generate" && config.imageGen?.serviceId) return config.imageGen;
  return undefined;
}

export interface ResolvedCapability<C extends CapabilityId> {
  service: ServiceConnection;
  provider: ProvidersByCapability[C];
  model: string;
}

/**
 * The service and model in force for a capability, ready to serve — or null
 * when something is missing (none switched on, service removed or paused
 * since, provider unknown). Explicit since 2026-10-16: a capability is served
 * by the service whose page says so, and by no other (until then the one
 * connected service able to served by default; capability-migration.ts wrote
 * that default down once).
 */
export function resolveCapability<C extends CapabilityId>(capability: C): ResolvedCapability<C> | null {
  const choice = modelChoice(capability);
  if (!choice?.serviceId) return null;
  const service = getService(choice.serviceId);
  if (!service || service.paused) return null;
  const provider = PROVIDERS[capability][service.provider];
  if (!provider) return null;
  return { service, provider, model: choice.model?.trim() || provider.defaultModel };
}

/** The capabilities a service serves for the agents (its page says so). */
export function servedCapabilities(serviceId: string): CapabilityId[] {
  return CAPABILITY_IDS.filter((capability) => modelChoice(capability)?.serviceId === serviceId);
}
