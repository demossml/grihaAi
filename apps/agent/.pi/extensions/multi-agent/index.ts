import path from "node:path";
import { resolveConfigPath, loadConfig } from "@griha/config";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BotRegistry } from "./BotRegistry.js";
import { SubAgentManager, type SubAgentRunner, type SubAgentResult } from "./SubAgentManager.js";
import { createRealSubAgentRunner } from "./RealSubAgentRunner.js";
import { SqliteRagMemoryService } from "../sqlite-rag-memory/MemoryService.js";
import { createEmbeddingService } from "../../../src/utils/memory/embeddings.js";
import { DelegationService, openSecretaryStore } from "@griha/secretary-data";
import { DEFAULT_DELEGATION_LIMITS } from "@griha/core";
import type { BackgroundJob } from "@griha/secretary-core";
import { getSessionContext } from "../user-rules/context.js";
import type { SearchResult, SubAgentState, SubAgentTask } from "../../../src/types/index.js";

function telegramDelegationScope(ctx: ExtensionContext): { tenantId: string; userId: string } | null {
  const sessionId = ctx.sessionManager.getSessionId();
  const tctx = getSessionContext(sessionId);
  if (!tctx?.userId) return null;
  const store = openSecretaryStore();
  try {
    const user = store.getUserByTelegramId(tctx.userId);
    return user ? { tenantId: user.tenantId, userId: user.id } : null;
  } finally {
    store.close();
  }
}

function jobStatus(job: BackgroundJob): SubAgentTask["status"] {
  if (job.status === "queued") return "pending";
  if (job.status === "running") return "running";
  if (job.status === "completed") return "completed";
  if (job.status === "cancelled") return "stopped";
  return "failed";
}

function jobToTask(job: BackgroundJob): SubAgentTask {
  let text = "";
  if (job.result && typeof job.result === "object" && "text" in job.result && typeof job.result.text === "string") {
    text = job.result.text;
  }
  return {
    id: job.id,
    goal: typeof job.input.goal === "string" ? job.input.goal : typeof job.input.prompt === "string" ? job.input.prompt : job.id,
    ...(typeof job.input.context === "string" ? { context: job.input.context } : {}),
    ...(typeof job.input.role === "string" ? { role: job.input.role } : {}),
    status: jobStatus(job),
    ...(text || job.error ? { result: text || job.error } : {}),
    parentSessionId: "telegram",
    subtreeSessionId: job.id,
    createdAt: job.createdAt,
    ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
  };
}

function jobToState(job: BackgroundJob): SubAgentState {
  const task = jobToTask(job);
  return {
    taskId: job.id,
    subtreeSessionId: job.id,
    goal: task.goal,
    ...(task.role ? { role: task.role } : {}),
    status: task.status,
    startedAt: job.createdAt,
    lastUpdateAt: job.updatedAt,
    ...(task.result ? { finalResult: task.result } : {}),
    parentSessionId: "telegram",
  };
}

function canonicalDelegationTasks(ctx: ExtensionContext): SubAgentTask[] {
  const scope = telegramDelegationScope(ctx);
  if (!scope) return [];
  const store = openSecretaryStore();
  try {
    return new DelegationService(store).list(scope.tenantId, scope.userId, "telegram").map(jobToTask);
  } finally {
    store.close();
  }
}

const BOTS_DIR = path.join(process.cwd(), ".grish-ai", "bots");
const MEMORY_DB_PATH = resolveConfigPath("memory.sqlite");

let registry: BotRegistry | null = null;

function getRegistry(): BotRegistry {
  if (!registry) registry = new BotRegistry(BOTS_DIR);
  return registry;
}

let memory: SqliteRagMemoryService | null = null;
let manager: SubAgentManager | null = null;

async function getMemory(): Promise<SqliteRagMemoryService> {
  if (!memory) {
    // Same embedding config as the sqlite-rag-memory extension — real HTTP
    // embeddings when cfg.embedding is set, hashing fallback otherwise.
    memory = new SqliteRagMemoryService(createEmbeddingService(loadConfig()));
    await memory.init(MEMORY_DB_PATH);
  }
  return memory;
}

/**
 * Emulated runner kept for offline/time-free unit tests. Production uses the
 * real SDK-backed runner below (isolated AgentSession per `subtreeSessionId`).
 */
const emulatedRunner: SubAgentRunner = async (task) => ({
  result: `Подзадача выполнена (роль: ${task.role ?? "general"}): ${task.goal}`,
});

/** Real runner: isolated AgentSession per sub-agent via createAgentSession. */
const realRunner = createRealSubAgentRunner();

function getManager(): SubAgentManager {
  if (!manager) {
    manager = new SubAgentManager(
      { addInsight: (i) => getMemory().then((m) => m.addInsight(i)) },
      realRunner,
    );
  }
  return manager;
}

export default function multiAgent(pi: ExtensionAPI): void {
  pi.registerCommand("/bots", {
    description: "List named specialist bots",
    async handler() {
      const bots = await getRegistry().list();
      const text =
        bots.length === 0
          ? "No bots registered."
          : bots
              .map((b) => `- ${b.name}${b.projectId ? ` (project: ${b.projectId})` : ""}: ${b.systemPrompt}`)
              .join("\n");
      pi.sendMessage({
        customType: "bots-list",
        content: text,
        display: true,
        details: bots,
      });
    },
  });

  pi.registerCommand("/bots-create", {
    description: "Create a new named specialist bot",
    async handler(args) {
      const trimmed = args.trim();
      const space = trimmed.search(/\s/);
      if (space === -1) {
        pi.sendMessage({
          customType: "bots-create-error",
          content: "Usage: /bots-create <name> <system prompt...>",
          display: true,
        });
        return;
      }

      const name = trimmed.slice(0, space).trim();
      const systemPrompt = trimmed.slice(space + 1).trim();
      if (!name || !systemPrompt) {
        pi.sendMessage({
          customType: "bots-create-error",
          content: "Name and system prompt are required.",
          display: true,
        });
        return;
      }

      const bot = await getRegistry().create({ name, systemPrompt });
      pi.sendMessage({
        customType: "bots-create",
        content: `Created bot "${bot.name}" (${bot.id})`,
        display: true,
        details: bot,
      });
    },
  });

  pi.registerTool({
    name: "delegate_tasks",
    label: "Delegate tasks",
    description: "Разбить сложную задачу и запустить несколько субагентов. Использовать когда задача COMPLEX.",
    parameters: Type.Object({
      tasks: Type.Array(
        Type.Object({
          goal: Type.String(),
          context: Type.Optional(Type.String()),
          role: Type.Optional(Type.String()),
        }),
      ),
    }),
    async execute(
      _toolCallId: string,
      params: { tasks: Array<{ goal: string; context?: string; role?: string }> },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ results: SubAgentResult[] }>> {
      const scope = telegramDelegationScope(ctx);
      if (scope) {
        const store = openSecretaryStore();
        try {
          const service = new DelegationService(store);
          const jobs = service.submit({
            tenantId: scope.tenantId,
            userId: scope.userId,
            tasks: params.tasks,
            source: "telegram",
          });
          const finished = await Promise.all(
            jobs.map((job) => service.waitFor(job.id, DEFAULT_DELEGATION_LIMITS.timeoutMs)),
          );
          const results: SubAgentResult[] = finished.map((job) => {
            const task = jobToTask(job);
            return {
              taskId: job.id,
              subtreeSessionId: job.id,
              result: job.status === "completed" ? (task.result ?? "") : (job.error ?? task.result ?? job.status),
            };
          });
          const text = results.length === 0 ? "No tasks delegated." : results.map((r) => `- ${r.result}`).join("\n");
          return { content: [{ type: "text", text }], details: { results } };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text", text: `Delegation failed: ${message}` }], details: { results: [] } };
        } finally {
          store.close();
        }
      }
      const parentSessionId = ctx.sessionManager.getSessionId();
      const results = await getManager().delegate(
        params.tasks.map((t) => ({ ...t, parentSessionId })),
      );
      const text =
        results.length === 0
          ? "No tasks delegated."
          : results.map((r) => `- ${r.result}`).join("\n");
      return { content: [{ type: "text", text }], details: { results } };
    },
  });

  pi.registerTool({
    name: "check_subagents",
    label: "Check sub-agents",
    description: "Показать статус запущенных субагентов.",
    parameters: Type.Object({}),
    async execute(_id: string, _params: unknown, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext): Promise<AgentToolResult<{ tasks: SubAgentTask[] }>> {
      const tasks = [...canonicalDelegationTasks(ctx), ...getManager().listTasks()];
      const text =
        tasks.length === 0
          ? "No sub-agents."
          : tasks.map((t) => `- ${t.status}: ${t.goal} (${t.id})`).join("\n");
      return { content: [{ type: "text", text }], details: { tasks } };
    },
  });

  pi.registerTool({
    name: "get_shared_insights",
    label: "Get shared insights",
    description: "Поиск по Shared Insights.",
    parameters: Type.Object({
      query: Type.String(),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
    }),
    async execute(
      _toolCallId: string,
      params: { query: string; limit?: number },
    ): Promise<AgentToolResult<{ results: SearchResult[] }>> {
      const results = await (await getMemory()).searchInsights(params.query, {
        limit: params.limit,
      });
      const text =
        results.length === 0
          ? "No matching insights."
          : results.map((r) => `- ${r.content}`).join("\n");
      return { content: [{ type: "text", text }], details: { results } };
    },
  });

  pi.registerCommand("status", {
    description: "Show active sub-agents",
    async handler() {
      const states = getManager().listRunning();
      const text =
        states.length === 0
          ? "No active sub-agents."
          : states.map((s) => `- ${s.status}: ${s.goal} (${s.taskId}) [${s.lastUpdateAt}]`).join("\n");
      pi.sendMessage({
        customType: "delegation-status",
        content: [{ type: "text", text }],
        display: true,
        details: { states },
      });
    },
  });

  pi.registerCommand("insights", {
    description: "Show recent shared insights",
    async handler() {
      const insights = await (await getMemory()).listRecentInsights(10);
      const text =
        insights.length === 0
          ? "No insights."
          : insights.map((i) => `- ${i.content}`).join("\n");
      pi.sendMessage({
        customType: "insights-list",
        content: [{ type: "text", text }],
        display: true,
        details: { insights },
      });
    },
  });

  pi.registerCommand("delegate", {
    description: "Force delegation of a task to sub-agents",
    async handler(args) {
      const goal = args.trim();
      if (!goal) {
        pi.sendMessage({
          customType: "delegate-error",
          content: [{ type: "text", text: "Usage: /delegate <task>" }],
          display: true,
        });
        return;
      }
      const parts = goal
        .split(/[.!?]\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const tasks = (parts.length > 1 ? parts : [goal]).map((g) => ({
        goal: g,
        parentSessionId: "cli",
      }));
      const results = await getManager().delegate(tasks);
      const text = results.map((r) => `- ${r.result}`).join("\n");
      pi.sendMessage({
        customType: "delegate-result",
        content: [{ type: "text", text }],
        display: true,
        details: { results },
      });
    },
  });

  pi.registerTool({
    name: "list_subagents",
    label: "List sub-agents",
    description: "Показать все активные и недавно завершённые субагенты с их статусом и частичным результатом.",
    parameters: Type.Object({}),
    async execute(_id: string, _params: unknown, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext): Promise<AgentToolResult<{ states: SubAgentState[] }>> {
      const scope = telegramDelegationScope(ctx);
      let canonicalStates: SubAgentState[] = [];
      if (scope) {
        const store = openSecretaryStore();
        try {
          canonicalStates = new DelegationService(store).list(scope.tenantId, scope.userId, "telegram").map(jobToState);
        } finally {
          store.close();
        }
      }
      const states = [...canonicalStates, ...getManager().listAll()];
      const text =
        states.length === 0
          ? "No sub-agents."
          : states
              .map((s) => `- ${s.status}: ${s.goal}${s.partialResult ? ` (partial: ${s.partialResult})` : ""} (${s.taskId})`)
              .join("\n");
      return { content: [{ type: "text", text }], details: { states } };
    },
  });

  pi.registerTool({
    name: "steer_subagent",
    label: "Steer sub-agent",
    description: "Скорректировать или остановить работающего субагента.",
    parameters: Type.Object({
      taskId: Type.String(),
      message: Type.String(),
      action: Type.Union([
        Type.Literal("continue"),
        Type.Literal("redirect"),
        Type.Literal("stop"),
      ]),
    }),
    async execute(
      _toolCallId: string,
      params: { taskId: string; message: string; action: "continue" | "redirect" | "stop" },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ state: SubAgentState | null }>> {
      try {
        await getManager().steer(params.taskId, {
          taskId: params.taskId,
          message: params.message,
          action: params.action,
        });
        const state = getManager().getState(params.taskId);
        return {
          content: [{ type: "text", text: `Sub-agent ${params.taskId}: ${params.action}.` }],
          details: { state },
        };
      } catch (error) {
        if (!params.taskId.startsWith("job_")) throw error;
        const scope = telegramDelegationScope(ctx);
        if (!scope) throw error;
        const store = openSecretaryStore();
        try {
          const service = new DelegationService(store);
          const current = service.get(scope.tenantId, scope.userId, params.taskId);
          if (!current) throw error;
          const updated = params.action === "stop" ? service.cancel(scope.tenantId, scope.userId, params.taskId) : current;
          return {
            content: [{ type: "text", text: params.action === "stop" ? `Sub-agent ${params.taskId}: stopped.` : `Sub-agent ${params.taskId}: live steering is unavailable in the shared queue; use stop or cancel.` }],
            details: { state: updated ? jobToState(updated) : null },
          };
        } finally {
          store.close();
        }
      }
    },
  });

  pi.registerCommand("steer", {
    description: "Redirect a running sub-agent",
    async handler(args) {
      const [taskId, ...rest] = args.trim().split(/\s+/);
      const message = rest.join(" ");
      if (!taskId || !message) {
        pi.sendMessage({
          customType: "steer-error",
          content: [{ type: "text", text: "Usage: /steer <taskId> <message>" }],
          display: true,
        });
        return;
      }
      await getManager().steer(taskId, { taskId, message, action: "redirect" });
      pi.sendMessage({
        customType: "steer-done",
        content: [{ type: "text", text: `Redirected ${taskId}: ${message}` }],
        display: true,
      });
    },
  });

  pi.registerCommand("stop", {
    description: "Stop a running sub-agent and keep its partial result",
    async handler(args) {
      const taskId = args.trim();
      if (!taskId) {
        pi.sendMessage({
          customType: "stop-error",
          content: [{ type: "text", text: "Usage: /stop <taskId>" }],
          display: true,
        });
        return;
      }
      const result = await getManager().stop(taskId, true);
      pi.sendMessage({
        customType: "stop-done",
        content: [{ type: "text", text: `Stopped ${taskId}. Partial result: ${result.result}` }],
        display: true,
        details: { result },
      });
    },
  });
}
