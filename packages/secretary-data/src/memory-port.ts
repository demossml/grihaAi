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
}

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
}

export interface MemoryRecallResult {
  records: MemoryRecord[];
  strategy: "lexical" | "vector";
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
}

export interface MemoryEmbedder {
  embed(text: string): Promise<number[]>;
  model: string;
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
  };
}

/**
 * SQLite-backed MemoryPort over secretary.sqlite.
 *
 * Phase 1 contracts:
 * - tenant/user isolation comes from SecretaryStore queries;
 * - personal recall excludes memories whose source conversation is a group chat;
 * - group recall requires conversationId and only returns that group's memories;
 * - vector recall is optional; lexical recall works without an embedder.
 */
export class SqliteSecretaryMemoryPort implements MemoryPort {
  private readonly groupCache = new Map<string, boolean>();

  constructor(
    private readonly store: SecretaryStore,
    private readonly embedder?: MemoryEmbedder,
  ) {}

  async recall(input: MemoryRecallRequest): Promise<MemoryRecallResult> {
    if (this.embedder && input.query.trim()) {
      try {
        const queryVector = await this.embedder.embed(input.query);
        const hits = await this.store.searchMemoryByVectorAsync({
          tenantId: input.scope.tenantId,
          userId: input.scope.userId,
          queryVector,
          model: this.embedder.model,
          limit: Math.max(4, (input.limit ?? 6) * 2),
          minScore: 0.15,
          ...(input.kind ? { kind: input.kind } : {}),
        });
        const scoped = hits
          .filter(({ item }) => this.matchesScope(item, input.scope))
          .map(({ item, score }) => ({ item, score }));
        if (scoped.length > 0) return this.finalize(scoped, input, "vector");
      } catch {
        // Vector/embedding failure must not break lexical recall.
      }
    }
    return this.recallSync(input);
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
      .filter((item) => this.matchesScope(item, input.scope))
      .map((item) => ({ item, score: item.importance }));
    return this.finalize(scored, input, "lexical");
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
        return !item.sourceConversationId || item.sourceConversationId === scope.conversationId;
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
    strategy: MemoryRecallResult["strategy"],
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
    return { records, strategy, totalChars };
  }
}
