import type { ArtifactRef } from "../artifacts/ArtifactStore.js";

export type SubagentStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface SubagentUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly durationMs: number;
}

export interface SubagentHandoff<T = unknown> {
  readonly status: SubagentStatus;
  readonly answer?: T;
  readonly evidence?: readonly string[];
  readonly artifactRefs?: readonly ArtifactRef[];
  readonly unresolvedQuestions?: readonly string[];
  readonly usage: SubagentUsage;
  readonly confidence?: number;
  readonly error?: string;
}

export function boundedHandoff<T>(handoff: SubagentHandoff<T>, maxBytes = 32 * 1024): SubagentHandoff<T> {
  const clone = structuredClone(handoff);
  const bytes = Buffer.byteLength(JSON.stringify(clone), "utf8");
  if (bytes <= maxBytes) return clone;
  return {
    ...clone,
    answer: undefined,
    evidence: (clone.evidence ?? []).slice(0, 20),
    unresolvedQuestions: (clone.unresolvedQuestions ?? []).slice(0, 20),
  };
}
