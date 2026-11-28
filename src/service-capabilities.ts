/**
 * What a connected service can do beyond answering an agent's calls, and how a
 * plugin gets to use it.
 *
 * A plugin does not hold the key of an external service: it declares a setting
 * of type "service" with the capability it needs, the user picks one of the
 * connected services that have it on the plugin's page, and Allkin does the
 * part that needs the key (see /api/plugins/<id>/speech/session). Choosing the
 * service there is the grant: nothing is used that nobody picked.
 */
import { capableProviderIds } from "./capabilities/index.js";
import type { LoadedPlugin } from "./plugins-store.js";
import { getService, listServices, type RedactedServiceConnection, type ServiceConnection } from "./services-store.js";
import { speechCapableProviders } from "./speech/index.js";

/** "speech" is the real-time listening of a plugin's page (src/speech/); the
 *  others are the capabilities of src/capabilities/, the ones an agent is
 *  granted as rights. */
export type ServiceCapability = "speech" | "image" | "video" | "tts" | "transcribe" | "document";

const CAPABLE: Record<ServiceCapability, () => string[]> = {
  speech: speechCapableProviders,
  image: () => capableProviderIds("image.generate"),
  video: () => capableProviderIds("video.generate"),
  tts: () => capableProviderIds("speech.tts"),
  transcribe: () => capableProviderIds("speech.transcribe"),
  document: () => capableProviderIds("document.read"),
};

export function isServiceCapability(value: unknown): value is ServiceCapability {
  return typeof value === "string" && Object.hasOwn(CAPABLE, value);
}

/** The connected services that have a capability and are not paused. */
export function capableServices(capability: ServiceCapability): RedactedServiceConnection[] {
  const providers = new Set(CAPABLE[capability]());
  return listServices().filter((service) => service.status === "connected" && !service.paused && providers.has(service.provider));
}

/**
 * The service a plugin has been given for a capability, ready to use — or null
 * when something is missing: the plugin asks for none, not all of its rights
 * are granted, nothing is chosen, or the chosen service has been removed,
 * paused or disconnected since.
 */
export function pluginService(plugin: LoadedPlugin, capability: ServiceCapability): ServiceConnection | null {
  const manifest = plugin.manifest;
  if (!manifest || plugin.error) return null;
  if (!manifest.permissions.every((permission) => plugin.settings.grants.includes(permission.id))) return null;
  const setting = manifest.settings.find((s) => s.type === "service" && s.capability === capability);
  if (!setting) return null;
  const id = plugin.settings.values[setting.key];
  if (typeof id !== "string" || !capableServices(capability).some((service) => service.id === id)) return null;
  return getService(id) ?? null;
}
