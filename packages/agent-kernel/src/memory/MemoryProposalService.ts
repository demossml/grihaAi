import { randomUUID } from "node:crypto";
import type { MemoryKind, MemoryPersistence, MemoryRecord, MemoryScope, MemorySource, MemoryStatus } from "./MemoryVersioning.js";
import { MemoryVersioning } from "./MemoryVersioning.js";

export interface MemoryProposalInput {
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
  readonly evidenceRefs?: readonly string[];
  readonly confidence?: number;
  readonly key?: string;
  readonly supersedes?: string;
  readonly expiresAt?: string;
  readonly fromReflection?: boolean;
}

export interface MemoryActivationPolicy {
  readonly autoActivatePersonalPreference?: boolean;
  readonly trustedSources?: readonly MemorySource[];
}

export const DEFAULT_ACTIVATION_POLICY: MemoryActivationPolicy = {
  autoActivatePersonalPreference: true,
  trustedSources: ["user"],
};

export interface MemoryActivationDecision {
  readonly activate: boolean;
  readonly requiresApproval: boolean;
  readonly reason: string;
}

export class MemoryProposalService {
  private readonly versioning: MemoryVersioning;

  constructor(
    private readonly persistence: MemoryPersistence,
    private readonly policy: MemoryActivationPolicy = DEFAULT_ACTIVATION_POLICY,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = () => `mem_${randomUUID()}`,
    private readonly onChange?: () => void,
  ) {
    this.versioning = new MemoryVersioning(persistence, onChange);
  }

  activationDecision(record: Pick<MemoryRecord, "scope" | "kind" | "source" | "confidence">, fromReflection: boolean): MemoryActivationDecision {
    if (record.scope === "tenant" || record.scope === "space") {
      return { activate: false, requiresApproval: true, reason: "group_or_tenant_policy_requires_confirmation" };
    }
    if (record.kind === "policy") {
      return { activate: false, requiresApproval: true, reason: "tenant_policy_requires_owner" };
    }
    if (record.scope === "user" && record.kind === "preference" && record.source === "user" && !fromReflection && record.confidence >= 0.8 && this.policy.autoActivatePersonalPreference !== false) {
      return { activate: true, requiresApproval: false, reason: "low_risk_personal_preference" };
    }
    if (record.scope === "user" && record.kind === "fact" && record.source === "user" && record.confidence >= 0.9 && !fromReflection) {
      return { activate: true, requiresApproval: false, reason: "explicit_user_fact" };
    }
    if (fromReflection) {
      return { activate: false, requiresApproval: true, reason: "reflection_creates_candidate_only" };
    }
    return { activate: false, requiresApproval: true, reason: "requires_confirmation" };
  }

  async propose(input: MemoryProposalInput): Promise<MemoryRecord> {
    const content = input.content.trim();
    if (!content) throw new Error("memory_content_required");
    if (content.length > 4_000) throw new Error("memory_content_too_long");
    if (input.scope !== "session" && input.scope !== "tenant" && !input.tenantId) throw new Error("memory_tenant_required");
    if ((input.scope === "user" || input.scope === "conversation" || input.scope === "room") && !input.userId && !input.conversationId && !input.roomId) {
      throw new Error("memory_scope_context_required");
    }
    if (input.scope === "user" && !input.userId) throw new Error("memory_user_required");
    if (input.scope === "tenant" && !input.tenantId) throw new Error("memory_tenant_required");
    const existing = (await this.persistence.list({ tenantId: input.tenantId, ...(input.userId ? { userId: input.userId } : {}), limit: 500 }))
      .find((item) => item.content.trim().toLowerCase() === content.toLowerCase() && item.scope === input.scope && item.status === "active");
    if (existing) return existing;
    const now = this.now();
    const decision = this.activationDecision(
      {
        scope: input.scope,
        kind: input.kind,
        source: input.source,
        confidence: input.confidence ?? 0.7,
      },
      input.fromReflection === true,
    );
    const record: MemoryRecord = {
      id: this.newId(),
      tenantId: input.tenantId,
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.roomId ? { roomId: input.roomId } : {}),
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      scope: input.scope,
      kind: input.kind,
      content,
      source: input.source,
      evidenceRefs: input.evidenceRefs ?? [],
      confidence: Math.max(0, Math.min(1, input.confidence ?? 0.7)),
      status: decision.activate ? "active" : "candidate",
      version: 1,
      ...(input.supersedes ? { supersedes: input.supersedes } : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      ...(input.key ? { key: input.key } : {}),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    const created = await this.persistence.create(record);
    if (created === "exists") throw new Error("memory_exists");
    await this.versioning.recordVersion(created);
    if (input.supersedes) {
      const previous = await this.persistence.get(input.supersedes);
      if (previous && previous.tenantId === input.tenantId) {
        await this.persistence.update(previous.id, { status: "superseded", updatedAt: now.toISOString() });
      }
    }
    this.onChange?.();
    return created;
  }

  async activate(memoryId: string, tenantId: string, confirmation?: { readonly actorId: string; readonly action: "confirm" | "reject"; readonly reason?: string }): Promise<MemoryRecord | null> {
    const current = await this.persistence.get(memoryId);
    if (!current || current.tenantId !== tenantId) return null;
    if (current.status !== "candidate") return current;
    if (!confirmation) return null;
    const status: MemoryStatus = confirmation.action === "confirm" ? "active" : "rejected";
    const updated = await this.persistence.update(memoryId, { status, updatedAt: this.now().toISOString() });
    if (updated) {
      await this.versioning.recordVersion(updated);
      this.onChange?.();
    }
    return updated;
  }

  async activateWithPolicy(memoryId: string, tenantId: string, approvalAction?: string): Promise<MemoryRecord | null> {
    const current = await this.persistence.get(memoryId);
    if (!current || current.tenantId !== tenantId) return null;
    if (current.status === "active") return current;
    if (current.status !== "candidate") return null;
    const decision = this.activationDecision(current, false);
    if (decision.activate || approvalAction === "approved") {
      const updated = await this.persistence.update(memoryId, { status: "active", updatedAt: this.now().toISOString() });
      if (updated) {
        await this.versioning.recordVersion(updated);
        this.onChange?.();
      }
      return updated;
    }
    return null;
  }

  async rollback(memoryId: string, tenantId: string, version: number): Promise<MemoryRecord | null> {
    return this.versioning.rollback(memoryId, tenantId, version);
  }
}
