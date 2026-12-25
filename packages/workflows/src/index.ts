export type WorkflowRunStatus =
  | "queued"
  | "running"
  | "waiting_input"
  | "waiting_signal"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export type WorkflowStepStatus = "queued" | "running" | "done" | "failed";

export interface WorkflowStepDefinition {
  id: string;
  kind: "tool" | "wait_signal" | "delay" | "approval" | "branch";
  tool?: string;
  delayMs?: number;
  approvalAction?: string;
  /** For branch: why/condition; false skips the next step. */
  when?: string;
  /** For wait_signal: signal name that resumes the workflow. */
  signal?: string;
  /** Static args; string values like "$input.month" are resolved from run input. */
  args?: Record<string, unknown>;
  saveAs?: string;
  retry?: number;
}

export interface WorkflowDefinition {
  name: string;
  title: string;
  description: string;
  /** Only read-only/safe tools are allowed in v1 workflow definitions. */
  steps: WorkflowStepDefinition[];
}

export interface WorkflowRunInput {
  [key: string]: unknown;
}

export interface WorkflowState {
  [saveAs: string]: unknown;
}

export interface ResolvedWorkflowStep {
  id: string;
  kind: "tool" | "wait_signal" | "delay" | "approval" | "branch";
  tool?: string;
  signal?: string;
  delayMs?: number;
  approvalAction?: string;
  when?: string;
  args: Record<string, unknown>;
  saveAs?: string;
  retry?: number;
}

/**
 * Built-in workflows. v1 intentionally restricts steps to read-only tools; any
 * side-effecting tool requires an explicit approval flow and is not executed
 * by the background workflow runner.
 */
export const WORKFLOW_DEFINITIONS: readonly WorkflowDefinition[] = [
  {
    name: "coffee_sales_report",
    title: "Отчёт продаж 6.7 Coffee",
    description: "Собрать рейтинг продавцов за период (read-only).",
    steps: [
      {
        id: "sales",
        kind: "tool",
        tool: "coffee_sales_sellers",
        args: { storeUuid: "$input.storeUuid", month: "$input.month" },
        saveAs: "sales",
      },
    ],
  },
  {
    name: "knowledge_brief",
    title: "Поиск по базе знаний",
    description: "Найти документы по запросу в базе знаний.",
    steps: [
      {
        id: "search",
        kind: "tool",
        tool: "knowledge_search",
        args: { query: "$input.query", limit: "$input.limit" },
        saveAs: "knowledge",
      },
    ],
  },
  {
    name: "knowledge_brief_confirm",
    title: "Поиск по знаниям с подтверждением",
    description: "Найти документы, дождаться сигнала confirm и вернуть результат.",
    steps: [
      {
        id: "search",
        kind: "tool",
        tool: "knowledge_search",
        args: { query: "$input.query", limit: "$input.limit" },
        saveAs: "knowledge",
        retry: 1,
      },
      { id: "confirm", kind: "wait_signal", signal: "confirm" },
    ],
  },
  {
    name: "task_overview",
    title: "Обзор задач",
    description: "Получить список текущих задач.",
    steps: [{ id: "tasks", kind: "tool", tool: "task_list", args: { status: "$input.status" }, saveAs: "tasks" }],
  },
  {
    name: "task_overview_confirm",
    title: "Обзор задач с подтверждением",
    description: "Получить список задач, дождаться подтверждения владельца и завершить workflow.",
    steps: [
      { id: "tasks", kind: "tool", tool: "task_list", args: { status: "$input.status" }, saveAs: "tasks" },
      { id: "approve", kind: "approval", approvalAction: "workflow:task_overview_confirm" },
    ],
  },
  {
    name: "self_reflection",
    title: "Разбор ошибок с подтверждением",
    description: "Собрать открытые ошибки Evolution, дождаться подтверждения владельца и вернуть результат для разбора.",
    steps: [
      { id: "errors", kind: "tool", tool: "evolution_list_errors", args: { limit: "$input.limit" }, saveAs: "errors" },
      { id: "approve", kind: "approval", approvalAction: "workflow:self_reflection" },
    ],
  },
];

export function getWorkflowDefinition(name: string): WorkflowDefinition | undefined {
  return WORKFLOW_DEFINITIONS.find((definition) => definition.name === name);
}

function resolveValue(value: unknown, input: WorkflowRunInput): unknown {
  if (typeof value === "string" && value.startsWith("$input.")) {
    return input[value.slice("$input.".length)];
  }
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, input));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const resolved = resolveValue(nested, input);
      if (resolved !== undefined) out[key] = resolved;
    }
    return out;
  }
  return value;
}

export function resolveWorkflowSteps(definition: WorkflowDefinition, input: WorkflowRunInput): ResolvedWorkflowStep[] {
  return definition.steps.map((step) => ({
    id: step.id,
    kind: step.kind,
    ...(step.tool ? { tool: step.tool } : {}),
    ...(step.signal ? { signal: step.signal } : {}),
    ...(step.delayMs !== undefined ? { delayMs: Math.min(86_400_000, Math.max(1, Math.floor(step.delayMs))) } : {}),
    ...(step.approvalAction ? { approvalAction: step.approvalAction } : {}),
    ...(step.when ? { when: step.when } : {}),
    args: (resolveValue(step.args ?? {}, input) as Record<string, unknown>) ?? {},
    ...(step.saveAs ? { saveAs: step.saveAs } : {}),
    ...(step.retry ? { retry: Math.min(5, Math.max(1, Math.floor(step.retry))) } : {}),
  }));
}

export const SAFE_WORKFLOW_TOOLS: Readonly<Record<string, true>> = {
  "task_list": true,
  "memory_search": true,
  "knowledge_list": true,
  "knowledge_search": true,
  "knowledge_read": true,
  "coffee_sales_sellers": true,
  "coffee_timesheet_get": true,
  "coffee_timesheet_periods": true,
  "coffee_timesheet_status": true,
  "evolution_list_errors": true,
  "evolution_logs_query": true,
};

export function isSafeWorkflowTool(name: string): boolean {
  return SAFE_WORKFLOW_TOOLS[name] === true;
}

export * from "./cron.js";
