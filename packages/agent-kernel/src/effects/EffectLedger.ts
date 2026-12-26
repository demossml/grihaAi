import { randomUUID } from "node:crypto";
import type { SideEffect } from "../contracts/tool.js";

export type EffectStatus = "running" | "committed" | "failed" | "manual_review";
export type EffectRecoveryPolicy = "replay" | "query_then_reconcile" | "manual_review" | "fail";

export interface EffectRecord {
  readonly effectId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly idempotencyKey: string;
  readonly toolName: string;
  readonly argsHash: string;
  readonly sideEffect: SideEffect;
  readonly status: EffectStatus;
  readonly result?: unknown;
  readonly error?: string;
  readonly createdAt: string;
  readonly committedAt?: string;
}

export interface EffectClaimInput {
  readonly tenantId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly idempotencyKey: string;
  readonly toolName: string;
  readonly argsHash: string;
  readonly sideEffect: SideEffect;
}

export type EffectClaimResult =
  | { readonly outcome: "claimed"; readonly record: EffectRecord }
  | { readonly outcome: "replay"; readonly record: EffectRecord }
  | { readonly outcome: "in_progress"; readonly record: EffectRecord }
  | { readonly outcome: "manual_review"; readonly record: EffectRecord }
  | { readonly outcome: "conflict"; readonly record: EffectRecord; readonly reason: string };

export interface EffectPersistence {
  claim(input: EffectClaimInput & { readonly effectId: string; readonly createdAt: string }): EffectRecord | "exists" | Promise<EffectRecord | "exists">;
  get(key: { readonly tenantId: string; readonly idempotencyKey: string }): EffectRecord | null | Promise<EffectRecord | null>;
  getById(effectId: string): EffectRecord | null | Promise<EffectRecord | null>;
  update(effectId: string, patch: Partial<EffectRecord>): EffectRecord | null | Promise<EffectRecord | null>;
  listByRun(runId: string): EffectRecord[] | Promise<EffectRecord[]>;
}

export function recoveryPolicyForSideEffect(sideEffect: SideEffect): EffectRecoveryPolicy {
  switch (sideEffect) {
    case "none":
      return "replay";
    case "local":
      return "replay";
    case "external":
      return "query_then_reconcile";
    case "financial":
    case "communication":
      return "manual_review";
  }
}

export function recoveryPolicyForToolName(toolName: string, sideEffect: SideEffect): EffectRecoveryPolicy {
  if (/\b(send|telegram|email|notify|message|sms|post|pay|transfer|charge)\b/i.test(toolName) || sideEffect === "financial" || sideEffect === "communication") {
    return "manual_review";
  }
  if (/\b(get|list|search|read|fetch|status|summary)\b/i.test(toolName)) return "replay";
  return recoveryPolicyForSideEffect(sideEffect);
}

export class MemoryEffectPersistence implements EffectPersistence {
  protected readonly records = new Map<string, EffectRecord>();
  protected readonly keys = new Map<string, string>();

  private keyOf(tenantId: string, idempotencyKey: string): string {
    return `${tenantId}\u0000${idempotencyKey}`;
  }

  claim(input: EffectClaimInput & { readonly effectId: string; readonly createdAt: string }): EffectRecord | "exists" {
    const key = this.keyOf(input.tenantId, input.idempotencyKey);
    if (this.keys.has(key)) return "exists";
    const record: EffectRecord = {
      effectId: input.effectId,
      tenantId: input.tenantId,
      runId: input.runId,
      nodeId: input.nodeId,
      idempotencyKey: input.idempotencyKey,
      toolName: input.toolName,
      argsHash: input.argsHash,
      sideEffect: input.sideEffect,
      status: "running",
      createdAt: input.createdAt,
    };
    this.records.set(record.effectId, record);
    this.keys.set(key, record.effectId);
    return record;
  }

  get(key: { readonly tenantId: string; readonly idempotencyKey: string }): EffectRecord | null {
    const id = this.keys.get(this.keyOf(key.tenantId, key.idempotencyKey));
    return id ? (this.records.get(id) ?? null) : null;
  }

  getById(effectId: string): EffectRecord | null {
    return this.records.get(effectId) ?? null;
  }

  update(effectId: string, patch: Partial<EffectRecord>): EffectRecord | null {
    const current = this.records.get(effectId);
    if (!current) return null;
    const next = { ...current, ...patch } as EffectRecord;
    this.records.set(effectId, next);
    return next;
  }

  listByRun(runId: string): EffectRecord[] {
    return [...this.records.values()].filter((record) => record.runId === runId);
  }
}

export class EffectLedger {
  private readonly persistence: EffectPersistence;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly staleRunningMs: number;

  constructor(options: { readonly persistence?: EffectPersistence; readonly now?: () => Date; readonly newId?: () => string; readonly staleRunningMs?: number } = {}) {
    this.persistence = options.persistence ?? new MemoryEffectPersistence();
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => `eff_${randomUUID()}`);
    this.staleRunningMs = Math.max(0, options.staleRunningMs ?? 30_000);
  }

  async claim(input: EffectClaimInput): Promise<EffectClaimResult> {
    const existing = await this.persistence.get({ tenantId: input.tenantId, idempotencyKey: input.idempotencyKey });
    if (existing) return this.classifyExisting(existing, input);
    const created = await this.persistence.claim({
      ...input,
      effectId: this.newId(),
      createdAt: this.now().toISOString(),
    });
    if (created !== "exists") return { outcome: "claimed", record: created };
    const raced = await this.persistence.get({ tenantId: input.tenantId, idempotencyKey: input.idempotencyKey });
    if (!raced) throw new Error("effect_claim_race_lost_without_record");
    return this.classifyExisting(raced, input);
  }

  private async classifyExisting(record: EffectRecord, input: EffectClaimInput): Promise<EffectClaimResult> {
    if (record.argsHash !== input.argsHash || record.toolName !== input.toolName) {
      return { outcome: "conflict", record, reason: "idempotency_key_reused_with_different_args" };
    }
    if (record.status === "committed") return { outcome: "replay", record };
    const policy = recoveryPolicyForToolName(record.toolName, record.sideEffect);
    if (record.status === "manual_review") return { outcome: "manual_review", record };
    if (policy === "manual_review" || policy === "query_then_reconcile" || policy === "fail") {
      return { outcome: record.status === "failed" ? "manual_review" : "manual_review", record };
    }
    if (record.status === "failed") {
      const recovered = await this.persistence.update(record.effectId, { status: "running", error: undefined });
      return recovered ? { outcome: "claimed", record: recovered } : { outcome: "in_progress", record };
    }
    if (record.status === "running") {
      const ageMs = this.now().getTime() - Date.parse(record.createdAt);
      if (Number.isFinite(ageMs) && ageMs >= this.staleRunningMs) {
        const recovered = await this.persistence.update(record.effectId, { status: "running", error: undefined });
        return recovered ? { outcome: "claimed", record: recovered } : { outcome: "in_progress", record };
      }
      return { outcome: "in_progress", record };
    }
    return { outcome: "in_progress", record };
  }

  async commit(effectId: string, result: unknown): Promise<EffectRecord> {
    const updated = await this.persistence.update(effectId, {
      status: "committed",
      result,
      committedAt: this.now().toISOString(),
    });
    if (!updated) throw new Error(`effect_not_found:${effectId}`);
    return updated;
  }

  async fail(effectId: string, error: string): Promise<EffectRecord> {
    const updated = await this.persistence.update(effectId, { status: "failed", error });
    if (!updated) throw new Error(`effect_not_found:${effectId}`);
    return updated;
  }

  async markManualReview(effectId: string, error: string): Promise<EffectRecord> {
    const updated = await this.persistence.update(effectId, { status: "manual_review", error });
    if (!updated) throw new Error(`effect_not_found:${effectId}`);
    return updated;
  }

  async get(tenantId: string, idempotencyKey: string): Promise<EffectRecord | null> {
    return this.persistence.get({ tenantId, idempotencyKey });
  }

  async listByRun(runId: string): Promise<readonly EffectRecord[]> {
    return this.persistence.listByRun(runId);
  }

  recoveryPolicy(record: Pick<EffectRecord, "toolName" | "sideEffect">): EffectRecoveryPolicy {
    return recoveryPolicyForToolName(record.toolName, record.sideEffect);
  }
}
