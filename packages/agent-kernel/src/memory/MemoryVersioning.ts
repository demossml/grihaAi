export type MemoryScope =
  | "session"
  | "conversation"
  | "room"
  | "space"
  | "user"
  | "tenant"
  | "project"
  | "workspace";

export type MemoryKind = "preference" | "fact" | "decision" | "procedure" | "policy" | "summary";
export type MemorySource = "user" | "tool" | "conversation" | "feedback" | "import";
export type MemoryStatus = "candidate" | "active" | "superseded" | "rejected";

export interface MemoryRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly userId?: string;
  readonly conversationId?: string;
  readonly roomId?: string;
  readonly spaceId?: string;
  readonly projectId?: string;
  readonly scope: MemoryScope;
  readonly kind: MemoryKind;
  readonly content: string;
  readonly source: MemorySource;
  readonly evidenceRefs: readonly string[];
  readonly confidence: number;
  readonly status: MemoryStatus;
  readonly version: number;
  readonly supersedes?: string;
  readonly expiresAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly key?: string;
}

export interface MemoryVersionRecord {
  readonly memoryId: string;
  readonly tenantId: string;
  readonly version: number;
  readonly content: string;
  readonly kind: MemoryKind;
  readonly scope: MemoryScope;
  readonly source: MemorySource;
  readonly status: MemoryStatus;
  readonly evidenceRefs: readonly string[];
  readonly confidence: number;
  readonly createdAt: string;
}

export interface MemoryPersistence {
  create(record: MemoryRecord): MemoryRecord | "exists" | Promise<MemoryRecord | "exists">;
  get(id: string): MemoryRecord | null | Promise<MemoryRecord | null>;
  update(id: string, patch: Partial<MemoryRecord>): MemoryRecord | null | Promise<MemoryRecord | null>;
  list(filter: {
    readonly tenantId: string;
    readonly scope?: MemoryScope;
    readonly userId?: string;
    readonly conversationId?: string;
    readonly roomId?: string;
    readonly spaceId?: string;
    readonly projectId?: string;
    readonly status?: MemoryStatus;
    readonly kind?: MemoryKind;
    readonly limit?: number;
  }): MemoryRecord[] | Promise<MemoryRecord[]>;
  saveVersion(version: MemoryVersionRecord): void | Promise<void>;
  listVersions(memoryId: string): MemoryVersionRecord[] | Promise<MemoryVersionRecord[]>;
}

export const MEMORY_SCOPE_ORDER: readonly MemoryScope[] = [
  "session",
  "conversation",
  "room",
  "space",
  "user",
  "tenant",
  "project",
  "workspace",
];

export class MemoryVersioning {
  constructor(
    private readonly persistence: MemoryPersistence,
    private readonly onChange?: () => void,
  ) {}

  async recordVersion(record: MemoryRecord): Promise<MemoryVersionRecord> {
    const version: MemoryVersionRecord = {
      memoryId: record.id,
      tenantId: record.tenantId,
      version: record.version,
      content: record.content,
      kind: record.kind,
      scope: record.scope,
      source: record.source,
      status: record.status,
      evidenceRefs: record.evidenceRefs,
      confidence: record.confidence,
      createdAt: record.createdAt,
    };
    await this.persistence.saveVersion(version);
    return version;
  }

  async history(memoryId: string): Promise<readonly MemoryVersionRecord[]> {
    return this.persistence.listVersions(memoryId);
  }

  async rollback(memoryId: string, tenantId: string, version: number): Promise<MemoryRecord | null> {
    const current = await this.persistence.get(memoryId);
    if (!current || current.tenantId !== tenantId) return null;
    const history = await this.persistence.listVersions(memoryId);
    const target = history.find((item) => item.version === version);
    if (!target) return null;
    const now = new Date().toISOString();
    const updated = await this.persistence.update(memoryId, {
      content: target.content,
      kind: target.kind,
      scope: target.scope,
      source: target.source,
      status: target.status,
      evidenceRefs: target.evidenceRefs,
      confidence: target.confidence,
      version: current.version + 1,
      updatedAt: now,
    });
    if (updated) {
      await this.recordVersion(updated);
      this.onChange?.();
    }
    return updated;
  }
}

export class MemoryScopeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "MemoryScopeError";
  }
}

export function scopeMatches(record: MemoryRecord, filter: {
  readonly tenantId: string;
  readonly scope?: MemoryScope;
  readonly userId?: string;
  readonly conversationId?: string;
  readonly roomId?: string;
  readonly spaceId?: string;
  readonly projectId?: string;
  readonly status?: MemoryStatus;
}): boolean {
  if (record.tenantId !== filter.tenantId) return false;
  if (filter.scope && record.scope !== filter.scope) return false;
  if (filter.status && record.status !== filter.status) return false;
  if (record.scope === "user" && !record.userId) return false;
  if (record.scope === "conversation" && !record.conversationId) return false;
  if (record.scope === "room" && !record.roomId) return false;
  if (record.scope === "space" && !record.spaceId) return false;
  if (record.scope === "project" && !record.projectId) return false;
  if (filter.userId && record.scope === "user" && record.userId !== filter.userId) return false;
  if (filter.conversationId && record.scope === "conversation" && record.conversationId !== filter.conversationId) return false;
  if (filter.roomId && record.scope === "room" && record.roomId !== filter.roomId) return false;
  if (filter.spaceId && record.scope === "space" && record.spaceId !== filter.spaceId) return false;
  if (filter.projectId && record.scope === "project" && record.projectId !== filter.projectId) return false;
  return true;
}

export class MemoryScopeIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryScopeIsolationError";
  }
}
