/**
 * Replicate: video generation. A prediction is started on a model by name
 * (POST /models/<owner>/<name>/predictions), polled until it succeeds, and
 * its output — the address of a file — is fetched. Base path /v1, a bearer
 * token (the service `replicate` of allkin-services).
 *
 * The polling is done here, not by the agent: a video takes minutes, and the
 * tool only returns once the file is in `data/`.
 */
import { prepareRequest, type ServiceConnection } from "../services-store.js";
import { providerError, sniffMediaExt, type MediaBytes, type VideoProvider, type VideoRequest } from "./types.js";

const LABEL = "Replicate";
const POLL_MS = 5_000;
const MAX_WAIT_MS = 15 * 60_000;

const ASPECT = { square: "1:1", portrait: "9:16", landscape: "16:9" } as const;

interface Prediction {
  id: string;
  status: "starting" | "processing" | "succeeded" | "failed" | "canceled";
  output?: unknown;
  error?: string;
  urls?: { get?: string };
}

function firstUrl(output: unknown): string | null {
  if (typeof output === "string") return /^https?:\/\//.test(output) ? output : null;
  if (Array.isArray(output)) {
    for (const item of output) {
      const found = firstUrl(item);
      if (found) return found;
    }
  }
  if (output && typeof output === "object") {
    for (const value of Object.values(output as Record<string, unknown>)) {
      const found = firstUrl(value);
      if (found) return found;
    }
  }
  return null;
}

async function generate(service: ServiceConnection, model: string, request: VideoRequest): Promise<MediaBytes> {
  const name = model.replace(/^\/+|\/+$/g, "");
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(name)) throw new Error(`${LABEL}: a model is "owner/name"`);
  const payload = JSON.stringify({
    input: {
      prompt: request.prompt,
      aspect_ratio: ASPECT[request.shape],
      ...(request.seconds ? { duration: request.seconds } : {}),
    },
  });
  const started = await prepareRequest(service, `/models/${name}/predictions`, {}, "POST", payload);
  const res = await fetch(started.url, {
    method: "POST",
    headers: { ...started.headers, "Content-Type": "application/json" },
    body: payload,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw await providerError(res, LABEL);
  let prediction = (await res.json()) as Prediction;

  const deadline = Date.now() + MAX_WAIT_MS;
  while (prediction.status !== "succeeded") {
    if (prediction.status === "failed" || prediction.status === "canceled") {
      throw new Error(`${LABEL}: ${prediction.error || prediction.status}`);
    }
    if (Date.now() > deadline) throw new Error(`${LABEL}: the video was not ready after ${MAX_WAIT_MS / 60_000} minutes`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const poll = await prepareRequest(service, `/predictions/${encodeURIComponent(prediction.id)}`, {}, "GET", "");
    const again = await fetch(poll.url, { headers: poll.headers, signal: AbortSignal.timeout(30_000) });
    if (!again.ok) throw await providerError(again, LABEL);
    prediction = (await again.json()) as Prediction;
  }
  const fileUrl = firstUrl(prediction.output);
  if (!fileUrl) throw new Error(`${LABEL}: no file in the output`);
  // The file lives on Replicate's delivery host and carries its own
  // authorisation in its address: no key is sent with it.
  const file = await fetch(fileUrl, { signal: AbortSignal.timeout(300_000) });
  if (!file.ok) throw new Error(`${LABEL}: the file could not be fetched (HTTP ${file.status})`);
  const bytes = Buffer.from(await file.arrayBuffer());
  return { bytes, ext: sniffMediaExt(bytes) ?? "mp4" };
}

export const replicateVideo: VideoProvider = {
  defaultModel: "wan-video/wan-2.2-t2v-fast",
  models: [
    { id: "wan-video/wan-2.2-t2v-fast", label: "Wan 2.2 (fast, cheap)" },
    { id: "minimax/hailuo-02", label: "MiniMax Hailuo 02" },
    { id: "google/veo-3-fast", label: "Google Veo 3 fast" },
    { id: "kwaivgi/kling-v2.1", label: "Kling 2.1" },
  ],
  generate,
};
