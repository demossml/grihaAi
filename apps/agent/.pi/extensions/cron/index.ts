import path from "node:path";
import { resolveConfigPath } from "@griha/config";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { CronService, type CronRunner } from "./CronService.js";
import { createRealCronChangeDetector, createRealCronRunner } from "./real-cron.js";
import { createRealSubAgentRunner } from "../multi-agent/RealSubAgentRunner.js";
import type { CronJob, CronRunRecord } from "../../../src/types/index.js";
import type { ScriptJobSpec, ScriptRunResult } from "../../../src/runtime/automation/script.js";
import { createSandboxProvider } from "../../../src/sandbox/index.js";
import { runScriptSandboxed } from "../../../src/sandbox/script-executor.js";
import { runscAvailable } from "../../../src/runtime/mcp/runsc-spawn.js";
import { deliverCronResult } from "./delivery-wiring.js";
import {
  getOrchestrationService,
  isOrchestrationEnabled,
  type EffectWorker,
  type OrchestrationService,
} from "../../../src/runtime/orchestration/index.js";

const DB_PATH = resolveConfigPath("memory.sqlite");

let service: CronService | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let cronWorker: EffectWorker | null = null;
let orchestration: OrchestrationService | null = null;

function resolveOwnerId(ctx: ExtensionContext): string {
  const userId = getSessionContext(ctx.sessionManager.getSessionId())?.userId;
  if (!userId) throw new Error("Session identity is required for cron tools.");
  return userId;
}

/** Emulated runner kept for offline/time-free unit tests. */
const emulatedRunner: CronRunner = async (job, prompt) => ({
  result: `[cron] ${job.name} — выполнение эмулировано (${prompt.slice(0, 120)})`,
  usedLlm: false,
});

/**
 * W7 (J4): исполнение script-job через sandbox (runsc или refuse) — не на хосте.
 * Та же политика изоляции, что у execute_code: runsc обязателен; local — только
 * GRIHA_EXECUTE_CODE_ALLOW_LOCAL=1 + non-production; иначе SANDBOX_UNAVAILABLE.
 */
const scriptExecutor = async (spec: ScriptJobSpec): Promise<ScriptRunResult> =>
  runScriptSandboxed(spec, {
    runscAvailable: () => runscAvailable(),
    allowLocal:
      process.env.GRIHA_EXECUTE_CODE_ALLOW_LOCAL === "1" &&
      process.env.NODE_ENV !== "production",
    providerFactory: createSandboxProvider,
  });

async function getService(): Promise<CronService> {
  if (!service) {
    const svc = new CronService(
      DB_PATH,
      createRealCronRunner(createRealSubAgentRunner()),
      createRealCronChangeDetector((jobId) => svc.getStateSnapshot(jobId)),
      () => new Date(),
      scriptExecutor,
      process.env,
      deliverCronResult,
    );
    await svc.init();
    service = svc;
  }
  return service;
}

export default function cron(pi: ExtensionAPI): void {
  pi.on("session_start", async () => {
    const svc = await getService();
    if (isOrchestrationEnabled()) {
      try {
        orchestration = getOrchestrationService();
        cronWorker = orchestration.createEffectWorker({
          workerId: "cron-worker",
          onlyRegisteredKinds: true,
        });
        cronWorker.register("cron.tick", async () => {
          await svc.tick();
          return { ok: true };
        });
        cronWorker.start();
      } catch {
        cronWorker = null;
        orchestration = null;
      }
    }
    if (!ticker) {
      ticker = setInterval(() => {
        if (orchestration) {
          // Durable outbox path: each minute is one idempotent cron.tick effect.
          const minute = Math.floor(Date.now() / 60_000);
          orchestration.enqueueEffect(
            "cron.tick",
            "cron",
            {},
            `cron.tick:${minute}`,
          );
        } else {
          void getService().then((s) => s.tick());
        }
      }, 60_000);
    }
  });

  pi.on("session_shutdown", () => {
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
    if (cronWorker) {
      void cronWorker.stop().catch(() => {});
      cronWorker = null;
    }
    orchestration = null;
  });

  pi.registerTool({
    name: "cron_create",
    label: "Create cron job",
    description: "Создать запланированную задачу.",
    parameters: Type.Object({
      name: Type.String(),
      schedule: Type.String(),
      prompt: Type.String(),
      continuity: Type.Optional(Type.Boolean()),
      monitorMode: Type.Optional(Type.Boolean()),
      enabled: Type.Optional(Type.Boolean()),
    }),
    async execute(
      _toolCallId: string,
      params: {
        name: string;
        schedule: string;
        prompt: string;
        continuity?: boolean;
        monitorMode?: boolean;
        enabled?: boolean;
      },
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ job: CronJob }>> {
      const job = await (await getService()).createJob({ ...params, ownerId: resolveOwnerId(ctx) });
      return {
        content: [{ type: "text", text: `Created cron job "${job.name}" (${job.id})` }],
        details: { job },
      };
    },
  });

  pi.registerTool({
    name: "cron_list",
    label: "List cron jobs",
    description: "Показать все запланированные задачи.",
    parameters: Type.Object({}),
    async execute(_toolCallId: string, _params: unknown, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext): Promise<AgentToolResult<{ jobs: CronJob[] }>> {
      const jobs = await (await getService()).listJobs(resolveOwnerId(ctx));
      const text =
        jobs.length === 0
          ? "No cron jobs."
          : jobs
              .map((j) => `- [${j.enabled ? "on" : "off"}] ${j.name} (${j.id}) ${j.schedule}`)
              .join("\n");
      return { content: [{ type: "text", text }], details: { jobs } };
    },
  });

  pi.registerTool({
    name: "cron_enable",
    label: "Enable cron job",
    description: "Включить запланированную задачу.",
    parameters: Type.Object({ id: Type.String() }),
    async execute(_toolCallId: string, params: { id: string }, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext): Promise<AgentToolResult<{ job: CronJob | null }>> {
      const job = await (await getService()).setEnabled(params.id, true, resolveOwnerId(ctx));
      return { content: [{ type: "text", text: job ? `Enabled ${job.name}` : "Job not found." }], details: { job } };
    },
  });

  pi.registerTool({
    name: "cron_disable",
    label: "Disable cron job",
    description: "Отключить запланированную задачу.",
    parameters: Type.Object({ id: Type.String() }),
    async execute(_toolCallId: string, params: { id: string }, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext): Promise<AgentToolResult<{ job: CronJob | null }>> {
      const job = await (await getService()).setEnabled(params.id, false, resolveOwnerId(ctx));
      return { content: [{ type: "text", text: job ? `Disabled ${job.name}` : "Job not found." }], details: { job } };
    },
  });

  pi.registerTool({
    name: "cron_run_now",
    label: "Run cron job now",
    description: "Запустить запланированную задачу вручную.",
    parameters: Type.Object({ id: Type.String() }),
    async execute(_toolCallId: string, params: { id: string }, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext): Promise<AgentToolResult<{ run: CronRunRecord }>> {
      const run = await (await getService()).runJobNow(params.id, resolveOwnerId(ctx));
      return {
        content: [{ type: "text", text: `Run ${run.status}${run.result ? `: ${run.result}` : ""}` }],
        details: { run },
      };
    },
  });

  pi.registerTool({
    name: "cron_update_notepad",
    label: "Update cron notepad",
    description: "Обновить durable notepad задачи.",
    parameters: Type.Object({ id: Type.String(), text: Type.String() }),
    async execute(_toolCallId: string, params: { id: string; text: string }, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext): Promise<AgentToolResult<{ job: CronJob | null }>> {
      const job = await (await getService()).updateNotepad(params.id, params.text, resolveOwnerId(ctx));
      return { content: [{ type: "text", text: job ? `Notepad updated for ${job.name}` : "Job not found." }], details: { job } };
    },
  });

  pi.registerCommand("cron", {
    description: "Manage cron jobs: list / create / notepad / run",
    async handler(args, ctx) {
      const [sub, ...rest] = args.trim().split(/\s+/);
      const svc = await getService();
      const ownerId = resolveOwnerId(ctx);

      if (!sub || sub === "list") {
        const jobs = await svc.listJobs(ownerId);
        const text =
          jobs.length === 0
            ? "No cron jobs."
            : jobs.map((j) => `- [${j.enabled ? "on" : "off"}] ${j.name} (${j.id}) ${j.schedule}`).join("\n");
        pi.sendMessage({ customType: "cron-list", content: [{ type: "text", text }], display: true, details: { jobs } });
        return;
      }

      if (sub === "create") {
        const [name, schedule, ...promptParts] = rest;
        const prompt = promptParts.join(" ");
        if (!name || !schedule || !prompt) {
          pi.sendMessage({ customType: "cron-error", content: [{ type: "text", text: "Usage: /cron create <name> <schedule> <prompt>" }], display: true });
          return;
        }
        const job = await svc.createJob({ name, schedule, prompt, ownerId });
        pi.sendMessage({ customType: "cron-create", content: [{ type: "text", text: `Created "${job.name}" (${job.id})` }], display: true, details: { job } });
        return;
      }

      if (sub === "notepad") {
        const [id, ...textParts] = rest;
        const text = textParts.join(" ");
        if (!id || !text) {
          pi.sendMessage({ customType: "cron-error", content: [{ type: "text", text: "Usage: /cron notepad <id> <text>" }], display: true });
          return;
        }
        const job = await svc.updateNotepad(id, text, ownerId);
        pi.sendMessage({ customType: "cron-notepad", content: [{ type: "text", text: job ? `Notepad updated for ${job.name}` : "Job not found." }], display: true });
        return;
      }

      if (sub === "run") {
        const id = rest[0];
        if (!id) {
          pi.sendMessage({ customType: "cron-error", content: [{ type: "text", text: "Usage: /cron run <id>" }], display: true });
          return;
        }
        const run = await svc.runJobNow(id, ownerId);
        pi.sendMessage({ customType: "cron-run", content: [{ type: "text", text: `Run ${run.status}${run.result ? `: ${run.result}` : ""}` }], display: true, details: { run } });
        return;
      }

      pi.sendMessage({ customType: "cron-error", content: [{ type: "text", text: "Unknown subcommand. Use: /cron list|create|notepad|run" }], display: true });
    },
  });
}
