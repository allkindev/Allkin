import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { PROVIDER_PRESETS, fetchSameHost, forcerParamImpose, getService, prepareRequest, serviceSecrets, type ServiceConnection } from "./services-store.js";
import { recordServiceCall } from "./service-usage.js";
import { appendHistoryEvent } from "./history.js";
import { ensureAgentDataDir, resolveDataPath } from "./agent-data.js";
import { extraire, ExtractionError } from "./json-extract.js";
import { xmlVersObjet, XmlError } from "./xml-to-json.js";
import { appelMail } from "./mail-transport.js";
import { gmailCall } from "./gmail-api.js";
import { extractEmbeddedImage } from "./image-gen/types.js";

export const CALL_EXTERNAL_SERVICE_TOOL_NAME = "mcp__allkin-services__call_external_service";

/**
 * Au-delà, la réponse n'est pas rendue à l'agent : elle est écrite dans son
 * espace de fichiers, et il la fouille avec les outils qu'il a déjà.
 *
 * Le seuil est bas, et c'est délibéré. Ce qui entre dans le contexte d'une
 * conversation n'en sort plus : il est relu — et refacturé — à CHAQUE tour
 * suivant. Une réponse de 8 000 caractères (~2 000 tokens) reçue au troisième
 * tour d'une conversation qui en compte quinze se paie douze fois. Mesuré sur
 * une session réelle : le contexte est passé de 39 000 à 1 220 000 tokens en
 * treize tours, et le coût du tour de 0,12 $ à 1,96 $.
 *
 * Un fichier, lui, ne coûte que lorsqu'on le lit, et seulement le passage lu.
 *
 * L'ancien comportement — couper à 4 000 caractères — cumulait les deux
 * défauts : l'agent payait le début de la réponse à chaque tour ET n'avait
 * aucun moyen d'atteindre la suite. Le catalogue VPS d'OVH fait 6,2 Mo ;
 * coupé, il s'arrêtait au milieu de la première famille d'options sans que
 * rien ne le signale.
 */
const MAX_BODY_CHARS = 8_000;

/**
 * Retire la clé du service de ce qui va être RENDU à l'agent.
 *
 * « Un agent ne voit jamais une clé » est la promesse d'Allkin, et jusqu'ici
 * elle n'était tenue que d'un côté : le secret ne partait pas dans la requête
 * depuis le modèle. Mais rien n'empêchait l'API de le renvoyer, et beaucoup le
 * font — un flux Torznab répète la clé dans l'URL de téléchargement de CHAQUE
 * résultat, une API paginée la remet dans son lien « page suivante ». Une
 * simple recherche suffisait donc à déposer la clé dans le contexte, où elle
 * reste ensuite pour toute la conversation, et dans les fichiers de l'agent.
 *
 * La substitution vaut aussi pour la trace de la conversation et pour la
 * réponse écrite sur disque : elles dérivent toutes du même texte, masqué ici,
 * une fois pour toutes.
 *
 * Sous douze caractères on s'abstient : une clé courte risquerait de
 * correspondre à un fragment quelconque de la réponse et d'en corrompre le
 * contenu. Ces clés-là existent peu, et le remède serait pire.
 *
 * `exposeSecret` sur la connexion lève le masque. Voir ServiceConnection : cela
 * ne se justifie que pour les API dont les URL rendues sont inutilisables sans
 * leur clé, et c'est un choix de l'utilisateur, pas de l'agent.
 *
 * Le remplaçant est court À DESSEIN : un flux Torznab répète la clé dans vingt-
 * cinq liens, et une phrase explicative y coûterait mille caractères de contexte
 * pour dire vingt-cinq fois la même chose. L'explication vit dans le guide du
 * service, où elle n'est lue qu'une fois.
 */
function masquerSecret(texte: string, service: ServiceConnection): string {
  if (service.exposeSecret) return texte;
  // Every secret of the connection, not only the key: an API that echoes the
  // token it was called with would hand it to the agent. The service is read
  // again: the call itself may have renewed its token — or its account's.
  for (const secret of serviceSecrets(getService(service.id) ?? service)) {
    if (secret.length >= 12 && texte.includes(secret)) texte = texte.replaceAll(secret, "«clé masquée»");
  }
  return texte;
}

/** The same mask, for the other tools that hand an agent what a service answered (gmail-tool.ts). */
export const maskServiceSecrets = masquerSecret;

/** A file sent as the body of a call is read whole in memory: up to there. */
const BODY_FILE_MAX = 100 * 1024 * 1024;

/** What a file is, from its name, for the services that file it by type. */
const FILE_TYPES: Record<string, string> = {
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".html": "text/html", ".json": "application/json", ".xml": "application/xml",
  ".pdf": "application/pdf", ".zip": "application/zip",
  ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text", ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
};

class BodyFileError extends Error {}

/**
 * The body of a call that carries a file of the agent (`body_file`).
 *
 * Alone, the file is the body, as it is. With `body` beside it — the JSON
 * that describes the file: its name, its folder — the two leave together as
 * one `multipart/related` body, description first: the form Google's upload
 * endpoints read (`uploadType=multipart`).
 */
function fileBody(agentId: string, relative: string, described: string | undefined, contentType: string | undefined): { corps: Buffer; contentType: string } {
  let path: string;
  try {
    path = resolveDataPath(agentId, relative);
  } catch (error) {
    throw new BodyFileError(`body_file "${relative}" refused: ${error instanceof Error ? error.message : String(error)}`);
  }
  let size: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw new Error("not a file");
    size = stat.size;
  } catch {
    throw new BodyFileError(`body_file not found in your files: ${relative}`);
  }
  if (size > BODY_FILE_MAX) throw new BodyFileError(`body_file too large: ${Math.round(size / 1024 / 1024)} MB, at most ${BODY_FILE_MAX / 1024 / 1024} MB.`);
  const type = contentType && /^[\w.+-]+\/[\w.+-]+$/.test(contentType) ? contentType : (FILE_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream");
  const bytes = readFileSync(path);
  if (described === undefined) return { corps: bytes, contentType: type };
  let metadata: unknown;
  try {
    metadata = JSON.parse(described);
  } catch {
    throw new BodyFileError("With body_file, body is the JSON that describes the file (its name, its folder), or is left out.");
  }
  // A description without a name takes the file's: an upload named "Untitled" helps nobody.
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata) && !("name" in metadata) && !("title" in metadata)) {
    metadata = { name: basename(path), ...(metadata as Record<string, unknown>) };
  }
  const boundary = `allkin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return {
    corps: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    contentType: `multipart/related; boundary=${boundary}`,
  };
}

/**
 * Met le corps de la requête dans la forme que le service sait lire.
 *
 * L'agent écrit un objet JSON — c'est ce qu'un modèle produit naturellement, et
 * c'est ce que décrit le paramètre `body`. Mais beaucoup d'API auto-hébergées
 * ne lisent QUE de l'urlencodé : leur envoyer du JSON ne provoque pas d'erreur
 * franche, juste une requête qui ne fait rien. On convertit donc ici, d'après
 * la définition du service (voir ServiceDefinition.bodyFormat).
 *
 * Un corps qui n'est pas un objet JSON est laissé tel quel : c'est déjà une
 * chaîne prête à partir, l'agent savait ce qu'il faisait.
 */
function encoderCorps(provider: string, corps: string | undefined): { corps?: string; contentType: string } {
  if (!corps || PROVIDER_PRESETS[provider]?.bodyFormat !== "form") {
    return { corps, contentType: "application/json" };
  }
  let objet: unknown;
  try {
    objet = JSON.parse(corps);
  } catch {
    return { corps, contentType: "application/x-www-form-urlencoded" };
  }
  if (!objet || typeof objet !== "object" || Array.isArray(objet)) {
    return { corps, contentType: "application/x-www-form-urlencoded" };
  }
  const params = new URLSearchParams();
  for (const [cle, valeur] of Object.entries(objet as Record<string, unknown>)) {
    if (valeur === undefined || valeur === null) continue;
    // Les booléens deviennent "true"/"false" : c'est ce qu'attendent ces API,
    // pas "1"/"0" ni une absence de champ.
    params.set(cle, typeof valeur === "object" ? JSON.stringify(valeur) : String(valeur));
  }
  return { corps: params.toString(), contentType: "application/x-www-form-urlencoded" };
}

/** Nom de fichier lisible pour une réponse mise de côté. */
function nomFichierReponse(serviceId: string, chemin: string): string {
  const base = chemin.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "reponse";
  const horodatage = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `${serviceId}-${base}-${horodatage}.json`;
}

function createCallExternalServiceTool(
  enabledServiceIds: string[],
  sessionPath: string,
  lectureSeule: boolean,
  /** Pour ranger les réponses trop volumineuses dans l'espace de l'agent. */
  agentId: string
) {
  const METHODES_LECTURE = new Set(["GET", "HEAD", "PROPFIND"]);

  const tracer = (
    service: { id: string; label: string },
    method: string,
    path: string,
    status: number | null,
    ok: boolean,
    error?: string
  ) => {
    recordServiceCall(service.id, ok);
    try {
      appendHistoryEvent(sessionPath, {
        type: "service_call",
        timestamp: new Date().toISOString(),
        service: { serviceId: service.id, serviceLabel: service.label, method, path, status, ok, ...(error ? { error } : {}) },
      });
    } catch {
      // Journaliser ne doit jamais faire échouer l'appel lui-même.
    }
  };

  return tool(
    "call_external_service",
    "Appelle l'API d'un service externe connecté (ex: Google) au nom de l'utilisateur. " +
      "Utilise service_id parmi ceux listés dans la section « Services externes » du prompt système. " +
      (lectureSeule
        ? "Tu es en lecture seule sur ces services : seules les méthodes GET, HEAD et PROPFIND te sont ouvertes. " +
          "Une écriture est refusée — demande-la à l'utilisateur plutôt que de chercher un détour."
        : "La portée est limitée par les autorisations (scopes) accordées à la connexion. ") +
      "Chaque appel est inscrit dans le fil de la conversation : service, méthode, chemin et statut.",
    {
      service_id: z.string().describe("Identifiant du service à appeler"),
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "PROPFIND"]).describe("HTTP method (PROPFIND lists a WebDAV folder)"),
      path: z
        .string()
        .describe(
          "Chemin relatif à l'URL de base du service (ex: /gmail/v1/users/me/messages). " +
            "Pour une API dont l'URL de base est déjà l'endpoint et où seuls les paramètres varient " +
            "(Torznab), donne la requête seule — « ?t=caps » — ou une chaîne vide : ajouter « / » " +
            "changerait l'adresse."
        ),
      query: z.record(z.string(), z.string()).optional().describe("Paramètres de requête"),
      body: z.string().optional().describe("Corps de la requête (JSON déjà sérialisé si besoin)"),
      body_file: z
        .string()
        .optional()
        .describe(
          "Path of a file of yours to send as the body of the request, as it is — the way to upload a document, " +
            "an image, an archive (their content cannot go through `body`). Alone, the file is the whole body. " +
            "With `body` beside it (the JSON that describes the file: its name, its folder), both leave together " +
            "as one multipart/related upload — what Google's APIs read with uploadType=multipart. " +
            "The guide of the service says when to use it."
        ),
      content_type: z.string().optional().describe("With body_file: the type of the file (e.g. application/pdf), when its name does not say it"),
      save_as: z
        .string()
        .optional()
        .describe(
          "Nom de fichier sous lequel enregistrer la réponse dans tes fichiers, au lieu de te la " +
            "renvoyer. Indispensable pour un binaire (PDF, image, archive) : il ne peut pas être lu " +
            "dans une conversation. Le fichier atterrit à la racine de ton espace de données."
        ),
      extract: z
        .string()
        .optional()
        .describe(
          "Fragment de la réponse à renvoyer, au lieu de la réponse entière. Le filtrage a lieu " +
            "sur le serveur : ce qui est écarté ne te parvient pas et ne coûte rien. À utiliser dès " +
            "qu'une réponse est volumineuse et que tu sais ce que tu y cherches. " +
            "Syntaxe : « a.b » une clé ; « a.0 » un rang ; « a[] » chaque élément ; " +
            "« a[champ=valeur] » les éléments filtrés. Exemple : " +
            "plans[planCode=vps-2027-model1].addonFamilies[mandatory=true].addons"
        ),
    },
    async (args) => {
      if (lectureSeule && !METHODES_LECTURE.has(args.method)) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Refusé : tu es en lecture seule sur les services externes, et ${args.method} modifie des données. ` +
                "Explique à l'utilisateur ce qu'il faudrait changer ; lui seul peut t'ouvrir l'écriture, " +
                "depuis la page de cet agent.",
            },
          ],
          isError: true,
        };
      }

      if (!enabledServiceIds.includes(args.service_id)) {
        return {
          content: [{ type: "text" as const, text: `Service "${args.service_id}" non autorisé pour cet agent.` }],
          isError: true,
        };
      }

      const service = getService(args.service_id);
      if (!service) {
        return { content: [{ type: "text" as const, text: `Service inconnu : ${args.service_id}.` }], isError: true };
      }
      if (service.paused) {
        return {
          content: [{ type: "text" as const, text: `Service "${service.label}" is paused by the user: it cannot be called until they resume it.` }],
          isError: true,
        };
      }
      if (!service.apiBaseUrl) {
        return {
          content: [{ type: "text" as const, text: `Service "${service.label}" sans URL de base configurée.` }],
          isError: true,
        };
      }
      // A machine over SSH has no HTTP API: its own tools (ssh-tool.ts).
      if (PROVIDER_PRESETS[service.provider]?.ssh) {
        return {
          content: [{ type: "text" as const, text: `Service "${service.label}" is a machine reached over SSH: use ssh_run, ssh_read_file or ssh_write_file.` }],
          isError: true,
        };
      }

      try {
        // Le corps est calculé AVANT la préparation : sur une API qui signe,
        // l'empreinte porte dessus, et signer un corps qu'on modifierait
        // ensuite (paramètre imposé) donnerait une signature invalide.
        /* Une boîte mail n'a pas d'API HTTP : le transport mail rend un
           `Response` comme en rendrait fetch, et tout ce qui suit — save_as,
           extract, mise de côté des grosses réponses, trace — s'applique tel
           quel. Voir mail-transport.ts. */
        const mail = PROVIDER_PRESETS[service.provider]?.mail;
        /* A Gmail mailbox: what a model cannot write or read by hand — a
           message with attachments, a body in base64url — is done by the
           core, on the very path the agent named (gmail-api.ts). Whatever
           it does not handle goes to the API below, untouched. */
        const gmail =
          !mail && !args.body_file && PROVIDER_PRESETS[service.provider]?.gmail
            ? await gmailCall(service, args.method, args.path, args.query ?? {}, args.body, { agentId, saveAs: Boolean(args.save_as) })
            : null;
        const res = mail
          ? await appelMail(service, mail, args.method, args.path, args.query ?? {}, args.body, { agentId })
          : gmail ??
            (await (async () => {
              /* A file as the body: its bytes, read from the agent's files,
                 sent to the upload address of the service when its
                 definition names one. No signature covers it (a signing API
                 fingerprints a text body), so it is refused there. */
              if (args.body_file) {
                if (service.requestSigning) throw new BodyFileError("body_file is not available on this service: its requests are signed.");
                // The pinned parameter holds in the description too (see forcerParamImpose).
                const file = fileBody(agentId, args.body_file, forcerParamImpose(service, args.body), args.content_type);
                /* The description beside the file and the `uploadType` of the
                   address are one protocol — Google's: said here, so that an
                   upload does not fail on a parameter the model forgot. */
                const upload = Boolean(PROVIDER_PRESETS[service.provider]?.uploadBaseUrl);
                const query = { ...(args.query ?? {}) };
                if (upload && !query.uploadType && !/[?&]uploadType=/.test(args.path)) query.uploadType = args.body === undefined ? "media" : "multipart";
                const { url, headers } = await prepareRequest(service, args.path, query, args.method, "", { upload: true });
                return fetchSameHost(url, {
                  method: args.method,
                  headers: { ...headers, "Content-Type": file.contentType },
                  body: new Uint8Array(file.corps),
                });
              }
              const brut = forcerParamImpose(service, args.body);
              const { corps, contentType } = encoderCorps(service.provider, brut);
              const { url, headers } = await prepareRequest(
                service,
                args.path,
                args.query ?? {},
                args.method,
                corps ?? ""
              );
              return fetchSameHost(url, {
                method: args.method,
                headers: { ...headers, ...(corps ? { "Content-Type": contentType } : {}) },
                body: corps,
              });
            })());

        /* Enregistrement demandé : on prend les octets, jamais le texte. Un PDF
           lu en UTF-8 est irrécupérable, et le convertir en base64 pour le
           faire passer par la conversation coûterait des centaines de milliers
           de tokens pour un fichier que personne n'y lira. */
        if (args.save_as && res.ok) {
          const octets = Buffer.from(await res.arrayBuffer());
          tracer(service, args.method, args.path, res.status, true);
          // Un nom de fichier, pas un chemin : l'agent écrit chez lui, et
          // « ../ » n'a rien à faire là.
          let nom = args.save_as.replace(/[/\\]/g, "_").replace(/^\.+/, "").slice(0, 120) || "reponse.bin";
          /* Un nom d'image, mais une réponse JSON qui porte l'image en base64
             (Cloudflare, OpenAI…) : on enregistre l'image décodée, sans quoi le
             fichier « .jpg » serait du JSON qu'aucune visionneuse n'ouvre. */
          let contenu: Buffer = octets;
          let note = "";
          if (/\.(png|jpe?g|webp|gif)$/i.test(nom)) {
            const image = extractEmbeddedImage(octets);
            if (image) {
              contenu = image.bytes;
              const voulu = nom.split(".").pop()!.toLowerCase().replace("jpeg", "jpg");
              if (voulu !== image.ext) nom = nom.replace(/\.[^.]+$/, `.${image.ext}`);
              note = ` (image extraite de la réponse JSON, format ${image.ext.toUpperCase()})`;
            }
          }
          try {
            const dossier = ensureAgentDataDir(agentId);
            writeFileSync(join(dossier, nom), contenu);
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    `HTTP ${res.status} — ${contenu.length.toLocaleString("fr-FR")} octets enregistrés ` +
                    `dans tes fichiers : ${nom}${note}`,
                },
              ],
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: "text" as const, text: `Enregistrement impossible : ${message}` }],
              isError: true,
            };
          }
        }

        let text = masquerSecret(await res.text(), service);
        tracer(service, args.method, args.path, res.status, res.ok, res.ok ? undefined : text.slice(0, 200));

        /* Réponse XML : on la convertit en JSON avant tout le reste. Ce qui
           suit — extraction, mesure de taille, écriture sur disque — travaille
           alors sur la même matière que pour n'importe quelle autre API.

           En cas d'échec on garde le XML brut : une réponse illisible vaut
           mieux qu'une erreur qui masque ce que le service a réellement dit. */
        if (PROVIDER_PRESETS[service.provider]?.responseFormat === "xml" && res.ok && text.trim()) {
          try {
            // Compact, sans indentation : ce texte-là n'est pas fait pour être
            // lu tel quel — `extract` en tire ce qui sert, et l'indenter
            // doublerait le volume d'une réponse qu'on cherche à réduire.
            text = JSON.stringify(xmlVersObjet(text));
          } catch (error) {
            if (!(error instanceof XmlError)) throw error;
          }
        }

        /* L'extraction se fait AVANT toute mesure de taille : c'est tout son
           intérêt. Une réponse de 6 Mo dont on ne garde que deux cents
           caractères ne doit ni partir dans un fichier, ni encombrer le
           contexte — elle doit simplement devenir petite. */
        if (args.extract && res.ok) {
          try {
            const fragment = extraire(JSON.parse(text), args.extract);
            text = JSON.stringify(fragment, null, 2);
          } catch (error) {
            if (error instanceof ExtractionError) {
              return {
                content: [
                  {
                    type: "text" as const,
                    text:
                      `L'appel a réussi (HTTP ${res.status}) mais l'extraction « ${args.extract} » a échoué : ` +
                      `${error.message}\n\nRelance le même appel avec une expression corrigée, ou sans ` +
                      "« extract » si tu préfères explorer la réponse.",
                  },
                ],
                isError: true,
              };
            }
            // JSON invalide : la réponse n'est pas du JSON, on la rend telle quelle.
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    `HTTP ${res.status} — « extract » ne s'applique qu'à du JSON, or cette réponse n'en ` +
                    `est pas.\n${text.slice(0, MAX_BODY_CHARS)}`,
                },
              ],
            };
          }
        }

        if (text.length <= MAX_BODY_CHARS) {
          return { content: [{ type: "text" as const, text: `HTTP ${res.status}\n${text}` }] };
        }

        /* Réponse trop grosse pour un tour : on l'écrit plutôt que de la
           couper. Tronquer laissait l'agent avec un début de JSON invalide et
           aucun moyen d'atteindre la suite — un mur, pas une limite. Écrite
           dans son espace de données, elle devient consultable avec les outils
           qu'il possède déjà : Grep pour trouver la bonne ligne, Read (offset,
           limit) pour lire autour. */
        try {
          const dossier = ensureAgentDataDir(agentId);
          const nom = nomFichierReponse(args.service_id, args.path);
          writeFileSync(join(dossier, nom), text, "utf-8");
          const apercu = text.slice(0, 1500);
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `HTTP ${res.status} — a response of ${text.length.toLocaleString("en-US")} characters, ` +
                  `too large to be read here.\n\n` +
                  `It is saved in your files: ${nom}\n` +
                  `Search it with Grep (to locate what you are looking for), then Read with ` +
                  `offset and limit (to read the passage). Do not ask the API for it again: ` +
                  `it would come back just as large.\n\n` +
                  `Start of the content, as a hint:\n${apercu}\n[…]`,
              },
            ],
          };
        } catch (erreurEcriture) {
          // L'espace de données peut manquer (agent sans dossier, disque plein).
          // Mieux vaut alors une troncature annoncée que rien du tout.
          const message = erreurEcriture instanceof Error ? erreurEcriture.message : String(erreurEcriture);
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `HTTP ${res.status}\n${text.slice(0, MAX_BODY_CHARS)}\n\n` +
                  `[... COUPÉ à ${MAX_BODY_CHARS} caractères sur ${text.length} — ce n'est PAS la ` +
                  `réponse entière, ne conclus rien de son absence de suite. L'enregistrer a échoué : ${message}]`,
              },
            ],
          };
        }
      } catch (error) {
        // Tracé aussi quand rien n'est parti (réseau coupé, jeton irrécupérable) :
        // une tentative qui échoue reste une tentative, et c'est souvent celle
        // qu'on cherche à comprendre après coup.
        const message = error instanceof Error ? error.message : String(error);
        tracer(service, args.method, args.path, null, false, message);
        return {
          content: [{ type: "text" as const, text: `Échec de l'appel : ${message}` }],
          isError: true,
        };
      }
    }
  );
}

export function createServiceCallMcpServer(
  enabledServiceIds: string[],
  sessionPath: string,
  lectureSeule: boolean,
  agentId: string
) {
  return createSdkMcpServer({
    name: "allkin-services",
    version: "0.1.0",
    tools: [createCallExternalServiceTool(enabledServiceIds, sessionPath, lectureSeule, agentId)],
  });
}

/**
 * A service called by a script (`allkin service call`, one a shortcut runs,
 * most often): the same path as an agent's call — the server places the key or the
 * token, refuses any other host, and masks a secret the API would send back.
 * The script never holds a key: not in its text, not in its environment, not
 * in its history. No mailbox here (no HTTP API), no file saved: the answer
 * comes back as text, for the script to read.
 */
export async function callServiceForScript(
  serviceId: string,
  method: string,
  path: string,
  query: Record<string, string>,
  body: string | undefined,
): Promise<{ status: number; ok: boolean; text: string }> {
  const service = getService(serviceId);
  if (!service) throw new Error(`Unknown service: ${serviceId}.`);
  if (service.paused) throw new Error(`Service "${service.label}" is paused by the user.`);
  if (!service.apiBaseUrl) throw new Error(`Service "${service.label}" has no base URL.`);
  if (PROVIDER_PRESETS[service.provider]?.mail) throw new Error(`Service "${service.label}" is a mailbox: not callable from a script.`);
  if (PROVIDER_PRESETS[service.provider]?.ssh) throw new Error(`Service "${service.label}" is a machine over SSH: not callable from a script.`);
  const brut = forcerParamImpose(service, body);
  const { corps, contentType } = encoderCorps(service.provider, brut);
  const { url, headers } = await prepareRequest(service, path, query, method, corps ?? "");
  const res = await fetchSameHost(url, {
    method,
    headers: { ...headers, ...(corps ? { "Content-Type": contentType } : {}) },
    body: corps,
  });
  let text = masquerSecret(await res.text(), service);
  if (PROVIDER_PRESETS[service.provider]?.responseFormat === "xml" && res.ok && text.trim()) {
    try {
      text = JSON.stringify(xmlVersObjet(text));
    } catch (error) {
      if (!(error instanceof XmlError)) throw error;
    }
  }
  recordServiceCall(service.id, res.ok);
  return { status: res.status, ok: res.ok, text };
}
