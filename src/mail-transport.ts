/**
 * Transport mail : IMAP pour lire et ranger, SMTP pour envoyer.
 *
 * POURQUOI UN TRANSPORT, ET PAS UNE DÉFINITION DE PLUS
 * ----------------------------------------------------
 * Un service Allkin décrit une API HTTP : un secret à poser, un hôte à ne pas
 * quitter. Une boîte mail n'en a pas. Le webmail d'OVH (Roundcube) n'est pas
 * une API — il rend du HTML et réclame un jeton CSRF à chaque formulaire — et
 * s'y connecter en imitant un navigateur casserait à la première mise à jour de
 * l'interface. Le seul contrat stable d'une boîte mail, c'est IMAP et SMTP.
 *
 * On ne fait pas pour autant un second outil. L'agent garde
 * `call_external_service`, et ce module lui présente la boîte comme une petite
 * API REST (voir `agentGuide` dans services/ovh-mail) : des chemins, des
 * méthodes, des réponses JSON. Il rend un `Response` ordinaire, si bien que
 * tout ce qui suit l'appel — `extract`, `save_as`, mise de côté des grosses
 * réponses, trace dans le fil — s'applique sans une ligne de plus. Et le hook
 * des appels sensibles voit des chemins, donc l'envoi et la suppression
 * définitive se valident exactement comme un paiement chez OVH.
 *
 * LE CHEMIN EST LA SEULE VÉRITÉ
 * -----------------------------
 * Le hook décide sur le chemin, sans la query string. Aucune action
 * destructrice ne dépend donc d'un paramètre : « supprimer définitivement » a
 * son propre chemin (`…/permanent`), et non un `?permanent=true` que le hook ne
 * verrait pas. Un nom de dossier est UN segment, encodé : `INBOX%2FClients`. Un
 * « / » en clair ajouterait des segments, la route ne correspondrait plus, et
 * l'appel serait refusé — plutôt que d'être compris autrement que le hook ne
 * l'a compris.
 *
 * Une connexion IMAP par appel. Quelques centaines de millisecondes de plus,
 * mais aucun état à garder entre deux tours, rien qui meure en silence pendant
 * la nuit, et un mot de passe changé pris en compte à l'appel suivant.
 */
import { ImapFlow, type ListResponse, type MessageAddressObject, type SearchObject } from "imapflow";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { simpleParser, type AddressObject } from "mailparser";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { resolveDataPath } from "./agent-data.js";
import { t, tn } from "./i18n.js";
import type { ServiceConnection } from "./services-store.js";
import type { MailTransport } from "./services/types.js";

/** Ce que le transport a besoin de savoir de l'appelant. */
export interface MailCallContext {
  /** Pour joindre des fichiers de l'agent à un envoi. Absent = pas de pièce jointe. */
  agentId?: string;
}

/** Au-delà, une liste de messages est coupée : l'agent pagine avec `offset`. */
const LIMITE_MAX = 100;
const LIMITE_DEFAUT = 20;
/** Corps texte rendu avec un message. Le reste s'obtient par `/source`. */
const TEXTE_MAX = 20_000;
/** Plafond d'une pièce jointe envoyée — celui d'OVH MX Plan est de 100 Mo par message, on reste loin. */
const PIECE_JOINTE_MAX = 25 * 1024 * 1024;

class MailError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

/**
 * Hôte et port IMAP, tirés de l'URL de base de la connexion.
 *
 * L'URL s'écrit `imaps://ssl0.ovh.net` ; un simple nom d'hôte est accepté aussi,
 * c'est ce qu'un utilisateur colle depuis la page d'aide d'OVH.
 */
function hoteImap(service: ServiceConnection, mail: MailTransport): { host: string; port: number } {
  const brut = (service.apiBaseUrl ?? "").trim();
  if (!brut) throw new MailError(400, t("data.mail.noServer", { label: service.label }));
  const url = new URL(/^[a-z]+:\/\//i.test(brut) ? brut : `imaps://${brut}`);
  return { host: url.hostname, port: url.port ? Number(url.port) : mail.imapPort };
}

function identifiants(service: ServiceConnection): { user: string; pass: string } {
  if (!service.clientId || !service.clientSecret) {
    throw new MailError(400, t("data.mail.noCredentials", { label: service.label }));
  }
  return { user: service.clientId, pass: service.clientSecret };
}

function clientImap(service: ServiceConnection, mail: MailTransport): ImapFlow {
  const { host, port } = hoteImap(service, mail);
  return new ImapFlow({
    host,
    port,
    secure: true,
    auth: identifiants(service),
    // Sans quoi imapflow écrit chaque commande sur la sortie standard —
    // mot de passe compris, au moment du LOGIN.
    logger: false,
    connectionTimeout: 15_000,
  });
}

/**
 * The SMTP host and port. The same host as IMAP, unless the address names
 * another one in its query — `imaps://imap.gmail.com?smtp=smtp.gmail.com:465`
 * — for the providers that split the two (Gmail). A port after the host
 * overrides the definition's.
 */
function hoteSmtp(service: ServiceConnection, mail: MailTransport): { host: string; port: number } {
  const brut = (service.apiBaseUrl ?? "").trim();
  const url = new URL(/^[a-z]+:\/\//i.test(brut) ? brut : `imaps://${brut}`);
  const smtp = url.searchParams.get("smtp")?.trim();
  if (!smtp) return { host: url.hostname, port: mail.smtpPort };
  const [host, port] = smtp.split(":");
  return { host, port: port ? Number(port) || mail.smtpPort : mail.smtpPort };
}

function transportSmtp(service: ServiceConnection, mail: MailTransport) {
  const { host, port } = hoteSmtp(service, mail);
  return nodemailer.createTransport({
    host,
    port,
    // 465 : TLS d'emblée. 587 : STARTTLS, et on l'EXIGE — sans requireTLS, un
    // serveur qui ne l'annoncerait pas recevrait le mot de passe en clair.
    secure: port === 465,
    requireTLS: port !== 465,
    auth: identifiants(service),
    connectionTimeout: 15_000,
  });
}

/** Un dossier, tel qu'on le montre à l'agent. */
function decrireDossier(d: ListResponse) {
  return {
    path: d.path,
    // Ce qu'il faut mettre dans un chemin d'appel : le dossier encodé en UN segment.
    id: encodeURIComponent(d.path),
    ...(d.specialUse ? { role: d.specialUse.replace(/^\\/, "").toLowerCase() } : {}),
    ...(d.status ? { messages: d.status.messages, unseen: d.status.unseen } : {}),
  };
}

function adresses(liste: MessageAddressObject[] | undefined): string[] | undefined {
  if (!liste?.length) return undefined;
  return liste.map((a) => (a.name ? `${a.name} <${a.address ?? ""}>` : a.address ?? "")).filter(Boolean);
}

function adressesParsees(champ: AddressObject | AddressObject[] | undefined): string[] | undefined {
  if (!champ) return undefined;
  const tous = (Array.isArray(champ) ? champ : [champ]).flatMap((a) => a.value);
  return tous.length ? tous.map((a) => (a.name ? `${a.name} <${a.address ?? ""}>` : a.address ?? "")) : undefined;
}

/**
 * Le dossier qui joue un rôle — corbeille, envoyés, brouillons.
 *
 * On croit d'abord le serveur (SPECIAL-USE), puis le nom : Dovecot chez OVH
 * nomme ses dossiers « Trash », « Sent », « Drafts », parfois préfixés
 * « INBOX. ». imapflow fait déjà ce rapprochement par nom (specialUseSource
 * « name ») : il suffit de lire son résultat.
 */
async function dossierDeRole(client: ImapFlow, role: "\\Trash" | "\\Sent" | "\\Drafts"): Promise<string | undefined> {
  const dossiers = await client.list();
  return dossiers.find((d) => d.specialUse === role)?.path;
}

/** `12` ou `12,13,40` — jamais une plage : l'agent désigne ce qu'il a vu. */
function uids(segment: string): string {
  if (!/^\d+(,\d+)*$/.test(segment)) {
    throw new MailError(400, `« ${segment} » n'est pas un identifiant de message (uid) : un nombre, ou plusieurs séparés par des virgules.`);
  }
  return segment;
}

function objet(corps: string | undefined): Record<string, unknown> {
  if (!corps?.trim()) return {};
  try {
    const o = JSON.parse(corps);
    if (o && typeof o === "object" && !Array.isArray(o)) return o as Record<string, unknown>;
  } catch {
    // traité juste en dessous
  }
  throw new MailError(400, "Le corps doit être un objet JSON.");
}

function listeAdresses(v: unknown): string[] | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string") return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v as string[];
  throw new MailError(400, "Une adresse s'écrit en chaîne, ou en liste de chaînes.");
}

/* ------------------------------------------------------------------ */
/* Lecture                                                            */
/* ------------------------------------------------------------------ */

async function listerMessages(client: ImapFlow, dossier: string, query: Record<string, string>) {
  const limite = Math.min(Math.max(Number(query.limit) || LIMITE_DEFAUT, 1), LIMITE_MAX);
  const decalage = Math.max(Number(query.offset) || 0, 0);

  const critere: SearchObject = {};
  if (query.unseen === "true") critere.seen = false;
  if (query.flagged === "true") critere.flagged = true;
  for (const champ of ["from", "to", "subject", "text", "body"] as const) {
    if (query[champ]) critere[champ] = query[champ];
  }
  if (query.since) critere.since = query.since;
  if (query.before) critere.before = query.before;
  if (!Object.keys(critere).length) critere.all = true;

  const verrou = await client.getMailboxLock(dossier, { readOnly: true });
  try {
    const trouves = (await client.search(critere, { uid: true })) || [];
    // Les plus récents d'abord : c'est ce qu'on cherche neuf fois sur dix, et
    // les uid croissent avec l'arrivée des messages.
    const tries = [...trouves].sort((a, b) => b - a);
    const page = tries.slice(decalage, decalage + limite);
    const messages = [];
    if (page.length) {
      for await (const m of client.fetch(page.join(","), { uid: true, envelope: true, flags: true, size: true, internalDate: true }, { uid: true })) {
        messages.push({
          uid: m.uid,
          date: m.envelope?.date ?? m.internalDate,
          from: adresses(m.envelope?.from),
          to: adresses(m.envelope?.to),
          subject: m.envelope?.subject,
          seen: m.flags?.has("\\Seen") ?? false,
          flagged: m.flags?.has("\\Flagged") ?? false,
          answered: m.flags?.has("\\Answered") ?? false,
          size: m.size,
        });
      }
      messages.sort((a, b) => b.uid - a.uid);
    }
    return { mailbox: dossier, total: tries.length, offset: decalage, count: messages.length, messages };
  } finally {
    verrou.release();
  }
}

async function source(client: ImapFlow, dossier: string, uid: string): Promise<Buffer> {
  const verrou = await client.getMailboxLock(dossier, { readOnly: true });
  try {
    const m = await client.fetchOne(uid, { uid: true, source: true }, { uid: true });
    if (!m || !m.source) throw new MailError(404, `Aucun message d'uid ${uid} dans « ${dossier} ».`);
    return m.source;
  } finally {
    verrou.release();
  }
}

async function lireMessage(client: ImapFlow, dossier: string, uid: string, query: Record<string, string>) {
  const brut = await source(client, dossier, uid);
  const m = await simpleParser(brut);
  // Le texte d'abord : le HTML d'un mail commercial fait vite 100 000
  // caractères de mise en page pour trois phrases. Il n'est rendu que sur
  // demande, et le texte à défaut est tiré du HTML par mailparser.
  const texte = m.text ?? "";
  return {
    uid: Number(uid),
    mailbox: dossier,
    messageId: m.messageId,
    date: m.date,
    from: adressesParsees(m.from),
    to: adressesParsees(m.to),
    cc: adressesParsees(m.cc),
    replyTo: adressesParsees(m.replyTo),
    subject: m.subject,
    text: texte.length > TEXTE_MAX ? texte.slice(0, TEXTE_MAX) + `\n[… coupé à ${TEXTE_MAX} caractères sur ${texte.length} — le message entier est sur …/source]` : texte,
    ...(query.html === "true" && m.html ? { html: m.html } : {}),
    attachments: m.attachments.map((a, index) => ({
      index,
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
    })),
  };
}

async function pieceJointe(client: ImapFlow, dossier: string, uid: string, index: string): Promise<Response> {
  const m = await simpleParser(await source(client, dossier, uid));
  const a = m.attachments[Number(index)];
  if (!/^\d+$/.test(index) || !a) {
    throw new MailError(404, `Pas de pièce jointe n°${index} dans ce message (il en a ${m.attachments.length}).`);
  }
  return new Response(new Uint8Array(a.content), {
    status: 200,
    headers: { "Content-Type": a.contentType || "application/octet-stream" },
  });
}

/* ------------------------------------------------------------------ */
/* Écriture                                                           */
/* ------------------------------------------------------------------ */

async function modifierDrapeaux(client: ImapFlow, dossier: string, uid: string, corps: Record<string, unknown>) {
  const correspondances: Record<string, string> = { seen: "\\Seen", flagged: "\\Flagged", answered: "\\Answered" };
  const ajouter: string[] = [];
  const retirer: string[] = [];
  for (const [cle, drapeau] of Object.entries(correspondances)) {
    if (corps[cle] === true) ajouter.push(drapeau);
    if (corps[cle] === false) retirer.push(drapeau);
  }
  if (!ajouter.length && !retirer.length) {
    throw new MailError(400, "Rien à changer : donne seen, flagged ou answered, à true ou false.");
  }
  const verrou = await client.getMailboxLock(dossier);
  try {
    if (ajouter.length) await client.messageFlagsAdd(uid, ajouter, { uid: true });
    if (retirer.length) await client.messageFlagsRemove(uid, retirer, { uid: true });
  } finally {
    verrou.release();
  }
  return { ok: true, uids: uid, added: ajouter, removed: retirer };
}

async function deplacer(client: ImapFlow, dossier: string, uid: string, vers: string, copie: boolean) {
  const verrou = await client.getMailboxLock(dossier);
  try {
    const r = copie
      ? await client.messageCopy(uid, vers, { uid: true })
      : await client.messageMove(uid, vers, { uid: true });
    if (!r) throw new MailError(404, `Aucun message d'uid ${uid} dans « ${dossier} ».`);
    return { ok: true, from: dossier, to: vers, uidMap: r.uidMap ? Object.fromEntries(r.uidMap) : undefined };
  } finally {
    verrou.release();
  }
}

/**
 * À la corbeille — ce qu'on attend d'un « supprimer » : réversible.
 *
 * Dans la corbeille elle-même, on refuse plutôt que d'effacer : effacer pour de
 * bon a son propre chemin, que l'utilisateur peut soumettre à validation. Si
 * « supprimer » effaçait selon le dossier où l'on se trouve, le même chemin
 * serait tantôt anodin, tantôt irréversible — et le hook ne saurait pas lequel.
 */
async function mettreALaCorbeille(client: ImapFlow, dossier: string, uid: string) {
  const corbeille = await dossierDeRole(client, "\\Trash");
  if (!corbeille) {
    throw new MailError(409, "Aucun dossier corbeille trouvé sur ce compte. Pour effacer sans corbeille : DELETE …/messages/<uid>/permanent.");
  }
  if (corbeille === dossier) {
    throw new MailError(409, "Ce message est déjà dans la corbeille. Pour l'effacer pour de bon : DELETE …/messages/<uid>/permanent.");
  }
  const r = await deplacer(client, dossier, uid, corbeille, false);
  return { ...r, trashed: true };
}

async function effacer(client: ImapFlow, dossier: string, uid: string) {
  const verrou = await client.getMailboxLock(dossier);
  try {
    const ok = await client.messageDelete(uid, { uid: true });
    return { ok, deleted: uid, permanent: true };
  } finally {
    verrou.release();
  }
}

async function vider(client: ImapFlow, dossier: string) {
  const verrou = await client.getMailboxLock(dossier);
  try {
    // « 1:* » sur un dossier vide est une plage invalide pour certains
    // serveurs : rien à effacer n'est pas une erreur.
    if (client.mailbox && client.mailbox.exists === 0) return { ok: true, emptied: dossier, count: 0 };
    const ok = await client.messageDelete("1:*");
    return { ok, emptied: dossier };
  } finally {
    verrou.release();
  }
}

/**
 * Compose, envoie, puis range une copie dans « Envoyés ».
 *
 * La copie n'est pas une politesse : le SMTP d'OVH n'en garde aucune. Sans
 * elle, ce qu'un agent envoie n'apparaîtrait nulle part dans la boîte — ni
 * pour l'utilisateur dans son webmail, ni pour l'agent qui voudrait vérifier
 * ce qu'il a écrit la veille.
 *
 * Le message est composé UNE fois, et les mêmes octets partent en SMTP et en
 * IMAP : la copie rangée est bien celle qui a été envoyée.
 */
async function composer(
  service: ServiceConnection,
  client: ImapFlow,
  corps: Record<string, unknown>,
  ctx: MailCallContext
): Promise<{ brut: Buffer; destinataires: string[]; original?: { dossier: string; uid: string } }> {
  const to = listeAdresses(corps.to);
  const cc = listeAdresses(corps.cc);
  const bcc = listeAdresses(corps.bcc);
  const texte = typeof corps.text === "string" ? corps.text : undefined;
  const html = typeof corps.html === "string" ? corps.html : undefined;
  const sujet = typeof corps.subject === "string" ? corps.subject : "";

  // Réponse : on relit l'original pour poser In-Reply-To et References, sans
  // quoi le webmail du destinataire ouvrirait une nouvelle conversation.
  let enTetes: Record<string, string> = {};
  let original: { dossier: string; uid: string } | undefined;
  const reponseA = corps.inReplyTo as { mailbox?: unknown; uid?: unknown } | undefined;
  if (reponseA && typeof reponseA === "object") {
    const dossier = typeof reponseA.mailbox === "string" ? reponseA.mailbox : "INBOX";
    const uid = uids(String(reponseA.uid ?? ""));
    const m = await simpleParser(await source(client, dossier, uid));
    if (m.messageId) {
      const refs = [...(Array.isArray(m.references) ? m.references : m.references ? [m.references] : []), m.messageId];
      enTetes = { "In-Reply-To": m.messageId, References: refs.join(" ") };
    }
    original = { dossier, uid };
  }

  // Pièces jointes : des fichiers de l'espace de l'agent, désignés par leur
  // chemin relatif. resolveDataPath refuse tout ce qui en sort.
  const pieces: { filename: string; content: Buffer }[] = [];
  if (corps.attachments !== undefined) {
    if (!Array.isArray(corps.attachments) || !corps.attachments.every((x) => typeof x === "string")) {
      throw new MailError(400, "attachments : une liste de chemins de fichiers de ton espace de données.");
    }
    if (!ctx.agentId) throw new MailError(400, "Pièces jointes indisponibles ici : aucun espace de fichiers.");
    for (const relatif of corps.attachments as string[]) {
      let chemin: string;
      try {
        chemin = resolveDataPath(ctx.agentId, relatif);
      } catch (error) {
        throw new MailError(400, `Pièce jointe « ${relatif} » refusée : ${error instanceof Error ? error.message : String(error)}`);
      }
      let taille: number;
      try {
        taille = statSync(chemin).size;
      } catch {
        throw new MailError(404, `Pièce jointe introuvable dans tes fichiers : ${relatif}`);
      }
      if (taille > PIECE_JOINTE_MAX) throw new MailError(413, `Pièce jointe trop lourde : ${relatif} (${taille} octets).`);
      pieces.push({ filename: basename(chemin), content: readFileSync(chemin) });
    }
  }

  const from = service.clientId!;
  const composition = new MailComposer({
    from: typeof corps.fromName === "string" ? { name: corps.fromName, address: from } : from,
    to,
    cc,
    bcc,
    replyTo: typeof corps.replyTo === "string" ? corps.replyTo : undefined,
    subject: sujet,
    text: texte,
    html,
    headers: enTetes,
    attachments: pieces,
  });
  const brut = await composition.compile().build();
  return { brut, destinataires: [...(to ?? []), ...(cc ?? []), ...(bcc ?? [])], original };
}

async function envoyer(
  service: ServiceConnection,
  mail: MailTransport,
  client: ImapFlow,
  corps: Record<string, unknown>,
  ctx: MailCallContext
) {
  if (!listeAdresses(corps.to)?.length) throw new MailError(400, "Il faut au moins un destinataire dans « to ».");
  if (corps.text === undefined && corps.html === undefined) throw new MailError(400, "Message vide : donne « text » (ou « html »).");

  const { brut, destinataires, original } = await composer(service, client, corps, ctx);
  const smtp = transportSmtp(service, mail);
  let info;
  try {
    info = await smtp.sendMail({ envelope: { from: service.clientId!, to: destinataires }, raw: brut });
  } finally {
    smtp.close();
  }

  // L'envoi a eu lieu : ce qui suit ne doit plus pouvoir le faire passer pour
  // un échec — l'agent réessaierait, et le destinataire recevrait deux fois.
  const avertissements: string[] = [];
  try {
    const envoyes = await dossierDeRole(client, "\\Sent");
    if (envoyes) await client.append(envoyes, brut, ["\\Seen"]);
    else avertissements.push("Aucun dossier « Envoyés » trouvé : pas de copie rangée.");
  } catch (error) {
    avertissements.push(`Envoyé, mais la copie dans « Envoyés » a échoué : ${error instanceof Error ? error.message : String(error)}`);
  }
  if (original) {
    try {
      const verrou = await client.getMailboxLock(original.dossier);
      try {
        await client.messageFlagsAdd(original.uid, ["\\Answered"], { uid: true });
      } finally {
        verrou.release();
      }
    } catch {
      // Un drapeau manqué ne vaut pas un avertissement.
    }
  }
  return {
    ok: true,
    sent: true,
    messageId: info.messageId,
    accepted: info.accepted,
    rejected: info.rejected,
    ...(avertissements.length ? { warnings: avertissements } : {}),
  };
}

async function brouillon(service: ServiceConnection, client: ImapFlow, corps: Record<string, unknown>, ctx: MailCallContext) {
  const brouillons = await dossierDeRole(client, "\\Drafts");
  if (!brouillons) throw new MailError(409, "Aucun dossier « Brouillons » trouvé sur ce compte.");
  const { brut } = await composer(service, client, corps, ctx);
  const r = await client.append(brouillons, brut, ["\\Draft", "\\Seen"]);
  return { ok: true, mailbox: brouillons, uid: r ? r.uid : undefined };
}

/* ------------------------------------------------------------------ */
/* Routage                                                            */
/* ------------------------------------------------------------------ */

/**
 * Exécute un appel sur la boîte, et le rend sous forme de réponse HTTP.
 *
 * Mêmes erreurs qu'une API : 400 pour une demande mal formée, 404 pour ce qui
 * n'existe pas, 401 pour un mot de passe refusé. L'outil les traite comme
 * celles de n'importe quel service.
 */
export async function appelMail(
  service: ServiceConnection,
  mail: MailTransport,
  methode: string,
  chemin: string,
  query: Record<string, string>,
  corpsBrut: string | undefined,
  ctx: MailCallContext = {}
): Promise<Response> {
  // Même normalisation que le hook : ce qui est validé est ce qui s'exécute.
  const [cheminSeul, qs] = chemin.split("?", 2);
  if (qs) query = { ...Object.fromEntries(new URLSearchParams(qs)), ...query };
  if (cheminSeul.includes("..")) return json(400, { error: "Chemin refusé : il contient « .. »." });
  const s = cheminSeul.split("/").filter(Boolean);
  let seg: string[];
  try {
    seg = s.map((x) => decodeURIComponent(x));
  } catch {
    return json(400, { error: "Chemin mal encodé." });
  }
  const m = methode.toUpperCase();

  const client = clientImap(service, mail);
  try {
    await client.connect();
  } catch (error) {
    return erreurConnexion(error);
  }

  try {
    // GET /mailboxes
    if (seg.length === 1 && seg[0] === "mailboxes") {
      if (m === "GET") {
        const dossiers = await client.list({ statusQuery: { messages: true, unseen: true } });
        return json(200, { mailboxes: dossiers.map(decrireDossier) });
      }
      if (m === "POST") {
        const nom = objet(corpsBrut).name;
        if (typeof nom !== "string" || !nom.trim()) throw new MailError(400, "Donne le nom du dossier : { \"name\": \"…\" }.");
        const r = await client.mailboxCreate(nom);
        return json(r.created ? 201 : 200, { ok: true, path: r.path, created: r.created });
      }
    }

    if (seg[0] === "mailboxes" && seg.length >= 2) {
      const dossier = seg[1];

      // /mailboxes/{dossier}
      if (seg.length === 2) {
        if (m === "PATCH") {
          const nom = objet(corpsBrut).name;
          if (typeof nom !== "string" || !nom.trim()) throw new MailError(400, "Donne le nouveau nom : { \"name\": \"…\" }.");
          const r = await client.mailboxRename(dossier, nom);
          return json(200, { ok: true, path: r.path, newPath: r.newPath });
        }
        if (m === "DELETE") {
          const r = await client.mailboxDelete(dossier);
          return json(200, { ok: true, deleted: r.path });
        }
      }

      // POST /mailboxes/{dossier}/empty
      if (seg.length === 3 && seg[2] === "empty" && m === "POST") return json(200, await vider(client, dossier));

      // GET /mailboxes/{dossier}/messages
      if (seg.length === 3 && seg[2] === "messages" && m === "GET") {
        return json(200, await listerMessages(client, dossier, query));
      }

      if (seg.length >= 4 && seg[2] === "messages") {
        const uid = uids(seg[3]);
        const reste = seg.slice(4);

        if (reste.length === 0) {
          if (m === "GET") {
            if (uid.includes(",")) throw new MailError(400, "Un seul message à la fois en lecture.");
            return json(200, await lireMessage(client, dossier, uid, query));
          }
          if (m === "PATCH") return json(200, await modifierDrapeaux(client, dossier, uid, objet(corpsBrut)));
          if (m === "DELETE") return json(200, await mettreALaCorbeille(client, dossier, uid));
        }
        if (reste.length === 1 && reste[0] === "permanent" && m === "DELETE") {
          return json(200, await effacer(client, dossier, uid));
        }
        if (reste.length === 1 && reste[0] === "source" && m === "GET") {
          return new Response(new Uint8Array(await source(client, dossier, uid)), {
            status: 200,
            headers: { "Content-Type": "message/rfc822" },
          });
        }
        if (reste.length === 1 && (reste[0] === "move" || reste[0] === "copy") && m === "POST") {
          const vers = objet(corpsBrut).to;
          if (typeof vers !== "string" || !vers) throw new MailError(400, "Donne le dossier de destination : { \"to\": \"…\" }.");
          return json(200, await deplacer(client, dossier, uid, vers, reste[0] === "copy"));
        }
        if (reste.length === 2 && reste[0] === "attachments" && m === "GET") {
          return await pieceJointe(client, dossier, uid, reste[1]);
        }
      }
    }

    if (seg.length === 1 && seg[0] === "send" && m === "POST") {
      return json(200, await envoyer(service, mail, client, objet(corpsBrut), ctx));
    }
    if (seg.length === 1 && seg[0] === "drafts" && m === "POST") {
      return json(201, await brouillon(service, client, objet(corpsBrut), ctx));
    }

    return json(404, {
      error: `${m} ${cheminSeul} : aucune opération à ce chemin. Relis le mode d'emploi du service — un nom de dossier s'encode en un seul segment (INBOX%2FClients).`,
    });
  } catch (error) {
    if (error instanceof MailError) return json(error.status, { error: error.message });
    // Les refus du serveur IMAP arrivent avec leur réponse texte : c'est elle
    // qui dit « Mailbox doesn't exist », bien plus utile qu'un code.
    const e = error as { responseText?: string; message?: string };
    const texte = e.responseText || e.message || String(error);
    const status = /doesn't exist|not exist|nonexistent|no such mailbox|unknown mailbox/i.test(texte) ? 404 : 502;
    return json(status, { error: texte });
  } finally {
    await client.logout().catch(() => client.close());
  }
}

function erreurConnexion(error: unknown): Response {
  const e = error as { authenticationFailed?: boolean; code?: string; message?: string; responseText?: string };
  if (e.authenticationFailed || /AUTHENTICATIONFAILED|authentication failed|invalid credentials/i.test(`${e.responseText} ${e.message}`)) {
    return json(401, { error: t("data.mail.connect.authFailed") });
  }
  if (e.code === "ENOTFOUND" || e.code === "EAI_AGAIN") return json(502, { error: t("data.mail.connect.hostNotFound") });
  if (e.code === "ECONNREFUSED") return json(502, { error: t("data.mail.connect.refused") });
  if (e.code === "ETIMEDOUT" || /timeout/i.test(e.message ?? "")) return json(504, { error: t("data.mail.connect.timeout") });
  return json(502, { error: t("data.mail.connect.failed", { detail: e.message ?? String(error) }) });
}

/**
 * La sonde du formulaire : IMAP ET SMTP.
 *
 * Les deux, parce qu'ils peuvent échouer séparément. Chez OVH, un compte dont
 * l'envoi est bloqué (pour spam, souvent) lit parfaitement ses messages : une
 * sonde qui ne testerait qu'IMAP annoncerait « connecté » à un agent qui ne
 * pourra jamais répondre.
 */
/**
 * The messages that reached the inbox since a mark, and the mark to keep
 * (mail-watch.ts, 2026-11-30). The mark is the folder's validity and the uid
 * the next message will take: without one — a first look, or a folder
 * rebuilt since — nothing is new, the mark is taken and what comes after it
 * counts. Reads names and numbers only, never a message.
 */
export async function imapNewMail(service: ServiceConnection, mail: MailTransport, mark: string | undefined): Promise<{ mark: string; ids: string[] }> {
  const client = clientImap(service, mail);
  await client.connect();
  try {
    const status = await client.status("INBOX", { uidNext: true, uidValidity: true });
    const validity = String(status.uidValidity ?? "");
    const next = Number(status.uidNext ?? 0);
    const fresh = { mark: `${validity}:${next}`, ids: [] as string[] };
    const [knownValidity, knownNext] = (mark ?? "").split(":");
    const from = Number(knownNext);
    if (!mark || knownValidity !== validity || !Number.isFinite(from) || from <= 0 || next <= from) return fresh;
    const verrou = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const found = await client.search({ uid: `${from}:${next - 1}` }, { uid: true });
      return { mark: fresh.mark, ids: (found || []).map(String) };
    } finally {
      verrou.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function sonderMail(service: ServiceConnection, mail: MailTransport): Promise<{ ok: boolean; message: string }> {
  const client = clientImap(service, mail);
  let dossiers = 0;
  try {
    await client.connect();
    dossiers = (await client.list()).length;
  } catch (error) {
    const r = erreurConnexion(error);
    const { error: message } = (await r.json()) as { error: string };
    return { ok: false, message };
  } finally {
    await client.logout().catch(() => client.close());
  }

  const smtp = transportSmtp(service, mail);
  try {
    await smtp.verify();
  } catch (error) {
    const e = error as { code?: string; message?: string };
    return {
      ok: false,
      message:
        e.code === "EAUTH"
          ? tn("data.mail.probe.sendRefusedAuth", dossiers, { port: mail.smtpPort })
          : tn("data.mail.probe.sendRefused", dossiers, { port: mail.smtpPort, detail: e.message ?? String(error) }),
    };
  } finally {
    smtp.close();
  }
  return { ok: true, message: tn("data.mail.probe.verified", dossiers) };
}
