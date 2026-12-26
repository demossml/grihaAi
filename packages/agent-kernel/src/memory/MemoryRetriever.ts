import type { Lane } from "../contracts/plan.js";
import { MEMORY_SCOPE_ORDER, type MemoryPersistence, type MemoryRecord, type MemoryScope } from "./MemoryVersioning.js";
import { scopeMatches } from "./MemoryVersioning.js";

export interface MemoryQuery {
  readonly tenantId: string;
  readonly userId?: string;
  readonly conversationId?: string;
  readonly roomId?: string;
  readonly spaceId?: string;
  readonly projectId?: string;
  readonly query: string;
  readonly key?: string;
  readonly scopes?: readonly MemoryScope[];
  readonly limit?: number;
  readonly maxChars?: number;
  readonly lane?: Lane;
}

export interface MemoryRecallResult {
  readonly records: readonly MemoryRecord[];
  readonly totalChars: number;
  readonly strategy: "exact" | "lexical" | "hybrid";
}

export interface SemanticSearchHook {
  search(input: MemoryQuery, candidates: readonly MemoryRecord[]): Promise<readonly { readonly id: string; readonly score: number }[]>;
}

const LANE_BUDGET: Record<Lane, { readonly limit: number; readonly maxChars: number }> = {
  fast: { limit: 4, maxChars: 1_200 },
  standard: { limit: 8, maxChars: 2_400 },
  deep: { limit: 16, maxChars: 4_800 },
  automation: { limit: 8, maxChars: 2_400 },
};

function tokenize(query: string): string[] {
  return [...new Set((query.toLowerCase().match(/[a-zа-яё0-9]{3,}/gi) ?? []).slice(0, 12))];
}

export class MemoryRetriever {
  private readonly cache = new Map<string, MemoryRecallResult>();

  constructor(
    private readonly persistence: MemoryPersistence,
    private readonly options: { readonly semantic?: SemanticSearchHook; readonly maxCacheEntries?: number } = {},
  ) {}

  async recall(query: MemoryQuery): Promise<MemoryRecallResult> {
    const lane = query.lane ?? "standard";
    const budget = LANE_BUDGET[lane];
    const limit = Math.min(50, Math.max(1, query.limit ?? budget.limit));
    const maxChars = Math.min(20_000, Math.max(120, query.maxChars ?? budget.maxChars));
    const scopes = query.scopes?.length ? query.scopes : [...MEMORY_SCOPE_ORDER];
    const all = await this.persistence.list({
      tenantId: query.tenantId,
      status: "active",
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.conversationId ? { conversationId: query.conversationId } : {}),
      ...(query.roomId ? { roomId: query.roomId } : {}),
      ...(query.spaceId ? { spaceId: query.spaceId } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      limit: 500,
    });
    const scoped = all.filter((record) =>
      scopes.includes(record.scope) &&
      scopeMatches(record, {
        tenantId: query.tenantId,
        ...(query.userId ? { userId: query.userId } : {}),
        ...(query.conversationId ? { conversationId: query.conversationId } : {}),
        ...(query.roomId ? { roomId: query.roomId } : {}),
        ...(query.spaceId ? { spaceId: query.spaceId } : {}),
        ...(query.projectId ? { projectId: query.projectId } : {}),
      }),
    );
    const queryHash = JSON.stringify({
      tenantId: query.tenantId,
      userId: query.userId ?? "",
      conversationId: query.conversationId ?? "",
      roomId: query.roomId ?? "",
      spaceId: query.spaceId ?? "",
      projectId: query.projectId ?? "",
      query: query.query,
      key: query.key ?? "",
      scopes,
      lane,
      limit,
      maxChars,
    });
    const cached = this.cache.get(queryHash);
    if (cached) return cached;

    const normalizedQuery = query.query.trim().toLowerCase();
    const exact = query.key
      ? scoped.filter((record) => record.key === query.key)
      : scoped.filter((record) => record.content.trim().toLowerCase() === normalizedQuery);
    let results: MemoryRecord[];
    let strategy: MemoryRecallResult["strategy"] = "exact";
    if (exact.length > 0) {
      results = exact;
    } else {
      const tokens = tokenize(query.query);
      const lexical = scoped
        .map((record) => ({ record, score: lexicalScore(record, tokens, normalizedQuery) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || b.record.updatedAt.localeCompare(a.record.updatedAt));
      results = lexical.map((item) => item.record);
      strategy = "lexical";
      if (lane === "deep" && this.options.semantic && results.length < limit) {
        const semantic = await this.options.semantic.search(query, scoped.slice(0, 100));
        const scored = new Map<number, number>();
        semantic.forEach((item, index) => scored.set(idHash(item.id), -(item.score ?? index)));
        results = [...results].sort((a, b) => (scored.get(idHash(a.id)) ?? 0) - (scored.get(idHash(b.id)) ?? 0));
        strategy = "hybrid";
      }
      if (results.length === 0) {
        results = [...scoped].sort((a, b) => b.confidence - a.confidence || b.updatedAt.localeCompare(a.updatedAt));
      }
    }
    const selected: MemoryRecord[] = [];
    let totalChars = 0;
    const now = Date.now();
    for (const record of results) {
      if (selected.length >= limit) break;
      if (record.expiresAt && Date.parse(record.expiresAt) <= now) continue;
      if (selected.length > 0 && totalChars + record.content.length > maxChars) break;
      selected.push(record);
      totalChars += record.content.length;
    }
    const result: MemoryRecallResult = { records: selected, totalChars, strategy };
    if (this.cache.size < (this.options.maxCacheEntries ?? 256)) this.cache.set(queryHash, result);
    return result;
  }

  clearCache(): void {
    this.cache.clear();
  }
}

function lexicalScore(record: MemoryRecord, tokens: readonly string[], normalizedQuery: string): number {
  const text = record.content.toLowerCase();
  let score = 0;
  if (normalizedQuery && text.includes(normalizedQuery)) score += 5;
  for (const token of tokens) {
    if (text.includes(token)) score += 2;
  }
  if (score > 0) score += record.confidence * 0.5 + record.version * 0.01;
  return score;
}

function idHash(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
  return Math.abs(hash);
}
