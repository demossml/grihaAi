import type { ArtifactRef } from "../artifacts/ArtifactStore.js";

export type ToolErrorCode =
  | "validation_failed"
  | "policy_denied"
  | "scope_denied"
  | "approval_required"
  | "budget_exceeded"
  | "timeout"
  | "aborted"
  | "tool_not_found"
  | "side_effect_conflict"
  | "execution_failed";

export interface ToolError {
  readonly code: ToolErrorCode | string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export interface ToolUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheTokens?: number;
  readonly costUsd?: number;
  readonly estimated?: boolean;
  readonly bytesOut?: number;
  readonly durationMs?: number;
}

export interface ToolResult<T = unknown> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: ToolError;
  readonly artifactRefs?: readonly ArtifactRef[];
  readonly usage?: ToolUsage;
  readonly retryable?: boolean;
  readonly effectId?: string;
}

export function okToolResult<T>(value: T, extra: Omit<ToolResult<T>, "ok" | "value"> = {}): ToolResult<T> {
  return { ok: true, value, ...extra };
}

export function errorToolResult<T>(code: string, message: string, retryable = false): ToolResult<T> {
  return { ok: false, error: { code, message }, retryable };
}

export function isOkResult(value: unknown): value is ToolResult<unknown> & { ok: true } {
  return value !== null && typeof value === "object" && "ok" in value && value.ok === true;
}
