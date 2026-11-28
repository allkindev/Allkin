/**
 * Serveur de référence — vérification du code d'activation.
 *
 * Quand allkin.config.json active `referenceServer`, une installation neuve ne
 * se configure pas toute seule : le tout premier écran réclame un code à six
 * chiffres, et c'est le serveur de référence — celui du distributeur — qui dit
 * s'il est valable. Rien n'est décidé ici : Allkin ne connaît pas les codes, il
 * les présente.
 *
 * Contrat attendu côté serveur de référence :
 *
 *   POST <referenceServer.url>/api/activation
 *   { "code": "123456", "hostname": "…", "version": "0.1.0" }
 *
 *   200 { "ok": true, "token": "…" }   jeton facultatif, conservé dans
 *                                      ~/.allkin/config.json et présenté
 *                                      ensuite à la passerelle IA
 *   4xx { "error": "Code inconnu." }   message montré tel quel
 *
 * Un code accepté ne l'est qu'une fois : c'est au serveur de référence de le
 * consommer, Allkin n'a aucun moyen de le garantir.
 */
import { hostname } from "node:os";

import { readDistributionConfig } from "../distribution.js";
import { t } from "../i18n.js";

/** Au-delà, on ne fait plus attendre quelqu'un devant un écran de démarrage. */
const ACTIVATION_TIMEOUT_MS = 10_000;

export interface ActivationResult {
  ok: boolean;
  /** ok=true : jeton à conserver (peut être absent). */
  token?: string;
  /** ok=false : message destiné à l'utilisateur, en français. */
  error?: string;
}

function version(): string {
  return process.env.npm_package_version ?? "0.1.0";
}

export async function verifyActivationCode(code: string): Promise<ActivationResult> {
  const { referenceServer } = readDistributionConfig();
  if (!referenceServer.enabled) {
    // Ne devrait pas arriver : la route ne s'ouvre que si l'activation est
    // exigée. Refuser reste plus sûr que d'accepter par défaut.
    return { ok: false, error: t("server.activation.notRequired") };
  }

  let response: Response;
  try {
    response = await fetch(`${referenceServer.url}/api/activation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, hostname: hostname(), version: version() }),
      signal: AbortSignal.timeout(ACTIVATION_TIMEOUT_MS),
    });
  } catch (error) {
    // Serveur injoignable : le dire franchement plutôt que « code invalide »,
    // qui enverrait l'utilisateur chercher une erreur qu'il n'a pas commise.
    console.warn(`[allkin] reference server unreachable: ${error instanceof Error ? error.message : error}`);
    return { ok: false, error: t("server.activation.unreachable") };
  }

  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; token?: string; error?: string };
  if (!response.ok || data.ok === false) {
    return { ok: false, error: typeof data.error === "string" && data.error ? data.error : t("server.activation.refused") };
  }
  return { ok: true, token: typeof data.token === "string" && data.token ? data.token : undefined };
}
