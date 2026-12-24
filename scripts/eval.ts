/**
 * R-41: golden-dialogue eval harness for the secretary API (mock provider, no network).
 *
 * Usage: npx tsx scripts/eval.ts [--out evals/eval-report.json]
 * Reads evals/golden-dialogues.json, runs every scenario against an in-process
 * Temporary store + TurnWorker / Hono app with a deterministic mock provider and
 * writes a report with tokens, latency, tools, rights and addressing checks.
 * Exit code 1 when any scenario fails (CI gate).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { detectGrishaAddress } from "@griha/secretary-core";
import { createSecretaryRuntime } from "../apps/api/src/app/index.js";
import { resolveSecretaryConfig } from "../apps/api/src/app/config.js";
import { ProviderService } from "../apps/api/src/app/providers/service.js";
import { TurnWorker } from "../apps/api/src/app/turns/worker.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWNER_TG = "777000111";

interface MockTool {
  name: string;
  args: Record<string, unknown>;
}

interface Expect {
  replyIncludes?: string;
  promptIncludes?: string;
  promptExcludes?: string;
  tools?: string[];
  toolError?: string;
  taskTitle?: string;
  tasks?: number;
  reminders?: number;
  memoryIncludes?: string;
  maxOutputTokens?: number;
  providerCalls?: number;
  budgetExceeded?: boolean;
  status?: number;
  error?: string;
  expenses?: number;
  expenseAmount?: number;
  approvalRequired?: boolean;
}

interface Scenario {
  id: string;
  name: string;
  kind: "turn" | "unit" | "http" | "group" | "room";
  role?: "owner" | "employee" | "viewer";
  mode?: "chat" | "agent" | "auto";
  permissionMode?: "default" | "strict" | "auto_safe" | "readonly";
  user?: string;
  mockTool?: MockTool;
  assignment?: { title: string; instructions: string; allowedTools: string[] };
  dailyBudget?: number;
  preUsageTokens?: number;
  attachment?: { name: string; mime: string; text: string };
  request?: { method: string; path: string; body: Record<string, unknown> };
  room?: { title: string; visibility?: "members" | "space" };
  cases?: Array<Record<string, unknown>>;
  expect?: Expect;
}

interface ScenarioResult {
  id: string;
  name: string;
  ok: boolean;
  durationMs: number;
  tokens: number;
  costUsd: number;
  tools: string[];
  failures: string[];
  summary: string;
}

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

interface Harness {
  home: string;
  cleanup: () => void;
}

function makeHarness(scenario: Scenario): {
  harness: Harness;
  store: ReturnType<typeof openSecretaryStore>;
  owner: ReturnType<ReturnType<typeof openSecretaryStore>["ensureOwner"]>;
  actor: ReturnType<ReturnType<typeof openSecretaryStore>["ensureOwner"]>;
  providers: ProviderService;
  worker: TurnWorker;
  prompts: string[];
  counters: { providerCalls: number };
} {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `griha-eval-${scenario.id}-`));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const owner = store.ensureOwner(OWNER_TG, "Owner");
  const role = scenario.role ?? "owner";
  const actor = role === "owner" ? owner : store.createUser({ tenantId: owner.tenantId, telegramId: `77700${role.length}${scenario.id.length}`, displayName: scenario.id, role });
  if (role === "employee" && scenario.dailyBudget === undefined) store.setDailyTokenBudget(actor.id, 0);

  const prompts: string[] = [];
  const counters = { providerCalls: 0 };
  const fetchImpl: typeof fetch = async (_input, init) => {
    counters.providerCalls++;
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string; content?: unknown }> };
    prompts.push(JSON.stringify(body.messages ?? []));
    const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
    if (scenario.mockTool && !hasToolResult) {
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: `call_${scenario.id}`, function: { name: scenario.mockTool.name, arguments: JSON.stringify(scenario.mockTool.args) } }],
              },
            },
          ],
        },
        { usage: { prompt_tokens: 60, completion_tokens: 12 } },
      ]);
    }
    return sse([
      { choices: [{ delta: { content: `Mock-ответ: ${String(body.messages?.at(-1)?.content ?? "").slice(0, 120)}` } }] },
      { usage: { prompt_tokens: 50, completion_tokens: 20 } },
    ]);
  };
  const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 99), voiceDir: path.join(home, "voice") });
  const providers = new ProviderService(store, config, fetchImpl);
  providers.create(actor, { kind: "deepseek", apiKey: "sk-eval" });
  if (scenario.assignment && role === "employee") {
    store.createAssignment({
      tenantId: owner.tenantId,
      createdBy: owner.id,
      assigneeUserId: actor.id,
      title: scenario.assignment.title,
      instructions: scenario.assignment.instructions,
      allowedTools: scenario.assignment.allowedTools,
    });
  }
  if (scenario.dailyBudget !== undefined) store.setDailyTokenBudget(actor.id, scenario.dailyBudget);
  if (scenario.preUsageTokens) store.recordUsage({ tenantId: owner.tenantId, userId: actor.id, inputTokens: scenario.preUsageTokens, outputTokens: 0 });
  if (scenario.permissionMode) store.setPermissionMode(actor.id, scenario.permissionMode);
  const worker = new TurnWorker(store, providers);
  return {
    harness: {
      home,
      cleanup: () => {
        store.close();
        delete process.env.GRISH_AI_HOME;
        fs.rmSync(home, { recursive: true, force: true });
      },
    },
    store,
    owner,
    actor,
    providers,
    worker,
    prompts,
    counters,
  };
}

async function runTurn(scenario: Scenario): Promise<ScenarioResult> {
  const started = Date.now();
  const ctx = makeHarness(scenario);
  const failures: string[] = [];
  const expect = scenario.expect ?? {};
  const tools: string[] = [];
  try {
    const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.actor.id, channel: "pwa", title: scenario.id });
    let attachmentRef: { id: string; kind: string; mime: string; url: string; name: string; sizeBytes: number } | undefined;
    if (scenario.attachment) {
      const filePath = path.join(ctx.harness.home, scenario.attachment.name);
      fs.writeFileSync(filePath, scenario.attachment.text);
      const record = ctx.store.createAttachment({
        tenantId: ctx.owner.tenantId,
        userId: ctx.actor.id,
        name: scenario.attachment.name,
        mime: scenario.attachment.mime,
        kind: "text",
        sizeBytes: scenario.attachment.text.length,
        path: filePath,
        textContent: scenario.attachment.text,
      });
      attachmentRef = { id: record.id, kind: "text", mime: record.mime, url: `/api/app/attachments/${record.id}`, name: record.name, sizeBytes: record.sizeBytes };
    }
    const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.actor.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: `${scenario.id}-k`, ...(scenario.mode ? { mode: scenario.mode } : {}) }).turn;
    ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", authorId: ctx.actor.id, content: scenario.user ?? "", ...(attachmentRef ? { attachments: [attachmentRef] } : {}) });
    await ctx.worker.tick();
    // If the turn paused for an approval, approve it and continue (eval focuses on the outcome).
    const finished = ctx.store.getTurn(turn.id);
    if (finished?.status === "waiting_approval") {
      const approval = ctx.store.listApprovals(ctx.owner.tenantId, ctx.actor.id, "pending")[0];
      if (approval) {
        ctx.store.decideApproval(approval.id, ctx.owner.tenantId, ctx.actor.id, "approve", "eval", ctx.actor.id);
        await ctx.worker.tick();
      }
    }
    // listEvents after all ticks returns the full event history once (approval resume included).
    const allEvents = ctx.store.listEvents(turn.id, 0);
    for (const event of allEvents) {
      if (event.type === "tool.finished") tools.push(String(event.payload.name ?? ""));
    }
    const messages = ctx.store.listMessages(conv.id, { limit: 20 });
    const reply = [...messages].reverse().find((m) => m.role === "assistant")?.content ?? "";
    const usage = ctx.store.getUsageSummary(ctx.owner.tenantId, ctx.actor.id);
    const tokens = usage.today.totalTokens;
    const prompt = ctx.prompts.join("\n");

    const check = (condition: boolean, message: string) => {
      if (!condition) failures.push(message);
    };
    if (expect.replyIncludes) check(reply.includes(expect.replyIncludes), `reply should include "${expect.replyIncludes}" (got: ${reply.slice(0, 80)})`);
    if (expect.promptIncludes) check(prompt.includes(expect.promptIncludes), `prompt should include "${expect.promptIncludes}"`);
    if (expect.promptExcludes) check(!prompt.includes(expect.promptExcludes), `prompt must not include "${expect.promptExcludes}"`);
    if (expect.tools) check(JSON.stringify(tools) === JSON.stringify(expect.tools), `tools mismatch: expected ${JSON.stringify(expect.tools)}, got ${JSON.stringify(tools)}`);
    if (expect.toolError) {
      const toolEvent = allEvents.find((event) => event.type === "tool.finished");
      check(toolEvent?.payload.error === expect.toolError, `tool.finished.error should be ${expect.toolError}, got ${String(toolEvent?.payload.error)}`);
    }
    if (expect.tasks !== undefined) check(ctx.store.listTasks(ctx.owner.tenantId, ctx.actor.id).length === expect.tasks, `tasks count expected ${expect.tasks}, got ${ctx.store.listTasks(ctx.owner.tenantId, ctx.actor.id).length}`);
    if (expect.taskTitle) check(ctx.store.listTasks(ctx.owner.tenantId, ctx.actor.id).some((task) => task.title === expect.taskTitle), `task "${expect.taskTitle}" not created`);
    if (expect.reminders !== undefined) check(ctx.store.listReminders(ctx.owner.tenantId, ctx.actor.id).length === expect.reminders, `reminders count expected ${expect.reminders}`);
    if (expect.expenses !== undefined) {
      const expenses = ctx.store.listFinanceExpenses(ctx.owner.tenantId, ctx.actor.id, { scope: "personal" });
      check(expenses.length === expect.expenses, `expenses count expected ${expect.expenses}, got ${expenses.length}`);
      if (expect.expenseAmount !== undefined) {
        check(expenses.some((item) => Math.abs(item.amount - expect.expenseAmount!) < 0.001), `expense amount ${expect.expenseAmount} not found`);
      }
    }
    if (expect.approvalRequired !== undefined) {
      const sawApproval = allEvents.some((event) => event.type === "approval.required");
      check(sawApproval === expect.approvalRequired, `approval.required expected ${expect.approvalRequired}, got ${sawApproval}`);
    }
    if (expect.memoryIncludes) check(ctx.store.listMemory(ctx.owner.tenantId, ctx.actor.id).some((item) => item.text.includes(expect.memoryIncludes!)), `memory "${expect.memoryIncludes}" not saved`);
    if (expect.maxOutputTokens !== undefined) check(tokens <= expect.maxOutputTokens, `tokens ${tokens} exceed ${expect.maxOutputTokens}`);
    if (expect.providerCalls !== undefined) check(ctx.counters.providerCalls === expect.providerCalls, `provider calls expected ${expect.providerCalls}, got ${ctx.counters.providerCalls}`);
    if (expect.budgetExceeded !== undefined) {
      const done = allEvents.find((event) => event.type === "done");
      check(Boolean(done?.payload.budgetExceeded) === expect.budgetExceeded, `budgetExceeded expected ${expect.budgetExceeded}`);
    }
    return {
      id: scenario.id,
      name: scenario.name,
      ok: failures.length === 0,
      durationMs: Date.now() - started,
      tokens,
      costUsd: usage.today.costUsd,
      tools,
      failures,
      summary: reply.slice(0, 80),
    };
  } finally {
    ctx.harness.cleanup();
  }
}

function runUnit(scenario: Scenario): ScenarioResult {
  const started = Date.now();
  const failures: string[] = [];
  for (const item of scenario.cases ?? []) {
    const text = String(item.text ?? "");
    const result = detectGrishaAddress(text);
    if (typeof item.addressed === "boolean" && result.addressed !== item.addressed) failures.push(`"${text}": addressed expected ${item.addressed}, got ${result.addressed}`);
    if (typeof item.cleaned === "string" && result.cleaned !== item.cleaned) failures.push(`"${text}": cleaned expected "${item.cleaned}", got "${result.cleaned}"`);
  }
  return { id: scenario.id, name: scenario.name, ok: failures.length === 0, durationMs: Date.now() - started, tokens: 0, costUsd: 0, tools: [], failures, summary: `${scenario.cases?.length ?? 0} addressing cases` };
}

async function runHttp(scenario: Scenario): Promise<ScenarioResult> {
  const started = Date.now();
  const ctx = makeHarness(scenario);
  const failures: string[] = [];
  try {
    const app = new Hono().route("/api/app", createEvalRuntime(ctx.store, ctx.harness.home).routes);
    const session = ctx.store.createSession(ctx.actor.id);
    const req = scenario.request!;
    const res = await app.request(req.path, {
      method: req.method,
      headers: { Cookie: `griha_app_session=${session.token}`, "Content-Type": "application/json" },
      ...(req.method === "GET" ? {} : { body: JSON.stringify(req.body) }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    const expect = scenario.expect ?? {};
    if (expect.status !== undefined && res.status !== expect.status) failures.push(`status expected ${expect.status}, got ${res.status}`);
    if (expect.error && body.error !== expect.error) failures.push(`error expected ${expect.error}, got ${String(body.error)}`);
    return { id: scenario.id, name: scenario.name, ok: failures.length === 0, durationMs: Date.now() - started, tokens: 0, costUsd: 0, tools: [], failures, summary: `${req.method} ${req.path} → ${res.status}` };
  } finally {
    ctx.harness.cleanup();
  }
}

function createEvalRuntime(store: ReturnType<typeof openSecretaryStore>, home: string) {
  return createSecretaryRuntime({ store, config: resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 99), voiceDir: path.join(home, "voice") }) });
}

async function runRoom(scenario: Scenario): Promise<ScenarioResult> {
  const started = Date.now();
  const ctx = makeHarness(scenario);
  const failures: string[] = [];
  try {
    const runtime = createEvalRuntime(ctx.store, ctx.harness.home);
    const app = new Hono().route("/api/app", runtime.routes);
    const ownerCookie = `griha_app_session=${ctx.store.createSession(ctx.owner.id).token}`;
    const employee = ctx.store.createUser({ tenantId: ctx.owner.tenantId, telegramId: `eval-room-${scenario.id}`, displayName: "Room Employee", role: "employee" });
    const employeeCookie = `griha_app_session=${ctx.store.createSession(employee.id).token}`;
    const space = ctx.store.listSpacesForUser(ctx.owner.tenantId, ctx.owner.id)[0];
    if (!space) {
      failures.push("default space is not available");
      return { id: scenario.id, name: scenario.name, ok: false, durationMs: Date.now() - started, tokens: 0, costUsd: 0, tools: [], failures, summary: "room setup failed" };
    }
    const roomConfig = scenario.room ?? { title: scenario.id, visibility: "members" as const };
    const createRes = await app.request(`/api/app/spaces/${space.id}/rooms`, {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify(roomConfig),
    });
    const created = (await createRes.json().catch(() => ({}))) as { room?: { id?: string } };
    if (createRes.status !== 201 || !created.room?.id) {
      failures.push(`room create expected 201, got ${createRes.status}`);
      return { id: scenario.id, name: scenario.name, ok: false, durationMs: Date.now() - started, tokens: 0, costUsd: 0, tools: [], failures, summary: "room create failed" };
    }
    const roomId = created.room.id;
    for (const [index, item] of (scenario.cases ?? []).entries()) {
      const as = String(item.as ?? "owner");
      const cookie = as === "employee" ? employeeCookie : ownerCookie;
      const action = String(item.action ?? "read");
      const expectStatus = typeof item.expectStatus === "number" ? item.expectStatus : undefined;
      let res: Response;
      if (action === "add-member") {
        res = await app.request(`/api/app/rooms/${roomId}/members`, {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify({ userId: employee.id, role: String(item.role ?? "editor") }),
        });
      } else if (action === "post") {
        res = await app.request(`/api/app/rooms/${roomId}/messages`, {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json", "Idempotency-Key": `${scenario.id}-${index}` },
          body: JSON.stringify({ text: String(item.text ?? "Привет") }),
        });
      } else {
        res = await app.request(`/api/app/rooms/${roomId}/messages`, { method: "GET", headers: { Cookie: cookie } });
      }
      if (expectStatus !== undefined && res.status !== expectStatus) {
        failures.push(`case ${index + 1} (${as} ${action}): status expected ${expectStatus}, got ${res.status}`);
      }
    }
    return { id: scenario.id, name: scenario.name, ok: failures.length === 0, durationMs: Date.now() - started, tokens: 0, costUsd: 0, tools: [], failures, summary: `${scenario.cases?.length ?? 0} room steps` };
  } finally {
    ctx.harness.cleanup();
  }
}

async function runGroup(scenario: Scenario): Promise<ScenarioResult> {
  const started = Date.now();
  const ctx = makeHarness(scenario);
  const failures: string[] = [];
  try {
    const app = new Hono().route("/api/app", createEvalRuntime(ctx.store, ctx.harness.home).routes);
    const session = ctx.store.createSession(ctx.actor.id);
    const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.actor.id, channel: "pwa", kind: "group", aiMode: "mention_only", title: scenario.id });
    let i = 0;
    for (const item of scenario.cases ?? []) {
      i++;
      const res = await app.request(`/api/app/chat/${conv.id}/messages`, {
        method: "POST",
        headers: { Cookie: `griha_app_session=${session.token}`, "Content-Type": "application/json", "Idempotency-Key": `${scenario.id}-${i}` },
        body: JSON.stringify({ text: String(item.text ?? "") }),
      });
      const body = (await res.json().catch(() => ({}))) as { aiTriggered?: boolean };
      if (typeof item.aiTriggered === "boolean" && body.aiTriggered !== item.aiTriggered) {
        failures.push(`"${item.text}": aiTriggered expected ${item.aiTriggered}, got ${String(body.aiTriggered)}`);
      }
    }
    return { id: scenario.id, name: scenario.name, ok: failures.length === 0, durationMs: Date.now() - started, tokens: 0, costUsd: 0, tools: [], failures, summary: `${scenario.cases?.length ?? 0} group messages` };
  } finally {
    ctx.harness.cleanup();
  }
}

interface SuiteSpec {
  version: number;
  description?: string;
  scenarios: Scenario[];
}

function loadSuite(name: string): { suite: string; scenarios: Scenario[] } {
  const goldenPath = path.join(ROOT, "evals", "golden-dialogues.json");
  const suiteDir = path.join(ROOT, "evals", "suites");
  const load = (file: string): Scenario[] => {
    const spec = JSON.parse(fs.readFileSync(file, "utf8")) as SuiteSpec;
    if (!Array.isArray(spec.scenarios)) throw new Error(`invalid eval suite: ${file}`);
    return spec.scenarios;
  };
  if (name === "golden" || name === "all") {
    const scenarios = load(goldenPath);
    if (name === "golden") return { suite: "golden", scenarios };
    for (const file of fs.readdirSync(suiteDir).filter((entry) => entry.endsWith(".json")).sort()) {
      scenarios.push(...load(path.join(suiteDir, file)));
    }
    return { suite: "all", scenarios };
  }
  const file = path.join(suiteDir, `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`unknown eval suite: ${name}`);
  return { suite: name, scenarios: load(file) };
}

async function main(): Promise<void> {
  const outIndex = process.argv.indexOf("--out");
  const suiteIndex = process.argv.indexOf("--suite");
  const suiteName = suiteIndex > 0 && process.argv[suiteIndex + 1] ? process.argv[suiteIndex + 1]! : "golden";
  const outPath = outIndex > 0 && process.argv[outIndex + 1] ? path.resolve(process.argv[outIndex + 1]) : path.join(ROOT, "evals", "eval-report.json");
  const loaded = loadSuite(suiteName);
  const startedAt = Date.now();
  const results: ScenarioResult[] = [];
  for (const scenario of loaded.scenarios) {
    let result: ScenarioResult;
    if (scenario.kind === "turn") result = await runTurn(scenario);
    else if (scenario.kind === "unit") result = runUnit(scenario);
    else if (scenario.kind === "http") result = await runHttp(scenario);
    else if (scenario.kind === "room") result = await runRoom(scenario);
    else result = await runGroup(scenario);
    results.push(result);
    console.log(`${result.ok ? "PASS" : "FAIL"}  ${result.id.padEnd(34)} ${String(result.tokens).padStart(5)} tok ${String(result.durationMs).padStart(5)} ms  ${result.summary}`);
    for (const failure of result.failures) console.log(`      - ${failure}`);
  }
  const failed = results.filter((result) => !result.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    suite: loaded.suite,
    durationMs: Date.now() - startedAt,
    scenarios: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    totalTokens: results.reduce((sum, result) => sum + result.tokens, 0),
    totalCostUsd: Math.round(results.reduce((sum, result) => sum + result.costUsd, 0) * 1e6) / 1e6,
    results,
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\neval[${loaded.suite}]: ${report.passed}/${report.scenarios} passed, ${report.totalTokens} tokens, $${report.totalCostUsd}`);
  if (loaded.suite !== "golden" && loaded.suite !== "all" && report.scenarios === 0) {
    console.error("eval: suite has no scenarios");
    process.exit(1);
  }
  if (loaded.suite === "golden" && report.scenarios < 10) {
    console.error("eval: expected at least 10 scenarios");
    process.exit(1);
  }
  if (loaded.suite === "all" && report.scenarios < 14) {
    console.error("eval: expected at least 14 scenarios in all suites");
    process.exit(1);
  }
  if (failed.length > 0) process.exit(1);
}

void main();
