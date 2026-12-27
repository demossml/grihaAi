import { z } from "zod";
import { newId, nowIso, Severity, EventType } from "../collector/eventModels.js";
import { SecretFilter } from "../security/secretFilter.js";

export const SCHEMA_VERSION_V2 = "2.0";
export const REDACTION_VERSION = "secret-filter-v2";

export const KNOWN_V2_EVENTS = [
  "message.received", "message.sent", "message.delivery.failed",
  "turn.started", "turn.completed", "turn.failed", "turn.cancelled", "turn.empty_response",
  "task.created", "task.started", "task.progress", "task.completed", "task.partial", "task.failed", "task.blocked", "task.cancelled", "task.verified", "task.unverified",
  "plan.created", "plan.step.started", "plan.step.completed", "plan.step.failed", "plan.replanned",
  "tool.call.started", "tool.call.completed", "tool.call.failed", "tool.call.replayed", "tool.approval.required", "tool.approval.resolved",
  "provider.request.started", "provider.request.completed", "provider.request.failed", "provider.retry", "provider.rate_limited",
  "agent.run.started", "agent.run.completed", "agent.run.failed", "agent.delegation.started", "agent.delegation.completed",
  "quality.evaluation.started", "quality.evaluation.passed", "quality.evaluation.failed", "user.feedback.corrected",
  "runtime.exception", "runtime.config.changed", "runtime.service.started", "runtime.service.stopped", "performance.metric",
  "evolution.finding.created", "evolution.investigation.started", "evolution.patch.created", "evolution.validation.completed",
] as const;
export type KnownV2EventName = (typeof KNOWN_V2_EVENTS)[number];
export const KNOWN_V2_EVENT_SET = new Set<string>(KNOWN_V2_EVENTS);

export const LEGACY_TO_V2: Record<string, string> = {
  message_received: "message.received",
  message_sent: "message.sent",
  message_delivery_failed: "message.delivery.failed",
  turn_started: "turn.started",
  turn_finished: "turn.completed",
  turn_failed: "turn.failed",
  turn_cancelled: "turn.cancelled",
  turn_empty_response: "turn.empty_response",
  "turn.empty_response": "turn.empty_response",
  task_created: "task.created",
  task_started: "task.started",
  task_progress: "task.progress",
  task_completed: "task.completed",
  task_partial: "task.partial",
  task_failed: "task.failed",
  task_blocked: "task.blocked",
  task_cancelled: "task.cancelled",
  task_unfulfilled: "task.failed",
  task_verified: "task.verified",
  task_unverified: "task.unverified",
  tool_call_started: "tool.call.started",
  tool_call_finished: "tool.call.completed",
  tool_call_failed: "tool.call.failed",
  tool_call_replayed: "tool.call.replayed",
  approval_requested: "tool.approval.required",
  approval_resolved: "tool.approval.resolved",
  provider_request: "provider.request.started",
  provider_response: "provider.request.completed",
  provider_error: "provider.request.failed",
  provider_retry: "provider.retry",
  delegation_started: "agent.delegation.started",
  delegation_finished: "agent.delegation.completed",
  operation_error: "runtime.exception",
  exception: "runtime.exception",
  error: "runtime.exception",
  api_error: "runtime.exception",
  network_error: "runtime.exception",
  fs_error: "runtime.exception",
  db_error: "runtime.exception",
  auth_error: "runtime.exception",
  integration_error: "runtime.exception",
  tool_error: "tool.call.failed",
  model_error: "provider.request.failed",
  performance_metric: "performance.metric",
  token_usage: "provider.request.completed",
  system_started: "runtime.service.started",
  system_stopped: "runtime.service.stopped",
  config_changed: "runtime.config.changed",
};

const SEVERITIES = new Set<string>(Object.values(Severity));
const TERMINAL_TASK_EVENTS = new Set([
  "task.completed", "task.partial", "task.failed", "task.blocked", "task.cancelled", "task.verified", "task.unverified",
]);
const REQUIRES_OUTCOME = new Set([
  "task.completed", "task.partial", "task.failed", "task.blocked", "task.cancelled", "task.verified", "task.unverified",
]);
const REQUIRES_REASON = new Set(["task.partial", "task.failed", "task.blocked"]);

export interface EventCorrelation {
  trace_id?: string;
  span_id?: string;
  parent_span_id?: string;
  conversation_id?: string;
  turn_id?: string;
  message_id?: string;
  task_id?: string;
  parent_task_id?: string;
  tool_call_id?: string;
  agent_run_id?: string;
}

export interface EvolutionEnvelopeV2 {
  event_id: string;
  schema_version: "2.0";
  occurred_at: string;
  observed_at?: string;
  event_name: string;
  event_type?: string;
  severity: string;
  source: string;
  service?: string | null;
  environment?: string;
  release?: { version?: string; commit_sha?: string } | null;
  correlation: EventCorrelation;
  attributes: Record<string, unknown>;
  body: Record<string, unknown>;
  privacy: { redacted: boolean; truncated: boolean; classification: string };
  metadata?: Record<string, unknown>;
}

export interface NormalizedV2Event {
  envelope: EvolutionEnvelopeV2;
  /** Flattened row for existing repositories/legacy SQL. */
  row: Record<string, unknown>;
  quarantined: boolean;
  original_event_name: string;
}

export interface EventRejection {
  event_id: string | null;
  code: string;
  message: string;
  retryable: boolean;
}

export type NormalizeResult =
  | { ok: true; event: NormalizedV2Event }
  | { ok: false; rejection: EventRejection };

const EnvelopeV2Schema = z
  .object({
    event_id: z.string().min(1),
    schema_version: z.union([z.literal("2.0"), z.string()]).optional(),
    occurred_at: z.string().min(1),
    observed_at: z.string().optional(),
    event_name: z.string().min(1),
    severity: z.string().optional(),
    source: z.string().min(1),
    service: z.string().nullable().optional(),
    environment: z.string().optional(),
    release: z
      .object({ version: z.string().optional(), commit_sha: z.string().optional() })
      .passthrough()
      .nullable()
      .optional(),
    correlation: z.record(z.string(), z.unknown()).optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
    body: z.record(z.string(), z.unknown()).optional(),
    privacy: z
      .object({ redacted: z.boolean().optional(), truncated: z.boolean().optional(), classification: z.string().optional() })
      .passthrough()
      .optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const SECRET_FILTER = new SecretFilter();

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeTimestamp(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return nowIso();
}

function redactDeep(value: unknown): unknown {
  if (typeof value === "string") return SECRET_FILTER.redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item));
  if (value && typeof value === "object") {
    return SECRET_FILTER.redactDict(value as Record<string, unknown>);
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function normalizeV2Event(raw: unknown): NormalizeResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, rejection: { event_id: null, code: "invalid_event", message: "event must be an object", retryable: false } };
  }
  const input = raw as Record<string, unknown>;
  const isV2 = input.schema_version === "2.0" || typeof input.event_name === "string";
  if (!isV2) return normalizeLegacyEvent(input);
  const parsed = EnvelopeV2Schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      rejection: {
        event_id: stringValue(input.event_id) ?? null,
        code: "invalid_envelope_v2",
        message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ").slice(0, 400),
        retryable: false,
      },
    };
  }
  const data = parsed.data;
  const eventId = data.event_id;
  const occurredAtRaw = data.occurred_at ?? stringValue(input.timestamp);
  if (occurredAtRaw && !Number.isFinite(Date.parse(occurredAtRaw))) {
    return { ok: false, rejection: { event_id: eventId, code: "invalid_timestamp", message: "occurred_at must be ISO timestamp", retryable: false } };
  }
  const originalName = data.event_name;
  const known = KNOWN_V2_EVENT_SET.has(originalName);
  const eventName = known ? originalName : "custom";
  const correlation = asRecord(data.correlation) as EventCorrelation;
  const attributes = redactDeep(asRecord(data.attributes)) as Record<string, unknown>;
  const body = redactDeep(asRecord(data.body)) as Record<string, unknown>;
  const severityRaw = (data.severity ?? Severity.INFO).toUpperCase();
  const severity = SEVERITIES.has(severityRaw) ? severityRaw : Severity.INFO;
  const occurredAt = normalizeTimestamp(occurredAtRaw);
  const privacy = {
    redacted: data.privacy?.redacted !== false,
    truncated: data.privacy?.truncated === true,
    classification: data.privacy?.classification ?? "internal",
  };
  if (!known) {
    attributes.original_event_name = originalName;
    attributes.quarantined = true;
  }
  const taskId = stringValue(correlation.task_id) ?? stringValue(attributes.task_id) ?? stringValue(input.task_id);
  const terminalCheck = validateTaskLifecycle(eventName, taskId, attributes, body, eventId);
  if (!terminalCheck.ok) return { ok: false, rejection: terminalCheck.rejection };
  const envelope: EvolutionEnvelopeV2 = {
    event_id: eventId,
    schema_version: "2.0",
    occurred_at: occurredAt,
    ...(data.observed_at ? { observed_at: normalizeTimestamp(data.observed_at) } : {}),
    event_name: eventName,
    event_type: eventName,
    severity,
    source: data.source,
    service: data.service ?? null,
    environment: data.environment ?? "production",
    release: data.release ?? null,
    correlation,
    attributes,
    body,
    privacy,
    ...(data.metadata ? { metadata: redactDeep(data.metadata) as Record<string, unknown> } : {}),
  };
  return { ok: true, event: toNormalizedEvent(envelope, input, originalName, !known) };
}

function validateTaskLifecycle(
  eventName: string,
  taskId: string | undefined,
  attributes: Record<string, unknown>,
  body: Record<string, unknown>,
  eventId: string,
): { ok: true } | { ok: false; rejection: EventRejection } {
  if (!TERMINAL_TASK_EVENTS.has(eventName)) return { ok: true };
  if (!taskId) {
    return { ok: false, rejection: { event_id: eventId, code: "missing_task_id", message: `${eventName} requires correlation.task_id`, retryable: false } };
  }
  const outcome = stringValue(attributes.outcome) ?? stringValue(body.outcome);
  if (REQUIRES_OUTCOME.has(eventName) && !outcome) {
    return { ok: false, rejection: { event_id: eventId, code: "missing_task_outcome", message: `${eventName} requires outcome`, retryable: false } };
  }
  const reason = stringValue(attributes.reason_category) ?? stringValue(body.reason_category);
  if (REQUIRES_REASON.has(eventName) && !reason) {
    return { ok: false, rejection: { event_id: eventId, code: "missing_reason_category", message: `${eventName} requires reason_category`, retryable: false } };
  }
  return { ok: true };
}

function normalizeLegacyEvent(input: Record<string, unknown>): NormalizeResult {
  const rawType = stringValue(input.event_type);
  if (!rawType) {
    return { ok: false, rejection: { event_id: stringValue(input.event_id) ?? null, code: "missing_event_type", message: "event_type or event_name is required", retryable: false } };
  }
  const eventId = stringValue(input.event_id) ?? newId("evt");
  const source = stringValue(input.source);
  if (!source) return { ok: false, rejection: { event_id: eventId, code: "missing_source", message: "source is required", retryable: false } };
  let mapped = LEGACY_TO_V2[rawType] ?? (KNOWN_V2_EVENT_SET.has(rawType) ? rawType : "custom");
  const legacySeverity = (stringValue(input.severity) ?? Severity.INFO).toUpperCase();
  const legacyFailed = legacySeverity === Severity.ERROR || legacySeverity === Severity.CRITICAL || legacySeverity === Severity.FATAL || Boolean(stringValue(input.error_message));
  if (rawType === "turn_finished" && legacyFailed) mapped = "turn.failed";
  if (rawType === "tool_call_finished" && legacyFailed) mapped = "tool.call.failed";
  const metadata = redactDeep(asRecord(input.metadata)) as Record<string, unknown>;
  const extra: Record<string, unknown> = {};
  const knownTop = new Set([
    "event_id", "event_type", "event_name", "schema_version", "timestamp", "occurred_at", "severity", "source", "service", "environment",
    "release", "correlation", "attributes", "body", "privacy", "metadata", "channel", "module", "operation", "task_id", "trace_id",
    "conversation_id", "turn_id", "message_id", "agent_mode", "provider", "model", "tool_name", "tokens_in", "tokens_out",
    "redacted", "truncated", "message_role", "message_text", "main_commit", "duration_ms", "error_type", "error_message",
    "fingerprint", "stack_trace",
  ]);
  for (const [key, value] of Object.entries(input)) if (!knownTop.has(key)) extra[key] = value;
  const attributes = redactDeep({ ...extra, ...metadata }) as Record<string, unknown>;
  const severityRaw = (stringValue(input.severity) ?? Severity.INFO).toUpperCase();
  const eventName = mapped;
  const correlation: EventCorrelation = {
    ...(stringValue(input.trace_id) ? { trace_id: stringValue(input.trace_id) } : {}),
    ...(stringValue(input.conversation_id) ? { conversation_id: stringValue(input.conversation_id) } : {}),
    ...(stringValue(input.turn_id) ? { turn_id: stringValue(input.turn_id) } : {}),
    ...(stringValue(input.task_id) ? { task_id: stringValue(input.task_id) } : {}),
    ...(stringValue(input.message_id) ? { message_id: stringValue(input.message_id) } : {}),
  } as EventCorrelation;
  const taskId = stringValue(input.task_id);
  if (TERMINAL_TASK_EVENTS.has(eventName)) {
    const outcome = stringValue(attributes.outcome) ?? (eventName === "task.completed" || eventName === "task.verified" ? "success" : stringValue(attributes.status));
    const reason = stringValue(attributes.reason_category) ?? stringValue(attributes.reason);
    if (outcome) attributes.outcome = outcome;
    if (reason) attributes.reason_category = reason;
    const check = validateTaskLifecycle(eventName, taskId, attributes, {}, eventId);
    if (!check.ok) return { ok: false, rejection: check.rejection };
  }
  const occurredAt = normalizeTimestamp(input.occurred_at, input.timestamp);
  const envelope: EvolutionEnvelopeV2 = {
    event_id: eventId,
    schema_version: "2.0",
    occurred_at: occurredAt,
    event_name: eventName,
    event_type: eventName,
    severity: SEVERITIES.has(severityRaw) ? severityRaw : Severity.INFO,
    source,
    service: stringValue(input.service) ?? null,
    environment: stringValue(input.environment) ?? "production",
    release: { ...(stringValue(input.main_commit) ? { commit_sha: stringValue(input.main_commit) } : {}) },
    correlation,
    attributes: {
      ...attributes,
      ...(typeof input.duration_ms === "number" ? { duration_ms: input.duration_ms } : {}),
      ...(typeof input.tokens_in === "number" ? { tokens_in: input.tokens_in } : {}),
      ...(typeof input.tokens_out === "number" ? { tokens_out: input.tokens_out } : {}),
    },
    body: {
      ...(stringValue(input.error_message) ? { error_message: SECRET_FILTER.redactText(stringValue(input.error_message)!) } : {}),
      ...(stringValue(input.message_text) ? { message_text: SECRET_FILTER.redactText(stringValue(input.message_text)!) } : {}),
      ...(stringValue(input.stack_trace) ? { stack_trace: SECRET_FILTER.redactText(stringValue(input.stack_trace)!) } : {}),
    },
    privacy: {
      redacted: input.redacted !== false,
      truncated: input.truncated === true,
      classification: "internal",
    },
  };
  const unknown = mapped === "custom";
  if (unknown) envelope.attributes.original_event_type = rawType;
  return { ok: true, event: toNormalizedEvent(envelope, input, eventName, unknown) };
}

function toNormalizedEvent(
  envelope: EvolutionEnvelopeV2,
  original: Record<string, unknown>,
  originalEventName: string,
  quarantined: boolean,
): NormalizedV2Event {
  const attrs = envelope.attributes;
  const corr = envelope.correlation;
  const errorMessage = stringValue(envelope.body.error_message) ?? stringValue(attrs.error_message);
  const messageText = stringValue(envelope.body.message_text) ?? stringValue(attrs.message_text);
  const stackTrace = stringValue(envelope.body.stack_trace) ?? stringValue(attrs.stack_trace);
  const duration = typeof attrs.duration_ms === "number" ? attrs.duration_ms : typeof original.duration_ms === "number" ? original.duration_ms : undefined;
  const tokensIn = typeof attrs.tokens_in === "number" ? attrs.tokens_in : typeof original.tokens_in === "number" ? original.tokens_in : undefined;
  const tokensOut = typeof attrs.tokens_out === "number" ? attrs.tokens_out : typeof original.tokens_out === "number" ? original.tokens_out : undefined;
  const row: Record<string, unknown> = {
    event_id: envelope.event_id,
    event_type: envelope.event_name,
    event_name: envelope.event_name,
    timestamp: envelope.occurred_at,
    severity: envelope.severity,
    source: envelope.source,
    schema_version: envelope.schema_version,
    service: envelope.service ?? null,
    channel: stringValue(original.channel) ?? null,
    module: stringValue(original.module) ?? stringValue(attrs.module) ?? null,
    operation: stringValue(original.operation) ?? stringValue(attrs.operation) ?? null,
    task_id: corr.task_id ?? stringValue(attrs.task_id) ?? null,
    trace_id: corr.trace_id ?? null,
    span_id: corr.span_id ?? null,
    parent_span_id: corr.parent_span_id ?? null,
    conversation_id: corr.conversation_id ?? null,
    turn_id: corr.turn_id ?? null,
    message_id: corr.message_id ?? null,
    agent_mode: stringValue(attrs.agent_mode) ?? stringValue(original.agent_mode) ?? null,
    provider: stringValue(attrs.provider) ?? stringValue(original.provider) ?? null,
    model: stringValue(attrs.model) ?? stringValue(original.model) ?? null,
    tool_name: stringValue(attrs.tool_name) ?? stringValue(original.tool_name) ?? null,
    tokens_in: tokensIn ?? null,
    tokens_out: tokensOut ?? null,
    redacted: envelope.privacy.redacted ? 1 : 0,
    truncated: envelope.privacy.truncated ? 1 : 0,
    message_role: stringValue(attrs.message_role) ?? stringValue(original.message_role) ?? null,
    message_text: messageText ?? null,
    error_message: errorMessage ?? null,
    error_type: stringValue(attrs.error_type) ?? stringValue(original.error_type) ?? null,
    fingerprint: stringValue(attrs.fingerprint) ?? stringValue(original.fingerprint) ?? null,
    stack_trace: stackTrace ?? null,
    duration_ms: duration ?? null,
    main_commit: envelope.release?.commit_sha ?? stringValue(original.main_commit) ?? null,
    environment: envelope.environment ?? "production",
    observed_at: new Date().toISOString(),
    agent_run_id: corr.agent_run_id ?? null,
    redaction_version: REDACTION_VERSION,
    payload: JSON.stringify(envelope),
  };
  return { envelope, row, quarantined, original_event_name: originalEventName };
}

/** Read an event row/payload in either v2 envelope or legacy shape. */
export function mergeEventForAnalysis(event: Record<string, unknown>): Record<string, unknown> {
  const env = event.envelope && typeof event.envelope === "object" ? event.envelope as EvolutionEnvelopeV2 : null;
  if (env) {
    return {
      event_id: env.event_id,
      event_name: env.event_name,
      event_type: env.event_name,
      severity: env.severity,
      source: env.source,
      module: env.attributes?.module,
      operation: env.attributes?.operation,
      task_id: env.correlation?.task_id,
      trace_id: env.correlation?.trace_id,
      turn_id: env.correlation?.turn_id,
      conversation_id: env.correlation?.conversation_id,
      ...env.attributes,
      ...env.body,
      metadata: { ...env.attributes, ...env.body },
      raw_envelope: env,
    };
  }
  return event;
}

export function eventFingerprintSeed(event: Record<string, unknown>): string {
  const merged = mergeEventForAnalysis(event);
  return [
    merged.event_name ?? merged.event_type,
    merged.module ?? "core",
    merged.error_type ?? merged.error_code ?? "",
    merged.error_message ?? "",
    merged.release_sha ?? "",
  ].join("|");
}

export function isExpectedNonFinding(event: EvolutionEnvelopeV2): boolean {
  const attrs = event.attributes;
  const text = [
    event.event_name,
    attrs.error_type,
    attrs.reason_category,
    attrs.outcome,
    event.body.error_message,
    attrs.error_message,
  ].map((v) => (typeof v === "string" ? v : "")).join(" ").toLowerCase();
  if (/(policy_restriction|permission_denied|forbidden|not_authorized|user_confirmation_required|expected_validation|validation_error|invalid_input)/.test(text)) return true;
  if (attrs.expected === true || attrs.policy_denied === true || attrs.cancelled_by_user === true) return true;
  return false;
}

export function legacyEventTypeToV2(type: string): string {
  return LEGACY_TO_V2[type] ?? (KNOWN_V2_EVENT_SET.has(type) ? type : "custom");
}

export function eventTypeForColumn(type: string): string {
  return LEGACY_TO_V2[type] ?? type;
}

export { EventType };
