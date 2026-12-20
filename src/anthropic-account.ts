/**
 * Fournisseur « Compte Anthropic » : un abonnement claude.ai (Pro ou Max)
 * plutôt qu'une clé API.
 *
 * Le moteur d'Allkin est le CLI Claude Code, qui sait s'authentifier avec un
 * compte. Deux façons, toutes deux les siennes — Allkin n'invente rien :
 *
 *   - un JETON DE CONNEXION obtenu par `claude setup-token` sur n'importe quel
 *     poste (le navigateur s'ouvre, on se connecte, le jeton s'affiche). Collé
 *     dans Allkin, il est donné au CLI par CLAUDE_CODE_OAUTH_TOKEN, exactement
 *     comme Claude Code le documente pour ses propres usages sans terminal ;
 *
 *   - un COMPTE DÉJÀ CONNECTÉ SUR CETTE MACHINE, par `claude login` sous
 *     l'utilisateur qui fait tourner Allkin : le CLI le lit tout seul dans
 *     ~/.claude/.credentials.json. Allkin ne fait que le constater.
 *
 * Point de vigilance, dit aussi dans l'interface : Anthropic réserve les
 * abonnements à claude.ai et à Claude Code. Un outil qui pilote Claude Code
 * avec un abonnement reste un outil tiers ; le compte peut en être suspendu.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { resolveApiKeyEnv, type AllkinConfig } from "./config.js";
import { t } from "./i18n.js";

export interface MachineAccount {
  /** « pro », « max »… tel que le CLI l'a noté. */
  subscriptionType: string | null;
  /** Le jeton de session est périmé : le CLI le renouvellera s'il le peut. */
  expired: boolean;
}

/** Le compte que `claude login` a laissé sur cette machine, s'il y en a un. */
export function readMachineAccount(): MachineAccount | null {
  const path = join(homedir(), ".claude", ".credentials.json");
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as { claudeAiOauth?: Record<string, unknown> };
    const oauth = parsed.claudeAiOauth;
    if (!oauth || typeof oauth.accessToken !== "string") return null;
    const expiresAt = typeof oauth.expiresAt === "number" ? oauth.expiresAt : 0;
    const refreshExpiresAt = typeof oauth.refreshTokenExpiresAt === "number" ? oauth.refreshTokenExpiresAt : 0;
    return {
      subscriptionType: typeof oauth.subscriptionType === "string" ? oauth.subscriptionType : null,
      // Périmé pour de bon seulement quand le renouvellement l'est aussi.
      expired: expiresAt > 0 && expiresAt < Date.now() && refreshExpiresAt > 0 && refreshExpiresAt < Date.now(),
    };
  } catch {
    return null;
  }
}

/** An error of the CLI in the user's language, when it is recognised. */
function friendly(raw: string): string {
  const detail = raw.replace(/^Claude Code returned an error result:\s*/i, "").trim().slice(0, 300);
  // The session of `claude login` on this machine is dead: a token pasted in
  // Allkin, or a new login on the machine, is the way out.
  if (/could not be refreshed|session expired/i.test(raw)) return t("data.account.machineExpired", { detail });
  // Every other refusal keeps the words of the CLI: "expired", "invalid" and
  // "not allowed" call for different gestures.
  if (/401|403|invalid bearer|Failed to authenticate|expired|oauth/i.test(raw)) {
    return t("data.account.tokenRefusedDetail", { detail });
  }
  if (/429|rate.?limit|usage limit/i.test(raw)) return t("data.account.usageLimit");
  return t("data.account.refused", { detail: raw.replace(/^Claude Code returned an error result:\s*/i, "").slice(0, 300) });
}

/**
 * Essai de connexion avec un compte : un message d'un mot, sans outil, par
 * le CLI — c'est lui qui sait présenter un jeton de compte, pas un appel
 * direct à l'API. Rend le message à afficher.
 */
export async function testAccountConnection(
  config: AllkinConfig,
  token: string | undefined,
  model: string | undefined,
): Promise<{ ok: boolean; message: string }> {
  const trial: AllkinConfig = { ...config, authMode: "oauth", oauthToken: token ?? config.oauthToken };
  if (!trial.oauthToken && !readMachineAccount()) {
    return { ok: false, message: t("data.account.nothingToTry") };
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 60_000);
  try {
    /* Le CLI ne rend pas une erreur d'authentification comme une erreur : il
       la ÉCRIT dans un message assistant (« Failed to authenticate. API Error:
       401 … ») et conclut par un résultat « success », sans un seul token
       produit. On lit donc le texte, pas seulement le verdict. */
    let text = "";
    for await (const message of query({
      prompt: "Réponds seulement : ok",
      options: {
        settingSources: [],
        tools: [],
        mcpServers: {},
        allowedTools: [],
        maxTurns: 1,
        abortController: abort,
        env: await resolveApiKeyEnv(trial),
        ...(model ? { model } : {}),
      },
    })) {
      if (message.type === "assistant") {
        for (const block of message.message.content) if (block.type === "text") text += block.text;
      }
      if (message.type === "result") {
        const produced = (message.usage?.output_tokens ?? 0) > 0;
        const failed = message.is_error || message.subtype !== "success" || /API Error|Failed to authenticate/i.test(text) || !produced;
        if (!failed) return { ok: true, message: model ? t("data.account.acceptedModel", { model }) : t("data.account.accepted") };
        const detail = text.trim() || ("errors" in message && Array.isArray(message.errors) ? message.errors.join(" ") : message.subtype);
        console.error(`[account] test failed (token given: ${Boolean(trial.oauthToken)}, machine account: ${Boolean(readMachineAccount())}, subtype: ${message.subtype}, is_error: ${String(message.is_error)}, output tokens: ${message.usage?.output_tokens ?? 0}): ${detail.slice(0, 500)}`);
        return { ok: false, message: friendly(detail) };
      }
    }
    return { ok: false, message: t("data.account.cliSilent") };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    console.error(`[account] test threw (aborted: ${abort.signal.aborted}): ${raw.slice(0, 500)}`);
    return { ok: false, message: abort.signal.aborted ? t("data.account.timeout") : friendly(raw) };
  } finally {
    clearTimeout(timer);
  }
}
