import { z } from "zod";
import type { Domain } from "@griha/decision-core";
import type { ActorContext, Channel } from "./actor.js";
import type { RunGraph } from "./graph.js";

export type Lane = "fast" | "standard" | "deep" | "automation";
export type Intent = {
  readonly domain: Domain;
  readonly action: string;
  readonly confidence: number;
  readonly reasons: readonly string[];
};
export type MemoryReadPlan = {
  readonly scope: string;
  readonly query?: string;
  readonly limit: number;
  readonly strategy: "exact" | "lexical" | "hybrid";
  readonly required: boolean;
};
export type MemoryWritePlan = {
  readonly scope: string;
  readonly kind?: string;
  readonly requiresApproval: boolean;
  readonly dedupeKey?: string;
};
export type MemoryPlan = {
  readonly read: readonly MemoryReadPlan[];
  readonly write: readonly MemoryWritePlan[];
  readonly budget: {
    readonly recent: number;
    readonly summary: number;
    readonly memory: number;
    readonly structured: number;
  };
};
export type ApprovalPlan = {
  readonly required: boolean;
  readonly action?: string;
  readonly reason: string;
};
export type BudgetPlan = {
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxModelCalls: number;
  readonly maxCostUsd: number;
  readonly maxWallMs: number;
};
export type OutputPlan = {
  readonly format: "text" | "short_text" | "file";
  readonly maxOutputTokens: number;
};
export type DecisionTrace = {
  readonly planId: string;
  readonly routerVersion: string;
  readonly channel: Channel;
  readonly domain: Domain;
  readonly domainScores: Readonly<Record<string, number>>;
  readonly skillId?: string;
  readonly skillReason?: string;
  readonly allowedTools: readonly string[];
  readonly rejectedTools: readonly string[];
  readonly toolPacks: readonly string[];
  readonly baseTools?: readonly string[];
  readonly toolSelectionMode?: "base_plus_domain" | "chat_none";
  readonly memoryRead: readonly MemoryReadPlan[];
  readonly memoryWrite: readonly MemoryWritePlan[];
  readonly approvalRequired: boolean;
  readonly approvalReason: string;
  readonly reasons: readonly string[];
};

export interface DecisionPlan {
  readonly planId: string;
  readonly planVersion: string;
  readonly inputHash: string;
  readonly actor: ActorContext;
  readonly intent: Intent;
  readonly lane: Lane;
  readonly allowedTools: readonly string[];
  readonly deferredToolPacks: readonly string[];
  readonly memory: MemoryPlan;
  readonly graph: RunGraph;
  readonly approval: ApprovalPlan;
  readonly budget: BudgetPlan;
  readonly output: OutputPlan;
  readonly trace: DecisionTrace;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly planHash: string;
}

export const decisionPlanSchema = z.object({
  planId: z.string().min(1),
  planVersion: z.string().min(1),
  inputHash: z.string().length(64),
  actor: z.object({
    tenantId: z.string().min(1),
    userId: z.string().min(1),
    channel: z.enum(["pwa", "telegram", "mini_app", "api", "system", "cli", "cron"]),
    conversationId: z.string().optional(),
    roomId: z.string().optional(),
    spaceId: z.string().optional(),
    sessionId: z.string().optional(),
    deviceId: z.string().optional(),
    role: z.enum(["owner", "admin", "employee", "member", "viewer"]),
    scopes: z.array(z.string()),
    permissionProfileId: z.string().optional(),
    timezone: z.string().min(1),
    traceId: z.string().min(1),
  }),
  intent: z.object({
    domain: z.string().min(1),
    action: z.string().min(1),
    confidence: z.number().min(0).max(1),
    reasons: z.array(z.string()),
  }),
  lane: z.enum(["fast", "standard", "deep", "automation"]),
  allowedTools: z.array(z.string()),
  deferredToolPacks: z.array(z.string()),
  memory: z.object({
    read: z.array(z.record(z.string(), z.unknown())),
    write: z.array(z.record(z.string(), z.unknown())),
    budget: z.object({
      recent: z.number().int().nonnegative(),
      summary: z.number().int().nonnegative(),
      memory: z.number().int().nonnegative(),
      structured: z.number().int().nonnegative(),
    }),
  }),
  graph: z.record(z.string(), z.unknown()),
  approval: z.object({
    required: z.boolean(),
    action: z.string().optional(),
    reason: z.string(),
  }),
  budget: z.object({
    maxInputTokens: z.number().int().nonnegative(),
    maxOutputTokens: z.number().int().nonnegative(),
    maxModelCalls: z.number().int().nonnegative(),
    maxCostUsd: z.number().nonnegative(),
    maxWallMs: z.number().int().positive(),
  }),
  output: z.object({
    format: z.enum(["text", "short_text", "file"]),
    maxOutputTokens: z.number().int().nonnegative(),
  }),
  trace: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  planHash: z.string().length(64),
});

export function parseDecisionPlan(value: unknown): DecisionPlan {
  return decisionPlanSchema.parse(value) as unknown as DecisionPlan;
}

export type PlanValidationError =
  | { readonly code: "invalid_schema"; readonly message: string }
  | { readonly code: "invalid_hash"; readonly message: string }
  | { readonly code: "expired"; readonly message: string }
  | { readonly code: "unsupported_version"; readonly message: string }
  | { readonly code: "actor_mismatch"; readonly message: string };

export type PlanValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: PlanValidationError };
