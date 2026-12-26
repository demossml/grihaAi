/**
 * PR-00 baseline: 20 golden scenarios through the deterministic decision + kernel planning path.
 * Measures p50/p95 planning latency, prompt/tool bytes, estimated tokens, approvals, tool count,
 * and quality gate. Supports comparison against a saved baseline (10% regression gate).
 *
 * Usage: npx tsx scripts/agent-baseline.ts --out evals/agent-baseline.json [--baseline path] [--iterations 20]
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { buildDecisionPlan, type DecisionInput } from "@griha/decision-core";
import {
  ModelRouter,
  PlanBuilder,
  PolicyEngine,
  ToolRegistry,
  estimateTokens,
  type ActorContext,
  type Lane,
  type ToolSpec,
} from "@griha/agent-kernel";

interface GoldenScenario {
  id: string;
  text: string;
  channel: "pwa" | "telegram";
  mode: "chat" | "agent" | "auto";
  lane: Lane;
  expectedDomain?: string;
  expectedApproval?: boolean;
  expectedMinTools?: number;
  role?: ActorContext["role"];
}

const SCENARIOS: readonly GoldenScenario[] = [
  { id: "01_simple_question", text: "Привет, как дела?", channel: "pwa", mode: "chat", lane: "fast", expectedDomain: "chat" },
  { id: "02_memory_save", text: "Запомни, что я люблю краткие ответы", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "memory" },
  { id: "03_memory_search", text: "Найди в памяти мои предпочтения", channel: "telegram", mode: "agent", lane: "standard", expectedDomain: "memory" },
  { id: "04_expense_record", text: "Запиши расход 1500 рублей на кофе", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "finance" },
  { id: "05_finance_summary", text: "Покажи сводку расходов за месяц", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "finance" },
  { id: "06_invoice_status", text: "Оплати счёт invoice 42", channel: "telegram", mode: "agent", lane: "standard", expectedDomain: "finance", expectedApproval: true },
  { id: "07_reminder", text: "Напомни позвонить маме завтра в 10", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "reminder" },
  { id: "08_calendar_read", text: "Покажи события календаря на неделю", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "calendar" },
  { id: "09_web_search", text: "Найди в интернете свежие новости про ИИ", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "web" },
  { id: "10_http_request", text: "Вызови https://api.example.com/status через http_request", channel: "telegram", mode: "agent", lane: "standard", expectedDomain: "web" },
  { id: "11_telegram_send", text: "Отправь сообщение через tgcli в чат 123", channel: "telegram", mode: "agent", lane: "standard", expectedDomain: "tgcli", expectedApproval: true },
  { id: "12_approval_required", text: "Заплати по счёту и отправь подтверждение", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "finance", expectedApproval: true },
  { id: "13_room_query", text: "Что написали в комнате Команда?", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "chat" },
  { id: "14_attachment_transcription", text: "Расшифруй pdf документ из вложения", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "documents" },
  { id: "15_workflow_status", text: "Покажи статус workflow", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "workflow" },
  { id: "16_subagent_delegation", text: "Делегируй субагенту исследование рынка и проанализируй стратегию", channel: "pwa", mode: "agent", lane: "deep", expectedDomain: "chat" },
  { id: "17_host_read", text: "Прочитай файл host_read_file на хосте", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "host", role: "owner" },
  { id: "18_host_mutation", text: "Запиши файл host_write_file на хосте", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "host", role: "owner" },
  { id: "19_skill_import", text: "Импортируй skill из файла", channel: "pwa", mode: "agent", lane: "standard", expectedDomain: "documents" },
  { id: "20_parity", text: "Создай задачу позвонить клиенту", channel: "telegram", mode: "agent", lane: "standard", expectedDomain: "task" },
];

function actorFor(channel: "pwa" | "telegram", role: ActorContext["role"] = "owner"): ActorContext {
  return {
    tenantId: "baseline-tenant",
    userId: "baseline-owner",
    channel,
    conversationId: "baseline-conversation",
    role,
    scopes: role === "owner" ? ["*"] : ["chat:read", "chat:write", "tools:read", "tools:write", "memory:read", "runs:read", "runs:write", "artifacts:read", "artifacts:write"],
    timezone: "Europe/Moscow",
    traceId: `baseline-${channel}`,
  };
}

function noopTool(name: string): ToolSpec {
  return {
    name,
    version: "1.0.0",
    description: `baseline ${name}`,
    inputSchema: { type: "object", properties: {} },
    channels: ["pwa", "telegram", "mini_app", "api", "system", "cli", "cron"],
    scopes: ["tools:read", "tools:write"],
    risk: "low",
    sideEffect: "none",
    requiresApproval: false,
    idempotency: "optional",
    timeoutMs: 5_000,
    maxOutputBytes: 4_096,
    costClass: "free",
    async execute() {
      return { ok: true, value: {} };
    },
  };
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

function runScenario(scenario: GoldenScenario, iterations: number) {
  const actor = actorFor(scenario.channel, scenario.role ?? "owner");
  const input: DecisionInput = {
    tenantId: actor.tenantId,
    userId: actor.userId,
    channel: scenario.channel,
    sessionId: `baseline-${scenario.id}`,
    mode: scenario.mode,
    text: scenario.text,
    role: actor.role,
    capabilities: ["*"],
    now: "2026-12-26T12:00:00.000Z",
  };
  const latencies: number[] = [];
  let toolCount = 0;
  let promptBytes = 0;
  let approvalRequired = false;
  let domainMatch = false;
  let planToolCount = 0;
  let stableHash = "";
  let error: string | null = null;
  const router = new ModelRouter();
  const planBuilder = new PlanBuilder({ router });
  const policy = new PolicyEngine();
  const tokCounts: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    try {
      const core = buildDecisionPlan(input);
      const built = planBuilder.build({ actor, text: scenario.text, mode: scenario.mode, corePlan: core, availableTools: core.allowedTools, lane: scenario.lane, now: () => new Date("2026-12-26T12:00:00.000Z") });
      const registry = new ToolRegistry(core.allowedTools.map(noopTool));
      const visible = registry.advertise(actor, built.plan.trace.toolPacks, built.plan, built.plan.allowedTools);
      const probe = visible[0]?.name ?? built.plan.allowedTools[0];
      const decision = probe ? policy.evaluate(noopTool(probe), actor, { plan: built.plan }) : { allowed: true, needsApproval: false, reason: "no_tools" };
      toolCount = Math.max(toolCount, visible.length);
      promptBytes = Math.max(promptBytes, Buffer.byteLength(JSON.stringify(visible), "utf8"));
      approvalRequired = built.plan.approval.required;
      planToolCount = Math.max(planToolCount, built.plan.allowedTools.length);
      domainMatch = scenario.expectedDomain ? core.intent.domain === scenario.expectedDomain : true;
      stableHash = built.plan.planHash;
      tokCounts.push(estimateTokens(JSON.stringify({ text: scenario.text, tools: visible })));
      if (!decision.allowed && built.plan.allowedTools.length > 0) error = `${decision.code}:${decision.message}`;
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    latencies.push(performance.now() - start);
  }
  return {
    id: scenario.id,
    lane: scenario.lane,
    channel: scenario.channel,
    latencyP50Ms: Math.round(percentile(latencies, 50) * 100) / 100,
    latencyP95Ms: Math.round(percentile(latencies, 95) * 100) / 100,
    timeToFirstTokenMs: 0,
    inputTokens: tokCounts[0] ?? 0,
    outputTokens: 0,
    cacheTokens: 0,
    modelCalls: 0,
    toolCount,
    planToolCount,
    promptBytes,
    qualityScore: (domainMatch ? 0.7 : 0) + (error ? 0 : 0.3),
    approvalCount: approvalRequired ? 1 : 0,
    expectedApproval: scenario.expectedApproval === true,
    sideEffects: 0,
    errorRetries: 0,
    duplicateEffects: 0,
    planHashStable: stableHash.length === 64,
    error,
  };
}

function loadFile(file: string) {
  return JSON.parse(fs.readFileSync(file, "utf8")) as { scenarios: Array<Record<string, unknown>> };
}

function main(): void {
  const outIndex = process.argv.indexOf("--out");
  const baselineIndex = process.argv.indexOf("--baseline");
  const iterationsIndex = process.argv.indexOf("--iterations");
  const outPath = outIndex > 0 && process.argv[outIndex + 1] ? path.resolve(process.argv[outIndex + 1]) : path.resolve("evals/agent-baseline.json");
  const baselinePath = baselineIndex > 0 && process.argv[baselineIndex + 1] ? path.resolve(process.argv[baselineIndex + 1]) : null;
  const iterations = iterationsIndex > 0 && process.argv[iterationsIndex + 1] ? Math.max(1, Math.min(200, Number(process.argv[iterationsIndex + 1]))) : 20;
  const scenarios = SCENARIOS.map((scenario) => runScenario(scenario, iterations));
  const report = {
    generatedAt: new Date().toISOString(),
    version: 1,
    iterations,
    scenarios,
    summary: {
      count: scenarios.length,
      p50Ms: percentile(scenarios.map((item) => item.latencyP50Ms), 50),
      p95Ms: percentile(scenarios.map((item) => item.latencyP95Ms), 95),
      totalTokens: scenarios.reduce((sum, item) => sum + item.inputTokens + item.outputTokens, 0),
      qualityScore: scenarios.reduce((sum, item) => sum + item.qualityScore, 0) / scenarios.length,
      duplicateEffects: scenarios.reduce((sum, item) => sum + item.duplicateEffects, 0),
    },
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`agent-baseline: ${scenarios.length} scenarios, p95 ${report.summary.p95Ms.toFixed(2)}ms, quality ${report.summary.qualityScore.toFixed(2)} -> ${outPath}`);
  const failures: string[] = [];
  for (const scenario of scenarios) {
    if (scenario.error) failures.push(`${scenario.id}: error ${scenario.error}`);
    if (scenario.qualityScore < 0.7) failures.push(`${scenario.id}: low quality ${scenario.qualityScore}`);
    if (scenario.expectedApproval && scenario.approvalCount === 0) failures.push(`${scenario.id}: expected approval`);
  }
  if (baselinePath) {
    const baseline = loadFile(baselinePath);
    const byId = new Map(baseline.scenarios.map((item) => [String(item.id), item]));
    for (const scenario of scenarios) {
      const previous = byId.get(scenario.id);
      if (!previous) continue;
      const prevP95 = Number(previous.latencyP95Ms ?? 0);
      const prevTokens = Number(previous.inputTokens ?? 0) + Number(previous.outputTokens ?? 0);
      if (prevP95 > 0 && scenario.latencyP95Ms > Math.max(prevP95 * 1.1, prevP95 + 10)) failures.push(`${scenario.id}: p95 regression ${scenario.latencyP95Ms} > ${Math.max(prevP95 * 1.1, prevP95 + 10)}`);
      if (prevTokens > 0 && scenario.inputTokens + scenario.outputTokens > prevTokens * 1.1) failures.push(`${scenario.id}: token regression`);
      if (Number(previous.qualityScore ?? 0) > scenario.qualityScore) failures.push(`${scenario.id}: quality regression`);
    }
  }
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
}

main();
