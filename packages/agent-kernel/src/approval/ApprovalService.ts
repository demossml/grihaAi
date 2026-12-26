import { randomUUID } from "node:crypto";
import { actionHash } from "@griha/secretary-core";

export type KernelApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "consumed";

export interface KernelApprovalRecord {
  readonly approvalId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly planHash: string;
  readonly actionHash: string;
  readonly actorId: string;
  readonly action: string;
  readonly reason: string;
  readonly status: KernelApprovalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly consumedAt?: string;
  readonly decidedBy?: string;
}

export interface ApprovalPersistence {
  create(record: KernelApprovalRecord): KernelApprovalRecord | "exists" | Promise<KernelApprovalRecord | "exists">;
  get(approvalId: string): KernelApprovalRecord | null | Promise<KernelApprovalRecord | null>;
  list(tenantId: string | undefined, status?: KernelApprovalStatus): KernelApprovalRecord[] | Promise<KernelApprovalRecord[]>;
  update(approvalId: string, patch: Partial<KernelApprovalRecord>): KernelApprovalRecord | null | Promise<KernelApprovalRecord | null>;
  updateIfStatus?(approvalId: string, expectedStatus: KernelApprovalStatus, patch: Partial<KernelApprovalRecord>): boolean | Promise<boolean>;
}

export class MemoryApprovalPersistence implements ApprovalPersistence {
  private readonly records = new Map<string, KernelApprovalRecord>();

  create(record: KernelApprovalRecord): KernelApprovalRecord | "exists" {
    if (this.records.has(record.approvalId)) return "exists";
    this.records.set(record.approvalId, record);
    return record;
  }

  get(approvalId: string): KernelApprovalRecord | null {
    return this.records.get(approvalId) ?? null;
  }

  list(tenantId: string | undefined, status?: KernelApprovalStatus): KernelApprovalRecord[] {
    return [...this.records.values()].filter((record) => (!tenantId || record.tenantId === tenantId) && (!status || record.status === status));
  }

  update(approvalId: string, patch: Partial<KernelApprovalRecord>): KernelApprovalRecord | null {
    const current = this.records.get(approvalId);
    if (!current) return null;
    const next = { ...current, ...patch } as KernelApprovalRecord;
    this.records.set(approvalId, next);
    return next;
  }

  updateIfStatus(approvalId: string, expectedStatus: KernelApprovalStatus, patch: Partial<KernelApprovalRecord>): boolean {
    const current = this.records.get(approvalId);
    if (!current || current.status !== expectedStatus) return false;
    this.records.set(approvalId, { ...current, ...patch } as KernelApprovalRecord);
    return true;
  }
}

export type ApprovalDecisionResult =
  | { readonly ok: true; readonly approval: KernelApprovalRecord }
  | { readonly ok: false; readonly code: string; readonly message: string };

export class ApprovalService {
  private readonly persistence: ApprovalPersistence;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly defaultTtlMs: number;

  constructor(options: {
    readonly persistence?: ApprovalPersistence;
    readonly now?: () => Date;
    readonly newId?: () => string;
    readonly defaultTtlMs?: number;
  } = {}) {
    this.persistence = options.persistence ?? new MemoryApprovalPersistence();
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => `apr_${randomUUID()}`);
    this.defaultTtlMs = options.defaultTtlMs ?? 15 * 60 * 1000;
  }

  async request(input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly nodeId: string;
    readonly planHash: string;
    readonly action: string;
    readonly args: unknown;
    readonly actorId: string;
    readonly reason?: string;
    readonly ttlMs?: number;
  }): Promise<KernelApprovalRecord> {
    const createdAt = this.now();
    const record: KernelApprovalRecord = {
      approvalId: this.newId(),
      tenantId: input.tenantId,
      runId: input.runId,
      nodeId: input.nodeId,
      planHash: input.planHash,
      actionHash: actionHash({ action: input.action, args: input.args }),
      actorId: input.actorId,
      action: input.action,
      reason: input.reason ?? `Требуется подтверждение: ${input.action}`,
      status: "pending",
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + (input.ttlMs ?? this.defaultTtlMs)).toISOString(),
    };
    const created = await this.persistence.create(record);
    if (created === "exists") throw new Error("approval_exists");
    return created;
  }

  async decide(approvalId: string, input: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly decision: "approve" | "reject";
    readonly actionHash?: string;
    readonly allowAdmin?: boolean;
  }): Promise<ApprovalDecisionResult> {
    const current = await this.persistence.get(approvalId);
    if (!current || current.tenantId !== input.tenantId) return { ok: false, code: "approval_not_found", message: "approval not found" };
    if (current.status !== "pending") return { ok: false, code: "approval_not_pending", message: `approval is ${current.status}` };
    if (Date.parse(current.expiresAt) <= this.now().getTime()) {
      await this.persistence.update(approvalId, { status: "expired" });
      return { ok: false, code: "approval_expired", message: "approval expired" };
    }
    if (input.actorId !== current.actorId && !input.allowAdmin) return { ok: false, code: "approval_actor_mismatch", message: "approval owner mismatch" };
    if (input.actionHash && input.actionHash !== current.actionHash) {
      return { ok: false, code: "approval_action_mismatch", message: "approval action hash changed" };
    }
    const patch: Partial<KernelApprovalRecord> = {
      status: input.decision === "approve" ? "approved" : "rejected",
      decidedBy: input.actorId,
    };
    if (this.persistence.updateIfStatus) {
      const updated = await this.persistence.updateIfStatus(approvalId, "pending", patch);
      if (!updated) return { ok: false, code: "approval_not_pending", message: "approval was decided concurrently" };
      const latest = await this.persistence.get(approvalId);
      if (!latest) return { ok: false, code: "approval_not_found", message: "approval not found" };
      return { ok: true, approval: latest };
    }
    const updated = await this.persistence.update(approvalId, patch);
    if (!updated) return { ok: false, code: "approval_not_found", message: "approval not found" };
    return { ok: true, approval: updated };
  }

  async consume(approvalId: string, input: { readonly tenantId: string; readonly actionHash: string }): Promise<ApprovalDecisionResult> {
    const current = await this.persistence.get(approvalId);
    if (!current || current.tenantId !== input.tenantId) return { ok: false, code: "approval_not_found", message: "approval not found" };
    if (current.status === "consumed") return { ok: false, code: "approval_already_consumed", message: "approval already consumed" };
    if (current.status !== "approved") return { ok: false, code: "approval_not_approved", message: `approval is ${current.status}` };
    if (Date.parse(current.expiresAt) <= this.now().getTime()) {
      await this.persistence.update(approvalId, { status: "expired" });
      return { ok: false, code: "approval_expired", message: "approval expired" };
    }
    if (current.actionHash !== input.actionHash) return { ok: false, code: "approval_action_mismatch", message: "approval action hash changed" };
    const patch: Partial<KernelApprovalRecord> = { status: "consumed", consumedAt: this.now().toISOString() };
    if (this.persistence.updateIfStatus) {
      const updated = await this.persistence.updateIfStatus(approvalId, "approved", patch);
      if (!updated) return { ok: false, code: "approval_already_consumed", message: "approval was consumed concurrently" };
      const latest = await this.persistence.get(approvalId);
      if (!latest) return { ok: false, code: "approval_not_found", message: "approval not found" };
      return { ok: true, approval: latest };
    }
    const updated = await this.persistence.update(approvalId, patch);
    if (!updated) return { ok: false, code: "approval_not_found", message: "approval not found" };
    return { ok: true, approval: updated };
  }

  async get(approvalId: string): Promise<KernelApprovalRecord | null> {
    return this.persistence.get(approvalId);
  }

  async list(tenantId: string, status?: KernelApprovalStatus): Promise<readonly KernelApprovalRecord[]> {
    await this.expire();
    return this.persistence.list(tenantId, status);
  }

  async expire(): Promise<void> {
    const now = this.now().getTime();
    for (const record of await this.persistence.list(undefined, "pending")) {
      if (Date.parse(record.expiresAt) <= now) {
        await this.persistence.update(record.approvalId, { status: "expired" });
      }
    }
  }
}
