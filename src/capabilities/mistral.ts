/**
 * Mistral: reading a document (OCR), POST /ocr with the file inline as a
 * data URL — a PDF or an image —, the text of every page back as Markdown.
 * Base path /v1, a bearer key (the service `mistral` of allkin-services).
 */
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { providerError, type DocumentProvider, type DocumentRequest, type TextResult } from "./types.js";

async function read(service: ServiceConnection, model: string, request: DocumentRequest): Promise<TextResult> {
  const { mime, bytes } = request.file;
  const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
  const document = mime.startsWith("image/") ? { type: "image_url", image_url: dataUrl } : { type: "document_url", document_url: dataUrl };
  const payload = JSON.stringify({ model, document });
  const { url, headers } = await prepareRequest(service, "/ocr", {}, "POST", payload);
  const res = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw await providerError(res, "Mistral");
  const json = (await res.json()) as { pages?: { index?: number; markdown?: string }[] };
  const pages = json.pages ?? [];
  const text = pages.length > 1 ? pages.map((p, i) => `<!-- page ${(p.index ?? i) + 1} -->\n${p.markdown ?? ""}`).join("\n\n") : (pages[0]?.markdown ?? "");
  return { text };
}

export const mistralDocument: DocumentProvider = {
  defaultModel: "mistral-ocr-latest",
  models: [{ id: "mistral-ocr-latest", label: "Mistral OCR" }],
  read,
};
