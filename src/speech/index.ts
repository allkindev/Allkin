/**
 * Speech to text in real time: one entry point, providers behind it.
 *
 * The same shape as image generation (src/image-gen/): the provider is a
 * connected service like the others, with its key kept by services-store, and
 * each provider only translates one common request into its own API. The
 * difference is who chooses: a plugin that listens names its audio service in
 * its own settings (a setting of type "service", see service-capabilities.ts),
 * where the image service is chosen once for the whole instance.
 *
 * Adding a provider: a file next to soniox.ts, an entry in PROVIDERS, key =
 * `provider` of the service (`services/<id>/` in a repository) — and, on the side of the
 * plugin's page, the messages of its socket.
 */
import { soniox } from "./soniox.js";
import type { SpeechProvider } from "./types.js";

export * from "./types.js";

const PROVIDERS: Record<string, SpeechProvider> = {
  soniox,
};

export function speechProviderFor(provider: string): SpeechProvider | undefined {
  return PROVIDERS[provider];
}

export function speechCapableProviders(): string[] {
  return Object.keys(PROVIDERS);
}
