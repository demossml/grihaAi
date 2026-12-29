import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { homedir } from "node:os";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import { createHttpToolClientFromEnv, type HttpToolClient } from "@griha/http-client";
import {
  DEFAULT_CODE_MODE_LIMITS,
  validateJsonSchema,
  type CliSkillManifestV2,
  type CodeModeLimits,
  type SandboxReport,
  type SkillOperationV2,
} from "@griha/skills";
import { HostSecretBroker, type BrokerCallContext, type BrokerOperationResult } from "./broker.js";
import { SkillArtifactStore } from "./artifacts.js";
import { SkillPauseSignal, SkillSandboxExecutor } from "./executor.js";
import { SkillExecutionPipeline, cliSkillsV2Enabled, skillWriteApprovalRequired } from "./pipeline.js";
import type { SkillBrokerCall } from "./types.js";

export interface CliSkillRuntimeOptions {
  root?: string;
  artifactsRoot?: string;
  httpClient?: HttpToolClient;
  executor?: SkillSandboxExecutor;
  now?: () => Date;
  testMode?: boolean;
  testBaseUrl?: string;
  maxStoredResultBytes?: number;
  codeLimits?: Partial<CodeModeLimits>;
}

export interface SkillRuntimeContext {
  tenantId: string;
  userId: string;
  userRole?: string;
  workspaceId?: string;
  signal?: AbortSignal;
}

export interface RunOperationInput extends SkillRuntimeContext {
  skillName: string;
  operation: string;
  params?: Record<string, unknown>;
  version?: string;
  timeoutMs?: number;
  idempotencyKey?: string;
  parentExecutionId?: string;
  subagentRunId?: string;
}

export interface RunCodeInput extends SkillRuntimeContext {
  code: string;
  input?: Record<string, unknown>;
  timeoutMs?: number;
  idempotencyKey?: string;
  parentExecutionId?: string;
  subagentRunId?: string;
  approvedSkills?: string[];
  depth?: number;
  kind?: "code" | "snippet";
}

type CursorState = {
  seq: number;
  existing: Map<number, Record<string, unknown>>;
  maxExisting: number;
};

class ReplayDivergenceError extends Error {
  readonly code = "replay-divergence";
  constructor(message: string) {
    super(message);
    this.name = "ReplayDivergenceError";
  }
}

class SkillCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SkillCallError";
  }
}

function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`).join(",")}}`;
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashArgs(args: unknown): string {
  return hashText(stableStringify(args));
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function safeSegment(value: string): string {
  const out = value.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "");
  if (!out) throw new Error("invalid_path_segment");
  return out;
}

function codeLimitsFromEnv(overrides: Partial<CodeModeLimits> | undefined, env: NodeJS.ProcessEnv, inputTimeout?: number): CodeModeLimits {
  const num = (key: string, fallback: number) => {
    const value = Number(env[key]);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  };
  const merged: CodeModeLimits = {
    timeoutMs: overrides?.timeoutMs ?? num("GRIHA_SKILL_CODE_TIMEOUT_MS", DEFAULT_CODE_MODE_LIMITS.timeoutMs),
    maxOutputBytes: overrides?.maxOutputBytes ?? num("GRIHA_SKILL_CODE_MAX_OUTPUT_BYTES", DEFAULT_CODE_MODE_LIMITS.maxOutputBytes),
    maxPendingCalls: overrides?.maxPendingCalls ?? num("GRIHA_SKILL_CODE_MAX_PENDING_CALLS", DEFAULT_CODE_MODE_LIMITS.maxPendingCalls),
    maxSubCallsPerMinute: overrides?.maxSubCallsPerMinute ?? num("GRIHA_SKILL_CODE_MAX_SUBCALLS_PER_MINUTE", DEFAULT_CODE_MODE_LIMITS.maxSubCallsPerMinute),
    maxParallelSubCalls: overrides?.maxParallelSubCalls ?? num("GRIHA_SKILL_CODE_MAX_PARALLEL_SUBCALLS", DEFAULT_CODE_MODE_LIMITS.maxParallelSubCalls),
    maxMemoryMb: overrides?.maxMemoryMb ?? num("GRIHA_SKILL_CODE_MAX_MEMORY_MB", DEFAULT_CODE_MODE_LIMITS.maxMemoryMb),
  };
  const requested = inputTimeout && Number.isFinite(inputTimeout) ? Math.floor(inputTimeout) : merged.timeoutMs;
  merged.timeoutMs = Math.min(600_000, Math.max(1_000, requested));
  return merged;
}

export class CliSkillRuntime {
  private readonly artifacts: SkillArtifactStore;
  private readonly executor: SkillSandboxExecutor;
  private readonly broker: HostSecretBroker;
  private readonly pipeline: SkillExecutionPipeline;
  private readonly now: () => Date;
  private readonly maxStoredResultBytes: number;
  private readonly codeLimits: Partial<CodeModeLimits>;
  readonly root: string;

  constructor(
    private readonly store: SecretaryStore,
    private readonly vault: AppSecretVault,
    opts: CliSkillRuntimeOptions = {},
  ) {
    const home = opts.root ?? path.join(process.env.GRISH_AI_HOME?.trim() || path.join(homedir(), ".grish-ai"), "cli-skills");
    this.root = path.resolve(home);
    this.artifacts = new SkillArtifactStore(store, opts.artifactsRoot ?? path.join(path.dirname(this.root), "artifacts", "skills"));
    this.now = opts.now ?? (() => new Date());
    this.maxStoredResultBytes = opts.maxStoredResultBytes ?? 512_000;
    this.codeLimits = opts.codeLimits ?? {};
    const testModeActive = opts.testMode ?? process.env.GRIHA_CLI_SKILL_TEST_MODE === "1";
    const testBaseUrl = opts.testBaseUrl ?? process.env.GRIHA_CLI_SKILL_TEST_BASE_URL ?? "";
    // Тестовый режим снимает SSRF-политику (allowPrivate/allowHttp и подмена baseUrl).
    // В production он запрещён так же жёстко, как GRIHA_SECRETARY_DEV (см. config.ts).
    if ((testModeActive || testBaseUrl) && process.env.NODE_ENV === "production") {
      throw new Error("GRIHA_CLI_SKILL_TEST_MODE is forbidden when NODE_ENV=production");
    }
    let testPort = "";
    if (testBaseUrl) {
      try {
        testPort = new URL(testBaseUrl).port;
      } catch {
        testPort = "";
      }
    }
    const httpClient = opts.httpClient ?? (testModeActive
      ? createHttpToolClientFromEnv({
          ...process.env,
          GRIHA_HTTP_ALLOW_HTTP: "1",
          GRIHA_HTTP_ALLOW_PRIVATE: "1",
          ...(testPort ? { GRIHA_HTTP_ALLOWED_PORTS: [testPort, "80", "443"].join(",") } : {}),
        })
      : createHttpToolClientFromEnv());
    this.broker = new HostSecretBroker(vault, httpClient, {
      now: () => this.now().getTime(),
      ...(opts.testMode !== undefined ? { testMode: opts.testMode } : {}),
      ...(opts.testBaseUrl !== undefined ? { testBaseUrl: opts.testBaseUrl } : {}),
    });
    this.executor = opts.executor ?? new SkillSandboxExecutor({ env: process.env });
    this.pipeline = new SkillExecutionPipeline(store);
  }

  sandboxExecutor(): SkillSandboxExecutor {
    return this.executor;
  }

  private audit(ctx: { tenantId: string; userId: string }, action: string, skillName: string, meta: Record<string, unknown>, version?: string): void {
    this.store.appendAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action,
      targetType: "cli_skill",
      targetId: skillName,
      meta: { ...(version ? { version } : {}), ...meta },
    });
  }

  private getSkillRow(tenantId: string, skillName: string, version?: string): Record<string, unknown> | null {
    if (version) return this.store.getCliSkillVersion(tenantId, skillName, version);
    return this.store.getActiveCliSkill(tenantId, skillName);
  }

  private parseManifest(row: Record<string, unknown>): CliSkillManifestV2 | null {
    return parseJson<CliSkillManifestV2 | null>(row.manifest_json, null);
  }

  private scopeAllows(row: Record<string, unknown>, input: { tenantId: string; userId: string; workspaceId?: string }): boolean {
    const scopeType = String(row.scope_type ?? "tenant");
    if (scopeType === "tenant") return true;
    if (scopeType === "user") return String(row.scope_id ?? "") === input.userId;
    if (scopeType === "workspace") return Boolean(input.workspaceId) && String(row.scope_id ?? "") === input.workspaceId;
    return false;
  }

  private loadCursor(executionId: string): CursorState {
    const rows = this.store.listCliSkillExecutionLog(executionId);
    const existing = new Map<number, Record<string, unknown>>();
    let maxExisting = 0;
    for (const row of rows) {
      const seq = Number(row.seq);
      existing.set(seq, row);
      if (seq > maxExisting) maxExisting = seq;
    }
    return { seq: 1, existing, maxExisting };
  }

  private persistResult(tenantId: string, executionId: string, result: unknown): { resultJson?: string; resultArtifactId?: string } {
    const serialized = JSON.stringify(result ?? null) ?? "null";
    const bytes = Buffer.byteLength(serialized, "utf8");
    if (bytes <= this.maxStoredResultBytes) return { resultJson: serialized };
    const artifact = this.artifacts.save({ tenantId, executionId, content: serialized });
    return { resultArtifactId: artifact.artifactId };
  }

  private decodeLogResult(tenantId: string, entry: Record<string, unknown>): unknown {
    if (entry.result_json !== null && entry.result_json !== undefined) {
      return parseJson<unknown>(entry.result_json, null);
    }
    const artifactId = typeof entry.result_artifact_id === "string" ? entry.result_artifact_id : "";
    if (artifactId) {
      const artifact = this.artifacts.read(tenantId, artifactId);
      if (artifact) {
        try {
          return JSON.parse(artifact.content) as unknown;
        } catch {
          return artifact.content;
        }
      }
    }
    return null;
  }

  private publicApproval(row: Record<string, unknown> | null, fallback?: { executionId: string; seq: number; skillName: string; version?: string; operationId?: string }): Record<string, unknown> | null {
    if (row) {
      return {
        approvalId: String(row.approval_id),
        executionId: String(row.execution_id),
        seq: Number(row.seq),
        skillName: String(row.skill_name),
        version: String(row.version),
        operationId: String(row.operation_id),
        status: String(row.status),
        ...(row.expires_at ? { expiresAt: String(row.expires_at) } : {}),
      };
    }
    if (fallback) {
      return {
        executionId: fallback.executionId,
        seq: fallback.seq,
        skillName: fallback.skillName,
        ...(fallback.version ? { version: fallback.version } : {}),
        ...(fallback.operationId ? { operationId: fallback.operationId } : {}),
        status: "pending",
      };
    }
    return null;
  }

  private async runLoggedCall(input: {
    cursor: CursorState;
    executionId: string;
    tenantId: string;
    userId: string;
    connector: string;
    method: string;
    args: Record<string, unknown>;
    requiresApproval: boolean;
    replayPolicy: "replay" | "reexecute";
    skillName: string;
    version?: string;
    execute: () => Promise<unknown>;
  }): Promise<unknown> {
    const seq = input.cursor.seq;
    input.cursor.seq += 1;
    const argsJson = JSON.stringify(input.args ?? {});
    const argsHash = hashArgs(input.args ?? {});
    const existing = input.cursor.existing.get(seq);
    const persist = (result: unknown) => this.persistResult(input.tenantId, input.executionId, result);
    if (existing) {
      const same =
        String(existing.connector) === input.connector &&
        String(existing.method) === input.method &&
        String(existing.args_hash ?? "") === argsHash;
      if (!same) {
        throw new ReplayDivergenceError(`replay diverged at seq ${seq}: expected ${String(existing.connector)}.${String(existing.method)}`);
      }
      const state = String(existing.state);
      const policy = String(existing.replay_policy ?? input.replayPolicy);
      if (state === "applied" && policy !== "reexecute") {
        return this.decodeLogResult(input.tenantId, existing);
      }
      if (state === "pending") {
        const approval = this.store.getCliSkillApprovalByExecutionSeq(input.executionId, seq);
        if (!approval || String(approval.status) !== "approved") {
          throw new SkillPauseSignal(this.publicApproval(approval));
        }
        const approvedRow = approval;
        this.store.markCliSkillLogState({ executionId: input.executionId, seq, state: "executing" });
        const result = await input.execute();
        const stored = persist(result);
        this.store.markCliSkillLogApplied({ executionId: input.executionId, seq, ...stored });
        this.store.setCliSkillApprovalStatus(String(approvedRow.approval_id), "consumed");
        return result;
      }
      // executing / error / reverted / reexecute: run again (idempotency key protects writes)
      this.store.markCliSkillLogState({ executionId: input.executionId, seq, state: "executing" });
      const result = await input.execute();
      const stored = persist(result);
      this.store.markCliSkillLogApplied({ executionId: input.executionId, seq, ...stored });
      return result;
    }
    if (input.requiresApproval) {
      this.store.createCliSkillExecutionLog({
        executionId: input.executionId,
        seq,
        connector: input.connector,
        method: input.method,
        argsJson,
        argsHash,
        requiresApproval: true,
        replayPolicy: input.replayPolicy,
        state: "pending",
      });
      const approval = this.store.createCliSkillApproval({
        approvalId: `skapp_${randomUUID().replace(/-/g, "").slice(0, 18)}`,
        tenantId: input.tenantId,
        userId: input.userId,
        executionId: input.executionId,
        seq,
        skillName: input.skillName,
        version: input.version ?? "0.0.0",
        operationId: input.method,
        argsHash,
        expiresAt: new Date(this.now().getTime() + 24 * 60 * 60_000).toISOString(),
      });
      throw new SkillPauseSignal(this.publicApproval(approval));
    }
    this.store.createCliSkillExecutionLog({
      executionId: input.executionId,
      seq,
      connector: input.connector,
      method: input.method,
      argsJson,
      argsHash,
      requiresApproval: false,
      replayPolicy: input.replayPolicy,
      state: "executing",
    });
    let result: unknown;
    try {
      result = await input.execute();
    } catch (error) {
      this.store.markCliSkillLogState({
        executionId: input.executionId,
        seq,
        state: "error",
        errorCode: error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "exception",
      });
      throw error;
    }
    const stored = persist(result);
    this.store.markCliSkillLogApplied({ executionId: input.executionId, seq, ...stored });
    return result;
  }

  private normalizeTimeoutOverride(timeoutMs: number | undefined): number | undefined {
    if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return undefined;
    return Math.min(600_000, Math.max(100, Math.floor(timeoutMs)));
  }

  private brokerLimits(manifest: CliSkillManifestV2, timeoutOverride?: number): { timeoutMs: number; memoryMb: number; maxOutputBytes: number } {
    const manifestTimeout = Math.min(600_000, Math.max(1_000, manifest.limits.timeout_ms));
    return {
      timeoutMs: this.normalizeTimeoutOverride(timeoutOverride) ?? manifestTimeout,
      memoryMb: 256,
      maxOutputBytes: manifest.limits.max_output_bytes,
    };
  }

  private async executeViaCliSandbox(input: {
    packageDir: string;
    entrypoint: string;
    manifest: CliSkillManifestV2;
    operation: SkillOperationV2;
    params: Record<string, unknown>;
    tenantId: string;
    userId: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{ result: BrokerOperationResult; sandbox: SandboxReport }> {
    const brokerCtx: BrokerCallContext = { tenantId: input.tenantId, userId: input.userId };
    const run = await this.executor.runCliOperation({
      packageDir: input.packageDir,
      entrypoint: input.entrypoint,
      operation: input.operation.id,
      params: input.params,
      limits: this.brokerLimits(input.manifest, input.timeoutMs),
      ...(input.signal ? { signal: input.signal } : {}),
      onCall: async (call: SkillBrokerCall) => {
        if (call.kind !== "call" || call.skill !== input.manifest.name || call.operation !== input.operation.id) {
          throw new SkillCallError("protocol", `unexpected CLI broker call: ${call.kind}`);
        }
        return this.broker.executeOperation(input.manifest, input.operation.id, call.args ?? {}, brokerCtx);
      },
    });
    if (run.paused) throw new SkillPauseSignal(null);
    if (run.errorCode === "sandbox-unavailable") throw new SkillCallError("sandbox-unavailable", run.error ?? "sandbox unavailable");
    if (run.ok && run.result) {
      return { result: run.result as unknown as BrokerOperationResult, sandbox: run.sandbox };
    }
    // The CLI produced a final message with ok:false (broker returned a failure or CLI error).
    const result = (run.result ?? { ok: false, error: run.errorCode ?? "exception", message: run.error }) as unknown as BrokerOperationResult;
    return { result, sandbox: run.sandbox };
  }

  private async executeOperationExecution(executionId: string, ctx: SkillRuntimeContext): Promise<Record<string, unknown>> {
    const execution = this.store.getCliSkillExecution(ctx.tenantId, executionId);
    if (!execution) return { ok: false, error: "execution-not-found", errorCode: "execution-not-found", executionId };
    const skillName = String(execution.skill_name);
    const version = String(execution.version);
    const operationId = String(execution.operation_id ?? "");
    const params = parseJson<Record<string, unknown>>(execution.input_json, {});
    const row = this.store.getCliSkillVersion(ctx.tenantId, skillName, version);
    if (!row) return this.failExecution(executionId, ctx, "skill-not-found", "skill version not found");
    const manifest = this.parseManifest(row);
    if (!manifest) return this.failExecution(executionId, ctx, "validation-error", "invalid manifest");
    const operation = manifest.operations.find((op) => op.id === operationId);
    if (!operation) return this.failExecution(executionId, ctx, "skill-operation-not-found", `operation not found: ${operationId}`);
    const precheck = this.pipeline.preExecute({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      ...(ctx.userRole ? { userRole: ctx.userRole } : {}),
      skillName,
      version,
      manifest,
      operation,
      args: params,
      ...(ctx.workspaceId ? { scope: { tenantId: ctx.tenantId, userId: ctx.userId, ...(ctx.userRole ? { role: ctx.userRole } : {}), workspaceId: ctx.workspaceId } } : {}),
    });
    if (!precheck.allowed) {
      this.audit(ctx, "skill.policy.denied", skillName, { operation: operationId, reason: precheck.message ?? precheck.error }, version);
      return this.failExecution(executionId, ctx, precheck.errorCode ?? "policy-denied", precheck.message ?? "policy denied");
    }
    const cursor = this.loadCursor(executionId);
    const wasReplay = cursor.existing.size > 0;
    const storedLimits = parseJson<{ timeoutMs?: number }>(execution.limits_json, {});
    const executionTimeoutMs = this.normalizeTimeoutOverride(storedLimits.timeoutMs);
    const requiresApproval = operation.requires_approval || operation.method !== "GET" && operation.method !== "HEAD";
    try {
      let sandbox: SandboxReport | undefined;
      const result = await this.runLoggedCall({
        cursor,
        executionId,
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        connector: skillName,
        method: operation.id,
        args: params,
        requiresApproval,
        replayPolicy: operation.replay_policy ?? "replay",
        skillName,
        version,
        execute: async () => {
          const executed = await this.executeViaCliSandbox({
            packageDir: String(row.package_dir),
            entrypoint: String(row.entrypoint),
            manifest,
            operation,
            params,
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            ...(executionTimeoutMs !== undefined ? { timeoutMs: executionTimeoutMs } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          sandbox = executed.sandbox;
          return executed.result;
        },
      });
      const brokerResult = result as BrokerOperationResult;
      const ok = brokerResult.ok !== false;
      const stored = this.persistResult(ctx.tenantId, executionId, brokerResult);
      this.store.updateCliSkillExecution(executionId, {
        status: ok ? "completed" : "error",
        ...stored,
        ...(ok ? {} : { errorCode: brokerResult.errorCode ?? brokerResult.error ?? "upstream-http-error" }),
        ...(sandbox ? { sandboxReportJson: JSON.stringify(sandbox) } : {}),
        finishedAt: this.now().toISOString(),
      });
      if (sandbox && sandbox.enforcement !== "full") {
        this.audit(ctx, "skill.sandbox.partial", skillName, { executionId, enforcement: sandbox.enforcement, backend: sandbox.backend }, version);
      }
      this.store.recordCliSkillRun({
        runId: `skrun_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        tenantId: ctx.tenantId,
        skillName,
        version,
        operationId,
        status: ok ? "completed" : "failed",
        durationMs: brokerResult.durationMs ?? 0,
        ...(ok ? {} : { errorCode: brokerResult.errorCode ?? "skill_run_failed" }),
        createdBy: ctx.userId,
      });
      this.audit(ctx, ok ? "skill.run.completed" : "skill.run.failed", skillName, {
        executionId,
        operation: operationId,
        ok,
        status: brokerResult.status,
        ...(ok ? {} : { errorCode: brokerResult.errorCode ?? brokerResult.error }),
        durationMs: brokerResult.durationMs,
      }, version);
      return {
        ...brokerResult,
        executionId,
        skill_name: skillName,
        version,
        operation: operationId,
        ...(sandbox ? { sandbox } : {}),
        ...(wasReplay ? { replayed: true } : {}),
      };
    } catch (error) {
      if (error instanceof SkillPauseSignal) {
        this.store.updateCliSkillExecution(executionId, { status: "paused" });
        const approval = this.store.getPendingCliSkillApproval(executionId) ?? error.pending;
        this.audit(ctx, "skill.execution.paused", skillName, { executionId, operation: operationId }, version);
        return {
          ok: false,
          error: "approval-required",
          errorCode: "approval-required",
          status: "paused",
          executionId,
          skill_name: skillName,
          version,
          operation: operationId,
          approval: this.publicApproval(approval as Record<string, unknown> | null) ?? approval,
        };
      }
      const code = error instanceof ReplayDivergenceError ? "replay-divergence" : error && typeof error === "object" && "code" in error && typeof error.code === "string" ? String(error.code) : "exception";
      return this.failExecution(executionId, ctx, code, error instanceof Error ? error.message : String(error));
    }
  }

  private failExecution(executionId: string, ctx: SkillRuntimeContext, code: string, message: string): Record<string, unknown> {
    this.store.updateCliSkillExecution(executionId, {
      status: "error",
      errorCode: code,
      finishedAt: this.now().toISOString(),
    });
    const lastSeq = this.store.getNextCliSkillExecutionSeq(executionId) - 1;
    const lastEntry = lastSeq > 0 ? this.store.getCliSkillExecutionLogEntry(executionId, lastSeq) : null;
    if (lastEntry && String(lastEntry.state) === "executing") {
      this.store.markCliSkillLogState({ executionId, seq: lastSeq, state: "error", errorCode: code });
    }
    this.audit(ctx, "skill.run.failed", "__execution__", { executionId, errorCode: code });
    return { ok: false, error: code, errorCode: code, message, executionId };
  }

  private publicExecution(row: Record<string, unknown>): Record<string, unknown> {
    const resultJson = row.result_json;
    let result: unknown = null;
    if (typeof resultJson === "string") {
      try {
        result = JSON.parse(resultJson) as unknown;
      } catch {
        result = resultJson;
      }
    }
    return {
      executionId: String(row.execution_id),
      userId: String(row.user_id),
      skillName: String(row.skill_name),
      version: String(row.version),
      ...(row.operation_id ? { operation: String(row.operation_id) } : {}),
      kind: String(row.kind ?? "operation"),
      status: String(row.status),
      ...(row.error_code ? { errorCode: String(row.error_code) } : {}),
      ...(row.result_artifact_id ? { resultArtifactId: String(row.result_artifact_id) } : {}),
      ...(result !== null ? { result } : {}),
      ...(typeof row.sandbox_report_json === "string" ? { sandbox: parseJson(row.sandbox_report_json, null) } : {}),
      createdAt: String(row.created_at),
      ...(row.finished_at ? { finishedAt: String(row.finished_at) } : {}),
    };
  }

  async runOperation(input: RunOperationInput): Promise<Record<string, unknown>> {
    if (!cliSkillsV2Enabled()) return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "CLI skills v2 disabled by GRIHA_CLI_SKILLS_V2=0" };
    const skillName = input.skillName;
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(skillName)) return { ok: false, error: "validation-error", errorCode: "validation-error", message: "invalid skill name" };
    const row = this.getSkillRow(input.tenantId, skillName, input.version);
    if (!row) return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    if (String(row.status) === "deleted") return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    if (!this.scopeAllows(row, input)) return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "skill is outside current scope" };
    const manifest = this.parseManifest(row);
    if (!manifest) return { ok: false, error: "validation-error", errorCode: "validation-error", message: "invalid manifest" };
    const operation = manifest.operations.find((op) => op.id === input.operation);
    if (!operation) {
      return { ok: false, error: "skill-operation-not-found", errorCode: "skill-operation-not-found", available_operations: manifest.operations.map((op) => op.id) };
    }
    const params: Record<string, unknown> = {
      ...(input.params && typeof input.params === "object" && !Array.isArray(input.params) ? input.params : {}),
    };
    const inputErrors = validateJsonSchema(operation.input_schema, params);
    if (inputErrors.length > 0) {
      this.audit(input, "skill.policy.denied", skillName, { operation: operation.id, reason: "input_validation", errors: inputErrors.slice(0, 5) }, String(row.version));
      return { ok: false, error: "validation-error", errorCode: "validation-error", message: inputErrors.slice(0, 5).join("; "), hint: "Проверь параметры операции по skill_show / skills.describe." };
    }
    // CLI-14: auto-derived keys expire after a TTL bucket; explicit keys stay forever.
    // The auto-injected operation-level key for required writes is also bucketed so an
    // external API does not deduplicate forever; explicitly passed keys remain untouched.
    const rawTtl = Number(process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS ?? "");
    const ttlMs = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.floor(rawTtl) : 300_000;
    const autoIdemBucket = Math.floor(this.now().getTime() / ttlMs);
    // FU-CLI-02: брокер требует operation-level idempotency_key (params.idempotency_key),
    // а модель передаёт только верхнеуровневый idempotencyKey. Подставляем его сюда.
    if (
      operation.idempotency_key === "required" &&
      operation.method !== "GET" &&
      operation.method !== "HEAD" &&
      (typeof params.idempotency_key !== "string" || !params.idempotency_key.trim())
    ) {
      params.idempotency_key = input.idempotencyKey ?? `${hashArgs(params)}:${autoIdemBucket}`;
    }
    const precheck = this.pipeline.preExecute({
      tenantId: input.tenantId,
      userId: input.userId,
      ...(input.userRole ? { userRole: input.userRole } : {}),
      skillName,
      version: String(row.version),
      manifest,
      operation,
      args: params,
      ...(input.workspaceId ? { scope: { tenantId: input.tenantId, userId: input.userId, ...(input.userRole ? { role: input.userRole } : {}), workspaceId: input.workspaceId } } : {}),
    });
    if (!precheck.allowed) {
      this.audit(input, "skill.policy.denied", skillName, { operation: operation.id, reason: precheck.message ?? precheck.error }, String(row.version));
      return { ok: false, error: precheck.error ?? "policy-denied", errorCode: precheck.errorCode ?? "policy-denied", message: precheck.message };
    }
    const isWriteOperation = operation.method !== "GET" && operation.method !== "HEAD";
    const derivedKey = input.idempotencyKey
      ?? (typeof params.idempotency_key === "string" && params.idempotency_key.trim()
        ? `${skillName}:${operation.id}:${params.idempotency_key}`
        : isWriteOperation ? `${skillName}:${operation.id}:${hashArgs(params)}:${autoIdemBucket}` : undefined);
    const idempotencyKey = derivedKey;
    const argsHash = hashArgs(params);
    const existingIdem = idempotencyKey ? this.store.findCliSkillExecutionByIdempotencyKey(input.tenantId, idempotencyKey) : null;
    if (existingIdem) {
      const sameArgs = existingIdem.skill_name === skillName && existingIdem.operation_id === operation.id && existingIdem.args_hash === argsHash;
      if (!sameArgs) return { ok: false, error: "idempotency-conflict", errorCode: "idempotency-conflict", message: "idempotency key was used with different args" };
      const execution = this.publicExecution(existingIdem);
      return { ...(execution.result && typeof execution.result === "object" ? execution.result as Record<string, unknown> : { ok: existingIdem.status === "completed" }), executionId: String(existingIdem.execution_id), idempotent: true, status_execution: String(existingIdem.status) };
    }
    const executionId = `skex_${randomUUID().replace(/-/g, "").slice(0, 18)}`;
    this.store.createCliSkillExecution({
      executionId,
      tenantId: input.tenantId,
      userId: input.userId,
      skillName,
      version: String(row.version),
      operationId: operation.id,
      ...(input.parentExecutionId ? { parentExecutionId: input.parentExecutionId } : {}),
      ...(input.subagentRunId ? { subagentRunId: input.subagentRunId } : {}),
      kind: "operation",
      status: "running",
      inputJson: JSON.stringify(params),
      argsHash,
      idempotencyKey,
      limitsJson: JSON.stringify({
        ...manifest.limits,
        ...(this.normalizeTimeoutOverride(input.timeoutMs) !== undefined ? { timeoutMs: this.normalizeTimeoutOverride(input.timeoutMs) } : {}),
      }),
    });
    this.audit(input, "skill.run.started", skillName, { executionId, operation: operation.id }, String(row.version));
    return this.executeOperationExecution(executionId, input);
  }

  private async runLoggedStep(input: {
    cursor: CursorState;
    executionId: string;
    tenantId: string;
    name: string;
    lookup: boolean;
    value?: unknown;
  }): Promise<Record<string, unknown>> {
    const seq = input.cursor.seq;
    const existing = input.cursor.existing.get(seq);
    if (input.lookup) {
      if (!existing) return { found: false };
      if (String(existing.connector) === "__step" && String(existing.method) === input.name) {
        if (String(existing.state) === "applied") {
          input.cursor.seq += 1;
          return { found: true, value: this.decodeLogResult(input.tenantId, existing) };
        }
        return { found: false };
      }
      throw new ReplayDivergenceError(`replay diverged at seq ${seq}: step ${input.name}`);
    }
    input.cursor.seq += 1;
    if (existing) {
      if (!(String(existing.connector) === "__step" && String(existing.method) === input.name)) {
        throw new ReplayDivergenceError(`replay diverged at seq ${seq}: step ${input.name}`);
      }
      const stored = this.persistResult(input.tenantId, input.executionId, input.value ?? null);
      this.store.markCliSkillLogApplied({ executionId: input.executionId, seq, ...stored });
      return { recorded: true };
    }
    const argsJson = JSON.stringify({ name: input.name });
    this.store.createCliSkillExecutionLog({
      executionId: input.executionId,
      seq,
      connector: "__step",
      method: input.name,
      argsJson,
      argsHash: hashArgs({ name: input.name }),
      requiresApproval: false,
      replayPolicy: "replay",
      state: "executing",
    });
    const stored = this.persistResult(input.tenantId, input.executionId, input.value ?? null);
    this.store.markCliSkillLogApplied({ executionId: input.executionId, seq, ...stored });
    return { recorded: true };
  }

  private visibleSkills(ctx: SkillRuntimeContext): Array<{ row: Record<string, unknown>; manifest: CliSkillManifestV2; version: string }> {
    const rows = this.store.listCliSkills(ctx.tenantId);
    const out: Array<{ row: Record<string, unknown>; manifest: CliSkillManifestV2; version: string }> = [];
    for (const row of rows) {
      if (!this.scopeAllows(row, ctx)) continue;
      const manifest = this.parseManifest(row);
      if (!manifest) continue;
      out.push({ row, manifest, version: String(row.version) });
    }
    return out;
  }

  private async handleCodeCall(input: {
    call: SkillBrokerCall;
    ctx: SkillRuntimeContext;
    executionId: string;
    cursor: CursorState;
    skills: Map<string, { row: Record<string, unknown>; manifest: CliSkillManifestV2; version: string }>;
    snippets: Array<Record<string, unknown>>;
    depth: number;
    limits: CodeModeLimits;
    stats: { active: number; totalCalls: number; callTimes: number[]; waiters: Array<() => void> };
    setSandbox: (sandbox: SandboxReport) => void;
  }): Promise<unknown> {
    const { call, ctx, executionId, cursor } = input;
    if (call.kind === "search") {
      const query = String(call.query ?? "").toLowerCase().trim();
      const words = query.split(/[^a-z0-9а-яё_]+/i).filter((word) => word.length >= 2);
      const matches: Array<Record<string, unknown>> = [];
      for (const { manifest, version } of input.skills.values()) {
        for (const op of manifest.operations) {
          const haystack = `${manifest.name} ${manifest.display_name} ${op.id} ${op.summary ?? ""} ${op.path}`.toLowerCase();
          const score = words.length === 0 ? 1 : words.reduce((acc, word) => acc + (haystack.includes(word) ? 1 : 0), 0);
          if (score > 0) matches.push({ type: "operation", skill: manifest.name, version, operation: op.id, method: op.method, path: op.path, summary: op.summary, risk: op.risk, requires_approval: op.requires_approval, score });
        }
      }
      matches.sort((a, b) => Number(b.score) - Number(a.score));
      const snippets = input.snippets
        .filter((snippet) => words.length === 0 || words.some((word) => `${String(snippet.name)} ${String(snippet.description ?? "")}`.toLowerCase().includes(word)))
        .slice(0, 10)
        .map((snippet) => ({ name: String(snippet.name), description: snippet.description ? String(snippet.description) : undefined }));
      return { matches: matches.slice(0, 20).map(({ score: _score, ...rest }) => rest), snippets };
    }
    if (call.kind === "describe") {
      const target = String(call.target ?? "").trim();
      if (!target) {
        return {
          skills: [...input.skills.values()].map(({ manifest, version }) => ({ name: manifest.name, version, description: manifest.description, risk: manifest.risk, operations: manifest.operations.map((op) => op.id) })),
        };
      }
      const [skillName, operationName] = target.split(".");
      const entry = input.skills.get(skillName ?? "");
      if (!entry) throw new SkillCallError("skill-not-found", `unknown skill: ${skillName ?? target}`);
      const { manifest, version, row } = entry;
      if (operationName) {
        const op = manifest.operations.find((item) => item.id === operationName);
        if (!op) throw new SkillCallError("skill-operation-not-found", `unknown operation: ${operationName}`);
        return { skill: manifest.name, version, operation: op };
      }
      const skillMd = String(row.skill_md ?? "").slice(0, 6000);
      return {
        skill: manifest.name,
        version,
        display_name: manifest.display_name,
        description: manifest.description,
        base_url: manifest.base_url,
        risk: manifest.risk,
        allowed_hosts: manifest.allowed_hosts,
        limits: manifest.limits,
        operations: manifest.operations,
        skill_md: skillMd,
      };
    }
    if (call.kind === "step_lookup" || call.kind === "step_record") {
      return this.runLoggedStep({
        cursor,
        executionId,
        tenantId: ctx.tenantId,
        name: String(call.name ?? ""),
        lookup: call.kind === "step_lookup",
        ...(call.kind === "step_record" ? { value: call.value ?? null } : {}),
      });
    }
    if (call.kind === "call") {
      const skillName = String(call.skill ?? "");
      const operationId = String(call.operation ?? "");
      const entry = input.skills.get(skillName);
      if (!entry) throw new SkillCallError("skill-not-found", `skill not available: ${skillName}`);
      const op = entry.manifest.operations.find((item) => item.id === operationId);
      if (!op) throw new SkillCallError("skill-operation-not-found", `operation not available: ${skillName}.${operationId}`);
      const args = call.args && typeof call.args === "object" && !Array.isArray(call.args) ? call.args : {};
      const inputErrors = validateJsonSchema(op.input_schema, args);
      if (inputErrors.length > 0) throw new SkillCallError("validation-error", inputErrors.slice(0, 5).join("; "));
      const precheck = this.pipeline.preExecute({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        ...(ctx.userRole ? { userRole: ctx.userRole } : {}),
        skillName,
        version: entry.version,
        manifest: entry.manifest,
        operation: op,
        args,
        ...(ctx.workspaceId ? { scope: { tenantId: ctx.tenantId, userId: ctx.userId, ...(ctx.userRole ? { role: ctx.userRole } : {}), workspaceId: ctx.workspaceId } } : {}),
      });
      if (!precheck.allowed) throw new SkillCallError(precheck.errorCode ?? "policy-denied", precheck.message ?? "policy denied");
      const write = op.method !== "GET" && op.method !== "HEAD";
      const brokerCtx: BrokerCallContext = { tenantId: ctx.tenantId, userId: ctx.userId };
      return this.runLoggedCall({
        cursor,
        executionId,
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        connector: skillName,
        method: op.id,
        args,
        requiresApproval: op.requires_approval || write,
        replayPolicy: op.replay_policy ?? "replay",
        skillName,
        version: entry.version,
        execute: async () => {
          const result = await this.broker.executeOperation(entry.manifest, op.id, args, brokerCtx);
          return result;
        },
      });
    }
    if (call.kind === "snippet") {
      const name = String(call.snippet ?? "");
      const snippet = this.store.getCliSkillSnippet(ctx.tenantId, name);
      if (!snippet) throw new SkillCallError("skill-not-found", `snippet not found: ${name}`);
      const snippetInput = call.input && typeof call.input === "object" && !Array.isArray(call.input) ? call.input : {};
      return this.runLoggedCall({
        cursor,
        executionId,
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        connector: "__snippet",
        method: name,
        args: snippetInput,
        requiresApproval: false,
        replayPolicy: "replay",
        skillName: "__snippet__",
        execute: async () => {
          const nested = await this.runCode({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            ...(ctx.userRole ? { userRole: ctx.userRole } : {}),
            ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
            code: String(snippet.code),
            input: snippetInput,
            parentExecutionId: executionId,
            depth: input.depth + 1,
            kind: "snippet",
            ...(ctx.signal ? { signal: ctx.signal } : {}),
            approvedSkills: [...input.skills.keys()],
          });
          if (nested.ok) return { value: nested.result, logs: nested.logs ?? [] };
          return { ok: false, error: nested.error, errorCode: nested.errorCode };
        },
      });
    }
    throw new SkillCallError("protocol", `unsupported broker call: ${String(call.kind)}`);
  }

  private async executeCodeExecution(executionId: string, ctx: SkillRuntimeContext, depth: number, approvedSkills?: string[]): Promise<Record<string, unknown>> {
    const execution = this.store.getCliSkillExecution(ctx.tenantId, executionId);
    if (!execution) return { ok: false, error: "execution-not-found", errorCode: "execution-not-found", executionId };
    const code = String(execution.source_code ?? "");
    const limits = codeLimitsFromEnv(this.codeLimits, process.env, parseJson<{ timeoutMs?: number }>(execution.limits_json, {}).timeoutMs);
    const skills = new Map<string, { row: Record<string, unknown>; manifest: CliSkillManifestV2; version: string }>();
    for (const entry of this.visibleSkills(ctx)) {
      if (approvedSkills && !approvedSkills.includes(entry.manifest.name)) continue;
      skills.set(entry.manifest.name, entry);
    }
    const snippets = this.store.listCliSkillSnippets(ctx.tenantId, 100);
    const cursor = this.loadCursor(executionId);
    const wasReplay = cursor.existing.size > 0;
    const stats = { active: 0, totalCalls: 0, callTimes: [] as number[], waiters: [] as Array<() => void> };
    let sandbox: SandboxReport | undefined;
    const pausedRef: { payload?: Record<string, unknown> | null } = {};
    const withSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
      while (stats.active >= limits.maxParallelSubCalls) {
        await new Promise<void>((resolve) => stats.waiters.push(resolve));
      }
      stats.active += 1;
      try {
        return await fn();
      } finally {
        stats.active -= 1;
        const next = stats.waiters.shift();
        if (next) next();
      }
    };
    const onCall = async (call: SkillBrokerCall): Promise<unknown> => {
      const isSubcall = call.kind === "call" || call.kind === "snippet";
      if (isSubcall) {
        stats.totalCalls += 1;
        const nowMs = this.now().getTime();
        stats.callTimes = stats.callTimes.filter((ts) => nowMs - ts < 60_000);
        if (stats.totalCalls > limits.maxPendingCalls * 4) throw new SkillCallError("output-limit", `sub-call limit exceeded (${limits.maxPendingCalls})`);
        if (stats.callTimes.length >= limits.maxSubCallsPerMinute) throw new SkillCallError("policy-denied", "sub-call rate limit exceeded");
        stats.callTimes.push(nowMs);
        return withSlot(() => this.handleCodeCall({ call, ctx, executionId, cursor, skills, snippets, depth, limits, stats, setSandbox: (value) => { sandbox = value; } }));
      }
      return this.handleCodeCall({ call, ctx, executionId, cursor, skills, snippets, depth, limits, stats, setSandbox: (value) => { sandbox = value; } });
    };
    const run = await this.executor.runProgram({
      code,
      input: parseJson<Record<string, unknown>>(execution.input_json, {}),
      limits: { timeoutMs: limits.timeoutMs, memoryMb: limits.maxMemoryMb, maxOutputBytes: limits.maxOutputBytes },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      onCall: async (call) => {
        try {
          return await onCall(call);
        } catch (error) {
          if (error instanceof SkillPauseSignal) {
            pausedRef.payload = error.pending as Record<string, unknown> | null;
          }
          throw error;
        }
      },
    });
    sandbox = run.sandbox;
    this.store.updateCliSkillExecution(executionId, { sandboxReportJson: JSON.stringify(run.sandbox) });
    if (sandbox.enforcement !== "full") {
      this.audit(ctx, "skill.sandbox.partial", "__code__", { executionId, enforcement: sandbox.enforcement, backend: sandbox.backend });
    }
    if (run.paused) {
      this.store.updateCliSkillExecution(executionId, { status: "paused" });
      const pending = this.store.getPendingCliSkillApproval(executionId);
      this.audit(ctx, "skill.execution.paused", String(execution.skill_name), { executionId, kind: "code" });
      return {
        ok: false,
        error: "approval-required",
        errorCode: "approval-required",
        status: "paused",
        executionId,
        approval: this.publicApproval(pending ?? null) ?? pausedRef.payload ?? null,
        sandbox,
        logs: [],
      };
    }
    if (!run.ok) {
      const code = run.errorCode ?? "exception";
      this.store.updateCliSkillExecution(executionId, {
        status: code === "approval-required" ? "paused" : "error",
        errorCode: code,
        finishedAt: this.now().toISOString(),
      });
      this.audit(ctx, "skill.run.failed", String(execution.skill_name), { executionId, kind: "code", errorCode: code });
      return { ok: false, error: code, errorCode: code, message: run.error, executionId, sandbox };
    }
    // Replay divergence check: any applied log entries that the program did not reach.
    if (wasReplay) {
      for (const [seq, entry] of cursor.existing) {
        if (seq >= cursor.seq && String(entry.state) === "applied") {
          const code = "replay-divergence";
          this.store.updateCliSkillExecution(executionId, { status: "error", errorCode: code, finishedAt: this.now().toISOString() });
          this.audit(ctx, "skill.run.failed", String(execution.skill_name), { executionId, kind: "code", errorCode: code });
          return { ok: false, error: code, errorCode: code, message: `replay diverged: call at seq ${seq} was not replayed`, executionId, sandbox };
        }
      }
    }
    const value = run.result?.value ?? null;
    const logs = run.result?.logs ?? [];
    const serialized = JSON.stringify(value);
    const bytes = Buffer.byteLength(serialized ?? "null", "utf8");
    if (bytes > limits.maxOutputBytes) {
      const artifact = this.artifacts.save({ tenantId: ctx.tenantId, executionId, content: serialized ?? "null" });
      const code = "output-limit";
      this.store.updateCliSkillExecution(executionId, { status: "error", errorCode: code, resultArtifactId: artifact.artifactId, finishedAt: this.now().toISOString() });
      this.audit(ctx, "skill.run.failed", String(execution.skill_name), { executionId, kind: "code", errorCode: code, bytes });
      return { ok: false, error: code, errorCode: code, message: `result ${bytes} bytes exceeds max output ${limits.maxOutputBytes}`, executionId, artifact: artifact.artifactId, bytes, sandbox };
    }
    const stored = this.persistResult(ctx.tenantId, executionId, value);
    this.store.updateCliSkillExecution(executionId, {
      status: "completed",
      ...stored,
      sandboxReportJson: JSON.stringify(sandbox),
      finishedAt: this.now().toISOString(),
    });
    this.audit(ctx, "skill.run.completed", String(execution.skill_name), { executionId, kind: "code", durationMs: run.durationMs, calls: stats.totalCalls });
    return {
      ok: true,
      result: value,
      logs,
      executionId,
      sandbox,
      durationMs: run.durationMs,
      replayed: wasReplay,
    };
  }

  async runCode(input: RunCodeInput): Promise<Record<string, unknown>> {
    if (!cliSkillsV2Enabled()) return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "CLI skills v2 disabled by GRIHA_CLI_SKILLS_V2=0" };
    if (process.env.GRIHA_SKILL_CODE_MODE === "0") return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "skill code mode disabled by GRIHA_SKILL_CODE_MODE=0" };
    const depth = input.depth ?? 0;
    if (depth > 2) return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "snippet recursion depth exceeded" };
    const code = String(input.code ?? "");
    if (!code.trim()) return { ok: false, error: "validation-error", errorCode: "validation-error", message: "code is required" };
    if (code.length > 100_000) return { ok: false, error: "output-limit", errorCode: "output-limit", message: "program source is too large" };
    const limits = codeLimitsFromEnv(this.codeLimits, process.env, input.timeoutMs);
    const inputPayload = input.input && typeof input.input === "object" && !Array.isArray(input.input) ? input.input : {};
    const argsHash = hashArgs({ code, input: inputPayload });
    let idempotencyKey = input.idempotencyKey;
    if (!idempotencyKey && typeof inputPayload.idempotency_key === "string" && inputPayload.idempotency_key.trim()) {
      idempotencyKey = `code:${inputPayload.idempotency_key.trim()}`;
    }
    if (idempotencyKey) {
      const existing = this.store.findCliSkillExecutionByIdempotencyKey(input.tenantId, idempotencyKey);
      if (existing) {
        if (existing.args_hash !== argsHash) return { ok: false, error: "idempotency-conflict", errorCode: "idempotency-conflict", message: "idempotency key was used with a different program" };
        const execution = this.publicExecution(existing);
        return { ok: existing.status === "completed", result: execution.result, executionId: String(existing.execution_id), idempotent: true, status_execution: String(existing.status) };
      }
    }
    const executionId = `skex_${randomUUID().replace(/-/g, "").slice(0, 18)}`;
    this.store.createCliSkillExecution({
      executionId,
      tenantId: input.tenantId,
      userId: input.userId,
      skillName: input.kind === "snippet" ? "__snippet__" : "__code__",
      version: "2",
      ...(input.parentExecutionId ? { parentExecutionId: input.parentExecutionId } : {}),
      ...(input.subagentRunId ? { subagentRunId: input.subagentRunId } : {}),
      kind: input.kind ?? "code",
      status: "running",
      sourceCode: code,
      inputJson: JSON.stringify(inputPayload),
      argsHash,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      limitsJson: JSON.stringify(limits),
    });
    this.audit(input, "skill.run.started", input.kind === "snippet" ? "__snippet__" : "__code__", { executionId, kind: input.kind ?? "code" });
    return this.executeCodeExecution(executionId, input, depth, input.approvedSkills);
  }

  async approveExecution(input: { tenantId: string; userId: string; userRole?: string; executionId: string }): Promise<Record<string, unknown>> {
    const execution = this.store.getCliSkillExecution(input.tenantId, input.executionId);
    if (!execution) return { ok: false, error: "execution-not-found", errorCode: "execution-not-found" };
    if (String(execution.status) !== "paused") return { ok: false, error: "execution-not-paused", errorCode: "validation-error", message: `execution status is ${String(execution.status)}` };
    if (input.userId !== String(execution.user_id) && input.userRole !== "owner" && input.userRole !== "admin") {
      return { ok: false, error: "forbidden", errorCode: "forbidden", message: "not allowed to approve this execution" };
    }
    const approval = this.store.getPendingCliSkillApproval(input.executionId);
    if (!approval) return { ok: false, error: "approval-not-found", errorCode: "validation-error" };
    if (approval.expires_at && Date.parse(String(approval.expires_at)) <= this.now().getTime()) {
      this.store.decideCliSkillApproval(String(approval.approval_id), "expired", input.userId);
      this.store.updateCliSkillExecution(input.executionId, { status: "error", errorCode: "approval_expired", finishedAt: this.now().toISOString() });
      return { ok: false, error: "approval_expired", errorCode: "approval_expired" };
    }
    this.store.decideCliSkillApproval(String(approval.approval_id), "approved", input.userId);
    this.store.updateCliSkillExecution(input.executionId, { status: "running" });
    this.audit(input, "skill.execution.approved", String(execution.skill_name), { executionId: input.executionId, seq: Number(approval.seq) }, String(execution.version));
    const ctx: SkillRuntimeContext = { tenantId: input.tenantId, userId: input.userId, ...(input.userRole ? { userRole: input.userRole } : {}) };
    if (String(execution.kind ?? "operation") === "operation") {
      return this.executeOperationExecution(input.executionId, ctx);
    }
    return this.executeCodeExecution(input.executionId, ctx, 0);
  }

  async rejectExecution(input: { tenantId: string; userId: string; userRole?: string; executionId: string; reason?: string }): Promise<Record<string, unknown>> {
    const execution = this.store.getCliSkillExecution(input.tenantId, input.executionId);
    if (!execution) return { ok: false, error: "execution-not-found", errorCode: "execution-not-found" };
    if (!["paused", "running"].includes(String(execution.status))) return { ok: false, error: "execution-not-paused", errorCode: "validation-error" };
    if (input.userId !== String(execution.user_id) && input.userRole !== "owner" && input.userRole !== "admin") {
      return { ok: false, error: "forbidden", errorCode: "forbidden" };
    }
    const approval = this.store.getPendingCliSkillApproval(input.executionId);
    if (approval) {
      this.store.decideCliSkillApproval(String(approval.approval_id), "rejected", input.userId);
      this.store.markCliSkillLogState({ executionId: input.executionId, seq: Number(approval.seq), state: "error", errorCode: "approval_rejected" });
    } else {
      const log = this.store.listCliSkillExecutionLog(input.executionId).filter((entry) => String(entry.state) === "pending");
      for (const entry of log) {
        this.store.markCliSkillLogState({ executionId: input.executionId, seq: Number(entry.seq), state: "error", errorCode: "approval_rejected" });
      }
    }
    this.store.updateCliSkillExecution(input.executionId, {
      status: "rejected",
      errorCode: "approval_rejected",
      finishedAt: this.now().toISOString(),
    });
    this.audit(input, "skill.execution.rejected", String(execution.skill_name), { executionId: input.executionId, ...(input.reason ? { reason: input.reason } : {}) }, String(execution.version));
    return { ok: false, error: "approval_rejected", errorCode: "approval_rejected", status: "rejected", executionId: input.executionId };
  }

  async rollbackExecution(input: { tenantId: string; userId: string; userRole?: string; executionId: string }): Promise<Record<string, unknown>> {
    const execution = this.store.getCliSkillExecution(input.tenantId, input.executionId);
    if (!execution) return { ok: false, error: "execution-not-found", errorCode: "execution-not-found" };
    if (input.userId !== String(execution.user_id) && input.userRole !== "owner" && input.userRole !== "admin") {
      return { ok: false, error: "forbidden", errorCode: "forbidden" };
    }
    const entries = this.store.listCliSkillExecutionLog(input.executionId).filter((entry) => String(entry.state) === "applied");
    const reverted: Array<Record<string, unknown>> = [];
    const skipped: Array<Record<string, unknown>> = [];
    const errors: Array<Record<string, unknown>> = [];
    let seq = this.store.getNextCliSkillExecutionSeq(input.executionId);
    const manifestCache = new Map<string, { skillName: string; version: string; manifest: CliSkillManifestV2 } | null>();
    const manifestFor = (skillName: string, preferredVersion?: string): { skillName: string; version: string; manifest: CliSkillManifestV2 } | null => {
      const cacheKey = `${skillName}:${preferredVersion ?? ""}`;
      if (manifestCache.has(cacheKey)) return manifestCache.get(cacheKey) ?? null;
      const row = preferredVersion ? this.store.getCliSkillVersion(input.tenantId, skillName, preferredVersion) : this.store.getActiveCliSkill(input.tenantId, skillName);
      if (!row) {
        manifestCache.set(cacheKey, null);
        return null;
      }
      const manifest = this.parseManifest(row);
      const entry = manifest ? { skillName, version: String(row.version), manifest } : null;
      manifestCache.set(cacheKey, entry);
      return entry;
    };
    for (const entry of [...entries].reverse()) {
      const connector = String(entry.connector);
      const method = String(entry.method);
      if (connector.startsWith("__")) continue;
      const skillName = connector;
      const preferredVersion = String(execution.skill_name) === skillName ? String(execution.version) : undefined;
      const skillInfo = manifestFor(skillName, preferredVersion);
      if (!skillInfo) {
        skipped.push({ skill: skillName, operation: method, reason: "skill_not_found" });
        continue;
      }
      const operation = skillInfo.manifest.operations.find((op) => op.id === method);
      if (!operation) {
        skipped.push({ skill: skillName, operation: method, reason: "operation_not_found" });
        continue;
      }
      const originalArgs = parseJson<Record<string, unknown>>(entry.args_json, {});
      const originalResult = this.decodeLogResult(input.tenantId, entry) as BrokerOperationResult | null;
      if (!operation.revert_ref) {
        skipped.push({ skill: skillName, operation: method, reason: "no_revert_ref" });
        continue;
      }
      const revertOp = skillInfo.manifest.operations.find((op) => op.id === operation.revert_ref);
      if (!revertOp) {
        skipped.push({ skill: skillName, operation: method, reason: "revert_operation_not_found", revert: operation.revert_ref });
        continue;
      }
      const revertArgs: Record<string, unknown> = { ...originalArgs };
      const resultBody = originalResult && typeof originalResult.body === "object" && originalResult.body !== null && !Array.isArray(originalResult.body) ? (originalResult.body as Record<string, unknown>) : {};
      if ("id" in resultBody && !("id" in revertArgs)) revertArgs.id = resultBody.id;
      const pathParams = [...revertOp.path.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]!);
      for (const param of pathParams) {
        if (revertArgs[param] === undefined && resultBody[param] !== undefined) revertArgs[param] = resultBody[param];
      }
      if (revertOp.idempotency_key === "required" && typeof revertArgs.idempotency_key !== "string") {
        revertArgs.idempotency_key = `revert-${input.executionId}-${String(entry.seq)}`;
      }
      const argsJson = JSON.stringify(revertArgs);
      const argsHash = hashArgs(revertArgs);
      try {
        const result = await this.broker.executeOperation(skillInfo.manifest, revertOp.id, revertArgs, { tenantId: input.tenantId, userId: input.userId, approved: true });
        const stored = this.persistResult(input.tenantId, input.executionId, result);
        this.store.createCliSkillExecutionLog({
          executionId: input.executionId,
          seq,
          connector: skillName,
          method: revertOp.id,
          argsJson,
          argsHash,
          requiresApproval: false,
          replayPolicy: "replay",
          state: "applied",
          ...(result.ok ? {} : { errorCode: result.errorCode ?? "upstream-http-error" }),
        });
        // apply stored result on the revert log row
        if (stored.resultJson !== undefined || stored.resultArtifactId !== undefined) {
          this.store.markCliSkillLogApplied({ executionId: input.executionId, seq, ...stored });
        }
        seq += 1;
        this.store.markCliSkillLogState({ executionId: input.executionId, seq: Number(entry.seq), state: "reverted" });
        reverted.push({ skill: skillName, operation: method, revert: revertOp.id, ok: result.ok, status: result.status });
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? String(error.code) : "exception";
        errors.push({ skill: skillName, operation: method, revert: revertOp.id, errorCode: code, message: error instanceof Error ? error.message : String(error) });
      }
    }
    this.store.updateCliSkillExecution(input.executionId, { status: "rolled_back", finishedAt: this.now().toISOString() });
    this.audit(input, "skill.execution.rolled_back", String(execution.skill_name), { executionId: input.executionId, reverted: reverted.length, skipped: skipped.length, errors: errors.length }, String(execution.version));
    return { ok: errors.length === 0, executionId: input.executionId, status: "rolled_back", reverted, skipped, errors };
  }

  // ---- Snippets / recipes ----

  saveSnippet(input: { tenantId: string; userId: string; name: string; description?: string; code: string; inputSchema?: Record<string, unknown>; connectors?: string[]; scopeType?: string; scopeId?: string }): Record<string, unknown> {
    const name = input.name.trim();
    if (!/^[a-z][a-z0-9_-]{1,63}$/.test(name)) return { ok: false, error: "validation-error", errorCode: "validation-error", message: "invalid snippet name" };
    if (!input.code || typeof input.code !== "string" || input.code.length > 50_000) return { ok: false, error: "validation-error", errorCode: "validation-error", message: "invalid snippet code" };
    this.store.saveCliSkillSnippet({
      snippetId: `snp_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      tenantId: input.tenantId,
      ...(input.scopeType ? { scopeType: input.scopeType } : {}),
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
      name,
      ...(input.description ? { description: input.description } : {}),
      code: input.code,
      ...(input.inputSchema ? { inputSchemaJson: JSON.stringify(input.inputSchema) } : {}),
      ...(input.connectors ? { connectorsJson: JSON.stringify(input.connectors) } : {}),
      createdBy: input.userId,
    });
    this.audit(input, "skill.snippet.saved", "__snippet__", { name });
    return { ok: true, snippet: { name, description: input.description ?? null, connectors: input.connectors ?? [] } };
  }

  listSnippets(tenantId: string): Record<string, unknown> {
    const rows = this.store.listCliSkillSnippets(tenantId);
    return {
      ok: true,
      count: rows.length,
      snippets: rows.map((row) => ({
        name: String(row.name),
        description: row.description ? String(row.description) : null,
        connectors: parseJson<string[]>(row.connectors_json, []),
        created_at: String(row.created_at),
      })),
    };
  }

  async runSnippet(input: { tenantId: string; userId: string; userRole?: string; name: string; input?: Record<string, unknown>; signal?: AbortSignal }): Promise<Record<string, unknown>> {
    const snippet = this.store.getCliSkillSnippet(input.tenantId, input.name);
    if (!snippet) return { ok: false, error: "skill-not-found", errorCode: "skill-not-found", message: `snippet not found: ${input.name}` };
    return this.runCode({
      tenantId: input.tenantId,
      userId: input.userId,
      ...(input.userRole ? { userRole: input.userRole } : {}),
      code: String(snippet.code),
      input: input.input ?? {},
      kind: "snippet",
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  executionDetails(tenantId: string, executionId: string): Record<string, unknown> | null {
    const row = this.store.getCliSkillExecution(tenantId, executionId);
    if (!row) return null;
    return {
      ...this.publicExecution(row),
      approvals: this.store.listCliSkillApprovalsForExecution(executionId).map((approval) => ({
        approvalId: String(approval.approval_id),
        seq: Number(approval.seq),
        status: String(approval.status),
        operationId: String(approval.operation_id),
        skillName: String(approval.skill_name),
      })),
      log: this.store.listCliSkillExecutionLog(executionId).map((entry) => ({
        seq: Number(entry.seq),
        connector: String(entry.connector),
        method: String(entry.method),
        state: String(entry.state),
        requiresApproval: Number(entry.requires_approval) === 1,
        ...(entry.error_code ? { errorCode: String(entry.error_code) } : {}),
      })),
    };
  }
}
