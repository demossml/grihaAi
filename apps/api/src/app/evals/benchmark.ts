export interface BenchmarkExpectation {
  mustInclude?: string[];
  mustNotInclude?: string[];
  tools?: string[];
  minChars?: number;
  maxChars?: number;
}

export interface BenchmarkCase {
  id: string;
  category: string;
  mode?: "chat" | "agent";
  messages: Array<{ role: "user" | "system" | "assistant"; content: string }>;
  expected?: BenchmarkExpectation;
  rubric?: string;
}

export interface BenchmarkGeneration {
  text: string;
  toolCalls?: string[];
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface BenchmarkCaseResult {
  caseId: string;
  category: string;
  status: "passed" | "failed" | "error";
  score: number;
  issues: string[];
  text: string;
  toolCalls: string[];
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

export interface BenchmarkMetrics {
  total: number;
  passed: number;
  failed: number;
  errors: number;
  passRate: number;
  wellFormedRate: number;
  avgScore: number;
  toolSuccessRate: number | null;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  byCategory: Record<string, { total: number; passed: number; passRate: number; avgScore: number }>;
}

export class BenchmarkParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenchmarkParseError";
  }
}

function validateCase(value: unknown, lineNumber: number): BenchmarkCase {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new BenchmarkParseError(`line ${lineNumber}: case must be an object`);
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const category = typeof record.category === "string" ? record.category.trim() : "";
  if (!id || !category) throw new BenchmarkParseError(`line ${lineNumber}: id and category are required`);
  if (!Array.isArray(record.messages) || record.messages.length === 0) throw new BenchmarkParseError(`line ${lineNumber}: messages must be non-empty`);
  const messages: Array<{ role: "user" | "system" | "assistant"; content: string }> = record.messages.map((message, index) => {
    if (!message || typeof message !== "object") throw new BenchmarkParseError(`line ${lineNumber}: messages[${index}] invalid`);
    const item = message as Record<string, unknown>;
    if (item.role !== "user" && item.role !== "system" && item.role !== "assistant") throw new BenchmarkParseError(`line ${lineNumber}: messages[${index}].role invalid`);
    if (typeof item.content !== "string") throw new BenchmarkParseError(`line ${lineNumber}: messages[${index}].content invalid`);
    return { role: item.role === "assistant" ? "assistant" : item.role === "system" ? "system" : "user", content: item.content };
  });
  const expectedRaw = record.expected && typeof record.expected === "object" && !Array.isArray(record.expected) ? (record.expected as Record<string, unknown>) : {};
  const expected: BenchmarkExpectation = {};
  if (Array.isArray(expectedRaw.mustInclude)) expected.mustInclude = expectedRaw.mustInclude.filter((item): item is string => typeof item === "string");
  if (Array.isArray(expectedRaw.mustNotInclude)) expected.mustNotInclude = expectedRaw.mustNotInclude.filter((item): item is string => typeof item === "string");
  if (Array.isArray(expectedRaw.tools)) expected.tools = expectedRaw.tools.filter((item): item is string => typeof item === "string");
  if (typeof expectedRaw.minChars === "number") expected.minChars = expectedRaw.minChars;
  if (typeof expectedRaw.maxChars === "number") expected.maxChars = expectedRaw.maxChars;
  return {
    id,
    category,
    ...(record.mode === "chat" || record.mode === "agent" ? { mode: record.mode } : {}),
    messages,
    ...(Object.keys(expected).length > 0 ? { expected } : {}),
    ...(typeof record.rubric === "string" ? { rubric: record.rubric } : {}),
  };
}

export function parseBenchmarkJsonl(raw: string): BenchmarkCase[] {
  const cases: BenchmarkCase[] = [];
  const seen = new Set<string>();
  raw.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new BenchmarkParseError(`line ${index + 1}: invalid JSON`);
    }
    const item = validateCase(parsed, index + 1);
    if (seen.has(item.id)) throw new BenchmarkParseError(`line ${index + 1}: duplicate case id ${item.id}`);
    seen.add(item.id);
    cases.push(item);
  });
  return cases;
}

export function evaluateBenchmarkText(testCase: BenchmarkCase, generation: BenchmarkGeneration): BenchmarkCaseResult {
  const issues: string[] = [];
  const expected = testCase.expected ?? {};
  const text = generation.text ?? "";
  if (expected.mustInclude) {
    for (const phrase of expected.mustInclude) {
      if (!text.toLowerCase().includes(phrase.toLowerCase())) issues.push(`missing:${phrase}`);
    }
  }
  if (expected.mustNotInclude) {
    for (const phrase of expected.mustNotInclude) {
      if (text.toLowerCase().includes(phrase.toLowerCase())) issues.push(`forbidden:${phrase}`);
    }
  }
  if (expected.tools) {
    const called = new Set(generation.toolCalls ?? []);
    for (const tool of expected.tools) {
      if (!called.has(tool)) issues.push(`missing_tool:${tool}`);
    }
  }
  if (expected.minChars !== undefined && text.length < expected.minChars) issues.push(`too_short:${text.length}`);
  if (expected.maxChars !== undefined && text.length > expected.maxChars) issues.push(`too_long:${text.length}`);
  const passed = issues.length === 0 && text.trim().length > 0;
  const score = passed ? 1 : Math.max(0, 1 - issues.length * 0.25);
  return {
    caseId: testCase.id,
    category: testCase.category,
    status: passed ? "passed" : "failed",
    score,
    issues,
    text,
    toolCalls: generation.toolCalls ?? [],
    costUsd: generation.costUsd ?? 0,
    inputTokens: generation.inputTokens ?? 0,
    outputTokens: generation.outputTokens ?? 0,
  };
}

export function computeBenchmarkMetrics(results: BenchmarkCaseResult[]): BenchmarkMetrics {
  const total = results.length;
  const passed = results.filter((item) => item.status === "passed").length;
  const failed = results.filter((item) => item.status === "failed").length;
  const errors = results.filter((item) => item.status === "error").length;
  const toolCases = results.filter((item) => item.toolCalls.length > 0 || item.issues.some((issue) => issue.startsWith("missing_tool:")));
  const toolPassed = toolCases.filter((item) => !item.issues.some((issue) => issue.startsWith("missing_tool:"))).length;
  const categories = new Map<string, { total: number; passed: number; score: number }>();
  for (const result of results) {
    const entry = categories.get(result.category) ?? { total: 0, passed: 0, score: 0 };
    entry.total += 1;
    if (result.status === "passed") entry.passed += 1;
    entry.score += result.score;
    categories.set(result.category, entry);
  }
  const byCategory: BenchmarkMetrics["byCategory"] = {};
  for (const [category, entry] of categories) {
    byCategory[category] = {
      total: entry.total,
      passed: entry.passed,
      passRate: entry.total > 0 ? entry.passed / entry.total : 0,
      avgScore: entry.total > 0 ? entry.score / entry.total : 0,
    };
  }
  return {
    total,
    passed,
    failed,
    errors,
    passRate: total > 0 ? passed / total : 0,
    wellFormedRate: total > 0 ? (total - errors) / total : 0,
    avgScore: total > 0 ? results.reduce((sum, item) => sum + item.score, 0) / total : 0,
    toolSuccessRate: toolCases.length > 0 ? toolPassed / toolCases.length : null,
    costUsd: results.reduce((sum, item) => sum + item.costUsd, 0),
    inputTokens: results.reduce((sum, item) => sum + item.inputTokens, 0),
    outputTokens: results.reduce((sum, item) => sum + item.outputTokens, 0),
    byCategory,
  };
}

export async function runBenchmark(input: {
  cases: BenchmarkCase[];
  generate: (testCase: BenchmarkCase) => Promise<BenchmarkGeneration>;
  maxCases?: number;
  maxBudgetUsd?: number;
}): Promise<{ results: BenchmarkCaseResult[]; metrics: BenchmarkMetrics; abortedByBudget: boolean }> {
  const limit = input.maxCases && input.maxCases > 0 ? Math.min(input.cases.length, Math.floor(input.maxCases)) : input.cases.length;
  const results: BenchmarkCaseResult[] = [];
  let abortedByBudget = false;
  for (const testCase of input.cases.slice(0, limit)) {
    if (input.maxBudgetUsd !== undefined && results.reduce((sum, item) => sum + item.costUsd, 0) >= input.maxBudgetUsd) {
      abortedByBudget = true;
      break;
    }
    try {
      const generation = await input.generate(testCase);
      results.push(evaluateBenchmarkText(testCase, generation));
    } catch (error) {
      results.push({
        caseId: testCase.id,
        category: testCase.category,
        status: "error",
        score: 0,
        issues: [error instanceof Error ? error.message : "generation_failed"],
        text: "",
        toolCalls: [],
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      });
    }
  }
  return { results, metrics: computeBenchmarkMetrics(results), abortedByBudget };
}

export interface PairwiseOutcome {
  baselineWins: number;
  candidateWins: number;
  ties: number;
  candidateWinRate: number;
  total: number;
}

export function summarizePairwise(outcomes: Array<"baseline" | "candidate" | "tie">): PairwiseOutcome {
  const baselineWins = outcomes.filter((item) => item === "baseline").length;
  const candidateWins = outcomes.filter((item) => item === "candidate").length;
  const ties = outcomes.filter((item) => item === "tie").length;
  const total = outcomes.length;
  return { baselineWins, candidateWins, ties, candidateWinRate: total > 0 ? candidateWins / total : 0, total };
}
