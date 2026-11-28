/**
 * Cloudflare Workers AI : POST {base}/run/{modèle}.
 *
 * Deux formes de réponse selon le modèle, et on accepte les deux : FLUX rend
 * du JSON (`{ result: { image: <base64> } }`), Stable Diffusion rend l'image
 * brute. Les paramètres diffèrent aussi — FLUX schnell ne connaît ni la
 * taille ni le prompt négatif, et refuse un `steps` au-delà de 8.
 */
import { t } from "../i18n.js";
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { sniffImageExt, type GeneratedImage, type ImageProvider, type ImageRequest, type ImageShape } from "./types.js";

const SIZES: Record<ImageShape, { width: number; height: number }> = {
  square: { width: 1024, height: 1024 },
  portrait: { width: 768, height: 1024 },
  landscape: { width: 1024, height: 768 },
};

function body(model: string, request: ImageRequest): Record<string, unknown> {
  if (model.includes("flux")) {
    return { prompt: request.prompt, steps: 8, ...(request.seed !== undefined ? { seed: request.seed } : {}) };
  }
  return {
    prompt: request.prompt,
    ...SIZES[request.shape],
    ...(request.negativePrompt ? { negative_prompt: request.negativePrompt } : {}),
    ...(request.seed !== undefined ? { seed: request.seed } : {}),
  };
}

/** Le message d'erreur que Cloudflare met dans son JSON, sinon le début du corps. */
function errorMessage(status: number, text: string): string {
  try {
    const json = JSON.parse(text) as { errors?: { message?: string; code?: number }[] };
    const first = json.errors?.[0];
    if (first?.message) {
      if (status === 401 || status === 403) return t("data.imageGen.cloudflare.tokenRefused", { detail: first.message });
      if (status === 429 || /quota|limit|neurons/i.test(first.message)) {
        return t("data.imageGen.cloudflare.quota", { detail: first.message });
      }
      return first.message;
    }
  } catch {
    // Pas du JSON : on rend le texte brut, raccourci.
  }
  return `HTTP ${status} ${text.slice(0, 200)}`.trim();
}

async function generate(service: ServiceConnection, model: string, request: ImageRequest): Promise<GeneratedImage> {
  const payload = JSON.stringify(body(model, request));
  const { url, headers } = await prepareRequest(service, `/run/${model}`, {}, "POST", payload);
  const res = await fetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: payload,
    signal: AbortSignal.timeout(120_000),
  });

  const type = res.headers.get("content-type") ?? "";
  if (!res.ok) throw new Error(errorMessage(res.status, await res.text()));

  let bytes: Buffer;
  if (type.startsWith("image/")) {
    bytes = Buffer.from(await res.arrayBuffer());
  } else {
    const json = (await res.json()) as { result?: { image?: string }; image?: string };
    const b64 = json.result?.image ?? json.image;
    if (!b64) throw new Error(t("data.imageGen.cloudflare.noImage"));
    bytes = Buffer.from(b64, "base64");
  }
  const ext = sniffImageExt(bytes);
  if (!ext) throw new Error(t("data.imageGen.cloudflare.unreadable"));
  return { bytes, ext };
}

export const cloudflare: ImageProvider = {
  defaultModel: "@cf/black-forest-labs/flux-1-schnell",
  // Labels are read when they are shown: the language may change while the server runs.
  models: [
    {
      id: "@cf/black-forest-labs/flux-1-schnell",
      get label() {
        return t("data.imageGen.cloudflare.model.flux");
      },
    },
    {
      id: "@cf/bytedance/stable-diffusion-xl-lightning",
      get label() {
        return t("data.imageGen.cloudflare.model.sdxl");
      },
    },
    {
      id: "@cf/lykon/dreamshaper-8-lcm",
      get label() {
        return t("data.imageGen.cloudflare.model.dreamshaper");
      },
    },
  ],
  generate,
};
