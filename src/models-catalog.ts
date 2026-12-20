import { manualUpstream } from "./translation-gateway/upstreams.js";
import { query, type ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { activeProvider, readConfig, resolveApiKeyEnv, TRANSLATED_PROVIDERS, usesCompatibleEngine, type AllkinConfig, type ProviderId } from "./config.js";
import { createHash } from "node:crypto";
import { currentLanguage, t, type MessageKey } from "./i18n.js";
import { engineIdentity } from "./ai-accounts.js";

/**
 * Un modèle proposé dans les listes déroulantes (Paramètres > Modèle par
 * défaut, et Configurer l'agent > Modèle).
 */
export interface ModelChoice {
  /** Ce qu'on enregistre et qu'on repasse au SDK : un alias ("opus") ou un id complet. */
  value: string;
  /** Nom court, tel que le CLI l'affiche ("Opus", "Sonnet"…). */
  label: string;
  /** Une ligne de contexte : génération, usage visé, coût relatif. */
  description: string;
  /**
   * Id canonique derrière l'alias ("opus" → "claude-opus-5"). Sert à
   * reconnaître un réglage déjà enregistré sous sa forme longue et à le
   * rattacher à la bonne entrée de la liste plutôt que de le traiter comme
   * une valeur inconnue.
   */
  resolvedModel?: string;

  /* ---- Ce que le modèle sait faire ----
     Repris tel quel du CLI, parce que ce n'est PAS uniforme : mesuré sur
     l'installation, Haiku ne propose ni effort ni réflexion adaptative là où
     Opus, Sonnet et Fable proposent les deux. Sans ces trois champs,
     l'interface offrirait des réglages sans effet et l'utilisateur croirait
     avoir demandé quelque chose. */
  supportsEffort?: boolean;
  effortLevels?: string[];
  supportsAdaptiveThinking?: boolean;

  /* ---- Ce qu'un fournisseur tiers annonce de ses modèles ----
     Absent chez Anthropic, et absent chaque fois que le fournisseur ne le dit
     pas : l'interface n'affiche que ce qu'elle a reçu. */
  /** Fenêtre de contexte, en jetons. */
  contextLength?: number;
  /** Prix en dollars par million de jetons : entrée, puis sortie. */
  priceIn?: number;
  priceOut?: number;
  /** Faux quand le fournisseur dit que le modèle n'appelle pas d'outils — un
   *  agent y perd l'essentiel de ce qu'il sait faire. */
  supportsTools?: boolean;
  /** Place occupée sur le disque du serveur, en octets (Ollama). */
  sizeBytes?: number;
}

export interface ModelCatalog {
  models: ModelChoice[];
  /**
   * Ce que « laisser vide » donne réellement : le modèle que le CLI choisit
   * quand Allkin ne lui en impose aucun. Absent si le CLI ne l'annonce pas.
   */
  defaultDescription?: string;
  /** Le fournisseur actif : c'est lui qui décide de la forme du champ Modèle
   *  dans la conversation (voir « Champ Modèle » dans web/app.js). */
  provider: ProviderId;
  /** The model the account answers with when an agent names none: the
   *  account's own (`model` of the configuration it projects to). */
  defaultModel?: string;
  /** "sdk" = liste réelle du CLI ; "fallback" = liste de secours ci-dessous ;
   *  "provider" = catalogue lu chez le fournisseur tiers (OpenRouter, Ollama, DeepSeek…) ;
   *  "compatible" = moteur tiers dont Allkin ne connaît pas le catalogue. */
  source: "sdk" | "fallback" | "provider" | "compatible";
  /** Pourquoi le catalogue du fournisseur n'a pas pu être lu. Le champ reste
   *  alors une saisie libre, et l'interface dit ce qui a manqué. */
  error?: string;
  /** Vrai quand l'identifiant du modèle se saisit à la main : sur un moteur
   *  tiers, c'est le fournisseur qui nomme ses modèles (« anthropic/claude-sonnet-4.5 »,
   *  « qwen3-coder:480b-cloud »), et aucune liste d'Allkin ne serait juste. */
  freeform?: boolean;
  /** The levels of Effort a provider of another format is given, through the
   *  translation gateway (2026-12-21): offered for every model of its list
   *  but those it says do not reason. Absent elsewhere on a third party. */
  effortLevels?: string[];
}

/** `high` is the provider's own default there, `max` its highest (see
 *  `reasoningEffort` in the gateway). */
const TRANSLATED_EFFORTS = ["low", "medium", "high", "max"];

/**
 * Liste de secours, utilisée seulement quand le CLI ne répond pas (pas encore
 * installé, hors ligne, session impossible à ouvrir). Volontairement courte :
 * elle n'a pas à être exhaustive, juste à éviter une liste vide qui
 * empêcherait de régler quoi que ce soit. La vraie liste — celle qui tient
 * compte du compte et de ses accès — vient du CLI.
 */
const TOUS_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
// A function, not a constant: the descriptions are read in the language in force.
const fallbackModels = (): ModelChoice[] => [
  { value: "opus", label: "Opus", description: t("data.models.fallback.opus"), resolvedModel: "claude-opus-5",
    supportsEffort: true, effortLevels: TOUS_EFFORTS, supportsAdaptiveThinking: true },
  { value: "sonnet", label: "Sonnet", description: t("data.models.fallback.sonnet"), resolvedModel: "claude-sonnet-5",
    supportsEffort: true, effortLevels: TOUS_EFFORTS, supportsAdaptiveThinking: true },
  // Haiku n'a ni l'un ni l'autre : la liste de secours doit le dire aussi,
  // sinon elle proposerait des réglages inopérants le jour où le CLI manque.
  { value: "haiku", label: "Haiku", description: t("data.models.fallback.haiku"), resolvedModel: "claude-haiku-4-5",
    supportsEffort: false, supportsAdaptiveThinking: false },
];

/**
 * Translated descriptions, indexed by canonical id rather than by the English
 * text of the CLI: the id is stable, the sentence is not. A model missing from
 * this table keeps the description of the CLI — in English, but right and up
 * to date, which is better than nothing the day a new generation comes out.
 */
const DESCRIPTIONS: Array<[RegExp, MessageKey]> = [
  [/^claude-fable/, "data.models.description.fable"],
  [/^claude-opus/, "data.models.description.opus"],
  [/^claude-sonnet/, "data.models.description.sonnet"],
  [/^claude-haiku/, "data.models.description.haiku"],
];

function describe(info: ModelInfo): string {
  const canonical = info.resolvedModel ?? info.value;
  for (const [pattern, key] of DESCRIPTIONS) {
    if (pattern.test(canonical)) return t(key);
  }
  return info.description;
}

function toChoice(info: ModelInfo): ModelChoice {
  return {
    value: info.value,
    label: info.displayName,
    description: describe(info),
    ...(info.resolvedModel ? { resolvedModel: info.resolvedModel } : {}),
    supportsEffort: info.supportsEffort === true,
    ...(info.supportedEffortLevels ? { effortLevels: [...info.supportedEffortLevels] } : {}),
    supportsAdaptiveThinking: info.supportsAdaptiveThinking === true,
  };
}

/**
 * Interroge le CLI. Ouvrir une session coûte environ une seconde et démarre un
 * sous-processus : le prompt ne produit jamais rien (il attend indéfiniment),
 * donc aucun tour n'est joué et rien n'est facturé — on veut seulement la
 * réponse d'initialisation, puis on referme.
 */
async function askSdk(config: AllkinConfig): Promise<ModelInfo[]> {
  const session = query({
    prompt: (async function* () {
      await new Promise<never>(() => {});
      // Inatteignable : sert uniquement à typer le générateur.
      yield undefined as never;
    })(),
    options: {
      settingSources: [],
      tools: [],
      mcpServers: {},
      allowedTools: [],
      env: await resolveApiKeyEnv(config),
    },
  });

  try {
    return await session.supportedModels();
  } finally {
    // Referme le générateur, donc le sous-processus : sans ça, chaque
    // consultation de la liste laisserait un CLI en vie derrière elle.
    await session.return(undefined).catch(() => {});
  }
}

/**
 * Mémorisé : la liste ne bouge qu'au rythme des mises à jour du CLI, et
 * l'interroger coûte un sous-processus. Un échec est mémorisé beaucoup moins
 * longtemps — le CLI peut n'avoir été qu'un instant indisponible.
 */
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_TTL_ERROR_MS = 60 * 1000;

/* Ollama, LM Studio: the list is the one of the installed models, which changes at the first
   `ollama pull`. Half an hour late would show there; a minute would not. */
const CACHE_TTL_OLLAMA_MS = 60 * 1000;
const PROVIDER_TIMEOUT_MS = 8_000;

/** `key` : ce dont la liste dépend. Un fournisseur ou une adresse qui change
 *  périme la liste, même si personne n'a pensé à appeler resetModelCatalog().
 *  One entry per engine: the accounts (ai-accounts.ts) each have their own. */
const cache = new Map<string, { at: number; ttl: number; catalog: ModelCatalog }>();
const inFlight = new Map<string, Promise<ModelCatalog>>();

async function fetchJson(url: string, token?: string): Promise<unknown> {
  const reponse = await fetch(url, {
    headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    redirect: "follow",
  });
  if (!reponse.ok) throw new Error(t("data.models.error.providerStatus", { status: reponse.status }));
  return reponse.json();
}

/** Prix par jeton, tel qu'OpenRouter le publie (une chaîne), en dollars par million. */
function perMillion(brut: unknown): number | undefined {
  const n = typeof brut === "string" || typeof brut === "number" ? Number(brut) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1000) / 1000 : undefined;
}

/**
 * Catalogue d'OpenRouter. Public : aucune clé n'est envoyée, la liste est la
 * même pour tout le monde. Ni effort ni réflexion n'y sont annoncés — Allkin
 * ne sait pas si ces réglages du SDK traversent la passerelle jusqu'au modèle,
 * et n'offre pas un réglage dont il ne peut pas garantir l'effet.
 */
async function askOpenRouter(baseUrl: string): Promise<ModelChoice[]> {
  const json = (await fetchJson(`${baseUrl}/v1/models`)) as { data?: unknown };
  const rows = Array.isArray(json?.data) ? (json.data as Array<Record<string, unknown>>) : [];
  return rows
    .filter((row) => typeof row.id === "string" && row.id)
    .map((row) => {
      const id = row.id as string;
      const pricing = (row.pricing ?? {}) as Record<string, unknown>;
      const priceIn = perMillion(pricing.prompt);
      const priceOut = perMillion(pricing.completion);
      const params = Array.isArray(row.supported_parameters) ? (row.supported_parameters as unknown[]) : null;
      return {
        value: id,
        label: id,
        description: typeof row.name === "string" ? row.name : "",
        ...(typeof row.context_length === "number" ? { contextLength: row.context_length } : {}),
        ...(priceIn !== undefined ? { priceIn } : {}),
        ...(priceOut !== undefined ? { priceOut } : {}),
        ...(params ? { supportsTools: params.includes("tools") } : {}),
      };
    })
    .sort((a, b) => a.value.localeCompare(b.value));
}

/** Les modèles que le serveur Ollama a sous la main (`/api/tags`). */
async function askOllama(baseUrl: string, token?: string): Promise<ModelChoice[]> {
  const json = (await fetchJson(`${baseUrl}/api/tags`, token)) as { models?: unknown };
  const rows = Array.isArray(json?.models) ? (json.models as Array<Record<string, unknown>>) : [];
  return rows
    .map((row) => ({ row, id: typeof row.model === "string" && row.model ? row.model : row.name }))
    .filter((entry): entry is { row: Record<string, unknown>; id: string } => typeof entry.id === "string" && entry.id !== "")
    .map(({ row, id }) => {
      const details = (row.details ?? {}) as Record<string, unknown>;
      return {
        value: id,
        label: id,
        description: typeof details.parameter_size === "string" ? details.parameter_size : "",
        ...(typeof row.size === "number" && row.size > 0 ? { sizeBytes: row.size } : {}),
      };
    })
    .sort((a, b) => a.value.localeCompare(b.value));
}

/**
 * A catalogue in the shape of OpenAI's `GET /models` — `{ data: [{ id }] }` —,
 * which DeepSeek, Moonshot and MiniMax each answer at an address of their own,
 * with the account's key, and a LiteLLM gateway at `/v1/models` with the names
 * of its configuration (those its key may use). What a provider adds (a display name, a context
 * window) is read under the names it uses.
 */
/**
 * The models of a provider's list that hold no conversation, by the family
 * their id names — embeddings, voices, pictures, video, moderation —, for the
 * providers that list them with the rest and say nothing to tell them apart
 * (OpenAI, Gemini, xAI): a model that cannot answer an agent is not offered.
 */
const NOT_CHAT = /(?:^|[-_/.])(?:embed|embedding|tts|whisper|dall-e|imagen|imagine|veo|moderation|transcribe|realtime|sora|aqa|davinci|babbage|audio|speech|image)(?:$|[-_/.\d])/i;
const CHAT_ONLY: ProviderId[] = ["openai", "gemini", "xai"];

async function askModelList(url: string, token?: string, chatOnly = false): Promise<ModelChoice[]> {
  const reponse = await fetch(url, {
    // Both headers: MiniMax documents `x-api-key`, the others a bearer token.
    headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}`, "x-api-key": token } : {}) },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    redirect: "follow",
  });
  if (!reponse.ok) throw new Error(t("data.models.error.providerStatus", { status: reponse.status }));
  const json = (await reponse.json()) as { data?: unknown };
  const rows = Array.isArray(json?.data) ? (json.data as Array<Record<string, unknown>>) : [];
  return rows
    // Groq names its models switched off (`active: false`): none can answer.
    .filter((row) => typeof row.id === "string" && row.id && row.active !== false)
    // Mistral says what each model can do: one that cannot hold a
    // conversation or call a tool cannot be an agent's.
    .filter((row) => {
      const can = row.capabilities;
      return !(can && typeof can === "object" && ((can as Record<string, unknown>).completion_chat === false || (can as Record<string, unknown>).function_calling === false));
    })
    .filter((row) => !chatOnly || !NOT_CHAT.test(row.id as string))
    .map((row) => {
      // Google names its models under "models/"; a conversation names them without.
      const id = (row.id as string).replace(/^models\//, "");
      const name = typeof row.name === "string" ? row.name : typeof row.display_name === "string" ? row.display_name : "";
      const context =
        typeof row.context_window === "number"
          ? row.context_window
          : typeof row.context_length === "number"
            ? row.context_length
            : typeof row.max_context_length === "number"
              ? row.max_context_length
              : undefined;
      return {
        value: id,
        label: id,
        description: name === id ? "" : name,
        ...(context ? { contextLength: context } : {}),
        // NVIDIA says it of a few of its models.
        ...(typeof row.supports_tools === "boolean" ? { supportsTools: row.supports_tools } : {}),
        ...(row.supports_thinking === false ? { supportsEffort: false } : {}),
      };
    })
    .sort((a, b) => a.value.localeCompare(b.value));
}

/** Where each provider of a fixed address lists its models. Z.ai documents no
 *  such route: its model is typed by hand. */
const MODEL_LIST_URLS: Partial<Record<ProviderId, string>> = {
  deepseek: "https://api.deepseek.com/models",
  moonshot: "https://api.moonshot.ai/v1/models",
  minimax: "https://api.minimax.io/anthropic/v1/models",
  nvidia: "https://integrate.api.nvidia.com/v1/models",
  // Read with the account's key, like DeepSeek's.
  groq: "https://api.groq.com/openai/v1/models",
  openai: "https://api.openai.com/v1/models",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai/models",
  mistral: "https://api.mistral.ai/v1/models",
  xai: "https://api.grok.com/v1/models",
};

/**
 * The lists anybody may read: asked without the account's key — there before
 * a key is typed, and a key is never sent where it is not needed. NVIDIA's
 * names every model of its catalogue, the ones that hold no conversation
 * (embeddings, safety filters) among them, with nothing to tell them apart:
 * the connection test says whether a model answers.
 */
const PUBLIC_MODEL_LISTS: ProviderId[] = ["nvidia"];

/**
 * The language models LM Studio has on its disk (`/api/v1/models`, its own
 * API), loaded or not. A version that does not know that route answers the
 * OpenAI one, which lists identifiers alone.
 */
async function askLmStudio(baseUrl: string, token?: string): Promise<ModelChoice[]> {
  let json: { models?: unknown };
  try {
    json = (await fetchJson(`${baseUrl}/api/v1/models`, token)) as { models?: unknown };
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError" || error.message === "fetch failed")) throw error;
    const older = (await fetchJson(`${baseUrl}/v1/models`, token)) as { data?: unknown };
    const ids = Array.isArray(older?.data) ? (older.data as Array<Record<string, unknown>>) : [];
    return ids
      .filter((row) => typeof row.id === "string" && row.id)
      .map((row) => ({ value: row.id as string, label: row.id as string, description: "" }))
      .sort((a, b) => a.value.localeCompare(b.value));
  }
  const rows = Array.isArray(json?.models) ? (json.models as Array<Record<string, unknown>>) : [];
  return rows
    .filter((row) => typeof row.key === "string" && row.key && (row.type === undefined || row.type === "llm"))
    .map((row) => {
      const id = row.key as string;
      return {
        value: id,
        label: id,
        description: typeof row.display_name === "string" ? row.display_name : "",
        ...(typeof row.max_context_length === "number" ? { contextLength: row.max_context_length } : {}),
        ...(typeof row.size_bytes === "number" && row.size_bytes > 0 ? { sizeBytes: row.size_bytes } : {}),
      };
    })
    .sort((a, b) => a.value.localeCompare(b.value));
}

/**
 * Moteur tiers. La saisie reste libre dans tous les cas (`freeform`) : un
 * catalogue lu n'interdit pas de nommer un modèle qu'il ne liste pas, et un
 * catalogue illisible ne doit pas empêcher de régler quoi que ce soit.
 */
async function loadProviderCatalog(config: AllkinConfig, provider: ProviderId): Promise<ModelCatalog> {
  const baseUrl = config.engine!.baseUrl!.trim().replace(/\/+$/, "");
  const vide: ModelCatalog = {
    models: [],
    provider,
    source: "compatible",
    freeform: true,
    ...(TRANSLATED_PROVIDERS[provider] ? { effortLevels: TRANSLATED_EFFORTS } : {}),
  };
  const token = config.engine!.token;
  // A server at an address of the user's own, in OpenAI's format: its list is
  // beside its conversations, its key optional.
  const typed = provider === "openai-format";
  const listUrl = provider === "litellm" ? `${baseUrl}/v1/models` : typed ? `${manualUpstream(baseUrl)?.baseUrl ?? baseUrl}/models` : MODEL_LIST_URLS[provider];
  if (provider !== "openrouter" && provider !== "ollama" && provider !== "lmstudio" && !listUrl) return vide;
  const open = PUBLIC_MODEL_LISTS.includes(provider);
  // A list read with the account's key: nothing to ask before the key is there.
  if (listUrl && !token && provider !== "litellm" && !typed && !open) return vide;
  try {
    const models =
      provider === "openrouter"
        ? await askOpenRouter(baseUrl)
        : provider === "ollama"
          ? await askOllama(baseUrl, token)
          : provider === "lmstudio"
            ? await askLmStudio(baseUrl, token)
            : await askModelList(listUrl!, open ? undefined : token, CHAT_ONLY.includes(provider));
    return { ...vide, models, source: "provider" };
  } catch (error) {
    // « fetch failed » ne dit rien à personne : on nomme les deux pannes courantes.
    const nom = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message : String(error);
    const clair =
      nom === "TimeoutError" || nom === "AbortError"
        ? t("data.models.error.timeout")
        : message === "fetch failed"
          ? t("data.models.error.unreachable")
          : message;
    return { ...vide, error: clair };
  }
}

async function loadCatalog(provider: ProviderId, config: AllkinConfig): Promise<ModelCatalog> {
  try {
    const infos = await askSdk(config);
    // La ligne « default » du CLI ne décrit pas un modèle à choisir mais ce
    // que donne l'absence de choix : elle devient la description de l'option
    // vide, pas une entrée de la liste.
    const fallbackRow = infos.find((info) => info.value === "default");
    const models = infos.filter((info) => info.value !== "default").map(toChoice);
    if (models.length === 0) throw new Error("The CLI announces no model.");
    return {
      models,
      ...(fallbackRow ? { defaultDescription: describe(fallbackRow) } : {}),
      provider,
      source: "sdk",
    };
  } catch {
    return { models: fallbackModels(), provider, source: "fallback" };
  }
}

/** Oublie le catalogue mémorisé : il dépend de la clé, donc du fournisseur. */
export function resetModelCatalog(): void {
  cache.clear();
}

/** Liste des modèles proposables : celle du CLI, ou celle du fournisseur tiers. */
/** `config`: the engine asked — the one in use, or an account's projection
 *  (configForAccount in ai-accounts.ts). */
export async function listModels(config: AllkinConfig = readConfig()): Promise<ModelCatalog> {
  const provider = activeProvider(config);
  /* Moteur tiers : interroger le CLI ne donnerait rien d'utile — il
     demanderait son catalogue à un fournisseur qui ne répond pas à cette
     question. C'est au fournisseur lui-même qu'on le demande. */
  const tiers = usesCompatibleEngine(config);
  // The language is part of the key: the descriptions and the error text of a
  // catalogue are written in the language it was asked in.
  // The credentials are part of the key too (hashed, never kept in clear):
  // the CLI lists what the account may use, and two keys may differ.
  const source = tiers ? `${provider}|${config.engine!.baseUrl!.trim()}` : provider;
  const key = `${currentLanguage()}|${source}|${createHash("sha256").update(engineIdentity(config)).digest("hex").slice(0, 16)}`;
  const defaultModel = config.model?.trim() || undefined;

  const now = Date.now();
  const kept = cache.get(key);
  if (kept && now - kept.at < kept.ttl) return kept.catalog;
  const running = inFlight.get(key);
  if (running) return running;

  const promise = (tiers ? loadProviderCatalog(config, provider) : loadCatalog(provider, config))
    .then((loaded) => {
      const catalog: ModelCatalog = { ...loaded, ...(defaultModel ? { defaultModel } : {}) };
      const ttl =
        catalog.error || catalog.source === "fallback"
          ? CACHE_TTL_ERROR_MS
          : provider === "ollama" || provider === "lmstudio" || provider === "litellm" || provider === "openai-format"
            ? CACHE_TTL_OLLAMA_MS
            : CACHE_TTL_MS;
      cache.set(key, { at: Date.now(), ttl, catalog });
      return catalog;
    })
    .finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}

/** How long a session's start may wait for the list to learn a model's window. */
const WINDOW_LOOKUP_MS = 3_000;

/**
 * The context window the provider gives for `model` in its own list of
 * models (Groq's `context_window`, OpenRouter's `context_length`…), for an
 * engine of a third party: the engine knows only Claude's windows, and takes
 * 200,000 tokens for any other model — what its gauge and its compaction then
 * count against. Nothing when the provider does not say it, or does not
 * answer in time: the engine keeps its own assumption.
 */
export async function contextWindowOf(config: AllkinConfig, model: string | undefined): Promise<number | undefined> {
  if (!model || !usesCompatibleEngine(config)) return undefined;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), WINDOW_LOOKUP_MS);
  });
  try {
    const catalog = await Promise.race([listModels(config).catch(() => undefined), late]);
    const window = catalog?.models.find((choice) => choice.value === model)?.contextLength;
    return typeof window === "number" && Number.isFinite(window) && window > 0 ? Math.round(window) : undefined;
  } finally {
    clearTimeout(timer);
  }
}
