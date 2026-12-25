import type { User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { ProviderService } from "../providers/service.js";
import { runProviderCall } from "../turns/provider-call.js";
import type { GuardianReviewer, GuardianReviewerResult } from "./service.js";

export function parseGuardianReviewJson(text: string): GuardianReviewerResult {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("guardian_invalid_json");
  const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("guardian_invalid_json");
  const record = parsed as Record<string, unknown>;
  if (typeof record.approve !== "boolean") throw new Error("guardian_invalid_approve");
  const confidenceRaw = Number(record.confidence);
  const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 0;
  const reason = typeof record.reason === "string" && record.reason.trim() ? record.reason.trim().slice(0, 300) : "llm_guardian";
  return { approve: record.approve, confidence, reason };
}

export function createLlmGuardianReviewer(input: { providers: ProviderService; store: SecretaryStore; user: User }): GuardianReviewer {
  return async (review): Promise<GuardianReviewerResult> => {
    const runtime = input.providers.getRuntime(input.user);
    if (!runtime) throw new Error("guardian_provider_not_configured");
    const model = runtime.config.models.fast ?? runtime.config.models.main;
    const result = await runProviderCall({
      providers: input.providers,
      store: input.store,
      config: runtime.config,
      apiKey: runtime.apiKey,
      user: input.user,
      role: "fast",
      model,
      messages: [
        {
          role: "system",
          content:
            "Ты — safety reviewer для approval-запроса агента Гриши. Одобряй только низкорисковые обратимые действия без секретов, опасных команд и сетевой эксфильтрации. " +
            "Ответь строго одним JSON-объектом без markdown: {\"approve\": boolean, \"confidence\": number 0..1, \"reason\": string}. " +
            "Сомневаешься — approve=false.",
        },
        {
          role: "user",
          content: JSON.stringify({
            approvalId: review.approvalId,
            toolName: review.toolName ?? null,
            actionHash: review.actionHash,
            risk: review.risk,
            argsRedacted: review.argsRedacted ?? null,
          }),
        },
      ],
      temperature: 0,
      maxTokens: 220,
      timeoutMs: 8000,
      attribution: {
        tenantId: input.user.tenantId,
        userId: input.user.id,
        providerConfigId: runtime.config.id,
        mode: "guardian",
      },
    });
    return parseGuardianReviewJson(result.text);
  };
}
