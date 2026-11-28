/**
 * Report du mot de passe d'Allkin sur le COMPTE SYSTÈME qui le fait tourner.
 *
 * POURQUOI
 * --------
 * Une machine Allkin livrée à quelqu'un ne doit avoir qu'un seul mot de passe,
 * et son propriétaire doit en être le seul dépositaire. Changer celui de
 * l'interface change donc aussi celui du compte Unix sous lequel le service
 * tourne (root dans un conteneur livré, l'utilisateur courant sur un poste) :
 * l'interface web et le shell s'ouvrent avec le même secret, que personne
 * d'autre ne connaît.
 *
 * COMMENT
 * -------
 * `chpasswd` lit « utilisateur:motdepasse » sur son entrée standard. Aucun
 * shell n'intervient — le mot de passe n'apparaît donc ni dans une ligne de
 * commande (que `ps` afficherait) ni dans un fichier temporaire. En root,
 * `chpasswd` est appelé directement ; sinon on passe par `sudo -n`, qui échoue
 * franchement plutôt que de réclamer un mot de passe sur un terminal absent.
 *
 * QUAND
 * -----
 * Seulement si la distribution le demande : `systemPassword.sync` à true dans
 * allkin.config.json (ou allkin.config.local.json). Faux par défaut — sur un
 * poste ou un serveur existant, Allkin ne touche pas au mot de passe de session
 * de quelqu'un. Il n'y a volontairement aucun réglage dans l'interface.
 *
 * CE QUI PEUT ÉCHOUER, ET CE QU'ON EN FAIT
 * ----------------------------------------
 * Sur un poste de développement, le service tourne sous un compte ordinaire
 * sans sudo sans mot de passe : le report est alors impossible. Ce n'est pas
 * une raison pour empêcher de changer le mot de passe d'Allkin — l'appelant
 * enregistre le sien et REMONTE l'échec à l'utilisateur, qui saura que son
 * compte système, lui, n'a pas suivi.
 */
import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { t } from "./i18n.js";

/** Au-delà, c'est que `chpasswd` (ou sudo) attend quelque chose qui ne viendra pas. */
const TIMEOUT_MS = 10_000;

export interface SystemPasswordResult {
  ok: boolean;
  /** Compte visé — celui qui fait tourner Allkin. */
  user: string;
  /** Pourquoi ça n'a pas marché, en une phrase lisible. */
  error?: string;
}

export function systemUserName(): string {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER ?? process.env.LOGNAME ?? "";
  }
}

function runChpasswd(user: string, password: string): Promise<SystemPasswordResult> {
  const root = process.getuid?.() === 0;
  const command = root ? "chpasswd" : "sudo";
  const args = root ? [] : ["-n", "chpasswd"];

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["pipe", "ignore", "pipe"] });
    } catch (error) {
      resolve({ ok: false, user, error: t("data.systemPassword.spawnFailed", { command, detail: (error as Error).message }) });
      return;
    }

    let stderr = "";
    let settled = false;
    const finish = (result: SystemPasswordResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ ok: false, user, error: t("data.systemPassword.noAnswer", { command }) });
    }, TIMEOUT_MS);

    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({
        ok: false,
        user,
        error:
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? t("data.systemPassword.commandMissing", { command })
            : t("data.systemPassword.spawnFailed", { command, detail: error.message }),
      });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        finish({ ok: true, user });
        return;
      }
      const detail = stderr.trim().split("\n").pop() ?? "";
      const sansSudo = !root && /password is required|sudo:/i.test(stderr);
      finish({
        ok: false,
        user,
        error: sansSudo
          ? t("data.systemPassword.noSudo")
          : detail
            ? t("data.systemPassword.refusedDetail", { code: code ?? "?", detail })
            : t("data.systemPassword.refused", { code: code ?? "?" }),
      });
    });

    // Le secret ne passe que par là : ni argument, ni fichier, ni variable.
    child.stdin.end(`${user}:${password}\n`);
  });
}

/**
 * Donne `password` au compte système qui fait tourner Allkin. Ne lève jamais :
 * un échec est une information à afficher, pas une panne.
 */
export async function setSystemPassword(password: string): Promise<SystemPasswordResult> {
  const user = systemUserName();
  if (!user) return { ok: false, user: "", error: t("data.systemPassword.unknownAccount") };
  // `chpasswd` lit une ligne par compte : un retour à la ligne couperait le mot
  // de passe en deux, et le reste serait pris pour un autre compte.
  if (/[\n\r]/.test(password)) return { ok: false, user, error: t("data.systemPassword.newline") };
  if (!/^[A-Za-z0-9._-]+$/.test(user)) return { ok: false, user, error: t("data.systemPassword.unexpectedUser", { user }) };
  return runChpasswd(user, password);
}
