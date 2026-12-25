import fs from "node:fs";
import path from "node:path";
import type { ProviderConfig, ProviderKind } from "@griha/secretary-core";
import { createProviderAdapter, estimateCostUsd, type ChatMessage } from "@griha/providers";
import { parseBenchmarkJsonl, runBenchmark, type BenchmarkCase, type BenchmarkGeneration } from "../apps/api/src/app/evals/benchmark.js";

interface CliArgs {
  casesPath: string;
  outPath: string;
  live: boolean;
  maxCases: number;
  maxBudgetUsd: number;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    casesPath: "evals/quality/cases.jsonl",
    outPath: "evals/quality-report.json",
    live: false,
    maxCases: 0,
    maxBudgetUsd: Number(process.env.GRIHA_EVAL_MAX_BUDGET_USD ?? "5"),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--cases") out.casesPath = argv[++i] ?? out.casesPath;
    else if (arg === "--out") out.outPath = argv[++i] ?? out.outPath;
    else if (arg === "--live") out.live = true;
    else if (arg === "--max-cases") out.maxCases = Number(argv[++i] ?? "0");
    else if (arg === "--max-budget") out.maxBudgetUsd = Number(argv[++i] ?? "5");
  }
  return out;
}

function mockGenerate(testCase: BenchmarkCase): BenchmarkGeneration {
  const lastUser = [...testCase.messages].reverse().find((message) => message.role === "user")?.content ?? "";
  const mustInclude = testCase.expected?.mustInclude?.join(" ") ?? "";
  const tools = testCase.expected?.tools ?? [];
  return {
    text: `${mustInclude} ${lastUser}`.trim(),
    toolCalls: tools,
    inputTokens: Math.ceil(lastUser.length / 4),
    outputTokens: Math.ceil((mustInclude.length + 1) / 4),
    costUsd: 0,
  };
}

async function liveGenerate(testCase: BenchmarkCase): Promise<BenchmarkGeneration> {
  const kind = (process.env.GRIHA_EVAL_PROVIDER_KIND ?? "deepseek") as ProviderKind;
  const model = process.env.GRIHA_EVAL_MODEL?.trim() || "deepseek-flash";
  const apiKey = process.env.GRIHA_EVAL_API_KEY?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || "";
  if (!apiKey) throw new Error("GRIHA_EVAL_API_KEY or DEEPSEEK_API_KEY is required for --live");
  const config: ProviderConfig = {
    id: "eval-quality",
    tenantId: "eval",
    userId: "eval",
    kind,
    ...(process.env.GRIHA_EVAL_BASE_URL ? { baseUrl: process.env.GRIHA_EVAL_BASE_URL } : {}),
    models: { main: model },
    enabled: true,
  };
  const adapter = createProviderAdapter(config);
  const messages: ChatMessage[] = testCase.messages.map((message) => ({ role: message.role, content: message.content }));
  let text = "";
  let inputTokens = 0;
  let outputTokens = 0;
  const toolCalls: string[] = [];
  for await (const chunk of adapter.chat({
    config,
    apiKey,
    model,
    messages,
    maxTokens: Number(process.env.GRIHA_EVAL_MAX_TOKENS ?? "600"),
    timeoutMs: Number(process.env.GRIHA_EVAL_TIMEOUT_MS ?? "60000"),
  })) {
    if (chunk.type === "text" && chunk.text) text += chunk.text;
    else if (chunk.type === "tool_call" && chunk.toolCall) toolCalls.push(chunk.toolCall.name);
    else if (chunk.type === "usage" && chunk.usage) {
      inputTokens += chunk.usage.inputTokens ?? 0;
      outputTokens += chunk.usage.outputTokens ?? 0;
    }
  }
  return { text, toolCalls, inputTokens, outputTokens, costUsd: estimateCostUsd(model, { inputTokens, outputTokens, cacheHitTokens: 0 }) };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const raw = fs.readFileSync(path.resolve(args.casesPath), "utf8");
  const cases = parseBenchmarkJsonl(raw);
  const result = await runBenchmark({
    cases,
    generate: args.live ? liveGenerate : async (testCase) => mockGenerate(testCase),
    ...(args.maxCases > 0 ? { maxCases: args.maxCases } : {}),
    ...(Number.isFinite(args.maxBudgetUsd) && args.maxBudgetUsd > 0 ? { maxBudgetUsd: args.maxBudgetUsd } : {}),
  });
  const report = {
    generatedAt: new Date().toISOString(),
    mode: args.live ? "live" : "mock",
    commitSha: process.env.GITHUB_SHA?.trim() || null,
    model: args.live ? process.env.GRIHA_EVAL_MODEL?.trim() || "deepseek-flash" : "mock",
    abortedByBudget: result.abortedByBudget,
    metrics: result.metrics,
    results: result.results,
  };
  fs.mkdirSync(path.dirname(path.resolve(args.outPath)), { recursive: true });
  fs.writeFileSync(path.resolve(args.outPath), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ out: args.outPath, passRate: result.metrics.passRate, total: result.metrics.total, costUsd: result.metrics.costUsd }, null, 0));
  if (result.metrics.total > 0 && result.metrics.passRate < Number(process.env.GRIHA_EVAL_MIN_PASS_RATE ?? "1")) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
