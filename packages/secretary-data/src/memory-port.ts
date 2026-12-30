import type { MemoryItem, MemoryKind } from "@griha/secretary-core";
import type { SecretaryStore } from "./store.js";

export type MemoryScopeKind = "personal" | "group" | "workspace";

export interface MemoryScope {
  tenantId: string;
  userId: string;
  conversationId?: string;
  scope?: MemoryScopeKind;
}

export interface MemoryRecallRequest {
  scope: MemoryScope;
  query: string;
  limit?: number;
  maxChars?: number;
  kind?: MemoryKind;
  includeUnverified?: boolean;
  reranker?: Reranker;
}

export type Reranker = (input: { query: string; docs: Array<{ id: string; text: string }>; limit: number }) => Promise<Array<{ id: string; score: number }>>;

export interface MemoryRecord {
  id: string;
  text: string;
  kind: MemoryKind;
  importance: number;
  confidence: number;
  updatedAt: string;
  sourceChannel?: MemoryItem["sourceChannel"];
  sourceConversationId?: string;
  sourceMessageId?: string;
  trust: MemoryItem["trust"];
  trustReason?: string;
}

export interface MemoryRecallResult {
  records: MemoryRecord[];
  strategy: "lexical";
  totalChars: number;
}

export interface MemoryRememberInput {
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
  importance?: number;
  confidence?: number;
  sourceChannel?: MemoryItem["sourceChannel"];
  sourceConversationId?: string;
  sourceMessageId?: string;
  trust?: MemoryItem["trust"];
  trustReason?: string;
}

export interface MemoryPort {
  recall(input: MemoryRecallRequest): Promise<MemoryRecallResult>;
  remember(input: MemoryRememberInput): Promise<MemoryItem>;
  forget(scope: MemoryScope, id: string): Promise<boolean>;
}

interface ScoredMemory {
  item: MemoryItem;
  score: number;
}

function toRecord(item: MemoryItem): MemoryRecord {
  return {
    id: item.id,
    text: item.text,
    kind: item.kind,
    importance: item.importance,
    confidence: item.confidence,
    updatedAt: item.updatedAt,
    ...(item.sourceChannel ? { sourceChannel: item.sourceChannel } : {}),
    ...(item.sourceConversationId ? { sourceConversationId: item.sourceConversationId } : {}),
    ...(item.sourceMessageId ? { sourceMessageId: item.sourceMessageId } : {}),
    trust: item.trust ?? "trusted",
    ...(item.trustReason ? { trustReason: item.trustReason } : {}),
  };
}

/**
 * SQLite-backed MemoryPort over secretary.sqlite.
 *
 * Contracts:
 * - tenant/user isolation comes from SecretaryStore queries;
 * - personal recall excludes memories whose source conversation is a group chat;
 * - group recall requires conversationId and only returns that conversation's memories (значения без source_conversation_id — личные и в группу не попадают);
 * - recall is lexical (SQLite LIKE/importance); no vector store or embeddings.
 */
export class SqliteSecretaryMemoryPort implements MemoryPort {
  private readonly groupCache = new Map<string, boolean>();

  constructor(private readonly store: SecretaryStore) {}

  async recall(input: MemoryRecallRequest): Promise<MemoryRecallResult> {
    const result = this.recallSync(input);
    const enabled = Boolean(input.reranker) || process.env.GRIHA_RERANK_PROVIDER === "1";
    if (!enabled || result.records.length === 0) return result;
    const settings = this.store.getUserRerankSettings(input.scope.userId);
    const endpoint = settings.endpoint ?? process.env.GRIHA_RERANK_ENDPOINT;
    const model = settings.model ?? process.env.GRIHA_RERANK_MODEL;
    const reranker = input.reranker ?? (endpoint ? this.providerReranker(endpoint, model) : null);
    if (!reranker) return result;
    const limit = Math.min(5, result.records.length);
    const docs = result.records.slice(0, 20).map((record) => ({ id: record.id, text: record.text }));
    try {
      const ranked = await reranker({ query: input.query, docs, limit });
      if (!Array.isArray(ranked) || ranked.length === 0) return result;
      const byId = new Map(result.records.map((record) => [record.id, record]));
      const ordered: MemoryRecord[] = [];
      for (const item of ranked) {
        const record = byId.get(item.id);
        if (record && !ordered.some((existing) => existing.id === record.id)) ordered.push(record);
      }
      if (ordered.length === 0) return result;
      const records = ordered.slice(0, limit);
      return { ...result, records, totalChars: records.reduce((sum, record) => sum + record.text.length, 0) };
    } catch (error) {
      console.warn("[rerank.fallback]", error instanceof Error ? error.message : String(error));
      return result;
    }
  }

  private providerReranker(endpoint: string, model?: string): Reranker {
    return async ({ query, docs, limit }) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query, documents: docs.map((doc) => doc.text), top_n: limit, ...(model ? { model } : {}) }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`rerank_http_${res.status}`);
        const body = (await res.json()) as { results?: Array<{ index?: number; relevance_score?: number; score?: number }>; data?: Array<{ index?: number; relevance_score?: number; score?: number }> };
        const rows = Array.isArray(body.results) ? body.results : Array.isArray(body.data) ? body.data : [];
        const ranked: Array<{ id: string; score: number }> = [];
        for (const row of rows) {
          if (typeof row.index !== "number" || !Number.isInteger(row.index) || row.index < 0 || row.index >= docs.length) continue;
          ranked.push({ id: docs[row.index]!.id, score: Number(row.relevance_score ?? row.score ?? 0) });
        }
        ranked.sort((a, b) => b.score - a.score);
        return ranked.slice(0, limit);
      } finally {
        clearTimeout(timer);
      }
    };
  }

  recallSync(input: MemoryRecallRequest): MemoryRecallResult {
    const words = Array.from(
      new Set((input.query.toLowerCase().match(/[a-zа-яё0-9]{3,}/gi) ?? []).slice(0, 8)),
    );
    let candidates = words.length
      ? this.store.searchMemoryByWords({
          tenantId: input.scope.tenantId,
          userId: input.scope.userId,
          words,
          limit: Math.max(4, (input.limit ?? 6) * 4),
          ...(input.kind ? { kind: input.kind } : {}),
        })
      : this.store.listMemory(input.scope.tenantId, input.scope.userId, undefined, input.kind);
    if (candidates.length === 0) {
      candidates = this.store.listMemory(input.scope.tenantId, input.scope.userId, undefined, input.kind);
    }
    const scored = candidates
      .filter((item) => (input.includeUnverified === true || item.trust !== "unverified") && this.matchesScope(item, input.scope))
      .map((item) => ({ item, score: item.importance }));
    return this.finalize(scored, input);
  }

  async remember(input: MemoryRememberInput): Promise<MemoryItem> {
    const text = input.text.trim();
    const existing = this.store
      .listMemory(input.scope.tenantId, input.scope.userId, undefined, input.kind)
      .find((item) => item.text.trim().toLowerCase() === text.toLowerCase());
    if (existing) return existing;
    return this.store.addMemory({
      tenantId: input.scope.tenantId,
      userId: input.scope.userId,
      kind: input.kind,
      text,
      ...(input.importance !== undefined ? { importance: input.importance } : {}),
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
      ...(input.sourceChannel ? { sourceChannel: input.sourceChannel } : {}),
      ...(input.sourceConversationId ?? input.scope.conversationId
        ? { sourceConversationId: input.sourceConversationId ?? input.scope.conversationId }
        : {}),
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      ...(input.trust ? { trust: input.trust } : {}),
      ...(input.trustReason ? { trustReason: input.trustReason } : {}),
    });
  }

  async forget(scope: MemoryScope, id: string): Promise<boolean> {
    return this.store.deleteMemory(id, scope.tenantId, scope.userId);
  }

  private matchesScope(item: MemoryItem, scope: MemoryScope): boolean {
    const kind = scope.scope ?? "personal";
    if (kind === "group" || kind === "workspace") {
      if (kind === "group" && !scope.conversationId) return false;
      if (scope.conversationId) {
        // MEM-1: в групповом скоупе — только воспоминания ЭТОЙ комнаты.
        // Воспоминания без source_conversation_id — личные (личный чат/заметка),
        // в промпт общей комнаты они попадать не должны.
        return item.sourceConversationId === scope.conversationId;
      }
      return true;
    }
    if (!item.sourceConversationId) return true;
    return !this.isGroupConversation(item.sourceConversationId);
  }

  private isGroupConversation(conversationId: string): boolean {
    const cached = this.groupCache.get(conversationId);
    if (cached !== undefined) return cached;
    const isGroup = this.store.getConversation(conversationId)?.kind === "group";
    this.groupCache.set(conversationId, isGroup);
    return isGroup;
  }

  private finalize(
    candidates: ScoredMemory[],
    input: MemoryRecallRequest,
  ): MemoryRecallResult {
    const limit = Math.min(20, Math.max(1, Math.floor(input.limit ?? 6)));
    const maxChars = Math.min(8000, Math.max(120, Math.floor(input.maxChars ?? 1200)));
    const sorted = [...candidates].sort(
      (a, b) => b.score - a.score || b.item.importance - a.item.importance || b.item.updatedAt.localeCompare(a.item.updatedAt),
    );
    const seen = new Set<string>();
    const records: MemoryRecord[] = [];
    let totalChars = 0;
    for (const { item } of sorted) {
      if (records.length >= limit) break;
      if (seen.has(item.id)) continue;
      if (records.length > 0 && totalChars + item.text.length > maxChars) break;
      seen.add(item.id);
      records.push(toRecord(item));
      totalChars += item.text.length;
    }
    return { records, strategy: "lexical", totalChars };
  }
}
