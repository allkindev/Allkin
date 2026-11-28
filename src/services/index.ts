import type { ServiceDefinition } from "./types.js";

export type { ServiceCategory, ServiceAuthType, SecretPlacement, OAuthGrant, SensitivePath, RequestSigning, MailTransport, SshTransport, ServiceDefinition } from "./types.js";

/**
 * The register of the services known on this machine.
 *
 * Allkin ships no definition of its own (2026-11-16): the register starts
 * empty and is filled from the repositories (services-repo.ts) — Allkin's own
 * `allkin-services` first, where every service that used to live in this
 * folder is now a `services/<id>/service.json`, then the ones the user added.
 * A new service of Allkin's is a folder of that repository, never a file
 * here: this folder keeps what a definition is (types.ts) and nothing else.
 *
 * The old name PROVIDER_PRESETS stays: it travels to the browser
 * (`/api/service-presets`), renaming it would serve nobody.
 */
export const PROVIDER_PRESETS: Record<string, ServiceDefinition> = {};
