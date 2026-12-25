import { createHash } from "node:crypto";
import { looksLikeSecretText, type User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { ProviderService } from "../providers/service.js";
import { runProviderCall } from "../turns/provider-call.js";
import { consolidateEpisodicMemories, extractEpisodicMemories } from "./episodic.js";

interface LlmMemoryItem {
  kind?: string;
  title?: string;
  summary?: string;
  facts?: unknown;
  importance?: number;
  confidence?: number;
  sourceMessageId?: string;
}
interface LlmMemoryEnvelope {
  memories?: LlmMemoryItem[];
}
interface LlmConsolidationDecision {
  id?: string;
  action?: "keep" | "archive";
  title?: string;
  summary?: string;
  facts?: unknown;
  importance?: number;
  confidence?: number;
}
interface LlmConsolidationEnvelope {
  decisions?: LlmConsolidationDecision[];
}

function extractJsonObject(text: string): Record<string, unknown> {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("memory_invalid_json");
  const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("memory_invalid_json");
  return parsed as Record<string, unknown>;
}

function normalizeHash(text: string): string {
  return createHash("sha256").update(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim()).digest("hex");
}

export async function extractEpisodicMemoriesLlm(input: {
  store: SecretaryStore;
  providers: ProviderService;
  user: User;
  conversationId: string;
  limit?: number;
}): Promise<{ created: number; scanned: number; mode: "llm" }> {
  const messages = input.store.listMessages(input.conversationId, { limit: Math.min(200, Math.max(1, input.limit ?? 100)) });
  if (messages.length === 0) return { created: 0, scanned: 0, mode: "llm" };
  const runtime = input.providers.getRuntime(input.user);
  if (!runtime) throw new Error("memory_provider_not_configured");
  const transcript = messages
    .filter((message) => (message.role === "user" || message.role === "assistant") && message.content.trim())
    .slice(-60)
    .map((message) => `[messageId=${message.id} role=${message.role}]\n${message.content.replace(/\s+/g, " ").slice(0, 600)}`)
    .join("\n")
    .slice(0, 12_000);
  if (!transcript) return { created: 0, scanned: messages.length, mode: "llm" };
  const result = await runProviderCall({
    providers: input.providers,
    store: input.store,
    config: runtime.config,
    apiKey: runtime.apiKey,
    user: input.user,
    role: "fast",
    model: runtime.config.models.fast ?? runtime.config.models.main,
    messages: [
      {
        role: "system",
        content:
          "Извлеки долговременные факты о пользователе из диалога. Только устойчивые предпочтения, факты, договорённости и важный контекст; не извлекай пароли, токены, номера карт и временные детали. " +
          "Верни строго JSON: {\"memories\":[{\"kind\":\"fact|preference|decision|task_context|contact|lesson\",\"title\":string,\"summary\":string,\"facts\":string[],\"importance\":0..1,\"confidence\":0..1,\"sourceMessageId\":string}]}. Только реальные messageId из входа; если нет — пустой массив.",
      },
      { role: "user", content: transcript },
    ],
    temperature: 0,
    maxTokens: 900,
    timeoutMs: 15_000,
    attribution: { tenantId: input.user.tenantId, userId: input.user.id, providerConfigId: runtime.config.id, mode: "memory_extract" },
  });
  const parsed = extractJsonObject(result.text) as LlmMemoryEnvelope;
  const items = Array.isArray(parsed.memories) ? parsed.memories : [];
  const validMessageIds = new Set(messages.map((message) => message.id));
  const existingHashes = new Set(input.store.listEpisodicMemories(input.user.tenantId, input.user.id, 500).map((row) => String(row.content_hash ?? "")));
  let created = 0;
  for (const item of items.slice(0, 20)) {
    const title = typeof item.title === "string" ? item.title.trim().slice(0, 120) : "";
    const summary = typeof item.summary === "string" ? item.summary.trim().slice(0, 500) : "";
    if (!title || !summary) continue;
    if (looksLikeSecretText(title) || looksLikeSecretText(summary)) continue;
    const factsRaw = Array.isArray(item.facts) ? item.facts.map(String).filter(Boolean).slice(0, 10) : [];
    if (factsRaw.some((fact) => looksLikeSecretText(fact))) {
      input.store.appendAudit({ tenantId: input.user.tenantId, userId: input.user.id, action: "memory.secret_skipped", targetType: "conversation", targetId: input.conversationId, meta: { source: "llm_extract" } });
      continue;
    }
    const facts = factsRaw.map((fact) => fact.slice(0, 300));
    const messageId = typeof item.sourceMessageId === "string" && validMessageIds.has(item.sourceMessageId) ? item.sourceMessageId : messages[messages.length - 1]!.id;
    const contentHash = normalizeHash(summary);
    if (existingHashes.has(contentHash)) continue;
    const row = input.store.createEpisodicMemory({
      tenantId: input.user.tenantId,
      userId: input.user.id,
      conversationId: input.conversationId,
      sourceMessageId: messageId,
      kind: typeof item.kind === "string" ? item.kind.slice(0, 40) : "fact",
      title,
      summary,
      facts: facts.length > 0 ? facts : [summary],
      citations: [{ messageId, conversationId: input.conversationId, quote: summary.slice(0, 300) }],
      importance: Number.isFinite(Number(item.importance)) ? Math.min(1, Math.max(0, Number(item.importance))) : 0.65,
      confidence: Number.isFinite(Number(item.confidence)) ? Math.min(1, Math.max(0, Number(item.confidence))) : 0.75,
      contentHash,
    });
    if (row) {
      existingHashes.add(contentHash);
      created += 1;
    }
  }
  if (created > 0) input.store.appendAudit({ tenantId: input.user.tenantId, userId: input.user.id, action: "memory.episodic.extracted.llm", targetType: "conversation", targetId: input.conversationId, meta: { created, scanned: messages.length } });
  return { created, scanned: messages.length, mode: "llm" };
}

export async function consolidateEpisodicMemoriesLlm(input: {
  store: SecretaryStore;
  providers: ProviderService;
  user: User;
}): Promise<{ consolidated: number; archived: number; merged: number; mode: "llm" }> {
  const runId = input.store.startMemoryConsolidation(input.user.tenantId, input.user.id);
  if (!runId) return { consolidated: 0, archived: 0, merged: 0, mode: "llm" };
  try {
    const rows = input.store.listEpisodicMemories(input.user.tenantId, input.user.id, 100).filter((row) => row.status === "candidate" || row.status === "consolidated");
    if (rows.length === 0) {
      input.store.finishMemoryConsolidation(runId, input.user.tenantId, { consolidated: 0, archived: 0, merged: 0 });
      return { consolidated: 0, archived: 0, merged: 0, mode: "llm" };
    }
    const runtime = input.providers.getRuntime(input.user);
    if (!runtime) throw new Error("memory_provider_not_configured");
    const candidates = rows.slice(0, 80).map((row) => ({
      id: String(row.id),
      title: String(row.title ?? ""),
      summary: String(row.summary ?? ""),
      facts: String(row.facts_json ?? "[]").slice(0, 500),
      status: String(row.status ?? "candidate"),
      importance: Number(row.importance ?? 0.5),
    }));
    const result = await runProviderCall({
      providers: input.providers,
      store: input.store,
      config: runtime.config,
      apiKey: runtime.apiKey,
      user: input.user,
      role: "fast",
      model: runtime.config.models.fast ?? runtime.config.models.main,
      messages: [
        {
          role: "system",
          content:
            "Консолидируй кандидатов в долговременную память: объединяй дубли и близкие факты, сохраняй только устойчивые и полезные, архивируй устаревшие/противоречивые. " +
            "Верни строго JSON {\"decisions\":[{\"id\":string,\"action\":\"keep\"|\"archive\",\"title\"?:string,\"summary\"?:string,\"facts\"?:string[],\"importance\"?:0..1,\"confidence\"?:0..1}]}. Для keep можно обновить merged title/summary/facts. Не выдумывай новые факты.",
        },
        { role: "user", content: JSON.stringify({ memories: candidates }).slice(0, 14_000) },
      ],
      temperature: 0,
      maxTokens: 1400,
      timeoutMs: 20_000,
      attribution: { tenantId: input.user.tenantId, userId: input.user.id, providerConfigId: runtime.config.id, mode: "memory_consolidate" },
    });
    const parsed = extractJsonObject(result.text) as LlmConsolidationEnvelope;
    const decisions = Array.isArray(parsed.decisions) ? parsed.decisions : [];
    const allowed = new Set(candidates.map((candidate) => candidate.id));
    let consolidated = 0;
    let archived = 0;
    let merged = 0;
    for (const decision of decisions.slice(0, 120)) {
      const id = typeof decision.id === "string" ? decision.id : "";
      if (!allowed.has(id)) continue;
      const action = decision.action === "archive" ? "archive" : "keep";
      const patch: { title?: string; summary?: string; facts?: string[]; status?: string; importance?: number; confidence?: number } = { status: action === "archive" ? "archived" : "consolidated" };
      if (typeof decision.title === "string" && decision.title.trim()) {
        if (looksLikeSecretText(decision.title)) continue;
        patch.title = decision.title.trim().slice(0, 120);
      }
      if (typeof decision.summary === "string" && decision.summary.trim()) {
        if (looksLikeSecretText(decision.summary)) continue;
        patch.summary = decision.summary.trim().slice(0, 500);
      }
      if (Array.isArray(decision.facts)) {
        const facts = decision.facts.map(String).filter(Boolean).slice(0, 10).map((fact) => fact.slice(0, 300));
        if (facts.some((fact) => looksLikeSecretText(fact))) continue;
        patch.facts = facts;
      }
      if (Number.isFinite(Number(decision.importance))) patch.importance = Math.min(1, Math.max(0, Number(decision.importance)));
      if (Number.isFinite(Number(decision.confidence))) patch.confidence = Math.min(1, Math.max(0, Number(decision.confidence)));
      const original = rows.find((row) => String(row.id) === id);
      const changedText = Boolean((patch.title && patch.title !== String(original?.title ?? "")) || (patch.summary && patch.summary !== String(original?.summary ?? "")) || patch.facts);
      const updated = input.store.updateEpisodicMemory(id, input.user.tenantId, input.user.id, patch);
      if (!updated) continue;
      if (action === "archive") archived += 1;
      else {
        consolidated += 1;
        if (changedText) merged += 1;
      }
    }
    const stats = { consolidated, archived, merged, mode: "llm" };
    input.store.finishMemoryConsolidation(runId, input.user.tenantId, stats);
    return { consolidated, archived, merged, mode: "llm" };
  } catch (error) {
    input.store.finishMemoryConsolidation(runId, input.user.tenantId, {}, error instanceof Error ? error.message : "consolidation_failed");
    throw error;
  }
}

export { consolidateEpisodicMemories, extractEpisodicMemories };
