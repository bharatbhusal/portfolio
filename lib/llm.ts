import type { ResumeData } from "@/types/resume";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const CATALOG_URL = `${OPENROUTER_BASE_URL}/models`;
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MODEL_LIMIT = 5;
const REQUEST_TIMEOUT_MS = 45_000;

type CatalogModel = {
  id?: string;
  context_length?: number;
  pricing?: { prompt?: string | number; completion?: string | number };
  architecture?: { output_modalities?: string[] };
  supported_parameters?: string[];
  endpoints?: string[];
  reasoning?: { mandatory?: boolean };
};

type ModelCache = {
  at: number;
  models: string[];
};

type ErrorPayload = {
  error?: { message?: string; code?: unknown };
  message?: string;
};

type ChatPayload = ErrorPayload & {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | Array<string | { text?: string }>;
    };
  }>;
};

let modelCache: ModelCache | null = null;

export async function generateResume(
  systemPrompt: string,
  userPrompt: string,
): Promise<ResumeData> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY not set. Add it to .env (OpenRouter API key).");
  }

  const models = await discoverModels(apiKey);
  if (!models.length) {
    throw new Error("No available open-source models found on OpenRouter.");
  }

  let lastError: unknown;
  for (const model of models) {
    try {
      return await callModel(model, systemPrompt, userPrompt, apiKey);
    } catch (error) {
      lastError = error;
      if (isLimitError(error)) {
        throw toLimitError(error);
      }
      // Model-specific failure: clear cache so next request re-discovers and try next model.
      clearModelCache();
    }
  }

  if (isLimitError(lastError)) {
    throw toLimitError(lastError);
  }
  throw lastError instanceof Error ? lastError : new Error("OpenRouter request failed.");
}

async function discoverModels(apiKey: string): Promise<string[]> {
  const cached = readCache(false);
  if (cached) return cached;

  try {
    const models = await fetchCatalogModels(apiKey);
    writeCache(models);
    return models;
  } catch (error) {
    const stale = readCache(true);
    if (stale) return stale;
    throw error;
  }
}

async function fetchCatalogModels(apiKey: string): Promise<string[]> {
  const res = await fetchWithTimeout(
    CATALOG_URL,
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      cache: "no-store",
    },
    REQUEST_TIMEOUT_MS,
  );

  const payload = (await res.json().catch(() => null)) as {
    data?: CatalogModel[];
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    const msg = payload?.error?.message || `HTTP ${res.status}`;
    throw new Error(`OpenRouter catalog request failed: ${msg}`);
  }

  const catalog = Array.isArray(payload?.data) ? payload.data : [];
  const ranked = catalog
    .filter(isFreeTextChatModel)
    .map((model) => ({ model, rank: modelRank(model) }))
    .filter((entry) => entry.rank.context > 0)
    .sort(
      (a, b) =>
        a.rank.mandatoryReasoning - b.rank.mandatoryReasoning ||
        a.rank.jsonSupport - b.rank.jsonSupport ||
        a.rank.context - b.rank.context,
    )
    .map((entry) => String(entry.model.id));

  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of ranked) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MODEL_LIMIT) break;
  }

  if (!ids.length) {
    throw new Error("No free open-source text models available on OpenRouter.");
  }
  return ids;
}

function modelRank(model: CatalogModel): {
  mandatoryReasoning: number;
  jsonSupport: number;
  context: number;
} {
  const params = Array.isArray(model.supported_parameters) ? model.supported_parameters : null;
  return {
    mandatoryReasoning: model.reasoning?.mandatory === true ? 1 : 0,
    jsonSupport:
      !params || params.includes("response_format") || params.includes("structured_outputs")
        ? 0
        : 1,
    context: Number(model.context_length) || 0,
  };
}

function isFreeTextChatModel(model: CatalogModel): boolean {
  const id = String(model.id || "");
  const pricing = model.pricing || {};
  const promptPrice = Number(pricing.prompt);
  const completionPrice = Number(pricing.completion);
  const isFree = id.endsWith(":free") || (promptPrice === 0 && completionPrice === 0);
  if (!isFree) return false;

  const outputs = model.architecture?.output_modalities;
  if (Array.isArray(outputs) && !outputs.includes("text")) return false;

  const endpoints = model.endpoints;
  if (Array.isArray(endpoints) && !endpoints.includes("/api/v1/chat/completions")) {
    return false;
  }

  return true;
}

function readCache(allowStale: boolean): string[] | null {
  if (!modelCache || !modelCache.models.length) return null;
  if (!allowStale && Date.now() - modelCache.at > CACHE_TTL_MS) return null;
  return modelCache.models;
}

function writeCache(models: string[]): void {
  modelCache = { at: Date.now(), models };
}

function clearModelCache(): void {
  modelCache = null;
}

async function callModel(
  model: string,
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
): Promise<ResumeData> {
  const res = await fetchWithTimeout(
    `${OPENROUTER_BASE_URL}/chat/completions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://bharatbhusal.com",
        "X-Title": "Bharat Bhusal Portfolio",
      },
      cache: "no-store",
      body: JSON.stringify({
        model,
        temperature: 0.7,
        reasoning: { exclude: true, effort: "minimal" },
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
    },
    REQUEST_TIMEOUT_MS,
  );

  const payload = (await res.json().catch(() => null)) as ChatPayload | null;
  if (!res.ok) {
    const msg = payload?.error?.message || payload?.message || `HTTP ${res.status}`;
    const err = Object.assign(new Error(`OpenRouter API failed (${model}): ${msg}`), {
      status: res.status,
      code: payload?.error?.code,
    });
    throw err;
  }

  const content = extractContent(payload);
  if (!content.trim()) {
    const reason = payload?.choices?.[0]?.finish_reason
      ? ` (finish_reason: ${payload.choices[0].finish_reason})`
      : "";
    throw new Error(`OpenRouter returned an empty response${reason}.`);
  }

  const parsed = parseJsonObject(content);
  if (!Array.isArray((parsed as Record<string, unknown>).work)) {
    throw new Error("Invalid resume structure from LLM");
  }

  return parsed as unknown as ResumeData;
}

function extractContent(payload: ChatPayload | null): string {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
  }
  return "";
}

function parseJsonObject(content: string): Record<string, unknown> {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const parsed = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid JSON: expected an object.");
  }
  return parsed as Record<string, unknown>;
}

function isLimitError(error: unknown): boolean {
  const err = error as { status?: number; code?: unknown; message?: string } | null;
  const status = err?.status;
  const code = String(err?.code ?? "").toLowerCase();
  const message = String(err?.message ?? "").toLowerCase();
  return (
    status === 429 ||
    status === 402 ||
    code.includes("rate_limit") ||
    code.includes("insufficient") ||
    message.includes("rate limit") ||
    message.includes("rate-limited") ||
    message.includes("quota") ||
    message.includes("credit") ||
    message.includes("insufficient")
  );
}

function toLimitError(error: unknown): Error {
  const err = error as { status?: number; message?: string } | null;
  const status = err?.status;
  const detail = err?.message || "OpenRouter usage limit reached.";
  if (status === 402) {
    return new Error(`OpenRouter credit/quota limit reached: ${detail}`);
  }
  return new Error(`OpenRouter rate limit reached: ${detail}`);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`OpenRouter request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
