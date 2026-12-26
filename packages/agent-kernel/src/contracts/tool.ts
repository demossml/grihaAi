import { z } from "zod";
import type { ActorContext, Channel } from "./actor.js";
import type { JsonValue } from "./json.js";
import type { ToolResult } from "./result.js";
import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { EffectLedger } from "../effects/EffectLedger.js";
import type { BudgetService } from "../budget/BudgetService.js";
import type { DecisionPlan } from "./plan.js";

export type Risk = "low" | "medium" | "high" | "unknown";
export type SideEffect = "none" | "local" | "external" | "financial" | "communication";
export type IdempotencyRequirement = "required" | "optional" | "none";
export type CostClass = "free" | "model" | "network" | "browser" | "compute";

export type JsonSchema = Record<string, unknown>;

export interface ApprovalRule {
  readonly action?: string;
  readonly risks?: readonly Risk[];
  readonly sideEffects?: readonly SideEffect[];
  readonly reason?: string;
}

export interface ToolExecutionContext<Input = unknown> {
  readonly actor: ActorContext;
  readonly plan?: DecisionPlan;
  readonly callId: string;
  readonly runId?: string;
  readonly nodeId?: string;
  readonly idempotencyKey: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly artifacts?: ArtifactStore;
  readonly effects?: EffectLedger;
  readonly budgets?: BudgetService;
  readonly input: Input;
}

export interface ToolSpec<Input = unknown, Output = unknown> {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly outputSchema?: JsonSchema;
  readonly channels: readonly Channel[];
  readonly scopes: readonly string[];
  readonly risk: Risk;
  readonly sideEffect: SideEffect;
  readonly requiresApproval: boolean | ApprovalRule;
  readonly idempotency: IdempotencyRequirement;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly costClass: CostClass;
  readonly aliases?: readonly string[];
  readonly domains?: readonly string[];
  readonly deprecated?: string;
  readonly featureFlag?: string;
  execute(input: ToolExecutionContext<Input>): Promise<ToolResult<Output>>;
}

export interface ToolDescriptor {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly risk: Risk;
  readonly sideEffect: SideEffect;
  readonly costClass: CostClass;
}

export interface ToolRegistrationSource {
  readonly id: string;
  readonly priority: number;
  list(): Promise<readonly ToolSpec[]> | readonly ToolSpec[];
}

export const toolApprovalRuleSchema = z.union([
  z.boolean(),
  z.object({
    action: z.string().min(1).optional(),
    risks: z.array(z.enum(["low", "medium", "high", "unknown"])).optional(),
    sideEffects: z.array(z.enum(["none", "local", "external", "financial", "communication"])).optional(),
    reason: z.string().optional(),
  }),
]);

export const toolSpecMetaSchema = z.object({
  name: z.string().min(1).regex(/^[a-z][a-z0-9_]*$/i),
  version: z.string().min(1),
  description: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  channels: z.array(z.enum(["pwa", "telegram", "mini_app", "api", "system", "cli", "cron"])).min(1),
  scopes: z.array(z.string().min(1)),
  risk: z.enum(["low", "medium", "high", "unknown"]),
  sideEffect: z.enum(["none", "local", "external", "financial", "communication"]),
  requiresApproval: toolApprovalRuleSchema,
  idempotency: z.enum(["required", "optional", "none"]),
  timeoutMs: z.number().int().positive(),
  maxOutputBytes: z.number().int().positive(),
  costClass: z.enum(["free", "model", "network", "browser", "compute"]),
});

export type ToolSpecMeta = z.infer<typeof toolSpecMetaSchema>;

export function validateToolSpec(spec: ToolSpec): ToolSpecMeta {
  return toolSpecMetaSchema.parse({
    name: spec.name,
    version: spec.version,
    description: spec.description,
    inputSchema: spec.inputSchema,
    ...(spec.outputSchema ? { outputSchema: spec.outputSchema } : {}),
    channels: spec.channels,
    scopes: spec.scopes,
    risk: spec.risk,
    sideEffect: spec.sideEffect,
    requiresApproval: spec.requiresApproval,
    idempotency: spec.idempotency,
    timeoutMs: spec.timeoutMs,
    maxOutputBytes: spec.maxOutputBytes,
    costClass: spec.costClass,
  });
}

export function parseJsonValue(value: JsonValue): JsonValue {
  return value;
}
