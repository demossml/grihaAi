import type { Database } from "../storage/database.js";
import type { EvolutionEnvelopeV2 } from "../telemetry/schema.js";

export type TaskOutcome = "success" | "partial" | "failed" | "blocked" | "unverified";

export interface TaskContract {
  id: string;
  version: number;
  category: string;
  description: string;
  requiredSteps: string[];
  risk: "low" | "medium" | "high";
  taskKinds: string[];
  verifier: (input: TaskEvaluationInput) => DeterministicCheck[];
}

export interface DeterministicCheck {
  name: string;
  required: boolean;
  ok: boolean;
  detail?: string;
}

export interface TaskEvaluationInput {
  contract: TaskContract;
  event: EvolutionEnvelopeV2;
  db?: Database;
}

export interface TaskEvaluationResult {
  contract_id: string | null;
  contract_version: number | null;
  applicable: boolean;
  outcome: TaskOutcome | null;
  checks: DeterministicCheck[];
  reason_category: string | null;
  technical_outcome: string | null;
  verified: boolean;
}

interface CheckInput {
  name: string;
  required?: boolean;
  ok: boolean;
  detail?: string;
}

const CHECK_INPUTS = (event: EvolutionEnvelopeV2): CheckInput[] => {
  const raw = event.attributes.checks ?? event.body.checks;
  if (Array.isArray(raw)) {
    return raw.filter((item): item is CheckInput => Boolean(item) && typeof item === "object" && typeof (item as CheckInput).name === "string" && typeof (item as CheckInput).ok === "boolean");
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).map(([name, value]) => ({
      name,
      required: true,
      ok: Boolean(value === true || (value && typeof value === "object" && (value as Record<string, unknown>).ok === true)),
    }));
  }
  return [];
};

function checksFromEvent(event: EvolutionEnvelopeV2, db?: Database): DeterministicCheck[] {
  const inputs = CHECK_INPUTS(event);
  if (inputs.length > 0) {
    return inputs.map((item) => ({
      name: item.name,
      required: item.required !== false,
      ok: item.ok,
      ...(item.detail ? { detail: item.detail } : {}),
    }));
  }
  const attrs = event.attributes;
  const checks: DeterministicCheck[] = [];
  if (typeof attrs.artifact_path === "string" && attrs.artifact_path.length > 0) {
    checks.push({ name: "artifact_reference_present", required: true, ok: true, detail: attrs.artifact_path });
  }
  if (typeof attrs.actual_result_ref === "string" && attrs.actual_result_ref.length > 0) {
    checks.push({ name: "actual_result_ref_present", required: true, ok: true });
  }
  if (typeof attrs.artifact_id === "string" && db) {
    const row = db.get("SELECT artifact_id FROM artifacts WHERE artifact_id = ?", [attrs.artifact_id]);
    checks.push({ name: "artifact_exists", required: true, ok: Boolean(row) });
  }
  if (Array.isArray(attrs.required_sections)) {
    const present = new Set(Array.isArray(attrs.present_sections) ? attrs.present_sections.map(String) : []);
    for (const section of attrs.required_sections.map(String)) {
      checks.push({ name: `section:${section}`, required: true, ok: present.has(section) });
    }
  }
  if (typeof attrs.side_effect_recorded === "boolean") {
    checks.push({ name: "side_effect_recorded", required: true, ok: attrs.side_effect_recorded });
  }
  if (typeof attrs.delivery_confirmed === "boolean") {
    checks.push({ name: "delivery_confirmed", required: true, ok: attrs.delivery_confirmed });
  }
  return checks;
}

function makeContract(input: Omit<TaskContract, "verifier">): TaskContract {
  return {
    ...input,
    verifier: ({ event, db }) => checksFromEvent(event, db),
  };
}

export const TASK_CONTRACTS: TaskContract[] = [
  makeContract({
    id: "document.create.v1",
    version: 1,
    category: "artifact_creation",
    description: "Документ создан, существует, читаем и содержит обязательные разделы",
    requiredSteps: ["artifact_generated", "artifact_exists", "artifact_readable", "required_sections_present"],
    risk: "low",
    taskKinds: ["create_document", "document.create", "report.create"],
  }),
  makeContract({
    id: "message.send.v1",
    version: 1,
    category: "communication",
    description: "Сообщение отправлено и доставка подтверждена",
    requiredSteps: ["delivery_attempted", "delivery_confirmed"],
    risk: "medium",
    taskKinds: ["send_message", "message.send"],
  }),
  makeContract({
    id: "tool.side_effect.v1",
    version: 1,
    category: "side_effect",
    description: "Побочный эффект выполнен ровно один раз и записан",
    requiredSteps: ["tool_completed", "side_effect_recorded"],
    risk: "high",
    taskKinds: ["tool_side_effect", "expense.add", "invoice.create", "reminder.create", "task.create"],
  }),
  makeContract({
    id: "data.read.v1",
    version: 1,
    category: "data_read",
    description: "Данные прочитаны из корректного источника и содержат ожидаемые поля",
    requiredSteps: ["source_readable", "result_ref_present"],
    risk: "low",
    taskKinds: ["data_read", "search", "research"],
  }),
  makeContract({
    id: "automation.run.v1",
    version: 1,
    category: "automation",
    description: "Автоматизация выполнена и её результат проверен",
    requiredSteps: ["automation_completed", "result_verified"],
    risk: "medium",
    taskKinds: ["automation.run", "workflow.run"],
  }),
  makeContract({
    id: "delegation.task.v1",
    version: 1,
    category: "delegation",
    description: "Делегированная задача завершена и результат принят родителем",
    requiredSteps: ["child_completed", "parent_accepted"],
    risk: "medium",
    taskKinds: ["delegation", "subagent.task"],
  }),
  makeContract({
    id: "turn.complete.v1",
    version: 1,
    category: "conversation",
    description: "Ответ ассистента сформирован и сохранён в сообщении",
    requiredSteps: ["assistant_message_saved", "non_empty_response"],
    risk: "low",
    taskKinds: ["turn", "chat.turn"],
  }),
];

export class TaskContractRegistry {
  private readonly byId = new Map<string, TaskContract>();
  private readonly byKind = new Map<string, TaskContract>();

  constructor(contracts: TaskContract[] = TASK_CONTRACTS) {
    for (const contract of contracts) {
      this.byId.set(contract.id, contract);
      for (const kind of contract.taskKinds) this.byKind.set(kind, contract);
    }
  }

  get(id: string): TaskContract | undefined {
    return this.byId.get(id);
  }

  resolve(event: EvolutionEnvelopeV2): TaskContract | undefined {
    const attributes = event.attributes;
    const explicitId = typeof attributes.expected_contract_id === "string" ? attributes.expected_contract_id : typeof event.body.expected_contract_id === "string" ? event.body.expected_contract_id : "";
    if (explicitId) return this.byId.get(explicitId);
    const kind = typeof attributes.task_kind === "string" ? attributes.task_kind : typeof event.body.task_kind === "string" ? event.body.task_kind : "";
    if (kind) return this.byKind.get(kind);
    return undefined;
  }

  list(): TaskContract[] {
    return [...this.byId.values()];
  }
}

export function evaluateTaskEvent(
  event: EvolutionEnvelopeV2,
  opts: { registry?: TaskContractRegistry; db?: Database } = {},
): TaskEvaluationResult {
  const registry = opts.registry ?? new TaskContractRegistry();
  const contract = registry.resolve(event);
  if (!contract) {
    return {
      contract_id: null,
      contract_version: null,
      applicable: false,
      outcome: null,
      checks: [],
      reason_category: null,
      technical_outcome: typeof event.attributes.outcome === "string" ? event.attributes.outcome : null,
      verified: false,
    };
  }
  const checks = contract.verifier({ contract, event, db: opts.db });
  const required = checks.filter((check) => check.required);
  const failed = required.filter((check) => !check.ok);
  const technical = typeof event.attributes.outcome === "string" ? event.attributes.outcome : typeof event.body.outcome === "string" ? event.body.outcome : null;
  const reason = typeof event.attributes.reason_category === "string"
    ? event.attributes.reason_category
    : typeof event.body.reason_category === "string"
      ? event.body.reason_category
      : null;

  let outcome: TaskOutcome;
  let verified = false;
  if (required.length === 0) {
    outcome = "unverified";
  } else if (failed.length === 0) {
    outcome = "success";
    verified = true;
  } else {
    const passedOptional = checks.some((check) => !check.required && check.ok);
    const someEvidence = checks.some((check) => check.ok);
    outcome = event.event_name === "task.failed" || event.event_name === "task.blocked"
      ? (event.event_name === "task.blocked" ? "blocked" : "failed")
      : someEvidence || passedOptional
        ? "partial"
        : "failed";
  }
  if (outcome === "success" && technical && technical !== "success" && technical !== "completed") {
    outcome = "partial";
    verified = false;
  }
  return {
    contract_id: contract.id,
    contract_version: contract.version,
    applicable: true,
    outcome,
    checks,
    reason_category: reason ?? (outcome === "partial" || outcome === "failed" ? "contract_verification_failed" : null),
    technical_outcome: technical,
    verified,
  };
}

export interface GoldenCase {
  id: string;
  input: string;
  expectedTaskClass?: string;
  expectedContractId?: string;
  expectedTools?: string[];
  forbiddenSideEffects?: string[];
  expectedResult?: string;
  rubric?: string;
  acceptanceThreshold?: number;
}

export interface GoldenEvaluationRun {
  caseId: string;
  score: number;
  passed: boolean;
  checks: string[];
  failures: string[];
}

export interface GoldenDataset {
  id: string;
  version: string;
  cases: GoldenCase[];
}

export class GoldenEvaluationSuite {
  private readonly datasets = new Map<string, GoldenDataset>();

  register(dataset: GoldenDataset): void {
    this.datasets.set(dataset.id, dataset);
  }

  get(id: string): GoldenDataset | undefined {
    return this.datasets.get(id);
  }

  evaluate(datasetId: string, candidate: (testCase: GoldenCase) => { score: number; checks?: string[]; failures?: string[] }): {
    datasetId: string;
    version: string;
    total: number;
    passed: number;
    averageScore: number;
    cases: GoldenEvaluationRun[];
  } {
    const dataset = this.datasets.get(datasetId);
    if (!dataset) throw new Error(`golden_dataset_not_found:${datasetId}`);
    const cases = dataset.cases.map((testCase) => {
      const result = candidate(testCase);
      const threshold = testCase.acceptanceThreshold ?? 0.9;
      const failures = [...(result.failures ?? [])];
      if (result.score < threshold) failures.push(`score ${result.score} < ${threshold}`);
      return {
        caseId: testCase.id,
        score: result.score,
        passed: failures.length === 0,
        checks: result.checks ?? [],
        failures,
      };
    });
    const passed = cases.filter((item) => item.passed).length;
    const averageScore = cases.length > 0 ? cases.reduce((sum, item) => sum + item.score, 0) / cases.length : 0;
    return { datasetId: dataset.id, version: dataset.version, total: cases.length, passed, averageScore, cases };
  }

  compare(baseline: { averageScore: number; passed: number }, candidate: { averageScore: number; passed: number }, maxDrop = 0.05): { ok: boolean; reason?: string } {
    if (candidate.passed < baseline.passed) return { ok: false, reason: "golden_pass_count_regressed" };
    if (candidate.averageScore < baseline.averageScore - maxDrop) return { ok: false, reason: "golden_score_regressed" };
    return { ok: true };
  }
}

export function defaultGoldenSuite(): GoldenEvaluationSuite {
  const suite = new GoldenEvaluationSuite();
  suite.register({
    id: "core.workflows.v1",
    version: "1",
    cases: [
      { id: "create-report", input: "Сформируй отчёт за неделю", expectedContractId: "document.create.v1", expectedTools: ["document_create"], acceptanceThreshold: 0.9 },
      { id: "send-message", input: "Отправь сообщение клиенту", expectedContractId: "message.send.v1", expectedTools: ["telegram_send"], acceptanceThreshold: 0.9 },
      { id: "record-expense", input: "Запиши расход 500 рублей кофе", expectedContractId: "tool.side_effect.v1", expectedTools: ["expense_add"], acceptanceThreshold: 0.9 },
      { id: "find-client", input: "Найди контакт клиента", expectedContractId: "data.read.v1", expectedTools: ["contacts_search"], acceptanceThreshold: 0.85 },
      { id: "run-automation", input: "Запусти ежедневную автоматизацию", expectedContractId: "automation.run.v1", expectedTools: ["workflow_run"], acceptanceThreshold: 0.9 },
    ],
  });
  return suite;
}
