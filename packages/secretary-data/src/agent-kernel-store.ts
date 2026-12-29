import type {
  ApprovalPersistence,
  ArtifactPersistence,
  ArtifactRecord,
  BudgetAtomicReserveInput,
  BudgetAtomicReserveResult,
  BudgetPersistence,
  BudgetReservation,
  EffectClaimInput,
  EffectPersistence,
  EffectRecord,
  KernelApprovalRecord,
  KernelApprovalStatus,
  MemoryKind,
  MemoryPersistence,
  MemoryRecord,
  MemoryScope,
  MemorySource,
  MemoryStatus,
  MemoryVersionRecord,
  RunGraphPersistence,
  RunNodeRecord,
  RunNodeStatus,
  RunRecord,
  RunStatus,
  RunGraph,
  SideEffect,
  ArtifactRef,
} from "@griha/agent-kernel";
import type { SecretaryStore } from "./store.js";

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function rowToRun(row: Record<string, unknown>): RunRecord {
  return {
    runId: String(row.run_id),
    tenantId: String(row.tenant_id),
    userId: String(row.user_id),
    planId: String(row.plan_id),
    ...(row.plan_hash ? { planHash: String(row.plan_hash) } : {}),
    ...(row.workflow_name ? { workflowName: String(row.workflow_name) } : {}),
    graph: parseJson<RunGraph>(row.graph_json, { runId: String(row.run_id), planId: String(row.plan_id), version: 0, nodes: [], edges: [], stateSchema: {}, maxWallMs: 1, maxModelCalls: 0, maxParallelism: 1 }),
    status: String(row.status) as RunStatus,
    attempt: Number(row.attempt ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    ...(row.lease_owner ? { leaseOwner: String(row.lease_owner) } : {}),
    ...(row.lease_until ? { leaseUntil: String(row.lease_until) } : {}),
    state: parseJson<RunRecord["state"]>(row.state_json, {}),
    ...(row.output_json !== null && row.output_json !== undefined ? { output: parseJson<RunRecord["output"]>(row.output_json, null) } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.completed_at ? { completedAt: String(row.completed_at) } : {}),
  };
}

function rowToNode(row: Record<string, unknown>): RunNodeRecord {
  return {
    runId: String(row.run_id),
    nodeId: String(row.node_id),
    status: String(row.status) as RunNodeStatus,
    attempt: Number(row.attempt ?? 0),
    ...(row.input_json !== null && row.input_json !== undefined ? { input: parseJson<RunNodeRecord["input"]>(row.input_json, null) } : {}),
    ...(row.output_json !== null && row.output_json !== undefined ? { output: parseJson<RunNodeRecord["output"]>(row.output_json, null) } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    updatedAt: String(row.updated_at),
  };
}

function rowToEffect(row: Record<string, unknown>): EffectRecord {
  return {
    effectId: String(row.effect_id),
    tenantId: String(row.tenant_id),
    runId: String(row.run_id),
    nodeId: String(row.node_id),
    idempotencyKey: String(row.idempotency_key),
    toolName: String(row.tool_name),
    argsHash: String(row.args_hash),
    sideEffect: String(row.side_effect) as SideEffect,
    status: String(row.status) as EffectRecord["status"],
    ...(row.result_json !== null && row.result_json !== undefined ? { result: parseJson<unknown>(row.result_json, null) } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    createdAt: String(row.created_at),
    ...(row.committed_at ? { committedAt: String(row.committed_at) } : {}),
  };
}

function rowToApproval(row: Record<string, unknown>): KernelApprovalRecord {
  return {
    approvalId: String(row.approval_id),
    tenantId: String(row.tenant_id),
    runId: String(row.run_id),
    nodeId: String(row.node_id),
    planHash: String(row.plan_hash),
    actionHash: String(row.action_hash),
    actorId: String(row.actor_id),
    action: String(row.action),
    reason: String(row.reason),
    status: String(row.status) as KernelApprovalStatus,
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
    ...(row.decided_by ? { decidedBy: String(row.decided_by) } : {}),
    ...(row.consumed_at ? { consumedAt: String(row.consumed_at) } : {}),
  };
}

export class SqliteKernelRunPersistence implements RunGraphPersistence {
  constructor(private readonly store: SecretaryStore) {}

  async createRun(run: RunRecord): Promise<RunRecord | "exists"> {
    const created = this.store.createKernelRun(run as unknown as Record<string, unknown>);
    if (!created) return "exists";
    const row = this.store.getKernelRun(run.runId);
    return row ? rowToRun(row) : run;
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    const row = this.store.getKernelRun(runId);
    return row ? rowToRun(row) : null;
  }

  async updateRun(runId: string, patch: Partial<RunRecord>): Promise<RunRecord | null> {
    this.store.updateKernelRun(runId, patch as Record<string, unknown>);
    const row = this.store.getKernelRun(runId);
    return row ? rowToRun(row) : null;
  }

  async listRuns(tenantId: string, options: { status?: RunStatus; limit?: number } = {}): Promise<RunRecord[]> {
    return this.store.listKernelRuns(tenantId, options).map(rowToRun);
  }

  async claimNextRuns(workerId: string, options: { nowIso: string; leaseMs: number; limit?: number }): Promise<RunRecord[]> {
    return this.store.claimKernelRuns(workerId, options.nowIso, options.leaseMs, options.limit ?? 5).map(rowToRun);
  }

  async releaseExpiredLeases(nowIso: string): Promise<RunRecord[]> {
    return this.store.releaseExpiredKernelLeases(nowIso).map(rowToRun);
  }

  async getNode(runId: string, nodeId: string): Promise<RunNodeRecord | null> {
    const row = this.store.getKernelRunNode(runId, nodeId);
    return row ? rowToNode(row) : null;
  }

  async upsertNode(record: RunNodeRecord): Promise<RunNodeRecord> {
    this.store.upsertKernelRunNode(record as unknown as Record<string, unknown>);
    return record;
  }

  async listNodes(runId: string): Promise<RunNodeRecord[]> {
    return this.store.listKernelRunNodes(runId).map(rowToNode);
  }
}

export class SqliteKernelEffectPersistence implements EffectPersistence {
  constructor(private readonly store: SecretaryStore) {}

  async claim(input: EffectClaimInput & { readonly effectId: string; readonly createdAt: string }): Promise<EffectRecord | "exists"> {
    const result = this.store.claimKernelEffect(input as unknown as Record<string, unknown>);
    return result === "exists" ? "exists" : rowToEffect(result);
  }

  async get(key: { tenantId: string; idempotencyKey: string }): Promise<EffectRecord | null> {
    const row = this.store.getKernelEffect(key.tenantId, key.idempotencyKey);
    return row ? rowToEffect(row) : null;
  }

  async getById(effectId: string): Promise<EffectRecord | null> {
    const row = this.store.getKernelEffectById(effectId);
    return row ? rowToEffect(row) : null;
  }

  async update(effectId: string, patch: Partial<EffectRecord>): Promise<EffectRecord | null> {
    this.store.updateKernelEffect(effectId, patch as Record<string, unknown>);
    return this.getById(effectId);
  }

  async listByRun(runId: string): Promise<EffectRecord[]> {
    return this.store.listKernelEffectsByRun(runId).map(rowToEffect);
  }
}

export class SqliteKernelApprovalPersistence implements ApprovalPersistence {
  constructor(private readonly store: SecretaryStore) {}

  async create(record: KernelApprovalRecord): Promise<KernelApprovalRecord | "exists"> {
    const created = this.store.createKernelApproval(record as unknown as Record<string, unknown>);
    return created ? record : "exists";
  }

  async get(approvalId: string): Promise<KernelApprovalRecord | null> {
    const row = this.store.getKernelApproval(approvalId);
    return row ? rowToApproval(row) : null;
  }

  async list(tenantId: string | undefined, status?: KernelApprovalStatus): Promise<KernelApprovalRecord[]> {
    return this.store.listKernelApprovals(tenantId, status).map(rowToApproval);
  }

  async update(approvalId: string, patch: Partial<KernelApprovalRecord>): Promise<KernelApprovalRecord | null> {
    this.store.updateKernelApproval(approvalId, patch as Record<string, unknown>);
    return this.get(approvalId);
  }

  async updateIfStatus(approvalId: string, expectedStatus: KernelApprovalStatus, patch: Partial<KernelApprovalRecord>): Promise<boolean> {
    return this.store.updateKernelApprovalIfStatus(approvalId, expectedStatus, patch as Record<string, unknown>);
  }
}

export class SqliteKernelBudgetPersistence implements BudgetPersistence {
  constructor(private readonly store: SecretaryStore) {}

  async create(reservation: BudgetReservation): Promise<BudgetReservation | "exists"> {
    const created = this.store.createKernelBudgetReservation(reservation as unknown as Record<string, unknown>);
    return created ? reservation : "exists";
  }

  async get(reservationId: string): Promise<BudgetReservation | null> {
    const row = this.store.getKernelBudgetReservation(reservationId);
    return row ? this.rowToReservation(row) : null;
  }

  async update(reservationId: string, patch: Partial<BudgetReservation>): Promise<BudgetReservation | null> {
    this.store.updateKernelBudgetReservation(reservationId, patch as Record<string, unknown>);
    return this.get(reservationId);
  }

  async listActive(nowIso: string): Promise<BudgetReservation[]> {
    return this.store.listActiveKernelBudgetReservations(nowIso).map((row) => this.rowToReservation(row));
  }

  async listForPeriod(dayStartIso: string, nowIso: string): Promise<BudgetReservation[]> {
    return this.store.listKernelBudgetReservationsForPeriod(dayStartIso, nowIso).map((row) => this.rowToReservation(row));
  }

  async reserveAtomic(input: BudgetAtomicReserveInput): Promise<BudgetAtomicReserveResult> {
    const result = this.store.reserveKernelBudgetAtomic({
      reservation: input.reservation as unknown as Record<string, unknown>,
      ...(input.limits.maxUnitsPerRun !== undefined ? { maxUnitsPerRun: input.limits.maxUnitsPerRun } : {}),
      ...(input.limits.maxCostUsdPerRun !== undefined ? { maxCostUsdPerRun: input.limits.maxCostUsdPerRun } : {}),
      ...(input.limits.maxUnitsPerDay !== undefined ? { maxUnitsPerDay: input.limits.maxUnitsPerDay } : {}),
      ...(input.limits.maxCostUsdPerDay !== undefined ? { maxCostUsdPerDay: input.limits.maxCostUsdPerDay } : {}),
      nowIso: input.nowIso,
      dayStartIso: input.dayStartIso,
    });
    if (result.ok === true && result.reservation && typeof result.reservation === "object") {
      return { ok: true, reservation: this.rowToReservation(result.reservation as Record<string, unknown>) };
    }
    return {
      ok: false,
      code: result.code === "duplicate" ? "duplicate" : "budget_exceeded",
      message: String(result.message ?? "budget_exceeded"),
      ...(typeof result.remainingUnits === "number" ? { remainingUnits: result.remainingUnits } : {}),
      ...(typeof result.remainingCostUsd === "number" ? { remainingCostUsd: result.remainingCostUsd } : {}),
    };
  }

  private rowToReservation(row: Record<string, unknown>): BudgetReservation {
    return {
      reservationId: String(row.reservation_id ?? row.id),
      runId: String(row.run_id ?? ""),
      tenantId: String(row.tenant_id),
      ...(row.user_id ? { userId: String(row.user_id) } : {}),
      ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
      scope: (String(row.scope) as BudgetReservation["scope"]) ?? "run",
      units: Number(row.tokens ?? 0),
      amountUsd: Number(row.amount_usd ?? 0),
      status: (String(row.status ?? "reserved") as BudgetReservation["status"]),
      createdAt: String(row.created_at),
      expiresAt: String(row.expires_at),
    };
  }
}

export class SqliteKernelArtifactPersistence implements ArtifactPersistence {
  constructor(private readonly store: SecretaryStore) {}

  async save(record: ArtifactRecord): Promise<void> {
    this.store.saveKernelArtifact(record as unknown as Record<string, unknown>);
  }

  async get(id: string): Promise<ArtifactRecord | null> {
    const row = this.store.getKernelArtifact(id);
    return row ? this.rowToRecord(row) : null;
  }

  async list(tenantId: string, limit?: number): Promise<ArtifactRecord[]> {
    return this.store.listKernelArtifacts(tenantId, limit).map((row) => this.rowToRecord(row, false));
  }

  async delete(id: string): Promise<void> {
    this.store.deleteKernelArtifact(id);
  }

  private rowToRecord(row: Record<string, unknown>, includeContent = true): ArtifactRecord {
    const content = includeContent && row.content ? Buffer.from(row.content as Uint8Array) : Buffer.alloc(0);
    const record: ArtifactRecord = {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      ...(row.owner_user_id ? { ownerUserId: String(row.owner_user_id) } : {}),
      kind: String(row.kind),
      mime: String(row.mime),
      sizeBytes: Number(row.size_bytes ?? 0),
      sha256: String(row.sha256),
      ...(row.summary ? { summary: String(row.summary) } : {}),
      createdAt: String(row.created_at),
      ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
      content,
      ...(row.metadata_json ? { metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}) } : {}),
    };
    return record;
  }
}

export class SqliteKernelMemoryPersistence implements MemoryPersistence {
  constructor(private readonly store: SecretaryStore) {}

  async create(record: MemoryRecord): Promise<MemoryRecord | "exists"> {
    const created = this.store.createKernelMemoryRecord(record as unknown as Record<string, unknown>);
    return created ? record : "exists";
  }

  async get(id: string): Promise<MemoryRecord | null> {
    const row = this.store.getKernelMemoryRecord(id);
    return row ? rowToMemory(row) : null;
  }

  async update(id: string, patch: Partial<MemoryRecord>): Promise<MemoryRecord | null> {
    this.store.updateKernelMemoryRecord(id, patch as Record<string, unknown>);
    return this.get(id);
  }

  async list(filter: Parameters<MemoryPersistence["list"]>[0]): Promise<MemoryRecord[]> {
    return this.store.listKernelMemoryRecords({
      tenantId: filter.tenantId,
      ...(filter.scope ? { scope: filter.scope } : {}),
      ...(filter.userId ? { userId: filter.userId } : {}),
      ...(filter.conversationId ? { conversationId: filter.conversationId } : {}),
      ...(filter.roomId ? { roomId: filter.roomId } : {}),
      ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
      ...(filter.projectId ? { projectId: filter.projectId } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.limit ? { limit: filter.limit } : {}),
    }).map(rowToMemory);
  }

  async saveVersion(version: MemoryVersionRecord): Promise<void> {
    this.store.saveMemoryVersion(version as unknown as Record<string, unknown>);
  }

  async listVersions(memoryId: string): Promise<MemoryVersionRecord[]> {
    return this.store.listMemoryVersions(memoryId).map((row) => ({
      memoryId: String(row.memory_id),
      tenantId: String(row.tenant_id),
      version: Number(row.version),
      content: String(row.content),
      kind: String(row.kind) as MemoryKind,
      scope: String(row.scope) as MemoryScope,
      source: String(row.source) as MemorySource,
      status: String(row.status) as MemoryStatus,
      evidenceRefs: parseJson<string[]>(row.evidence_json, []),
      confidence: Number(row.confidence ?? 0.7),
      createdAt: String(row.created_at),
    }));
  }
}

function rowToMemory(row: Record<string, unknown>): MemoryRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    ...(row.user_id ? { userId: String(row.user_id) } : {}),
    ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    ...(row.room_id ? { roomId: String(row.room_id) } : {}),
    ...(row.space_id ? { spaceId: String(row.space_id) } : {}),
    ...(row.project_id ? { projectId: String(row.project_id) } : {}),
    scope: String(row.scope) as MemoryScope,
    kind: String(row.kind) as MemoryKind,
    content: String(row.content),
    source: String(row.source) as MemorySource,
    evidenceRefs: parseJson<string[]>(row.evidence_json, []),
    confidence: Number(row.confidence ?? 0.7),
    status: String(row.status) as MemoryStatus,
    version: Number(row.version ?? 1),
    ...(row.supersedes ? { supersedes: String(row.supersedes) } : {}),
    ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
    ...(row.memory_key ? { key: String(row.memory_key) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export interface KernelStoreAdapters {
  readonly runs: SqliteKernelRunPersistence;
  readonly effects: SqliteKernelEffectPersistence;
  readonly approvals: SqliteKernelApprovalPersistence;
  readonly budgets: SqliteKernelBudgetPersistence;
  readonly artifacts: SqliteKernelArtifactPersistence;
  readonly memory: SqliteKernelMemoryPersistence;
}

export function createKernelStoreAdapters(store: SecretaryStore): KernelStoreAdapters {
  return {
    runs: new SqliteKernelRunPersistence(store),
    effects: new SqliteKernelEffectPersistence(store),
    approvals: new SqliteKernelApprovalPersistence(store),
    budgets: new SqliteKernelBudgetPersistence(store),
    artifacts: new SqliteKernelArtifactPersistence(store),
    memory: new SqliteKernelMemoryPersistence(store),
  };
}

export type { ArtifactRef };
