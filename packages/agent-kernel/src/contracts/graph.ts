import { z } from "zod";
import type { JsonSchema } from "./tool.js";
import type { JsonValue } from "./json.js";

export type RunNodeKind =
  | "model"
  | "tool"
  | "subagent"
  | "approval"
  | "wait"
  | "condition"
  | "artifact"
  | "verify"
  | "compensate";

export type RunNodeStatus =
  | "pending"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "compensating"
  | "compensated";

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly jitter: boolean;
  readonly retryOn?: readonly string[];
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 100,
  maxDelayMs: 5_000,
  jitter: true,
};

export interface RunNode {
  readonly id: string;
  readonly kind: RunNodeKind;
  readonly input: JsonValue;
  readonly retry: RetryPolicy;
  readonly timeoutMs: number;
  readonly idempotencyKey: string;
  readonly capabilityScopes: readonly string[];
  readonly toolName?: string;
  readonly toolVersion?: string;
  readonly approvalAction?: string;
  readonly dependsOn?: readonly string[];
  readonly compensation?: string;
}

export interface RunEdge {
  readonly from: string;
  readonly to: string;
  readonly condition?: "always" | "on_success" | "on_failure";
}

export interface RunGraph {
  readonly runId: string;
  readonly planId: string;
  readonly version: number;
  readonly nodes: readonly RunNode[];
  readonly edges: readonly RunEdge[];
  readonly stateSchema: JsonSchema;
  readonly outputSchema?: JsonSchema;
  readonly maxWallMs: number;
  readonly maxModelCalls: number;
  readonly maxParallelism: number;
}

export const runNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["model", "tool", "subagent", "approval", "wait", "condition", "artifact", "verify", "compensate"]),
  input: z.unknown(),
  retry: z.object({
    maxAttempts: z.number().int().positive(),
    baseDelayMs: z.number().int().nonnegative(),
    maxDelayMs: z.number().int().nonnegative(),
    jitter: z.boolean(),
    retryOn: z.array(z.string()).optional(),
  }),
  timeoutMs: z.number().int().positive(),
  idempotencyKey: z.string().min(1),
  capabilityScopes: z.array(z.string()),
  toolName: z.string().min(1).optional(),
  toolVersion: z.string().min(1).optional(),
  approvalAction: z.string().min(1).optional(),
  dependsOn: z.array(z.string()).optional(),
  compensation: z.string().min(1).optional(),
});

export const runGraphSchema = z.object({
  runId: z.string().min(1),
  planId: z.string().min(1),
  version: z.number().int().nonnegative(),
  nodes: z.array(runNodeSchema).min(1),
  edges: z.array(z.object({
    from: z.string().min(1),
    to: z.string().min(1),
    condition: z.enum(["always", "on_success", "on_failure"]).optional(),
  })),
  stateSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  maxWallMs: z.number().int().positive(),
  maxModelCalls: z.number().int().nonnegative(),
  maxParallelism: z.number().int().positive(),
});

export function parseRunGraph(value: unknown): RunGraph {
  return runGraphSchema.parse(value) as unknown as RunGraph;
}

export function validateRunGraph(graph: RunGraph): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (ids.has(node.id)) errors.push(`duplicate_node:${node.id}`);
    ids.add(node.id);
  }
  for (const node of graph.nodes) {
    for (const dep of node.dependsOn ?? []) {
      if (!ids.has(dep)) errors.push(`missing_dependency:${node.id}->${dep}`);
    }
  }
  for (const edge of graph.edges) {
    if (!ids.has(edge.from)) errors.push(`unknown_edge_from:${edge.from}`);
    if (!ids.has(edge.to)) errors.push(`unknown_edge_to:${edge.to}`);
  }
  const visit = new Map<string, number>();
  const edgesByNode = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const list = edgesByNode.get(edge.from) ?? [];
    list.push(edge.to);
    edgesByNode.set(edge.from, list);
  }
  for (const node of graph.nodes) {
    if (node.dependsOn?.length) {
      const list = edgesByNode.get(node.id) ?? [];
      // dependencies are tracked via node.dependsOn, cycle check handles both.
      void list;
    }
  }
  const dfs = (id: string): boolean => {
    const state = visit.get(id) ?? 0;
    if (state === 1) return true;
    if (state === 2) return false;
    visit.set(id, 1);
    for (const next of edgesByNode.get(id) ?? []) {
      if (dfs(next)) return true;
    }
    for (const dep of graph.nodes.find((node) => node.id === id)?.dependsOn ?? []) {
      if (dfs(dep)) return true;
    }
    visit.set(id, 2);
    return false;
  };
  for (const node of graph.nodes) {
    if (dfs(node.id)) {
      errors.push(`cycle_detected:${node.id}`);
      break;
    }
  }
  return errors;
}
