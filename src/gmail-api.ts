/**
 * A Gmail mailbox, through its REST API (2026-11-30).
 *
 * Gmail is called like any other service — the agent names paths of the API,
 * the token is the connection's —, but three things of that API are out of a
 * model's reach, and the core does them in its place:
 *
 *   · WRITING. The API wants a whole RFC 2822 message, base64url-encoded: no
 *     model builds one with an attachment, and few get an accented subject
 *     right. A send or a draft whose body is written as fields (`to`,
 *     `subject`, `text`, `attachments`…) is composed here, exactly like the
 *     mail transport does for an IMAP mailbox (mail-transport.ts).
 *   · READING. A message comes back as a tree of base64url parts. Asked
 *     without `format`, it is read here and comes back as text: the headers,
 *     the body, the list of its attachments. A list of messages comes back
 *     with who, what and when, in place of bare ids.
 *   · ATTACHMENTS. One is saved as a file (`save_as`), decoded.
 *
 * Whatever is not one of these goes to the API untouched: a body that
 * carries `raw`, a read that names its `format`, every other path.
 *
 * THE PATH IS UNCHANGED. A composed send goes to the path the agent named
 * (`…/messages/send`), so the rule of the definition that asks for the user's
 * approval is the one compared with it (validate-service-call-hook.ts): what
 * the card approves is what runs.
 *
 * It also watches the inbox for the actions that wait for a mail
 * (mail-watch.ts): the mailbox's history, read from a mark.
 */
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { simpleParser, type AddressObject } from "mailparser";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { resolveDataPath } from "./agent-data.js";
import { fetchSameHost, prepareRequest, type ServiceConnection } from "./services-store.js";

export interface GmailCallContext {
  /** Whose files an attachment is taken from. Absent: no attachment. */
  agentId?: string;
  /** The caller saves the answer as a file: an attachment comes back as bytes. */
  saveAs?: boolean;
}

/** A list of messages is filled in for that many at most. */
const LIST_MAX = 25;
const LIST_DEFAULT = 10;
/** The text given back with a message; the rest is in `format=raw`. */
const TEXT_MAX = 20_000;
/** Gmail's own ceiling for a message is 35 MB once encoded. */
const ATTACHMENT_MAX = 25 * 1024 * 1024;
/** Up to there a message goes in the JSON body; beyond, as an upload. */
const INLINE_MAX = 4 * 1024 * 1024;

export class GmailError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data, null, 2), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

const base64url = (bytes: Buffer): string => bytes.toString("base64url");

/** One call of the API, with the connection's token. */
export async function call(
  service: ServiceConnection,
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: { content: string | Buffer; type: string },
): Promise<Response> {
  const { url, headers } = await prepareRequest(service, path, query, method, typeof body?.content === "string" ? body.content : "");
  return fetchSameHost(url, {
    method,
    headers: { ...headers, ...(body ? { "Content-Type": body.type } : {}) },
    body: body ? (typeof body.content === "string" ? body.content : new Uint8Array(body.content)) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
}

/** The JSON of a call that must succeed; the API's own answer is thrown back otherwise. */
export async function read<T>(service: ServiceConnection, path: string, query: Record<string, string> = {}): Promise<T> {
  const res = await call(service, "GET", path, query);
  if (!res.ok) throw new ApiAnswer(res);
  return (await res.json()) as T;
}

/** An answer of the API that ends the call: given to the agent as it is. */
export class ApiAnswer extends Error {
  constructor(public response: Response) {
    super(`HTTP ${response.status}`);
  }
}

/* ------------------------------------------------------------------ */
/* Reading                                                            */
/* ------------------------------------------------------------------ */

interface RawMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  raw?: string;
  payload?: { headers?: { name: string; value: string }[] };
}

const addressList = (value: AddressObject | AddressObject[] | undefined): string[] =>
  (Array.isArray(value) ? value : value ? [value] : []).flatMap((group) => group.value.map((one) => (one.name ? `${one.name} <${one.address}>` : (one.address ?? ""))));

async function parsed(service: ServiceConnection, user: string, id: string) {
  const message = await read<RawMessage>(service, `${user}/messages/${encodeURIComponent(id)}`, { format: "raw" });
  if (!message.raw) throw new GmailError(502, "Gmail returned no content for this message.");
  return { message, mail: await simpleParser(Buffer.from(message.raw, "base64url")) };
}

export async function readableMessage(service: ServiceConnection, user: string, id: string, query: Record<string, string>, textMax = TEXT_MAX) {
  const { message, mail } = await parsed(service, user, id);
  const text = mail.text ?? "";
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds ?? [],
    unread: (message.labelIds ?? []).includes("UNREAD"),
    messageId: mail.messageId,
    date: mail.date,
    from: addressList(mail.from),
    to: addressList(mail.to),
    cc: addressList(mail.cc),
    replyTo: addressList(mail.replyTo),
    subject: mail.subject,
    text: text.length > textMax ? `${text.slice(0, textMax)}\n[… cut at ${textMax} characters of ${text.length}]` : text,
    ...(query.html === "true" && mail.html ? { html: mail.html } : {}),
    attachments: mail.attachments.map((attachment, index) => ({
      index,
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size,
    })),
  };
}

/** A header as a person reads it: the encoded words of RFC 2047 ("=?UTF-8?Q?…?="), when the API hands them as written, are decoded. */
function decodeWords(value: string): string {
  return value.replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=(?:\s+(?==\?))?/g, (whole, charset: string, encoding: string, text: string) => {
    try {
      const bytes =
        encoding.toLowerCase() === "b"
          ? Buffer.from(text, "base64")
          : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_pair, hex: string) => String.fromCharCode(parseInt(hex, 16))), "latin1");
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return whole;
    }
  });
}

const header = (message: RawMessage, name: string): string | undefined => {
  const value = message.payload?.headers?.find((one) => one.name.toLowerCase() === name.toLowerCase())?.value;
  return value === undefined ? undefined : decodeWords(value);
};

const summary = (message: RawMessage) => ({
  id: message.id,
  threadId: message.threadId,
  from: header(message, "From"),
  to: header(message, "To"),
  subject: header(message, "Subject"),
  date: header(message, "Date"),
  snippet: message.snippet,
  unread: (message.labelIds ?? []).includes("UNREAD"),
  labelIds: message.labelIds ?? [],
});

/** The headers a summary shows: asked alone, a message costs little. */
function summaryQuery(): URLSearchParams {
  const params = new URLSearchParams({ format: "metadata" });
  for (const name of ["From", "To", "Subject", "Date"]) params.append("metadataHeaders", name);
  return params;
}

/** A read with a repeated parameter, which a plain map cannot carry. */
async function readWith<T>(service: ServiceConnection, path: string, params: URLSearchParams): Promise<T> {
  const res = await call(service, "GET", `${path}?${params.toString()}`);
  if (!res.ok) throw new ApiAnswer(res);
  return (await res.json()) as T;
}

export async function listMessages(service: ServiceConnection, user: string, query: Record<string, string>) {
  const asked = Number(query.maxResults);
  const max = Number.isFinite(asked) && asked > 0 ? Math.min(asked, LIST_MAX) : LIST_DEFAULT;
  const list = await read<{ messages?: { id: string }[]; nextPageToken?: string; resultSizeEstimate?: number }>(service, `${user}/messages`, {
    ...query,
    maxResults: String(max),
  });
  const ids = (list.messages ?? []).map((one) => one.id);
  const messages: ReturnType<typeof summary>[] = [];
  // A few at a time: Gmail counts every read against a rate per second.
  for (let at = 0; at < ids.length; at += 5) {
    const batch = await Promise.all(ids.slice(at, at + 5).map((id) => readWith<RawMessage>(service, `${user}/messages/${encodeURIComponent(id)}`, summaryQuery())));
    messages.push(...batch.map(summary));
  }
  return { count: messages.length, estimate: list.resultSizeEstimate, ...(list.nextPageToken ? { nextPageToken: list.nextPageToken } : {}), messages };
}

/** Ids a listing gives in one page, at most (Gmail's own ceiling). */
const IDS_PAGE = 500;

/**
 * The ids of every message a search finds, page after page, up to `max` —
 * the ids alone: no message is read. What is acted on is collected whole
 * before anything changes: a search asked again while its messages leave it
 * would skip some.
 */
export async function messageIds(
  service: ServiceConnection,
  user: string,
  search: { q: string; trashed?: boolean; pageToken?: string },
  max: number,
): Promise<{ ids: string[]; nextPageToken?: string }> {
  const ids = new Set<string>();
  let pageToken = search.pageToken;
  do {
    const page = await read<{ messages?: { id: string }[]; nextPageToken?: string }>(service, `${user}/messages`, {
      q: search.q,
      maxResults: String(Math.min(IDS_PAGE, max - ids.size)),
      fields: "nextPageToken,messages/id",
      // Only what is in the trash, which a search leaves out of itself.
      ...(search.trashed ? { labelIds: "TRASH", includeSpamTrash: "true" } : {}),
      ...(pageToken ? { pageToken } : {}),
    });
    for (const one of page.messages ?? []) ids.add(one.id);
    pageToken = page.nextPageToken;
  } while (pageToken && ids.size < max);
  return { ids: [...ids], ...(pageToken ? { nextPageToken: pageToken } : {}) };
}

/** One draft, as its summary: who it is for and what it says, never its whole text. */
export async function draftSummary(service: ServiceConnection, user: string, id: string) {
  const draft = await readWith<{ id: string; message?: RawMessage }>(service, `${user}/drafts/${encodeURIComponent(id)}`, summaryQuery());
  return { draftId: draft.id, ...(draft.message ? summary(draft.message) : {}) };
}

export async function listDrafts(service: ServiceConnection, user: string, query: Record<string, string>) {
  const asked = Number(query.maxResults);
  const max = Number.isFinite(asked) && asked > 0 ? Math.min(asked, LIST_MAX) : LIST_DEFAULT;
  const list = await read<{ drafts?: { id: string }[]; nextPageToken?: string }>(service, `${user}/drafts`, { ...query, maxResults: String(max) });
  const ids = (list.drafts ?? []).map((one) => one.id);
  const drafts: Awaited<ReturnType<typeof draftSummary>>[] = [];
  for (let at = 0; at < ids.length; at += 5) {
    drafts.push(...(await Promise.all(ids.slice(at, at + 5).map((id) => draftSummary(service, user, id)))));
  }
  return { count: drafts.length, ...(list.nextPageToken ? { nextPageToken: list.nextPageToken } : {}), drafts };
}

export async function readableThread(service: ServiceConnection, user: string, id: string) {
  const thread = await readWith<{ id: string; messages?: RawMessage[] }>(service, `${user}/threads/${encodeURIComponent(id)}`, summaryQuery());
  return { id: thread.id, count: thread.messages?.length ?? 0, messages: (thread.messages ?? []).map(summary) };
}

/** A conversation read whole: that many messages at most, each with that much text. */
const THREAD_MAX = 30;
const THREAD_TEXT_MAX = 6_000;

/** A conversation with the text of its messages, oldest first — what a
 *  person reads when they open it. */
export async function wholeThread(service: ServiceConnection, user: string, id: string) {
  const thread = await readWith<{ id: string; messages?: RawMessage[] }>(service, `${user}/threads/${encodeURIComponent(id)}`, new URLSearchParams({ format: "minimal" }));
  const ids = (thread.messages ?? []).map((one) => one.id);
  const kept = ids.slice(-THREAD_MAX);
  const messages: Awaited<ReturnType<typeof readableMessage>>[] = [];
  for (let at = 0; at < kept.length; at += 5) {
    messages.push(...(await Promise.all(kept.slice(at, at + 5).map((one) => readableMessage(service, user, one, {}, THREAD_TEXT_MAX)))));
  }
  return {
    id: thread.id,
    count: ids.length,
    ...(ids.length > kept.length ? { note: `The last ${kept.length} messages of ${ids.length}; the earlier ones are read one by one, by their id.`, earlierIds: ids.slice(0, -THREAD_MAX) } : {}),
    messages,
  };
}

export interface GmailAttachment {
  filename?: string;
  contentType?: string;
  size: number;
  bytes: Buffer;
}

/**
 * The attachments of a message, decoded: all of them, or the one named — by
 * its rank in the readable message, or by its file name.
 */
export async function attachmentsOf(service: ServiceConnection, user: string, id: string, ref?: string): Promise<GmailAttachment[]> {
  const { mail } = await parsed(service, user, id);
  const all = mail.attachments.map((one) => ({ filename: one.filename, contentType: one.contentType, size: one.size, bytes: one.content }));
  if (ref === undefined || ref === "") return all;
  const found = /^\d{1,3}$/.test(ref)
    ? all[Number(ref)]
    : (all.find((one) => one.filename === ref) ?? all.find((one) => one.filename?.toLowerCase() === ref.toLowerCase()));
  if (!found) throw new GmailError(404, `No attachment "${ref}" in this message (it has ${all.length}${all.length ? `: ${all.map((one, index) => `${index} ${one.filename ?? "(no name)"}`).join(", ")}` : ""}).`);
  return [found];
}

async function attachment(service: ServiceConnection, user: string, id: string, ref: string, ctx: GmailCallContext): Promise<Response> {
  let bytes: Buffer;
  let described: { filename?: string; contentType?: string; size: number };
  if (/^\d{1,3}$/.test(ref)) {
    // The rank a readable message gave: taken from the message itself.
    const [found] = await attachmentsOf(service, user, id, ref);
    bytes = found.bytes;
    described = { filename: found.filename, contentType: found.contentType, size: found.size };
  } else {
    // Gmail's own identifier: the API answers with the content, encoded.
    const part = await read<{ data?: string; size?: number }>(service, `${user}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(ref)}`);
    bytes = Buffer.from(part.data ?? "", "base64url");
    described = { size: bytes.length };
  }
  if (!ctx.saveAs) return json(200, { ...described, note: "Call again with save_as to save it in your files: its content is not text." });
  return new Response(new Uint8Array(bytes), { status: 200, headers: { "Content-Type": described.contentType || "application/octet-stream" } });
}

/* ------------------------------------------------------------------ */
/* Writing                                                            */
/* ------------------------------------------------------------------ */

function addresses(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const list = Array.isArray(value) ? value : [value];
  if (!list.every((one) => typeof one === "string" && one.trim())) throw new GmailError(400, `${field}: an address, or a list of addresses.`);
  return (list as string[]).map((one) => one.trim());
}

/** A file that joins a message without being one of the agent's: what a forwarded message carried. */
export interface CarriedFile {
  filename?: string;
  content: Buffer;
  contentType?: string;
  /** Shown inside the HTML body (an image of the message), not listed beside it. */
  cid?: string;
}

/** The fields of a message written by an agent, as a message ready to leave. */
export async function compose(
  service: ServiceConnection,
  user: string,
  fields: Record<string, unknown>,
  ctx: GmailCallContext,
  carried: CarriedFile[] = [],
): Promise<{ raw: Buffer; threadId?: string; to: string[]; subject: string; attachments: string[] }> {
  const to = addresses(fields.to, "to");
  const cc = addresses(fields.cc, "cc");
  const bcc = addresses(fields.bcc, "bcc");
  let subject = typeof fields.subject === "string" ? fields.subject : "";
  let threadId = typeof fields.threadId === "string" ? fields.threadId : undefined;

  // A reply: the original is read for the headers that keep the conversation
  // in one piece, on both sides — and for its thread, which Gmail wants named.
  const headers: Record<string, string> = {};
  const replied = fields.inReplyTo && typeof fields.inReplyTo === "object" ? (fields.inReplyTo as { id?: unknown }).id : fields.inReplyTo;
  if (replied !== undefined) {
    if (typeof replied !== "string" || !replied) throw new GmailError(400, 'inReplyTo: {"id": "<the id of the message answered>"}.');
    const params = new URLSearchParams({ format: "metadata" });
    for (const name of ["Message-ID", "References", "Subject"]) params.append("metadataHeaders", name);
    const original = await readWith<RawMessage>(service, `${user}/messages/${encodeURIComponent(replied)}`, params);
    const messageId = header(original, "Message-ID");
    if (messageId) {
      headers["In-Reply-To"] = messageId;
      headers.References = [header(original, "References"), messageId].filter(Boolean).join(" ");
    }
    threadId ??= original.threadId;
    // Gmail keeps a reply in its thread only when the subject is the thread's.
    if (!subject) {
      const theirs = header(original, "Subject") ?? "";
      subject = /^re\s*:/i.test(theirs) ? theirs : `Re: ${theirs}`;
    }
  }

  // Attachments: files of the agent, named by their path. resolveDataPath
  // refuses whatever leaves its reach.
  const attachments: CarriedFile[] = [...carried];
  let total = carried.reduce((sum, one) => sum + one.content.length, 0);
  if (total > ATTACHMENT_MAX) throw new GmailError(413, `Attachments too heavy: ${Math.round(total / 1024 / 1024)} MB, Gmail takes ${ATTACHMENT_MAX / 1024 / 1024} MB a message.`);
  if (fields.attachments !== undefined && fields.attachments !== null) {
    if (!Array.isArray(fields.attachments) || !fields.attachments.every((one) => typeof one === "string")) {
      throw new GmailError(400, "attachments: a list of paths of files of yours.");
    }
    if (!ctx.agentId) throw new GmailError(400, "No attachment from here: there are no files to take one from.");
    for (const relative of fields.attachments as string[]) {
      let path: string;
      try {
        path = resolveDataPath(ctx.agentId, relative);
      } catch (error) {
        throw new GmailError(400, `Attachment "${relative}" refused: ${error instanceof Error ? error.message : String(error)}`);
      }
      let size: number;
      try {
        size = statSync(path).size;
      } catch {
        throw new GmailError(404, `Attachment not found in your files: ${relative}`);
      }
      total += size;
      if (total > ATTACHMENT_MAX) throw new GmailError(413, `Attachments too heavy: ${Math.round(total / 1024 / 1024)} MB, Gmail takes ${ATTACHMENT_MAX / 1024 / 1024} MB a message.`);
      attachments.push({ filename: basename(path), content: readFileSync(path) });
    }
  }

  const raw = await new MailComposer({
    // No sender written: Gmail sets the account's own. An alias of the
    // account may be named.
    ...(typeof fields.from === "string" && fields.from.trim() ? { from: fields.from.trim() } : {}),
    to,
    cc,
    bcc,
    replyTo: typeof fields.replyTo === "string" ? fields.replyTo : undefined,
    subject,
    text: typeof fields.text === "string" ? fields.text : undefined,
    html: typeof fields.html === "string" ? fields.html : undefined,
    headers,
    attachments,
  })
    .compile()
    .build();
  return { raw, threadId, to: [...(to ?? []), ...(cc ?? []), ...(bcc ?? [])], subject, attachments: attachments.filter((one) => !one.cid).map((one) => one.filename ?? "(no name)") };
}

/** The addresses alone, each once, as written in a header. */
function bare(value: AddressObject | AddressObject[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const group of Array.isArray(value) ? value : value ? [value] : []) {
    for (const one of group.value) {
      const address = one.address?.trim();
      if (!address || seen.has(address.toLowerCase())) continue;
      seen.add(address.toLowerCase());
      out.push(address);
    }
  }
  return out;
}

/** What is quoted of a message under an answer; the rest stays in the conversation. */
const QUOTE_MAX = 20_000;

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The head of a quoted message: the names of its own header fields, in no language. */
function quotedHead(mail: Awaited<ReturnType<typeof simpleParser>>): string[] {
  return [
    `From: ${addressList(mail.from).join(", ")}`,
    ...(mail.date ? [`Date: ${mail.date.toUTCString()}`] : []),
    `Subject: ${mail.subject ?? ""}`,
    `To: ${addressList(mail.to).join(", ")}`,
    ...(mail.cc ? [`Cc: ${addressList(mail.cc).join(", ")}`] : []),
  ];
}

/**
 * The fields of an answer to a message: who it goes to — its sender, or the
 * address it asks answers at; with `all`, the others it was sent to as well,
 * the account itself left out —, the message quoted under the text, and the
 * conversation kept (`inReplyTo`, read by compose).
 */
export async function replyFields(
  service: ServiceConnection,
  user: string,
  id: string,
  input: { text?: string; html?: string; all?: boolean },
): Promise<Record<string, unknown>> {
  const { mail } = await parsed(service, user, id);
  const profile = await read<{ emailAddress?: string }>(service, `${user}/profile`);
  const me = (profile.emailAddress ?? "").toLowerCase();
  const mine = (address: string) => address.toLowerCase() === me;
  let to = bare(mail.replyTo ?? mail.from);
  // An answer to one's own message goes on to those it was written to.
  if (to.length === 0 || to.every(mine)) to = bare(mail.to).filter((one) => !mine(one));
  const cc = input.all ? [...bare(mail.to), ...bare(mail.cc)].filter((one) => !mine(one) && !to.some((other) => other.toLowerCase() === one.toLowerCase())) : [];
  const head = quotedHead(mail);
  const original = (mail.text ?? "").slice(0, QUOTE_MAX);
  const text = `${input.text ?? ""}\n\n${[...head, "", ...original.split("\n")].map((line) => `> ${line}`).join("\n")}`;
  const html = input.html
    ? `${input.html}<br><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${head.map(escapeHtml).join("<br>")}<br><br>${
        mail.html ? mail.html.slice(0, QUOTE_MAX * 5) : `<pre style="white-space:pre-wrap;font:inherit">${escapeHtml(original)}</pre>`
      }</blockquote>`
    : undefined;
  // Gmail keeps an answer in its conversation only when the subject is the conversation's.
  const theirs = mail.subject ?? "";
  const subject = /^re\s*:/i.test(theirs) ? theirs : `Re: ${theirs}`;
  return { to, cc: [...new Set(cc)], subject, text, ...(html ? { html } : {}), inReplyTo: { id } };
}

/**
 * The fields of a message that passes another one on: its subject, its text
 * and its HTML under the words added, and the files it carried.
 */
export async function forwardFields(
  service: ServiceConnection,
  user: string,
  id: string,
  input: { text?: string; html?: string },
): Promise<{ fields: Record<string, unknown>; carried: CarriedFile[] }> {
  const { mail } = await parsed(service, user, id);
  const theirs = mail.subject ?? "";
  const head = ["----------", ...quotedHead(mail)];
  const text = `${input.text ?? ""}\n\n${head.join("\n")}\n\n${mail.text ?? ""}`;
  const html =
    mail.html || input.html
      ? `${input.html ?? escapeHtml(input.text ?? "").replace(/\n/g, "<br>")}<br><br>${head.map(escapeHtml).join("<br>")}<br><br>${
          mail.html ? mail.html : `<pre style="white-space:pre-wrap;font:inherit">${escapeHtml(mail.text ?? "")}</pre>`
        }`
      : undefined;
  return {
    fields: { subject: /^(fwd?|tr)\s*:/i.test(theirs) ? theirs : `Fwd: ${theirs}`, text, ...(html ? { html } : {}) },
    carried: mail.attachments.map((one) => ({
      filename: one.filename,
      content: one.content,
      contentType: one.contentType,
      // An image of the body keeps its place in it.
      ...(one.related && one.cid ? { cid: one.cid } : {}),
    })),
  };
}

/** Labels named by an agent — by their id or by their name —, as the ids the API wants. */
export async function labelIds(service: ServiceConnection, user: string, names: string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const { labels = [] } = await read<{ labels?: { id: string; name: string }[] }>(service, `${user}/labels`);
  return names.map((name) => {
    const found = labels.find((one) => one.id === name) ?? labels.find((one) => one.name.toLowerCase() === name.trim().toLowerCase());
    if (!found) throw new GmailError(404, `No label "${name}" in this mailbox. list_labels gives them all; manage_label creates one.`);
    return found.id;
  });
}

/**
 * Hands a composed message to the API: in the JSON body while it is small,
 * as an upload beyond — the same resource, by the route Gmail keeps for the
 * heavy ones. `wrap` gives the shape of the resource (a message, or a draft
 * holding one).
 */
export async function deliver(
  service: ServiceConnection,
  method: string,
  path: string,
  message: { raw: Buffer; threadId?: string },
  wrap: (resource: Record<string, unknown>) => Record<string, unknown>,
): Promise<Response> {
  const thread = message.threadId ? { threadId: message.threadId } : {};
  if (message.raw.length <= INLINE_MAX) {
    return call(service, method, path, {}, { content: JSON.stringify(wrap({ raw: base64url(message.raw), ...thread })), type: "application/json" });
  }
  const boundary = `allkin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const content = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(wrap(thread))}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`),
    message.raw,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return call(service, method, `/upload${path}`, { uploadType: "multipart" }, { content, type: `multipart/related; boundary=${boundary}` });
}

/** The body of a write, when the agent wrote it as fields and not as the API's own resource. */
function composedFields(bodyRaw: string | undefined, own: string): Record<string, unknown> | null {
  if (!bodyRaw) return null;
  let body: unknown;
  try {
    body = JSON.parse(bodyRaw);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const fields = body as Record<string, unknown>;
  // The API's own resource (`raw`, or a draft's `message`): untouched.
  if (own in fields) return null;
  return ["to", "cc", "bcc", "subject", "text", "html", "attachments", "inReplyTo"].some((key) => key in fields) ? fields : null;
}

/* ------------------------------------------------------------------ */
/* The call                                                           */
/* ------------------------------------------------------------------ */

/**
 * Handles a call of a Gmail service when it is one the core does better than
 * the model; null otherwise — the call then goes to the API as it is.
 */
export async function gmailCall(
  service: ServiceConnection,
  method: string,
  path: string,
  query: Record<string, string>,
  bodyRaw: string | undefined,
  ctx: GmailCallContext = {},
): Promise<Response | null> {
  // Read as the hook reads it: what was approved is what runs.
  const [alone, search] = path.split("?", 2);
  if (search) query = { ...Object.fromEntries(new URLSearchParams(search)), ...query };
  if (alone.includes("..") || alone.includes("\\")) return null;
  let segments: string[];
  try {
    segments = alone.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (segments.length < 5 || segments[0] !== "gmail" || segments[1] !== "v1" || segments[2] !== "users") return null;
  if (segments.some((part) => part === "." || part === ".." || /[\0-\x1f/]/.test(part))) return null;
  const user = `/gmail/v1/users/${encodeURIComponent(segments[3])}`;
  const rest = segments.slice(4);
  const verb = method.toUpperCase();
  const at = (...shape: (string | null)[]) => rest.length === shape.length && shape.every((part, index) => part === null || part === rest[index]);

  try {
    if (verb === "GET") {
      if (query.format !== undefined || query.fields !== undefined) return null;
      if (at("messages")) return json(200, await listMessages(service, user, query));
      if (at("messages", null)) return json(200, await readableMessage(service, user, rest[1], query));
      if (at("threads", null)) return json(200, await readableThread(service, user, rest[1]));
      if (at("messages", null, "attachments", null)) return await attachment(service, user, rest[1], rest[3], ctx);
      return null;
    }
    if (verb === "POST" && at("messages", "send")) {
      const fields = composedFields(bodyRaw, "raw");
      if (!fields) return null;
      const message = await compose(service, user, fields, ctx);
      if (!message.to.length) throw new GmailError(400, 'At least one recipient in "to".');
      return await deliver(service, "POST", `${user}/messages/send`, message, (resource) => resource);
    }
    if ((verb === "POST" && at("drafts")) || (verb === "PUT" && at("drafts", null))) {
      const fields = composedFields(bodyRaw, "message");
      if (!fields) return null;
      const message = await compose(service, user, fields, ctx);
      const target = verb === "PUT" ? `${user}/drafts/${encodeURIComponent(rest[1])}` : `${user}/drafts`;
      return await deliver(service, verb, target, message, (resource) => ({ message: resource }));
    }
    return null;
  } catch (error) {
    if (error instanceof ApiAnswer) return error.response;
    if (error instanceof GmailError) return json(error.status, { error: error.message });
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Watching the inbox                                                 */
/* ------------------------------------------------------------------ */

/**
 * The messages that reached the inbox since a mark, and the mark to keep.
 * Without a mark — a first look, or one Gmail no longer knows — nothing is
 * new: the mark is taken, and what comes after it counts.
 */
export async function gmailNewMail(service: ServiceConnection, mark: string | undefined): Promise<{ mark: string; ids: string[] }> {
  const user = "/gmail/v1/users/me";
  const fresh = async () => {
    const profile = await read<{ historyId?: string }>(service, `${user}/profile`);
    if (!profile.historyId) throw new Error("Gmail gave no history mark.");
    return { mark: String(profile.historyId), ids: [] };
  };
  if (!mark) return fresh();
  const res = await call(service, "GET", `${user}/history`, { startHistoryId: mark, historyTypes: "messageAdded", labelId: "INBOX", maxResults: "100" });
  // A mark too old for Gmail's history: taken again, nothing replayed.
  if (res.status === 404) return fresh();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const data = (await res.json()) as { historyId?: string; history?: { messagesAdded?: { message?: { id?: string; labelIds?: string[] } }[] }[] };
  const ids = new Set<string>();
  for (const step of data.history ?? []) {
    for (const added of step.messagesAdded ?? []) {
      const labels = added.message?.labelIds ?? [];
      // What arrives, not what the account itself writes.
      if (added.message?.id && labels.includes("INBOX") && !labels.includes("SENT") && !labels.includes("DRAFT")) ids.add(added.message.id);
    }
  }
  return { mark: String(data.historyId ?? mark), ids: [...ids] };
}
