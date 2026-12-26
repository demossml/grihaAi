import type { MemoryPersistence, MemoryRecord, MemoryScope } from "./MemoryVersioning.js";
import { MemoryVersioning } from "./MemoryVersioning.js";
import { MemoryRetriever, type MemoryQuery, type MemoryRecallResult, type SemanticSearchHook } from "./MemoryRetriever.js";
import { MemoryProposalService, type MemoryActivationPolicy, type MemoryProposalInput } from "./MemoryProposalService.js";

export interface MemoryServiceOptions {
  readonly persistence: MemoryPersistence;
  readonly semantic?: SemanticSearchHook;
  readonly activationPolicy?: MemoryActivationPolicy;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

export class MemoryService {
  readonly retriever: MemoryRetriever;
  readonly proposals: MemoryProposalService;
  readonly versioning: MemoryVersioning;

  constructor(private readonly options: MemoryServiceOptions) {
    const invalidate = (): void => this.retriever.clearCache();
    this.retriever = new MemoryRetriever(options.persistence, options.semantic ? { semantic: options.semantic } : {});
    this.proposals = new MemoryProposalService(options.persistence, options.activationPolicy ?? undefined, options.now, options.newId, invalidate);
    this.versioning = new MemoryVersioning(options.persistence, invalidate);
  }

  async recall(query: MemoryQuery): Promise<MemoryRecallResult> {
    return this.retriever.recall(query);
  }

  async propose(input: MemoryProposalInput): Promise<MemoryRecord> {
    return this.proposals.propose(input);
  }

  async activate(memoryId: string, tenantId: string, confirmation?: { readonly actorId: string; readonly action: "confirm" | "reject"; readonly reason?: string }): Promise<MemoryRecord | null> {
    return this.proposals.activate(memoryId, tenantId, confirmation);
  }

  async forget(tenantId: string, memoryId: string): Promise<MemoryRecord | null> {
    const current = await this.options.persistence.get(memoryId);
    if (!current || current.tenantId !== tenantId) return null;
    const updated = await this.options.persistence.update(memoryId, { status: "rejected", updatedAt: new Date().toISOString() });
    if (updated) {
      await this.versioning.recordVersion(updated);
      this.retriever.clearCache();
    }
    return updated;
  }

  async get(memoryId: string, tenantId: string): Promise<MemoryRecord | null> {
    const record = await this.options.persistence.get(memoryId);
    return record && record.tenantId === tenantId ? record : null;
  }

  async list(tenantId: string, filter: { readonly scope?: MemoryScope; readonly userId?: string; readonly status?: MemoryRecord["status"]; readonly limit?: number } = {}): Promise<readonly MemoryRecord[]> {
    return this.options.persistence.list({ tenantId, ...filter });
  }
}
