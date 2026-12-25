import { createHash } from "node:crypto";
import { looksLikeSecretText } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";

const MEMORY_MARKERS = /(запомни|помни|предпочитаю|люблю|ненавижу|мой день рождения|работаю|живу|важно|договорились|не забудь)/i;

export function extractEpisodicMemories(input: { store: SecretaryStore; tenantId: string; userId: string; conversationId: string; limit?: number }): { created: number; scanned: number } {
  const messages = input.store.listMessages(input.conversationId, { limit: Math.min(200, Math.max(1, input.limit ?? 100)) });
  let created = 0;
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = message.content.replace(/\s+/g, " ").trim();
    if (!text || !MEMORY_MARKERS.test(text)) continue;
    const sentences = text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
    for (const sentence of sentences) {
      if (!MEMORY_MARKERS.test(sentence) || sentence.length < 8) continue;
      if (looksLikeSecretText(sentence)) {
        input.store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "memory.secret_skipped", targetType: "conversation", targetId: input.conversationId, meta: { source: "heuristic" } });
        continue;
      }
      const normalized = sentence.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
      const contentHash = createHash("sha256").update(normalized).digest("hex");
      const result = input.store.createEpisodicMemory({
        tenantId: input.tenantId,
        userId: input.userId,
        conversationId: input.conversationId,
        sourceMessageId: message.id,
        ...(message.turnId ? { sourceTurnId: message.turnId } : {}),
        kind: "fact",
        title: sentence.slice(0, 120),
        summary: sentence.slice(0, 500),
        facts: [sentence.slice(0, 500)],
        citations: [{ messageId: message.id, conversationId: input.conversationId, quote: sentence.slice(0, 300) }],
        importance: 0.65,
        confidence: message.role === "user" ? 0.8 : 0.6,
        contentHash,
      });
      if (result) created += 1;
    }
  }
  if (created > 0) input.store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "memory.episodic.extracted", targetType: "conversation", targetId: input.conversationId, meta: { created, scanned: messages.length } });
  return { created, scanned: messages.length };
}

export function consolidateEpisodicMemories(input: { store: SecretaryStore; tenantId: string; userId: string }): { consolidated: number; archived: number; alreadyRunning?: boolean } {
  const runId = input.store.startMemoryConsolidation(input.tenantId, input.userId);
  if (!runId) return { consolidated: 0, archived: 0, alreadyRunning: true };
  try {
    const stats = input.store.consolidateEpisodicMemories(input.tenantId, input.userId);
    input.store.finishMemoryConsolidation(runId, input.tenantId, stats);
    return stats;
  } catch (error) {
    input.store.finishMemoryConsolidation(runId, input.tenantId, {}, error instanceof Error ? error.message : "consolidation_failed");
    throw error;
  }
}
