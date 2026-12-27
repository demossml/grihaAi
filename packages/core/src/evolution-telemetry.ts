import { randomBytes } from "node:crypto";
import type { EvolutionSink } from "./evolution-sink.js";

export interface TelemetryCorrelation {
  trace_id?: string;
  span_id?: string;
  parent_span_id?: string;
  conversation_id?: string;
  turn_id?: string;
  task_id?: string;
  parent_task_id?: string;
  tool_call_id?: string;
  agent_run_id?: string;
}

export interface TelemetryEventInput {
  eventName: string;
  severity?: string;
  correlation?: TelemetryCorrelation;
  attributes?: Record<string, unknown>;
  body?: Record<string, unknown>;
  privacy?: { redacted?: boolean; truncated?: boolean; classification?: string };
  source?: string;
  service?: string;
  environment?: string;
  eventId?: string;
}

export interface EvolutionTelemetryOptions {
  sink: EvolutionSink;
  service?: string;
  environment?: string;
  releaseVersion?: string;
  commitSha?: string;
  source?: string;
}

export interface TaskTerminalInput {
  taskId: string;
  correlation?: TelemetryCorrelation;
  outcome: "success" | "partial" | "failed" | "blocked";
  reasonCategory?: string;
  durationMs?: number;
  taskKind?: string;
  expectedContractId?: string;
  actualResultRef?: string;
  safeSummary?: string;
  checks?: Array<{ name: string; required?: boolean; ok: boolean; detail?: string }>;
  attempt?: number;
  failedStep?: string;
}

export interface TaskVerificationInput {
  taskId: string;
  correlation?: TelemetryCorrelation;
  contractId: string;
  verified: boolean;
  outcome: "success" | "partial" | "failed" | "blocked" | "unverified";
  checks: Array<{ name: string; required?: boolean; ok: boolean; detail?: string }>;
  reasonCategory?: string;
}

const SECRET_RE = /((?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*['"]?)[^\s'"]+/gi;

function redactString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return value
    .replace(/bearer\s+[a-z0-9\-._~+/]+=*/gi, "Bearer <REDACTED>")
    .replace(SECRET_RE, "$1<REDACTED>");
}

function isSecretKey(key: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return /(?:^|_)(?:secret|token|password|authorization|cookie|credential)$/.test(normalized)
    || /(?:^|_)(?:api_key|master_key|secret_key|private_key)$/.test(normalized);
}

function redactRecord(value: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!value) return {};
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (isSecretKey(key)) out[key] = "<REDACTED>";
    else if (Array.isArray(raw)) out[key] = raw.map((item) => (item && typeof item === "object" && !Array.isArray(item) ? redactRecord(item as Record<string, unknown>) : redactString(item)));
    else if (raw && typeof raw === "object") out[key] = redactRecord(raw as Record<string, unknown>);
    else out[key] = redactString(raw);
  }
  return out;
}

function newHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

export class EvolutionTelemetry {
  private readonly sink: EvolutionSink;
  private readonly service: string;
  private readonly environment: string;
  private readonly releaseVersion?: string;
  private readonly commitSha?: string;
  private readonly source: string;

  constructor(options: EvolutionTelemetryOptions) {
    this.sink = options.sink;
    this.service = options.service ?? "api";
    this.environment = options.environment ?? process.env.NODE_ENV ?? "production";
    this.releaseVersion = options.releaseVersion;
    this.commitSha = options.commitSha ?? process.env.GRIHA_RELEASE_COMMIT ?? undefined;
    this.source = options.source ?? "grisha_core";
  }

  newTraceId(): string {
    return newHex(16);
  }

  newSpanId(): string {
    return newHex(8);
  }

  emit(input: TelemetryEventInput): void {
    if (!this.sink.isEnabled) return;
    const correlation = { ...(input.correlation ?? {}) };
    if (!correlation.trace_id) correlation.trace_id = this.newTraceId();
    if (!correlation.span_id) correlation.span_id = this.newSpanId();
    this.sink.emit({
      schema_version: "2.0",
      event_name: input.eventName,
      occurred_at: new Date().toISOString(),
      source: input.source ?? this.source,
      service: input.service ?? this.service,
      environment: input.environment ?? this.environment,
      release: {
        ...(this.releaseVersion ? { version: this.releaseVersion } : {}),
        ...(this.commitSha ? { commit_sha: this.commitSha } : {}),
      },
      severity: input.severity ?? "INFO",
      correlation,
      attributes: redactRecord(input.attributes),
      body: redactRecord(input.body),
      privacy: {
        redacted: input.privacy?.redacted ?? true,
        truncated: input.privacy?.truncated ?? false,
        classification: input.privacy?.classification ?? "internal",
      },
      ...(input.eventId ? { event_id: input.eventId } : {}),
    });
  }

  startTurn(input: {
    conversationId?: string;
    turnId?: string;
    channel?: string;
    mode?: string;
    provider?: string;
    model?: string;
    traceId?: string;
    requestedMode?: string;
    selectedTools?: string[];
  }): TelemetryCorrelation {
    const correlation: TelemetryCorrelation = {
      ...(input.turnId ? { turn_id: input.turnId } : {}),
      ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
      trace_id: input.traceId ?? this.newTraceId(),
      span_id: this.newSpanId(),
      ...(input.turnId ? { task_id: input.turnId } : {}),
    };
    this.emit({
      eventName: "turn.started",
      correlation,
      attributes: {
        ...(input.channel ? { channel: input.channel } : {}),
        ...(input.mode ? { agent_mode: input.mode } : {}),
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.requestedMode ? { requested_mode: input.requestedMode } : {}),
        ...(input.selectedTools ? { selected_tools: input.selectedTools } : {}),
      },
    });
    return correlation;
  }

  finishTurn(input: {
    correlation: TelemetryCorrelation;
    status: "completed" | "failed" | "cancelled";
    durationMs?: number;
    mode?: string;
    provider?: string;
    errorMessage?: string;
    budgetStopped?: boolean;
    iterations?: number;
    hadToolCalls?: boolean;
  }): void {
    this.emit({
      eventName: input.status === "completed" ? "turn.completed" : input.status === "failed" ? "turn.failed" : "turn.cancelled",
      severity: input.status === "failed" ? "ERROR" : "INFO",
      correlation: input.correlation,
      attributes: {
        outcome: input.status === "completed" ? "success" : "failed",
        ...(input.durationMs !== undefined ? { duration_ms: input.durationMs } : {}),
        ...(input.mode ? { agent_mode: input.mode } : {}),
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.budgetStopped !== undefined ? { budget_stopped: input.budgetStopped } : {}),
        ...(input.iterations !== undefined ? { iterations: input.iterations } : {}),
        ...(input.hadToolCalls !== undefined ? { had_tool_calls: input.hadToolCalls } : {}),
        ...(input.errorMessage ? { error_message: input.errorMessage } : {}),
      },
    });
  }

  startTask(input: {
    correlation: TelemetryCorrelation;
    taskKind: string;
    expectedContractId?: string;
    parentTaskId?: string;
    attempt?: number;
  }): TelemetryCorrelation {
    const correlation = { ...input.correlation, ...(input.parentTaskId ? { parent_task_id: input.parentTaskId } : {}) };
    this.emit({
      eventName: "task.started",
      correlation,
      attributes: {
        task_kind: input.taskKind,
        ...(input.expectedContractId ? { expected_contract_id: input.expectedContractId } : {}),
        attempt: input.attempt ?? 1,
      },
    });
    return correlation;
  }

  finishTask(input: TaskTerminalInput): void {
    const eventName =
      input.outcome === "success" ? "task.completed" : input.outcome === "partial" ? "task.partial" : input.outcome === "blocked" ? "task.blocked" : "task.failed";
    this.emit({
      eventName,
      severity: input.outcome === "success" ? "INFO" : input.outcome === "partial" ? "WARNING" : "ERROR",
      correlation: { ...(input.correlation ?? {}), task_id: input.taskId },
      attributes: {
        outcome: input.outcome,
        ...(input.reasonCategory ? { reason_category: input.reasonCategory } : {}),
        ...(input.durationMs !== undefined ? { duration_ms: input.durationMs } : {}),
        ...(input.taskKind ? { task_kind: input.taskKind } : {}),
        ...(input.expectedContractId ? { expected_contract_id: input.expectedContractId } : {}),
        ...(input.actualResultRef ? { actual_result_ref: input.actualResultRef } : {}),
        ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
        ...(input.failedStep ? { failed_step: input.failedStep } : {}),
        ...(input.checks ? { checks: input.checks } : {}),
      },
      body: input.safeSummary ? { safe_summary: input.safeSummary } : undefined,
    });
  }

  verifyTask(input: TaskVerificationInput): void {
    this.emit({
      eventName: input.verified ? "task.verified" : "task.unverified",
      severity: input.verified ? "INFO" : "WARNING",
      correlation: { ...(input.correlation ?? {}), task_id: input.taskId },
      attributes: {
        outcome: input.outcome,
        expected_contract_id: input.contractId,
        checks: input.checks,
        ...(input.reasonCategory ? { reason_category: input.reasonCategory } : {}),
      },
    });
  }

  startToolCall(input: { correlation: TelemetryCorrelation; toolCallId: string; toolName: string; argsSummary?: Record<string, unknown> }): TelemetryCorrelation {
    const correlation = { ...input.correlation, tool_call_id: input.toolCallId };
    this.emit({
      eventName: "tool.call.started",
      correlation,
      attributes: {
        tool_name: input.toolName,
        tool_call_id: input.toolCallId,
        ...(input.argsSummary ? { args_summary: input.argsSummary } : {}),
      },
    });
    return correlation;
  }

  finishToolCall(input: {
    correlation: TelemetryCorrelation;
    toolCallId: string;
    toolName: string;
    ok: boolean;
    durationMs?: number;
    errorMessage?: string;
    replayed?: boolean;
    artifactId?: string;
  }): void {
    this.emit({
      eventName: input.ok ? (input.replayed ? "tool.call.replayed" : "tool.call.completed") : "tool.call.failed",
      severity: input.ok ? "INFO" : "ERROR",
      correlation: { ...input.correlation, tool_call_id: input.toolCallId },
      attributes: {
        tool_name: input.toolName,
        tool_call_id: input.toolCallId,
        outcome: input.ok ? "success" : "failed",
        ...(input.durationMs !== undefined ? { duration_ms: input.durationMs } : {}),
        ...(input.errorMessage ? { error_message: input.errorMessage } : {}),
        ...(input.replayed !== undefined ? { replayed: input.replayed } : {}),
        ...(input.artifactId ? { artifact_id: input.artifactId } : {}),
      },
    });
  }

  startProviderCall(input: {
    correlation: TelemetryCorrelation;
    provider: string;
    model: string;
    attempt?: number;
    operation?: string;
  }): TelemetryCorrelation {
    this.emit({
      eventName: "provider.request.started",
      correlation: input.correlation,
      attributes: {
        provider: input.provider,
        model: input.model,
        operation: input.operation ?? "chat",
        attempt: input.attempt ?? 1,
      },
    });
    return input.correlation;
  }

  finishProviderCall(input: {
    correlation: TelemetryCorrelation;
    provider: string;
    model: string;
    ok: boolean;
    durationMs?: number;
    tokensIn?: number;
    tokensOut?: number;
    estimated?: boolean;
    errorClass?: string;
    errorMessage?: string;
    retryable?: boolean;
  }): void {
    this.emit({
      eventName: input.ok ? "provider.request.completed" : "provider.request.failed",
      severity: input.ok ? "INFO" : "ERROR",
      correlation: input.correlation,
      attributes: {
        provider: input.provider,
        model: input.model,
        outcome: input.ok ? "success" : "failed",
        ...(input.durationMs !== undefined ? { duration_ms: input.durationMs } : {}),
        ...(input.tokensIn !== undefined ? { tokens_in: input.tokensIn, usage_estimated: input.estimated === true } : {}),
        ...(input.tokensOut !== undefined ? { tokens_out: input.tokensOut, usage_estimated: input.estimated === true } : {}),
        ...(input.errorClass ? { error_class: input.errorClass } : {}),
        ...(input.errorMessage ? { error_message: input.errorMessage } : {}),
        ...(input.retryable !== undefined ? { retryable: input.retryable } : {}),
      },
    });
  }

  startDelegation(input: { correlation: TelemetryCorrelation; agentRunId: string; parentTaskId?: string; role?: string }): TelemetryCorrelation {
    const correlation = { ...input.correlation, agent_run_id: input.agentRunId, ...(input.parentTaskId ? { parent_task_id: input.parentTaskId } : {}) };
    this.emit({
      eventName: "agent.delegation.started",
      correlation,
      attributes: { agent_run_id: input.agentRunId, ...(input.role ? { role: input.role } : {}) },
    });
    return correlation;
  }

  finishDelegation(input: { correlation: TelemetryCorrelation; agentRunId: string; ok: boolean; durationMs?: number; reasonCategory?: string; summary?: string }): void {
    this.emit({
      eventName: "agent.delegation.completed",
      severity: input.ok ? "INFO" : "ERROR",
      correlation: { ...input.correlation, agent_run_id: input.agentRunId },
      attributes: {
        agent_run_id: input.agentRunId,
        outcome: input.ok ? "success" : "failed",
        ...(input.durationMs !== undefined ? { duration_ms: input.durationMs } : {}),
        ...(input.reasonCategory ? { reason_category: input.reasonCategory } : {}),
      },
      body: input.summary ? { safe_summary: input.summary } : undefined,
    });
  }

  recordUserCorrection(input: { correlation: TelemetryCorrelation; correction: string; rubricId?: string }): void {
    this.emit({
      eventName: "user.feedback.corrected",
      severity: "INFO",
      correlation: input.correlation,
      attributes: { ...(input.rubricId ? { rubric_id: input.rubricId } : {}) },
      body: { safe_summary: input.correction.slice(0, 500) },
    });
  }
}

export function createEvolutionTelemetry(sink: EvolutionSink, opts: Omit<EvolutionTelemetryOptions, "sink"> = {}): EvolutionTelemetry {
  return new EvolutionTelemetry({ sink, ...opts });
}
