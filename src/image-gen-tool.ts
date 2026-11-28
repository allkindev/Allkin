/**
 * generate_image : l'agent décrit une image, Allkin la fait générer par le
 * service d'images réglé (src/image-gen/), la range dans `data/images/` et
 * l'affiche dans la conversation.
 *
 * Ce que l'agent reçoit en retour, c'est le CHEMIN du fichier, jamais l'image :
 * un PNG en base64 pèse des centaines de milliers de tokens, relus à chaque
 * tour suivant — pour une image que l'utilisateur voit déjà dans le fil.
 *
 * Monté seulement quand l'agent a le droit « Peut générer des images » ET
 * qu'un service d'images est réglé (voir agent-worker.ts) : l'un sans l'autre
 * ne donne aucun outil.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { ensureAgentDataDir } from "./agent-data.js";
import { appendHistoryEvent, type ImageRecord } from "./history.js";
import { resolveImageGen, type ImageShape } from "./image-gen/index.js";

export const GENERATE_IMAGE_TOOL_NAME = "mcp__allkin-images__generate_image";

/** Par appel. Au-delà, c'est une rafale qu'on ne regardera pas — et le quota
 *  gratuit du jour s'épuise vite. */
const MAX_PER_CALL = 4;
/** Générations simultanées pour tout le process de l'agent (plusieurs
 *  sessions peuvent tourner en parallèle). */
const MAX_IN_FLIGHT = 3;
let inFlight = 0;

/** « Un chat roux sur un toit » → « un-chat-roux-sur-un-toit ». */
function slug(text: string): string {
  const complet = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (complet.length <= 40) return complet || "image";
  // Coupé entre deux mots, pas au milieu d'un.
  const coupe = complet.slice(0, 41);
  const tiret = coupe.lastIndexOf("-");
  return coupe.slice(0, tiret > 10 ? tiret : 40);
}

function horodatage(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function createImageGenMcpServer(
  agentId: string,
  sessionPath: string,
  /** Prévient le fil en direct ; l'historique, lui, garde la trace pour les
   *  rechargements. */
  onImage: (record: ImageRecord, timestamp: string) => void
) {
  const generateImage = tool(
    "generate_image",
    "Génère une ou plusieurs images à partir d'une description, les enregistre dans tes fichiers " +
      "(dossier images/) et les affiche à l'utilisateur dans la conversation. Tu reçois les chemins " +
      "des fichiers, pas les images : tu ne peux pas les voir. N'appelle cet outil que si l'on te " +
      "demande une image.",
    {
      prompt: z
        .string()
        .min(3)
        .max(2000)
        .describe(
          "Description de l'image, de préférence en anglais : sujet, style, cadrage, lumière, " +
            "couleurs, ambiance. Précise et concrète — le modèle ne connaît pas la conversation."
        ),
      shape: z
        .enum(["square", "portrait", "landscape"])
        .optional()
        .describe("Format : square (défaut), portrait ou landscape. Certains modèles ne font que du carré."),
      count: z.number().int().min(1).max(MAX_PER_CALL).optional().describe(`Nombre de variantes, 1 à ${MAX_PER_CALL} (défaut 1).`),
      negative_prompt: z.string().max(500).optional().describe("Ce qu'il faut éviter (ignoré par certains modèles)."),
      name: z.string().max(60).optional().describe("Nom court pour le fichier ; déduit de la description sinon."),
    },
    async (args) => {
      const gen = resolveImageGen();
      if (!gen) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                "No image service is set. Tell the user to switch images on, on the page of a service that draws (Services).",
            },
          ],
          isError: true,
        };
      }
      if (inFlight >= MAX_IN_FLIGHT) {
        return {
          content: [{ type: "text" as const, text: "Trop de générations en cours : attends la fin des précédentes." }],
          isError: true,
        };
      }

      const count = args.count ?? 1;
      const shape: ImageShape = args.shape ?? "square";
      const base = `${horodatage()}-${slug(args.name || args.prompt)}`;
      const dossier = join(ensureAgentDataDir(agentId), "images");
      mkdirSync(dossier, { recursive: true, mode: 0o700 });

      const chemins: string[] = [];
      const erreurs: string[] = [];
      inFlight++;
      try {
        for (let i = 0; i < count; i++) {
          const debut = Date.now();
          try {
            const image = await gen.provider.generate(gen.service, gen.model, {
              prompt: args.prompt,
              shape,
              negativePrompt: args.negative_prompt,
            });
            const nom = `${base}${count > 1 ? `-${i + 1}` : ""}.${image.ext}`;
            writeFileSync(join(dossier, nom), image.bytes, { mode: 0o600 });
            const record: ImageRecord = {
              path: `images/${nom}`,
              prompt: args.prompt,
              model: gen.model,
              serviceLabel: gen.service.label,
              shape,
              bytes: image.bytes.length,
              durationMs: Date.now() - debut,
            };
            const timestamp = new Date().toISOString();
            try {
              appendHistoryEvent(sessionPath, { type: "image", timestamp, image: record });
            } catch {
              // La trace ne doit jamais faire échouer la génération.
            }
            onImage(record, timestamp);
            chemins.push(record.path);
          } catch (error) {
            erreurs.push(error instanceof Error ? error.message : String(error));
            // Même cause, même effet pour les suivantes (jeton, quota) : on
            // n'insiste pas.
            break;
          }
        }
      } finally {
        inFlight--;
      }

      if (chemins.length === 0) {
        return {
          content: [{ type: "text" as const, text: `Génération impossible : ${erreurs[0] ?? "raison inconnue"}.` }],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: "text" as const,
            text:
              `${chemins.length} image${chemins.length > 1 ? "s" : ""} générée${chemins.length > 1 ? "s" : ""} ` +
              `(${gen.model}) et affichée${chemins.length > 1 ? "s" : ""} à l'utilisateur :\n` +
              chemins.map((c) => `- ${c}`).join("\n") +
              (erreurs.length ? `\nLes suivantes ont échoué : ${erreurs[0]}.` : "") +
              (chemins.length > 1
                ? "\nNe les décris pas comme si tu les voyais : tu ne les vois pas."
                : "\nNe la décris pas comme si tu la voyais : tu ne la vois pas."),
          },
        ],
      };
    }
  );

  return createSdkMcpServer({ name: "allkin-images", version: "0.1.0", tools: [generateImage] });
}
