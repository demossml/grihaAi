import type { GrishAiConfig, ModelConfig } from "@griha/shared-types";
import type { LearningLlm } from "./learning-extractor.js";
import { resolveModelBaseUrl } from "../bootstrap/provider-bootstrap.js";
import { isAgentRuntimeEnabled } from "../../runtime/index.js";
import { resolveModelConfig } from "../../runtime/model/select.js";
import {
  HttpProviderAdapter,
  isProviderAdapterEnabled,
} from "../../runtime/providers/index.js";

export interface HttpLearningOptions {
  /** Injectable fetch for tests; defaults to the global fetch. */
  fetchFn?: typeof fetch;
  /** Env для feature-флага; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Resolve the model to use for learning extraction.
 * Flag off (дефолт): prefers `models.main`, falls back to the legacy top-level
 * provider/model — поведение 1:1 с прежним.
 * Flag on (B5): отдельный aux-слот `models.learning` → `models.main` → legacy
 * через runtime `resolveModelConfig`.
 */
export function resolveLearningModel(
  cfg: GrishAiConfig,
  env: NodeJS.ProcessEnv = process.env,
): ModelConfig {
  if (isAgentRuntimeEnabled(env)) {
    return resolveModelConfig(cfg, "learning");
  }
  return (
    cfg.models?.main ?? {
      provider: cfg.provider,
      model: cfg.model,
      apiKey: cfg.apiKey,
      baseUrl: cfg.baseUrl,
    }
  );
}

/**
 * Real `LearningLlm`: a small OpenAI-compatible `POST {baseUrl}/chat/completions`
 * call with the configured model (typically the cheap/fast main model). The key
 * comes from the model config, never from `process.env`.
 */
export function createHttpLearningLlm(
  cfg: GrishAiConfig,
  options: HttpLearningOptions = {},
): LearningLlm {
  const model = resolveLearningModel(cfg, options.env ?? process.env);
  const base = resolveModelBaseUrl(model);

  return async (prompt) => {
    if (!model.apiKey) {
      throw new Error(`Provider "${model.provider}" has no API key for learning extraction`);
    }

    const fetchFn = options.fetchFn ?? fetch;
    if (isProviderAdapterEnabled(options.env ?? process.env)) {
      const adapter = new HttpProviderAdapter({
        id: `http:${model.provider}:${model.model}`,
        baseUrl: base.replace(/\/+$/, ""),
        apiKey: model.apiKey,
        fetchFn,
      });
      try {
        const result = await adapter.prompt({
          model: model.model,
          messages: [{ role: "user", content: prompt }],
        });
        return result.text;
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Learning LLM error ${status ?? ""}${message ? `: ${message}` : ""}`,
          { cause: err },
        );
      }
    }
    const response = await fetchFn(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${model.apiKey}`,
      },
      body: JSON.stringify({
        model: model.model,
        messages: [{ role: "user", content: prompt }],
      }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Learning LLM error ${response.status}${detail ? `: ${detail}` : ""}`);
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    return typeof content === "string" ? content : "";
  };
}
