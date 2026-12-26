import { TOOL_CATALOG, toToolDescriptor } from "@griha/tool-catalog";
import type { DecisionPlan as CoreDecisionPlan } from "@griha/decision-core";
import {
  ApprovalService,
  ArtifactStore,
  BudgetService,
  CostModel,
  EffectLedger,
  MemoryService,
  MemoryRunPersistence,
  ModelRouter,
  PlanBuilder,
  PlanSigner,
  PlanVerifier,
  PolicyEngine,
  RunExecutor,
  RunRecovery,
  RunScheduler,
  ToolPackResolver,
  ToolRegistry,
  VerificationService,
  emitKernelEvent,
  roleScopes,
  type ActorContext,
  type DecisionPlan,
  type ToolResult,
  type ToolSpec,
} from "@griha/agent-kernel";
import type { Role, Turn, User } from "@griha/secretary-core";
import type { SecretaryAppConfig } from "./config.js";
import { createKernelStoreAdapters as createAdapters, type SqliteKernelRunPersistence } from "@griha/secretary-data";
import type { SecretaryStore } from "@griha/secretary-data";
import { BrowserService } from "./browser/browser-service.js";
import { createBrowserTools } from "./browser/browser-tools.js";

export interface ApiKernel {
  readonly artifacts: ArtifactStore;
  readonly effects: EffectLedger;
  readonly approvals: ApprovalService;
  readonly budgets: BudgetService;
  readonly memory: MemoryService;
  readonly registry: ToolRegistry;
  readonly planBuilder: PlanBuilder;
  readonly planSigner: PlanSigner;
  readonly planVerifier: PlanVerifier;
  readonly modelRouter: ModelRouter;
  readonly costModel: CostModel;
  readonly verification: VerificationService;
  readonly executor: RunExecutor;
  readonly recovery: RunRecovery;
  readonly runPersistence: SqliteKernelRunPersistence;
  readonly browser?: BrowserService;
  readonly config: SecretaryAppConfig;
}

const kernels = new WeakMap<SecretaryStore, Map<string, ApiKernel>>();

function catalogToolSpec(entry: (typeof TOOL_CATALOG)[number], executeTool?: (name: string, args: Record<string, unknown>, actor: ActorContext, context: { idempotencyKey: string; runId?: string; nodeId?: string }) => Promise<ToolResult>): ToolSpec {
  const descriptor = toToolDescriptor(entry);
  return {
    name: descriptor.name,
    version: descriptor.version,
    description: descriptor.description,
    inputSchema: descriptor.inputSchema,
    channels: [...descriptor.channels, "mini_app", "api", "system"].filter((channel, index, list) => list.indexOf(channel) === index) as ToolSpec["channels"],
    scopes: [...descriptor.scopes],
    risk: descriptor.risk,
    sideEffect: descriptor.sideEffect,
    requiresApproval: descriptor.requiresApproval,
    idempotency: descriptor.idempotency,
    timeoutMs: descriptor.timeoutMs,
    maxOutputBytes: descriptor.maxOutputBytes,
    costClass: descriptor.costClass,
    ...(entry.aliases?.length ? { aliases: entry.aliases } : {}),
    domains: [entry.domain],
    async execute(input) {
      if (!executeTool) return { ok: false, error: { code: "execution_failed", message: "kernel tool adapter is not attached to an execution context" } };
      const args = input.input && typeof input.input === "object" && !Array.isArray(input.input) ? (input.input as Record<string, unknown>) : {};
      return executeTool(entry.name, args, input.actor, { idempotencyKey: input.idempotencyKey, ...(input.runId ? { runId: input.runId } : {}), ...(input.nodeId ? { nodeId: input.nodeId } : {}) });
    },
  };
}

export function buildKernelRegistry(executeTool?: (name: string, args: Record<string, unknown>, actor: ActorContext, context: { idempotencyKey: string; runId?: string; nodeId?: string }) => Promise<ToolResult>, extraSpecs: readonly ToolSpec[] = []): ToolRegistry {
  return new ToolRegistry([...TOOL_CATALOG.map((entry) => catalogToolSpec(entry, executeTool)), ...extraSpecs]);
}

export function actorFromTurn(store: SecretaryStore, turn: Turn): ActorContext {
  const user = store.getUser(turn.userId);
  const role: Role = user?.role ?? "member";
  const scopes = role === "owner" ? ["*"] : [...roleScopes(role)];
  return {
    tenantId: turn.tenantId,
    userId: turn.userId,
    channel: turn.channel === "telegram" ? "telegram" : turn.channel === "voice" ? "pwa" : "pwa",
    conversationId: turn.conversationId,
    ...(turn.sessionId ? { sessionId: turn.sessionId } : {}),
    role,
    scopes,
    timezone: user?.timezone ?? "UTC",
    traceId: `turn:${turn.id}`,
  };
}

export function actorFromUser(user: User, channel: ActorContext["channel"] = "pwa", extra: Partial<ActorContext> = {}): ActorContext {
  return {
    tenantId: user.tenantId,
    userId: user.id,
    channel,
    role: user.role,
    scopes: user.role === "owner" ? ["*"] : [...roleScopes(user.role)],
    timezone: user.timezone ?? "UTC",
    traceId: `user:${user.id}:${Date.now()}`,
    ...extra,
  };
}

export function ensureApiKernel(store: SecretaryStore, config: SecretaryAppConfig): ApiKernel {
  const key = `${config.kernelMode}:${config.toolRegistryMode}:${config.runGraphMode}:${config.memoryV2Mode}:${config.browserWorker}:${config.actionCenter}`;
  const byStore = kernels.get(store) ?? new Map<string, ApiKernel>();
  kernels.set(store, byStore);
  const existing = byStore.get(key);
  if (existing) return existing;
  const adapters = createAdapters(store);
  const artifacts = new ArtifactStore({ persistence: adapters.artifacts });
  const effects = new EffectLedger({ persistence: adapters.effects });
  const approvals = new ApprovalService({ persistence: adapters.approvals });
  const budgets = new BudgetService({ persistence: adapters.budgets });
  const memory = new MemoryService({ persistence: adapters.memory });
  const policy = new PolicyEngine();
  const browser = config.browserWorker === "off" ? undefined : new BrowserService({ artifacts, mode: config.browserWorker, headless: process.env.GRIHA_BROWSER_HEADLESS !== "0", ...(process.env.GRIHA_BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.GRIHA_BROWSER_EXECUTABLE_PATH } : {}), ...(process.env.GRIHA_BROWSER_CHANNEL ? { channel: process.env.GRIHA_BROWSER_CHANNEL } : {}) });
  const registry = buildKernelRegistry(undefined, browser ? createBrowserTools(browser) : []);
  const planBuilder = new PlanBuilder({ router: new ModelRouter(), packResolver: new ToolPackResolver() });
  const planSigner = new PlanSigner();
  const planVerifier = new PlanVerifier({ signer: planSigner, policy, registry });
  const modelRouter = new ModelRouter();
  const costModel = new CostModel();
  const verification = new VerificationService();
  const executor = new RunExecutor({ persistence: adapters.runs, registry, effects, budgets, approvals, artifacts });
  const recovery = new RunRecovery(adapters.runs);
  const kernel: ApiKernel = {
    artifacts,
    effects,
    approvals,
    budgets,
    memory,
    registry,
    planBuilder,
    planSigner,
    planVerifier,
    modelRouter,
    costModel,
    verification,
    executor,
    recovery,
    runPersistence: adapters.runs,
    ...(browser ? { browser } : {}),
    config,
  };
  byStore.set(key, kernel);
  return kernel;
}

export function buildKernelPlanForTurn(input: {
  readonly kernel: ApiKernel;
  readonly actor: ActorContext;
  readonly corePlan: CoreDecisionPlan;
  readonly text: string;
  readonly mode: "chat" | "agent" | "auto";
  readonly availableTools?: readonly string[];
  readonly enabledDeferredPacks?: readonly string[];
}): { readonly plan: DecisionPlan; readonly valid: boolean; readonly errors: readonly string[] } {
  const built = input.kernel.planBuilder.build({
    actor: input.actor,
    text: input.text,
    mode: input.mode,
    corePlan: input.corePlan,
    ...(input.availableTools ? { availableTools: input.availableTools } : {}),
    ...(input.enabledDeferredPacks ? { enabledDeferredPacks: input.enabledDeferredPacks } : {}),
  });
  const validation = input.kernel.planVerifier.verify(built.plan, input.actor);
  if (!validation.ok) {
    emitKernelEvent({ component: "agent-kernel", event: "plan.failed", planId: built.plan.planId, userId: input.actor.userId, data: { errors: validation.errors } });
  } else {
    emitKernelEvent({ component: "agent-kernel", event: "plan.created", planId: built.plan.planId, userId: input.actor.userId, data: { lane: built.plan.lane, tools: built.plan.allowedTools.length, domain: built.plan.intent.domain } });
  }
  return { plan: built.plan, valid: validation.ok, errors: validation.errors };
}

export function canonicalToolNamesForActor(kernel: ApiKernel, actor: ActorContext, allowed: readonly string[], packs: readonly string[] = []): readonly string[] {
  const descriptors = kernel.registry.advertise(actor, packs, undefined, allowed);
  return descriptors.map((descriptor) => descriptor.name);
}

export function kernelScheduler(kernel: ApiKernel, actorForRun: (run: { tenantId: string; userId: string; graph: { outputSchema?: unknown } }) => ActorContext | null): RunScheduler {
  return new RunScheduler({
    executor: kernel.executor,
    actorForRun: (run) => actorForRun(run),
  });
}

export function kernelHealth(kernel: ApiKernel): Record<string, unknown> {
  return {
    mode: kernel.config.kernelMode,
    toolRegistryMode: kernel.config.toolRegistryMode,
    runGraphMode: kernel.config.runGraphMode,
    memoryV2Mode: kernel.config.memoryV2Mode,
    subagentKernelMode: kernel.config.subagentKernelMode,
    browserWorker: kernel.config.browserWorker,
    actionCenter: kernel.config.actionCenter,
  };
}

export function memoryPersistenceForTests(): MemoryRunPersistence {
  return new MemoryRunPersistence();
}
