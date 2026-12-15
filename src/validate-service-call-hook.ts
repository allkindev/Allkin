/**
 * Validation humaine des appels de service sensibles.
 *
 * Pendant longtemps, un agent devait faire valider un `ls` mais pouvait, avec
 * le droit d'écriture sur un service, payer un serveur sans que personne ne
 * soit consulté. Ce fichier ferme cet écart.
 *
 * POURQUOI ICI, ET PAS DANS LE PROMPT
 * -----------------------------------
 * On pourrait demander à l'agent, dans son prompt, de solliciter l'utilisateur
 * avant un achat. Ce serait une consigne, pas une garantie — et Allkin ne
 * protège jamais rien par une consigne (voir prompts/agent-rules.md). Trois
 * façons de la contourner sans la moindre mauvaise volonté : l'agent estime
 * qu'un panier n'est « qu'un devis », il enchaîne validation et paiement en
 * jugeant que l'accord portait sur les deux, ou une réponse de l'API contient
 * un texte qui le détourne — le contenu d'une API est une entrée non fiable,
 * exactement comme une page web.
 *
 * Le prompt garde un rôle, mais descriptif : il annonce que ces appels
 * passeront par une validation, ce qui évite à l'agent de s'étonner d'un refus
 * et d'aller chercher un détour. Il informe ; c'est ce fichier qui garantit.
 *
 * POURQUOI ICI, ET PAS DANS CHAQUE SERVICE
 * ----------------------------------------
 * Une définition de service décrit, elle n'exécute pas (voir
 * services/types.ts). Si chaque service portait son propre garde-fou, le
 * prochain devrait le réécrire, et celui qu'on ajoutera un soir de fatigue
 * n'en aurait aucun. La définition déclare `sensitivePaths`, ce hook applique
 * — pour tous, sans exception possible.
 */
import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { appendHistoryEvent } from "./history.js";
import { createCommandMatcher } from "./command-whitelist.js";
import { getService, PROVIDER_PRESETS, type ServiceConnection } from "./services-store.js";
import { CALL_EXTERNAL_SERVICE_TOOL_NAME } from "./service-call-tool.js";
import type { SensitivePath } from "./services/types.js";

interface CallServiceInput {
  service_id: string;
  method: string;
  path: string;
}

export type ApprovalRequester = (proposal: {
  command: string;
  explanation: string;
  riskLevel: string;
  /** The tool whose call waits for the approval (see validate-command-hook.ts). */
  tool?: string;
}) => Promise<boolean>;

/**
 * La règle qui s'applique à un appel, ou undefined s'il est libre.
 *
 * Première correspondance retenue, dans l'ordre de la déclaration : c'est ce
 * qui permet d'écrire une règle précise avant une règle large, comme dans une
 * table de pare-feu. Un `deny` placé après un `confirm` qui l'englobe ne
 * servirait à rien — l'ordre est la responsabilité de la définition.
 */
function ruleFor(rules: SensitivePath[], method: string, path: string): SensitivePath | undefined {
  return rules.find((rule) => {
    if (rule.method !== "*" && rule.method !== method) return false;
    // Le même moteur de jokers que la liste blanche des commandes : ancré sur
    // la chaîne entière, jamais une recherche de sous-chaîne. « /me/order/*/pay »
    // ne doit pas laisser passer « /me/order/1/payX/autre-chose ».
    return createCommandMatcher([rule.path])(path);
  });
}

/**
 * The path as the service will read it, or null when it cannot be told.
 *
 * A rule is only worth something if it is compared with what runs. The
 * executors do not take the path as it is written: the mail transport decodes
 * each segment (`/%73end` is `/send`), and an HTTP address turns `\` into `/`
 * and drops tabs and line breaks (`/me\order\1\pay` is `/me/order/1/pay`).
 * Compared as written, both forms walked past the rules — the confirmation of
 * a sending, the refusal of a payment. So the same reading is done here, once:
 * separators unified, each segment decoded, and nothing that climbs.
 *
 * Decoded once, as a server does: `%2570ay` is the literal `%70ay`, not `pay`.
 */
function normalizePath(path: string): string | null {
  const written = path
    .trim()
    .split("?")[0]
    .split("#")[0]
    .replace(/[\t\n\r]/g, "")
    .replace(/\\/g, "/");
  const segments: string[] = [];
  for (const part of written.split("/")) {
    if (!part) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (decoded === "." || decoded === ".." || /[\0-\x1f]/.test(decoded)) return null;
    segments.push(decoded);
  }
  return `/${segments.join("/")}`;
}

export function createValidateServiceCallHook(
  sessionPath: string,
  requestApproval: ApprovalRequester
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};

    const preInput = input as PreToolUseHookInput;
    if (preInput.tool_name !== CALL_EXTERNAL_SERVICE_TOOL_NAME) return {};

    const args = preInput.tool_input as unknown as CallServiceInput;
    const method = String(args.method ?? "").toUpperCase();
    const rawPath = String(args.path ?? "");

    // Un chemin qui remonte l'arborescence ne peut pas être comparé
    // honnêtement à un motif : « /domain/../me/order/1/pay » satisfait
    // « /domain/* » tout en visant le paiement. On refuse la forme plutôt que
    // de tenter de la résoudre.
    if (rawPath.includes("..")) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Chemin refusé : il contient « .. ». Donne le chemin direct de l'appel, sans remontée.",
        },
      };
    }

    const service = getService(args.service_id);
    // Service inconnu : ce n'est pas à ce hook de le dire. L'outil le refusera
    // avec un message qui lui appartient — on ne se met pas en travers.
    if (!service) return {};

    return judgeServiceCalls({
      sessionPath,
      requestApproval,
      service,
      calls: [{ method, path: rawPath }],
      tool: CALL_EXTERNAL_SERVICE_TOOL_NAME,
    });
  };
}

type HookAnswer = Awaited<ReturnType<HookCallback>>;

/**
 * The verdict of a service's rules on what a tool call is about to run.
 *
 * One place for every tool that reaches a service: `call_external_service`,
 * whose call names its path, and the tools that are sugar over an API (Gmail's,
 * gmail-tool.ts), which hand over the calls they will make. A refusal of one
 * call refuses the whole; several calls that wait for the user are one card.
 *
 * `summary` says the call on the card by what matters in it — who a mail goes
 * to, its subject — in place of the method and the path, which mean little to
 * a person; the rule's own label and warning stay beside it. Worked out only
 * when a card or a refusal needs it: it may cost a read of the service.
 */
export async function judgeServiceCalls(options: {
  sessionPath: string;
  requestApproval: ApprovalRequester;
  service: ServiceConnection;
  calls: { method: string; path: string }[];
  tool: string;
  summary?: () => Promise<string | undefined>;
}): Promise<HookAnswer> {
  const { sessionPath, requestApproval, service, calls, tool } = options;
  const rules = PROVIDER_PRESETS[service.provider]?.sensitivePaths;
  if (!rules?.length) return {};

  const said = async (call: { method: string; path: string }): Promise<string> => {
    // A summary that cannot be read (the service does not answer) leaves the call itself.
    const words = options.summary ? await options.summary().catch(() => undefined) : undefined;
    return words ?? `${call.method} ${call.path}`;
  };
  let refused: { call: { method: string; path: string }; rule: SensitivePath } | undefined;
  let asked: { call: { method: string; path: string }; rule: SensitivePath } | undefined;
  for (const call of calls) {
    const path = normalizePath(call.path);
    if (path === null) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Path refused: it is badly encoded, or one of its segments climbs once decoded. Give the direct path of the call.",
        },
      };
    }
    const rule = ruleFor(rules, call.method.toUpperCase(), path);
    // Exception explicite : la règle existe justement pour dire « celui-là,
    // laisse-le passer » avant une règle plus large. Rien à demander, rien à
    // journaliser de particulier — l'appel est tracé comme tous les autres.
    if (!rule || rule.action === "allow") continue;
    if (rule.action === "deny") refused ??= { call, rule };
    else asked ??= { call, rule };
  }

  if (refused) {
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp: new Date().toISOString(),
      command: `${await said(refused.call)} (${service.label})`,
      explanation: refused.rule.label,
      risk_level: "élevé",
      status: "refused",
    });
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          `Interdit sur "${service.label}" : ${refused.rule.label}. Cet appel n'est ouvert à aucun agent, ` +
          "quel que soit son droit. Explique-le à l'utilisateur plutôt que d'essayer un autre chemin.",
      },
    };
  }

  if (!asked) return {};

  /* L'utilisateur a levé la validation sur cette connexion (« Agir sans
     validation »). Seule la QUESTION est levée : un « deny » reste un refus,
     d'où l'ordre des tests — le refus d'abord. */
  if (service.autoApprove) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
  }

  // La demande emprunte la carte de validation des commandes : même
  // présentation, même journal, même bascule d'auto-approbation. L'utilisateur
  // n'a pas à apprendre un second dispositif pour un même geste — décider si
  // l'agent a le droit de faire ça, maintenant.
  const command = `${await said(asked.call)}  ·  ${service.label}`;
  const explanation = asked.rule.warning ? `${asked.rule.label} — ${asked.rule.warning}` : asked.rule.label;

  const approved = await requestApproval({ command, explanation, riskLevel: "élevé", tool });

  if (!approved) {
    appendHistoryEvent(sessionPath, {
      type: "command",
      timestamp: new Date().toISOString(),
      command,
      explanation,
      risk_level: "élevé",
      status: "refused",
    });
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          "Appel refusé par l'utilisateur. N'essaie pas de l'obtenir autrement — demande-lui ce qu'il préfère.",
      },
    };
  }

  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
    },
  };
}
