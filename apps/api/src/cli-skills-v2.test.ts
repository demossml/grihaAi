import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, AppSecretVault, type SecretaryStore } from "@griha/secretary-data";
import { buildBwrapInvocation, buildSeatbeltProfile, defaultSandboxPolicy } from "@griha/runtime";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { SkillSandboxExecutor } from "./app/cli-skills/executor.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

// V4-42: именованные константы таймаутов с запасом (без магических 4000/1200).
const SLOW_ENDPOINT_DELAY_MS = 1200;
const CODE_TIMEOUT_MS = 1000;
const CODE_SLEEP_MS = CODE_TIMEOUT_MS * 4;

interface MockState {
  hits: Record<string, number>;
  writes: number;
  cancels: number;
  orders: Map<string, { id: string; amount: number }>;
  orderSeq: number;
}

interface MockApi {
  baseUrl: string;
  state: MockState;
  close: () => Promise<void>;
}

async function startMockApi(): Promise<MockApi> {
  const state: MockState = { hits: {}, writes: 0, cancels: 0, orders: new Map(), orderSeq: 0 };
  const readBody = (req: http.IncomingMessage): Promise<string> => new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const requestPath = url.pathname;
    const auth = req.headers.authorization;
    const apiKey = req.headers["x-api-key"];
    const bodyText = await readBody(req);
    const jsonResponse = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (requestPath === "/header-items") {
      state.hits.header_items = (state.hits.header_items ?? 0) + 1;
      if (apiKey !== "test-secret") return jsonResponse(401, { error: "unauthorized" });
      return jsonResponse(200, { items: [{ id: "h1" }], header: true });
    }
    if (!requestPath.startsWith("/rpc/tools") && auth !== "Bearer test-secret") {
      return jsonResponse(401, { error: "unauthorized" });
    }
    if (requestPath === "/items") {
      state.hits.get_items = (state.hits.get_items ?? 0) + 1;
      return jsonResponse(200, { items: [{ id: 1, name: "Coffee", store: url.searchParams.get("store") }] });
    }
    if (requestPath === "/bad") {
      state.hits.bad = (state.hits.bad ?? 0) + 1;
      return jsonResponse(200, { unexpected: true });
    }
    if (requestPath === "/big") {
      state.hits.big = (state.hits.big ?? 0) + 1;
      return jsonResponse(200, { data: "x".repeat(5000) });
    }
    if (requestPath === "/slow") {
      state.hits.slow = (state.hits.slow ?? 0) + 1;
      await new Promise((resolve) => setTimeout(resolve, SLOW_ENDPOINT_DELAY_MS));
      return jsonResponse(200, { items: [] });
    }
    if (requestPath === "/periods") {
      state.hits.periods = (state.hits.periods ?? 0) + 1;
      return jsonResponse(200, { items: [{ month: "2026-01" }, { month: "2026-02" }, { month: "2026-03" }] });
    }
    if (requestPath === "/sales") {
      state.hits.sales = (state.hits.sales ?? 0) + 1;
      const month = url.searchParams.get("month") ?? "unknown";
      return jsonResponse(200, { month, items: [{ month, total: 10 }] });
    }
    if (requestPath === "/orders" && req.method === "POST") {
      state.hits.create_order = (state.hits.create_order ?? 0) + 1;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyText || "{}") as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      const key = String(parsed.idempotency_key ?? "");
      const existing = state.orders.get(key);
      if (existing) return jsonResponse(200, { id: existing.id, idempotency_key: key, duplicate: true });
      state.orderSeq += 1;
      state.writes += 1;
      const order = { id: `ord_${state.orderSeq}`, amount: Number(parsed.amount ?? 0) };
      state.orders.set(key, order);
      return jsonResponse(201, { id: order.id, idempotency_key: key });
    }
    const cancelMatch = /^\/orders\/([^/]+)\/cancel$/.exec(requestPath);
    if (cancelMatch && req.method === "POST") {
      state.hits.cancel_order = (state.hits.cancel_order ?? 0) + 1;
      state.cancels += 1;
      return jsonResponse(200, { ok: true, cancelled: decodeURIComponent(cancelMatch[1]!) });
    }
    if (requestPath === "/api/items") {
      state.hits.shop_items = (state.hits.shop_items ?? 0) + 1;
      return jsonResponse(200, { items: [{ id: "shop-1" }] });
    }
    if (requestPath === "/rpc/tools/list_tickets" && req.method === "GET") {
      state.hits.mcp_list = (state.hits.mcp_list ?? 0) + 1;
      return jsonResponse(200, { items: [{ id: "t1" }] });
    }
    if (requestPath === "/rpc/tools/create_ticket" && req.method === "POST") {
      state.hits.mcp_create = (state.hits.mcp_create ?? 0) + 1;
      state.writes += 1;
      return jsonResponse(201, { id: `ticket_${state.writes}` });
    }
    if (requestPath === "/api/agent/v1/sales/sellers") {
      state.hits.coffee_sales = (state.hits.coffee_sales ?? 0) + 1;
      return jsonResponse(200, { storeUuid: url.searchParams.get("storeUuid"), sellers: [{ name: "Anna", sales: 5 }] });
    }
    if (requestPath === "/api/agent/v1/timesheet/periods") {
      state.hits.coffee_periods = (state.hits.coffee_periods ?? 0) + 1;
      return jsonResponse(200, { items: [{ period: "2026-01" }] });
    }
    return jsonResponse(404, { error: "not_found", path: requestPath });
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock server address unavailable");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
    close: async () => {
      const closed = Promise.withResolvers<void>();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      await closed.promise;
    },
  };
}

interface TestEnv {
  home: string;
  store: SecretaryStore;
  vault: AppSecretVault;
  owner: { id: string; tenantId: string; telegramId?: string; role: string };
  manager: CliSkillManager;
  mock: MockApi;
  cleanup: () => Promise<void>;
}

async function setup(options: { executor?: SkillSandboxExecutor; codeLimits?: Record<string, number>; now?: () => Date } = {}): Promise<TestEnv> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-v2-"));
  const prevHome = process.env.GRISH_AI_HOME;
  const prevSandboxMode = process.env.GRIHA_SKILL_SANDBOX;
  const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
  process.env.GRISH_AI_HOME = home;
  // CLI-03: tests run skills without a real sandbox backend; opt in explicitly.
  process.env.GRIHA_SKILL_SANDBOX = "shadow";
  process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // V4-05/D15: shadow→host только с явным opt-in
  const mock = await startMockApi();
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const owner = store.ensureOwner("777001001", "Skills Owner");
  const vault = new AppSecretVault(store, Buffer.alloc(32, 21));
  const manager = new CliSkillManager(store, vault, {
    root: path.join(home, "cli-skills"),
    artifactsRoot: path.join(home, "artifacts", "skills"),
    testMode: true,
    testBaseUrl: mock.baseUrl,
    ...(options.executor ? { executor: options.executor } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  if (options.codeLimits) {
    // Code-mode limits are read from env; set them for this isolated file process.
    if (options.codeLimits.maxOutputBytes) process.env.GRIHA_SKILL_CODE_MAX_OUTPUT_BYTES = String(options.codeLimits.maxOutputBytes);
  }
  const cleanup = async () => {
    store.close();
    await mock.close();
    if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
    else process.env.GRISH_AI_HOME = prevHome;
    if (prevSandboxMode === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
    else process.env.GRIHA_SKILL_SANDBOX = prevSandboxMode;
    if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
    else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
    fs.rmSync(home, { recursive: true, force: true });
  };
  return { home, store, vault, owner, manager, mock, cleanup };
}

function saveVaultSecret(env: TestEnv, name: string, host: string, value = "test-secret") {
  env.vault.save({ tenantId: env.owner.tenantId, userId: env.owner.id, name, value, host });
}

async function activateSkill(env: TestEnv, name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const created = env.manager.create({ tenantId: env.owner.tenantId, userId: env.owner.id, ...input } as Parameters<CliSkillManager["create"]>[0]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const tested = await env.manager.test(env.owner.tenantId, env.owner.id, name);
  assert.equal(tested.ok, true, JSON.stringify(tested));
  const activated = env.manager.activate(env.owner.tenantId, env.owner.id, name, undefined, { userRole: "owner" });
  assert.equal(activated.ok, true, JSON.stringify(activated));
  return created;
}

const readItemsSchema = {
  type: "object",
  properties: { store: { type: "string" } },
  additionalProperties: true,
};
const itemsOutputSchema = {
  type: "object",
  properties: { items: { type: "array" } },
  required: ["items"],
};

describe("self-authored CLI skills v2", () => {
  it("runs the full lifecycle draft → test → activate → run → supersede → rollback → prune → delete with scopes and secret hygiene", async () => {
    const env = await setup();
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      const operations = [
        { id: "get_items", method: "GET" as const, path: "/items", summary: "List items", input_schema: readItemsSchema, output_schema: itemsOutputSchema },
        { id: "bad", method: "GET" as const, path: "/bad", input_schema: { type: "object" }, output_schema: itemsOutputSchema },
        { id: "big", method: "GET" as const, path: "/big", input_schema: { type: "object" }, output_schema: {} },
      ];
      const created = env.manager.create({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "demo-api",
        displayName: "Demo API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations,
        limits: { max_output_bytes: 1024 },
      }) as { ok: boolean; version: string; status: string; skill: { package_dir: string } };
      assert.equal(created.ok, true);
      assert.equal(created.version, "1.0.0");
      assert.equal(created.status, "draft");
      const packageDir = created.skill.package_dir;
      assert.equal(fs.existsSync(path.join(packageDir, "tool.yaml")), true);
      // CLI-09 (W2-09): drafts are visible in list before activation.
      assert.equal((env.manager.list(env.owner.tenantId, { userId: env.owner.id }) as { count: number }).count, 1);
      const notActive = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "demo-api", operation: "get_items" });
      assert.equal(notActive.ok, false);
      assert.equal(notActive.errorCode, "skill-not-found");
      const untestedActivate = env.manager.activate(env.owner.tenantId, env.owner.id, "demo-api");
      assert.equal(untestedActivate.ok, false);
      assert.equal(untestedActivate.errorCode, "skill-not-tested");

      const tested = (await env.manager.test(env.owner.tenantId, env.owner.id, "demo-api")) as {
        ok: boolean;
        report: { checks: Record<string, { passed: boolean; sandbox?: { enforcement: string } }>; sandbox: { enforcement: string; backend: string } };
      };
      assert.equal(tested.ok, true, JSON.stringify(tested));
      assert.equal(tested.report.checks.package_hash?.passed, true);
      assert.ok(["full", "partial"].includes(tested.report.sandbox.enforcement));
      assert.equal(env.manager.activate(env.owner.tenantId, env.owner.id, "demo-api", undefined, { userRole: "owner" }).ok, true);

      // Short catalog has no full schemas; show loads them lazily.
      const listed = env.manager.list(env.owner.tenantId, { userId: env.owner.id }) as { count: number; skills: Array<{ skill_name: string; operations: Array<Record<string, unknown>> }> };
      assert.equal(listed.count, 1);
      const opSummary = listed.skills[0]!.operations[0]!;
      assert.equal("input_schema" in opSummary, false);
      assert.equal("output_schema" in opSummary, false);
      const shown = env.manager.show(env.owner.tenantId, "demo-api") as { manifest: { operations: Array<{ id: string; input_schema?: unknown }> }; skill_md: string };
      assert.ok(shown.manifest.operations.find((op) => op.id === "get_items")?.input_schema);
      assert.match(shown.skill_md, /CLI skill `demo-api`/);

      const run = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "demo-api", operation: "get_items", params: { store: "42" } });
      assert.equal(run.ok, true, JSON.stringify(run));
      assert.equal(run.status, 200);
      assert.equal((run.body as { items: Array<{ store?: string }> }).items[0]?.store, "42");
      assert.ok(run.executionId);
      assert.ok(run.sandbox && typeof run.sandbox === "object");
      assert.equal(env.mock.state.hits.get_items, 1);
      const execution = env.manager.executionDetails(env.owner.tenantId, String(run.executionId)) as { status: string; log: Array<{ state: string; connector: string }> };
      assert.equal(execution.status, "completed");
      assert.equal(execution.log[0]?.connector, "demo-api");
      assert.equal(execution.log[0]?.state, "applied");

      const invalidInput = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "demo-api", operation: "get_items", params: { store: 123 } });
      assert.equal(invalidInput.ok, false);
      assert.equal(invalidInput.errorCode, "validation-error");
      const invalidOutput = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "demo-api", operation: "bad" });
      assert.equal(invalidOutput.ok, false);
      assert.equal(invalidOutput.errorCode, "invalid-skill-output");
      const tooBig = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "demo-api", operation: "big" });
      assert.equal(tooBig.ok, false);
      assert.equal(tooBig.errorCode, "output-limit");

      // Missing secret is a clean failure.
      await activateSkill(env, "no-secret", {
        name: "no-secret",
        displayName: "No Secret",
        baseUrl: "https://api.example.com",
        secretRef: "secret:MISSING_KEY",
        operations: [operations[0]!],
      });
      const missingSecret = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "no-secret", operation: "get_items" });
      assert.equal(missingSecret.ok, false);
      assert.equal(missingSecret.errorCode, "skill-secret-missing");

      // No secret leakage in package files, logs or audit.
      const packageText = fs.readdirSync(packageDir, { recursive: true }).filter((entry): entry is string => typeof entry === "string").map((entry) => {
        const full = path.join(packageDir, entry);
        return fs.statSync(full).isFile() ? fs.readFileSync(full, "utf8") : "";
      }).join("\n");
      assert.equal(packageText.includes("test-secret"), false);
      const logText = JSON.stringify(env.store.listCliSkillExecutionLog(String(run.executionId)));
      assert.equal(logText.includes("test-secret"), false);
      const audit = env.store.listAudit({ tenantId: env.owner.tenantId, limit: 200 });
      assert.equal(JSON.stringify(audit).includes("test-secret"), false);
      const actions = audit.map((entry) => entry.action);
      assert.ok(actions.includes("skill.draft.created"));
      assert.ok(actions.includes("skill.test.passed"));
      assert.ok(actions.includes("skill.activated"));
      assert.ok(actions.includes("skill.run.completed"));

      // Version supersede/rollback/prune.
      env.manager.create({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "demo-api",
        displayName: "Demo API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations,
        limits: { max_output_bytes: 1024 },
      });
      assert.equal((await env.manager.test(env.owner.tenantId, env.owner.id, "demo-api")).ok, true);
      assert.equal(env.manager.activate(env.owner.tenantId, env.owner.id, "demo-api", undefined, { userRole: "owner" }).ok, true);
      const versions = env.manager.versions(env.owner.tenantId, "demo-api") as { versions: Array<{ version: string; status: string }> };
      assert.equal(versions.versions.find((version) => version.version === "1.0.1")?.status, "active");
      assert.equal(versions.versions.find((version) => version.version === "1.0.0")?.status, "superseded");
      const rolled = env.manager.rollback(env.owner.tenantId, env.owner.id, "demo-api", "1.0.0", { userRole: "owner" });
      assert.equal(rolled.ok, true);
      assert.equal(String(env.store.getActiveCliSkill(env.owner.tenantId, "demo-api")?.version), "1.0.0");
      assert.ok(env.store.listAudit({ tenantId: env.owner.tenantId, action: "skill.rolled_back", limit: 10 }).length > 0);

      const pruned = env.manager.prune(env.owner.tenantId, env.owner.id, { keepSuperseded: 0 }) as { ok: boolean; pruned_versions: Array<{ version: string }>; removed_paths: string[] };
      assert.equal(pruned.ok, true);
      assert.ok(pruned.pruned_versions.some((entry) => entry.version === "1.0.1"));
      assert.ok(pruned.removed_paths.length >= 1);
      assert.equal(env.store.listCliSkillVersions(env.owner.tenantId, "demo-api").some((row) => row.version === "1.0.1"), false);

      // Scopes: user-scoped skill is only visible to that user; workspace scope needs workspaceId.
      await activateSkill(env, "user-skill", {
        name: "user-skill",
        displayName: "User Skill",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [operations[0]!],
        scopeType: "user",
        scopeId: env.owner.id,
      });
      await activateSkill(env, "workspace-skill", {
        name: "workspace-skill",
        displayName: "Workspace Skill",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [operations[0]!],
        scopeType: "workspace",
        scopeId: "ws-1",
      });
      const ownerList = env.manager.list(env.owner.tenantId, { userId: env.owner.id, workspaceId: "ws-1" }) as { skills: Array<{ skill_name: string }> };
      assert.ok(ownerList.skills.some((skill) => skill.skill_name === "user-skill"));
      assert.ok(ownerList.skills.some((skill) => skill.skill_name === "workspace-skill"));
      const otherList = env.manager.list(env.owner.tenantId, { userId: "other-user" }) as { skills: Array<{ skill_name: string }> };
      assert.equal(otherList.skills.some((skill) => skill.skill_name === "user-skill"), false);
      assert.equal(otherList.skills.some((skill) => skill.skill_name === "workspace-skill"), false);
      const outOfScope = await env.manager.run({ tenantId: env.owner.tenantId, userId: "other-user", name: "user-skill", operation: "get_items" });
      assert.equal(outOfScope.ok, false);
      assert.equal(outOfScope.errorCode, "policy-denied");

      // Delete requires admin and cleans package dirs.
      const forbiddenDelete = env.manager.delete(env.owner.tenantId, env.owner.id, "demo-api", { userRole: "member" });
      assert.equal(forbiddenDelete.ok, false);
      const deleted = env.manager.delete(env.owner.tenantId, env.owner.id, "demo-api", { userRole: "owner" });
      assert.equal(deleted.ok, true);
      assert.equal(env.store.getActiveCliSkill(env.owner.tenantId, "demo-api"), null);
      assert.equal(fs.existsSync(path.join(env.home, "cli-skills", env.owner.tenantId, "demo-api")), false);
      assert.ok(env.store.listAudit({ tenantId: env.owner.tenantId, action: "skill.deleted", limit: 10 }).length > 0);
      const createdAgain = env.manager.create({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "demo-api",
        displayName: "Demo API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations,
      });
      assert.equal(createdAgain.ok, true);
    } finally {
      await env.cleanup();
    }
  });

  it("pauses write operations for approval, executes once on approve, supports reject, idempotency and rollback", async () => {
    const env = await setup();
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      const operations = [
        { id: "get_items", method: "GET" as const, path: "/items", input_schema: readItemsSchema, output_schema: itemsOutputSchema },
        {
          id: "create_order",
          method: "POST" as const,
          path: "/orders",
          input_schema: { type: "object", properties: { idempotency_key: { type: "string" }, amount: { type: "number" } }, required: ["idempotency_key", "amount"] },
          output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
          revert_ref: "cancel_order",
        },
        {
          id: "cancel_order",
          method: "POST" as const,
          path: "/orders/{id}/cancel",
          input_schema: { type: "object", properties: { id: { type: "string" }, idempotency_key: { type: "string" } }, required: ["id"] },
          output_schema: {},
        },
      ];
      await activateSkill(env, "orders-api", {
        name: "orders-api",
        displayName: "Orders API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations,
      });

      const missingKey = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-api", operation: "create_order", params: { amount: 5 } });
      assert.equal(missingKey.ok, false);
      assert.equal(missingKey.errorCode, "validation-error");

      const paused = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-api", operation: "create_order", params: { idempotency_key: "idem-1", amount: 5 } });
      assert.equal(paused.ok, false);
      assert.equal(paused.error, "approval-required");
      assert.equal(paused.status, "paused");
      const executionId = String(paused.executionId);
      assert.ok(executionId);
      assert.equal(env.mock.state.writes, 0);
      const executionPaused = env.manager.executionDetails(env.owner.tenantId, executionId) as { status: string; approvals: Array<{ status: string }> };
      assert.equal(executionPaused.status, "paused");
      assert.equal(executionPaused.approvals[0]?.status, "pending");

      const approved = await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId });
      assert.equal(approved.ok, true, JSON.stringify(approved));
      assert.equal(env.mock.state.writes, 1);
      assert.equal(env.mock.state.hits.create_order, 1);
      const approvedBody = approved.body as { id: string };
      assert.equal(approvedBody.id, "ord_1");
      const executionDone = env.manager.executionDetails(env.owner.tenantId, executionId) as { status: string; approvals: Array<{ status: string }>; log: Array<{ state: string }> };
      assert.equal(executionDone.status, "completed");
      assert.equal(executionDone.approvals[0]?.status, "consumed");
      assert.equal(executionDone.log[0]?.state, "applied");
      const approvedAgain = await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId });
      assert.equal(approvedAgain.ok, false);
      assert.equal(env.mock.state.writes, 1);

      const idempotent = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-api", operation: "create_order", params: { idempotency_key: "idem-1", amount: 5 } });
      assert.equal(idempotent.ok, true);
      assert.equal(idempotent.idempotent, true);
      assert.equal(env.mock.state.writes, 1);
      const conflict = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-api", operation: "create_order", params: { idempotency_key: "idem-1", amount: 99 } });
      assert.equal(conflict.ok, false);
      assert.equal(conflict.errorCode, "idempotency-conflict");

      const paused2 = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-api", operation: "create_order", params: { idempotency_key: "idem-2", amount: 8 } });
      assert.equal(paused2.status, "paused");
      const rejected = await env.manager.rejectExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: String(paused2.executionId) });
      assert.equal(rejected.ok, false);
      assert.equal(rejected.status, "rejected");
      assert.equal(env.mock.state.writes, 1);
      assert.equal((env.manager.executionDetails(env.owner.tenantId, String(paused2.executionId)) as { status: string }).status, "rejected");

      const rollback = await env.manager.rollbackExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId });
      assert.equal(rollback.ok, true, JSON.stringify(rollback));
      const reverted = rollback.reverted as Array<{ revert: string; ok: boolean }>;
      assert.equal(reverted[0]?.revert, "cancel_order");
      assert.equal(reverted[0]?.ok, true);
      assert.equal(env.mock.state.cancels, 1);
      const executionRolledBack = env.manager.executionDetails(env.owner.tenantId, executionId) as { status: string; log: Array<{ state: string; method: string }> };
      assert.equal(executionRolledBack.status, "rolled_back");
      assert.ok(executionRolledBack.log.some((entry) => entry.method === "cancel_order"));
      assert.equal(executionRolledBack.log.some((entry) => entry.method === "create_order" && entry.state === "reverted"), true);
    } finally {
      await env.cleanup();
    }
  });

  it("executes code-mode programs with lazy discovery, parallel calls, snippets and limits in one sandbox run", async () => {
    const env = await setup();
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      await activateSkill(env, "looper", {
        name: "looper",
        displayName: "Looper",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [
          { id: "periods", method: "GET", path: "/periods", input_schema: { type: "object" }, output_schema: { type: "object", properties: { items: { type: "array" } }, required: ["items"] } },
          { id: "sales", method: "GET", path: "/sales", input_schema: { type: "object", properties: { month: { type: "string" } }, required: ["month"] }, output_schema: { type: "object", properties: { month: { type: "string" }, items: { type: "array" } }, required: ["month", "items"] } },
        ],
      });

      const code = `async () => {
        const found = await skills.search("sales");
        const desc = await skills.describe("looper.sales");
        const periods = await skills.looper.periods({});
        const results = await Promise.all(periods.body.items.map((p) => skills.looper.sales({ month: p.month })));
        return {
          months: results.map((r) => r.body.month).sort(),
          total: results.reduce((acc, r) => acc + r.body.items.length, 0),
          hasOperation: desc.operation.id,
          searchMatches: found.matches.filter((m) => m.operation === "sales").length,
        };
      }`;
      const result = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code });
      assert.equal(result.ok, true, JSON.stringify(result));
      const value = result.result as { months: string[]; total: number; hasOperation: string; searchMatches: number };
      assert.deepEqual(value.months, ["2026-01", "2026-02", "2026-03"]);
      assert.equal(value.total, 3);
      assert.equal(value.hasOperation, "sales");
      assert.ok(value.searchMatches >= 1);
      assert.equal(env.mock.state.hits.periods, 1);
      assert.equal(env.mock.state.hits.sales, 3);
      const execution = env.manager.executionDetails(env.owner.tenantId, String(result.executionId)) as { kind: string; status: string; log: Array<{ connector: string; method: string; state: string }> };
      assert.equal(execution.kind, "code");
      assert.equal(execution.status, "completed");
      assert.equal(execution.log.length, 4);
      assert.ok(execution.log.every((entry) => entry.state === "applied"));

      // Snippets: save, list and run.
      const saved = env.manager.saveSnippet({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "january-sales",
        description: "Sales for January",
        code: `async () => { const r = await skills.looper.sales({ month: "2026-01" }); return { month: r.body.month, count: r.body.items.length }; }`,
        connectors: ["looper"],
      });
      assert.equal(saved.ok, true);
      const snippets = env.manager.listSnippets(env.owner.tenantId) as { count: number; snippets: Array<{ name: string }> };
      assert.equal(snippets.count, 1);
      assert.equal(snippets.snippets[0]?.name, "january-sales");
      const snippetRun = await env.manager.runSnippet({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "january-sales" });
      assert.equal(snippetRun.ok, true, JSON.stringify(snippetRun));
      assert.deepEqual(snippetRun.result, { month: "2026-01", count: 1 });
      const nested = await env.manager.runCode({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        code: `async () => await skills.run("january-sales", {})`,
      });
      assert.equal(nested.ok, true, JSON.stringify(nested));
      assert.deepEqual((nested.result as { value: unknown }).value, { month: "2026-01", count: 1 });

      // Output limit saves the full result as an artifact and returns a structured error.
      const huge = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code: `async () => "x".repeat(300000)` });
      assert.equal(huge.ok, false);
      assert.equal(huge.errorCode, "output-limit");
      assert.ok(huge.artifact);
      const details = env.manager.executionDetails(env.owner.tenantId, String(huge.executionId)) as { status: string; errorCode: string; resultArtifactId?: string };
      assert.equal(details.status, "error");
      assert.equal(details.errorCode, "output-limit");
      assert.ok(details.resultArtifactId);

      // Code-mode timeout kills the child process group and reports a structured failure.
      const timedOut = await env.manager.runCode({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        timeoutMs: CODE_TIMEOUT_MS,
        code: `async () => { await new Promise((resolve) => setTimeout(resolve, ${CODE_SLEEP_MS})); return 1; }`,
      });
      assert.equal(timedOut.ok, false);
      assert.equal(timedOut.errorCode, "timeout");
    } finally {
      await env.cleanup();
    }
  });

  it("pauses code-mode write calls, replays prior read/step entries without duplicates and detects replay divergence", async () => {
    const env = await setup();
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      await activateSkill(env, "writer", {
        name: "writer",
        displayName: "Writer",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [
          { id: "get_items", method: "GET", path: "/items", input_schema: { type: "object" }, output_schema: itemsOutputSchema },
          {
            id: "create_order",
            method: "POST",
            path: "/orders",
            input_schema: { type: "object", properties: { idempotency_key: { type: "string" }, amount: { type: "number" } }, required: ["idempotency_key", "amount"] },
            output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
            revert_ref: "cancel_order",
          },
          {
            id: "cancel_order",
            method: "POST",
            path: "/orders/{id}/cancel",
            input_schema: { type: "object", properties: { id: { type: "string" }, idempotency_key: { type: "string" } }, required: ["id"] },
            output_schema: {},
          },
        ],
      });

      const program = (idempotencyKey: string) => `async () => {
        const items = await skills.writer.get_items({ store: "s1" });
        const stamp = await skills.step("stamp", () => 12345);
        const order = await skills.writer.create_order({ idempotency_key: "${idempotencyKey}", amount: 7 });
        return { itemsCount: items.body.items.length, stamp, orderId: order.body.id, ok: order.ok };
      }`;
      const paused = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code: program("prog-1") });
      assert.equal(paused.ok, false);
      assert.equal(paused.status, "paused");
      const executionId = String(paused.executionId);
      assert.equal(env.mock.state.hits.get_items, 1);
      assert.equal(env.mock.state.writes, 0);
      const pausedDetails = env.manager.executionDetails(env.owner.tenantId, executionId) as { log: Array<{ seq: number; connector: string; method: string; state: string }> };
      assert.deepEqual(pausedDetails.log.map((entry) => `${entry.seq}:${entry.connector}.${entry.method}:${entry.state}`), [
        "1:writer.get_items:applied",
        "2:__step.stamp:applied",
        "3:writer.create_order:pending",
      ]);

      const approved = await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId });
      assert.equal(approved.ok, true, JSON.stringify(approved));
      assert.equal(env.mock.state.hits.get_items, 1, "read call must be replayed from the durable log");
      assert.equal(env.mock.state.writes, 1);
      assert.deepEqual(approved.result, { itemsCount: 1, stamp: 12345, orderId: "ord_1", ok: true });
      assert.equal(approved.replayed, true);
      const doneDetails = env.manager.executionDetails(env.owner.tenantId, executionId) as { status: string; log: Array<{ seq: number; state: string; result?: unknown }> };
      assert.equal(doneDetails.status, "completed");
      assert.equal(doneDetails.log.every((entry) => entry.state === "applied"), true);

      // Reject a second code-mode write without executing side effects.
      const paused2 = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code: program("prog-2") });
      assert.equal(paused2.status, "paused");
      const rejected = await env.manager.rejectExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: String(paused2.executionId) });
      assert.equal(rejected.status, "rejected");
      assert.equal(env.mock.state.writes, 1);

      // Replay divergence: mutate the recorded read before approval; no write executes.
      const paused3 = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code: program("prog-3") });
      const executionId3 = String(paused3.executionId);
      env.store.createCliSkillExecutionLog({
        executionId: executionId3,
        seq: 1,
        connector: "writer",
        method: "get_items",
        argsJson: JSON.stringify({ store: "different" }),
        argsHash: "deadbeef",
        state: "applied",
        resultJson: JSON.stringify({ ok: true, status: 200, body: { items: [] } }),
      });
      const divergent = await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: executionId3 });
      assert.equal(divergent.ok, false);
      assert.equal(divergent.errorCode, "replay-divergence");
      assert.equal(env.mock.state.writes, 1);

      // Rollback of the first code-mode execution calls the revert operation.
      const rollback = await env.manager.rollbackExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId });
      assert.equal(rollback.ok, true, JSON.stringify(rollback));
      assert.equal(env.mock.state.cancels, 1);
      assert.equal((rollback.reverted as Array<{ revert: string }>)[0]?.revert, "cancel_order");
    } finally {
      await env.cleanup();
    }
  });

  it("enforces fail-closed sandbox mode, reports partial shadow enforcement honestly and isolates child env", async () => {
    const strict = new SkillSandboxExecutor({ mode: "enforce", backend: "host" });
    assert.equal(strict.sandboxMode(), "enforce");
    const dummyDir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-strict-"));
    try {
      fs.writeFileSync(path.join(dummyDir, "run.mjs"), "console.log(JSON.stringify({ok:true}))");
      const result = await strict.runPackageCommand({
        packageDir: dummyDir,
        entrypoint: path.join(dummyDir, "run.mjs"),
        args: [],
        limits: { timeoutMs: 5000, memoryMb: 128, maxOutputBytes: 64_000 },
      });
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "sandbox-unavailable");
      assert.equal(result.sandbox.enforcement, "partial");
    } finally {
      fs.rmSync(dummyDir, { recursive: true, force: true });
    }

    // Policy builders for real backends: network deny, read-only package and credential deny paths.
    const policy = defaultSandboxPolicy("/tmp/workdir-xyz", {
      mode: "workspace_write",
      workspaceRoots: ["/tmp/workdir-xyz"],
      readOnlyPaths: ["/tmp/package-xyz"],
      credentialDenyPaths: ["/tmp/home-xyz/secretary.sqlite"],
      network: { mode: "deny" },
    });
    const seatbelt = buildSeatbeltProfile(policy);
    assert.match(seatbelt, /\(deny network\*\)/);
    assert.match(seatbelt, /\(deny file-read\* file-write\*.*secretary\.sqlite/);
    assert.match(seatbelt, /\(allow file-write\* \(subpath "\/tmp\/workdir-xyz"\)\)/);
    const bwrap = buildBwrapInvocation({
      policy,
      binaryPath: process.execPath,
      argv: ["--version"],
      cwd: "/tmp/workdir-xyz",
      env: { PATH: process.env.PATH ?? "", GRIHA_SKILL_SECRET: "leak" },
    });
    assert.ok(bwrap.args.includes("--unshare-net"));
    assert.ok(bwrap.args.includes("--ro-bind"));
    assert.equal(bwrap.args.includes("GRIHA_SKILL_SECRET=leak"), false);
    assert.equal(Object.keys(bwrap.env).includes("GRIHA_SKILL_SECRET"), false);

    const env = await setup();
    const prevSecret = process.env.GRIHA_TEST_HOST_SECRET;
    process.env.GRIHA_TEST_HOST_SECRET = "host-secret-value";
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      await activateSkill(env, "envy", {
        name: "envy",
        displayName: "Env Test",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [{ id: "get_items", method: "GET", path: "/items", input_schema: { type: "object" }, output_schema: itemsOutputSchema }],
      });
      const result = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code: "async () => Object.keys(process.env).sort()" });
      assert.equal(result.ok, true, JSON.stringify(result));
      const keys = result.result as string[];
      assert.ok(keys.includes("PATH"));
      assert.ok(keys.includes("GRIHA_SKILL_BROKER"));
      assert.equal(keys.includes("GRIHA_SKILL_SECRET"), false);
      assert.equal(keys.includes("GRIHA_TEST_HOST_SECRET"), false);
      const sandbox = result.sandbox as { enforcement: string; backend: string; reasons?: string[] };
      assert.ok(["full", "partial"].includes(sandbox.enforcement));
      if (sandbox.enforcement === "partial") {
        assert.equal(sandbox.backend, "host");
        assert.ok(Array.isArray(sandbox.reasons) && sandbox.reasons.length > 0);
      }
    } finally {
      if (prevSecret === undefined) delete process.env.GRIHA_TEST_HOST_SECRET;
      else process.env.GRIHA_TEST_HOST_SECRET = prevSecret;
      await env.cleanup();
    }
  });

  it("creates skills from OpenAPI, MCP, legacy manifest and coffee67 connectors and runs them through the same broker", async () => {
    const env = await setup();
    try {
      saveVaultSecret(env, "SHOP_KEY", "shop.example.com");
      saveVaultSecret(env, "MCP_KEY", "mcp.example.com");
      saveVaultSecret(env, "COFFEE_KEY", "coffee.example.com");
      saveVaultSecret(env, "HEADER_KEY", "header.example.com");

      const openApi = env.manager.createFromOpenApi({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        spec: {
          openapi: "3.0.0",
          info: { title: "Shop API", version: "1" },
          servers: [{ url: "https://shop.example.com/api" }],
          paths: {
            "/items": {
              get: {
                operationId: "list_items",
                responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { items: { type: "array" } }, required: ["items"] } } } } },
              },
            },
          },
        },
        secretRef: "secret:SHOP_KEY",
      });
      assert.equal(openApi.ok, true, JSON.stringify(openApi));
      assert.equal((await env.manager.test(env.owner.tenantId, env.owner.id, "shop-api")).ok, true);
      assert.equal(env.manager.activate(env.owner.tenantId, env.owner.id, "shop-api", undefined, { userRole: "owner" }).ok, true);
      const shopRun = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "shop-api", operation: "list_items" });
      assert.equal(shopRun.ok, true, JSON.stringify(shopRun));
      assert.equal(env.mock.state.hits.shop_items, 1);

      const mcp = env.manager.createFromMcp({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        baseUrl: "https://mcp.example.com",
        pathPrefix: "/rpc/tools",
        secretRef: "secret:MCP_KEY",
        tools: [
          { name: "list_tickets", description: "List tickets", inputSchema: { type: "object", properties: {} } },
          { name: "create_ticket", description: "Create ticket", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
        ],
      });
      assert.equal(mcp.ok, true, JSON.stringify(mcp));
      assert.equal((await env.manager.test(env.owner.tenantId, env.owner.id, "mcp-example-com")).ok, true);
      assert.equal(env.manager.activate(env.owner.tenantId, env.owner.id, "mcp-example-com", undefined, { userRole: "owner" }).ok, true);
      const mcpList = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "mcp-example-com", operation: "list_tickets" });
      assert.equal(mcpList.ok, true, JSON.stringify(mcpList));
      assert.equal(env.mock.state.hits.mcp_list, 1);
      const mcpCreate = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "mcp-example-com", operation: "create_ticket", params: { title: "Hello", idempotency_key: "mcp-1" } });
      assert.equal(mcpCreate.status, "paused");
      assert.equal(env.mock.state.hits.mcp_create, undefined);
      const mcpApproved = await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: String(mcpCreate.executionId) });
      assert.equal(mcpApproved.ok, true, JSON.stringify(mcpApproved));
      assert.equal(env.mock.state.hits.mcp_create, 1);

      const coffee = env.manager.seedCoffeeSkill({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        baseUrl: "https://coffee.example.com/api/agent/v1",
        secretRef: "secret:COFFEE_KEY",
      });
      assert.equal(coffee.ok, true, JSON.stringify(coffee));
      assert.equal((await env.manager.test(env.owner.tenantId, env.owner.id, "coffee67")).ok, true);
      assert.equal(env.manager.activate(env.owner.tenantId, env.owner.id, "coffee67", undefined, { userRole: "owner" }).ok, true);
      const coffeeRun = await env.manager.run({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "coffee67",
        operation: "sales_sellers",
        params: { storeUuid: "store-1", month: "2026-01" },
      });
      assert.equal(coffeeRun.ok, true, JSON.stringify(coffeeRun));
      assert.equal(env.mock.state.hits.coffee_sales, 1);
      assert.deepEqual((coffeeRun.body as { sellers: Array<{ name: string }> }).sellers[0]?.name, "Anna");

      const headerSkill = await activateSkill(env, "header-api", {
        name: "header-api",
        displayName: "Header API",
        baseUrl: "https://header.example.com",
        secretRef: "secret:HEADER_KEY",
        authPlacement: "header",
        authHeader: "X-API-Key",
        operations: [{ id: "get_items", method: "GET", path: "/header-items", input_schema: { type: "object" }, output_schema: itemsOutputSchema }],
      });
      assert.equal(headerSkill.ok, true);
      const headerRun = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "header-api", operation: "get_items" });
      assert.equal(headerRun.ok, true, JSON.stringify(headerRun));
      assert.equal((headerRun.body as { header: boolean }).header, true);
      assert.equal(env.mock.state.hits.header_items, 1);
    } finally {
      await env.cleanup();
    }
  });

  it("honours GRIHA_CLI_SKILLS_V2 and GRIHA_SKILL_CODE_MODE kill switches", async () => {
    const env = await setup();
    const prevV2 = process.env.GRIHA_CLI_SKILLS_V2;
    const prevCode = process.env.GRIHA_SKILL_CODE_MODE;
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      await activateSkill(env, "flag-api", {
        name: "flag-api",
        displayName: "Flag API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [{ id: "get_items", method: "GET", path: "/items", input_schema: { type: "object" }, output_schema: itemsOutputSchema }],
      });
      process.env.GRIHA_SKILL_CODE_MODE = "0";
      const codeDisabled = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code: "async () => 1" });
      assert.equal(codeDisabled.ok, false);
      assert.equal(codeDisabled.errorCode, "policy-denied");
      delete process.env.GRIHA_SKILL_CODE_MODE;
      const codeEnabled = await env.manager.runCode({ tenantId: env.owner.tenantId, userId: env.owner.id, code: "async () => 1" });
      assert.equal(codeEnabled.ok, true);
      assert.equal(codeEnabled.result, 1);

      process.env.GRIHA_CLI_SKILLS_V2 = "0";
      const runDisabled = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "flag-api", operation: "get_items" });
      assert.equal(runDisabled.ok, false);
      assert.equal(runDisabled.errorCode, "policy-denied");
      const createDisabled = env.manager.create({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "blocked-api",
        baseUrl: "https://api.example.com",
        operations: [{ id: "get_items", method: "GET", path: "/items" }],
      });
      assert.equal(createDisabled.ok, false);
      assert.equal(createDisabled.errorCode, "policy-denied");
      // Read-only management stays available so data can still be inspected/cleaned up.
      assert.equal((env.manager.list(env.owner.tenantId, { userId: env.owner.id }) as { count: number }).count, 1);
      assert.equal(env.manager.delete(env.owner.tenantId, env.owner.id, "flag-api", { userRole: "owner" }).ok, true);
    } finally {
      if (prevV2 === undefined) delete process.env.GRIHA_CLI_SKILLS_V2;
      else process.env.GRIHA_CLI_SKILLS_V2 = prevV2;
      if (prevCode === undefined) delete process.env.GRIHA_SKILL_CODE_MODE;
      else process.env.GRIHA_SKILL_CODE_MODE = prevCode;
      await env.cleanup();
    }
  });

  it("accepts a write via skill_run with only the top-level idempotency key", async () => {
    const env = await setup();
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      await activateSkill(env, "orders-idem", {
        name: "orders-idem",
        displayName: "Orders (idempotency)",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [
          {
            id: "create_order",
            method: "POST" as const,
            path: "/orders",
            input_schema: { type: "object", properties: { amount: { type: "number" } }, required: ["amount"] },
            output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
          },
        ],
      });

      const paused = await env.manager.run({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "orders-idem",
        operation: "create_order",
        params: { amount: 5 },
        idempotencyKey: "w2-fu-cli-02",
      });
      assert.equal(paused.status, "paused", JSON.stringify(paused));
      assert.equal(paused.error, "approval-required", JSON.stringify(paused));
      assert.equal(env.mock.state.writes, 0);

      const approved = await env.manager.approveExecution({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        executionId: String(paused.executionId),
      });
      assert.equal(approved.ok, true, JSON.stringify(approved));
      assert.equal(env.mock.state.writes, 1);
    } finally {
      await env.cleanup();
    }
  });

  it("auto-derived idempotency key expires after the TTL", async () => {
    const prevTtl = process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS;
    process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS = "100";
    let clock = new Date("2026-12-29T10:00:00.000Z");
    const env = await setup({ now: () => clock });
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      await activateSkill(env, "orders-ttl", {
        name: "orders-ttl",
        displayName: "Orders (TTL)",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [
          {
            id: "create_order",
            method: "POST" as const,
            path: "/orders",
            input_schema: { type: "object", properties: { amount: { type: "number" } }, required: ["amount"] },
            output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
          },
        ],
      });
      const first = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-ttl", operation: "create_order", params: { amount: 5 } });
      const second = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-ttl", operation: "create_order", params: { amount: 5 } });
      assert.ok(first.executionId);
      assert.equal(second.executionId, first.executionId, "repeat within TTL deduplicates");
      clock = new Date(clock.getTime() + 150);
      const third = await env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-ttl", operation: "create_order", params: { amount: 5 } });
      assert.notEqual(third.executionId, first.executionId, "after TTL the write executes as a new execution");
    } finally {
      await env.cleanup();
      if (prevTtl === undefined) delete process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS;
      else process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS = prevTtl;
    }
  });

  it("keeps explicit idempotency keys stable while auto-derived broker keys expire", async () => {
    const prevTtl = process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS;
    process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS = "500";
    let clock = new Date("2026-12-29T10:00:00.000Z");
    const env = await setup({ now: () => clock });
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      await activateSkill(env, "orders-ttl-broker", {
        name: "orders-ttl-broker",
        displayName: "Orders (TTL broker)",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [
          {
            id: "create_order",
            method: "POST" as const,
            path: "/orders",
            input_schema: { type: "object", properties: { amount: { type: "number" }, idempotency_key: { type: "string" } }, required: ["amount"] },
            output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
          },
        ],
      });
      const run = (extra: Record<string, unknown> = {}) =>
        env.manager.run({ tenantId: env.owner.tenantId, userId: env.owner.id, name: "orders-ttl-broker", operation: "create_order", params: { amount: 5 }, ...extra });

      const first = await run();
      assert.equal(first.status, "paused", JSON.stringify(first));
      assert.equal((await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: String(first.executionId) })).ok, true);
      assert.equal(env.mock.state.orders.size, 1);
      const autoKey1 = [...env.mock.state.orders.keys()][0];
      const repeat = await run();
      assert.equal(repeat.executionId, first.executionId, "repeat within TTL is deduplicated");
      assert.equal(env.mock.state.orders.size, 1);

      clock = new Date(clock.getTime() + 600);
      const next = await run();
      assert.notEqual(next.executionId, first.executionId, "after TTL the write is a new execution");
      assert.equal(next.status, "paused");
      assert.equal((await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: String(next.executionId) })).ok, true);
      assert.equal(env.mock.state.orders.size, 2);
      const autoKeys = [...env.mock.state.orders.keys()];
      assert.notEqual(autoKeys[1], autoKey1, "auto-injected broker idempotency_key also expires with the TTL bucket");

      const explicit = await run({ idempotencyKey: "explicit-top-1" });
      assert.equal(explicit.status, "paused", JSON.stringify(explicit));
      assert.equal((await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: String(explicit.executionId) })).ok, true);
      const explicitParam = await env.manager.run({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "orders-ttl-broker",
        operation: "create_order",
        params: { amount: 5, idempotency_key: "explicit-param-1" },
      });
      assert.equal(explicitParam.status, "paused", JSON.stringify(explicitParam));
      assert.equal((await env.manager.approveExecution({ tenantId: env.owner.tenantId, userId: env.owner.id, executionId: String(explicitParam.executionId) })).ok, true);
      clock = new Date(clock.getTime() + 600);
      const explicitRepeat = await run({ idempotencyKey: "explicit-top-1" });
      assert.equal(explicitRepeat.executionId, explicit.executionId, "explicit top-level key stays forever");
      assert.equal(explicitRepeat.idempotent, true);
      const explicitParamRepeat = await env.manager.run({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "orders-ttl-broker",
        operation: "create_order",
        params: { amount: 5, idempotency_key: "explicit-param-1" },
      });
      assert.equal(explicitParamRepeat.executionId, explicitParam.executionId, "explicit params key stays forever");
    } finally {
      await env.cleanup();
      if (prevTtl === undefined) delete process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS;
      else process.env.GRIHA_SKILL_IDEMPOTENCY_TTL_MS = prevTtl;
    }
  });

  it("skill test retries once when the sandbox process is killed", async () => {
    let validateCalls = 0;
    const operations = [
      { id: "list_items", method: "GET" as const, path: "/items", input_schema: readItemsSchema, output_schema: itemsOutputSchema },
    ];
    const sandbox = { mode: "enforced", enforcement: "full", backend: "host", available: true };
    const executor = {
      runPackageCommand: async (input: { args: string[] }) => {
        if (input.args[0] === "--validate") {
          validateCalls += 1;
          if (validateCalls === 1) {
            return {
              ok: false,
              output: null,
              stdout: "",
              stderr: "",
              exitCode: null,
              errorCode: "missing_final_output",
              sandbox,
              durationMs: 5,
            };
          }
          return { ok: true, output: { ok: true }, stdout: "", stderr: "", exitCode: 0, sandbox, durationMs: 5 };
        }
        if (input.args[0] === "--list" || input.args[0] === "--describe") {
          return { ok: true, output: { ok: true, operations }, stdout: "", stderr: "", exitCode: 0, sandbox, durationMs: 5 };
        }
        return { ok: true, output: { ok: true }, stdout: "", stderr: "", exitCode: 0, sandbox, durationMs: 5 };
      },
    } as unknown as SkillSandboxExecutor;
    const env = await setup({ executor });
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      const created = env.manager.create({
        tenantId: env.owner.tenantId,
        userId: env.owner.id,
        name: "flaky-api",
        displayName: "Flaky API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations,
      }) as { ok: boolean };
      assert.equal(created.ok, true);
      const tested = (await env.manager.test(env.owner.tenantId, env.owner.id, "flaky-api")) as {
        ok: boolean;
        status: string;
        report: { checks: { validate: { attempts: number; interrupted: boolean; passed: boolean } } };
      };
      assert.equal(tested.ok, true, JSON.stringify(tested));
      assert.equal(tested.status, "tested");
      assert.equal(tested.report.checks.validate.attempts, 2);
      assert.equal(tested.report.checks.validate.interrupted, true);
      assert.equal(tested.report.checks.validate.passed, true);
      assert.equal(validateCalls, 2);
    } finally {
      await env.cleanup();
    }
  });

  it("skill_create passes replay_policy through to the manifest", async () => {
    const env = await setup();
    try {
      saveVaultSecret(env, "DEMO_KEY", "api.example.com");
      const config = resolveSecretaryConfig({
        devMode: true,
        ownerTelegramId: env.owner.telegramId,
        masterKey: Buffer.alloc(32, 21),
        voiceDir: path.join(env.home, "voice"),
      });
      const providers = new ProviderService(env.store, config, (async () => new Response("{}")) as typeof fetch);
      const worker = new TurnWorker(env.store, providers, () => new Date(), undefined, undefined, env.vault);
      const executeTool = (
        worker as unknown as { executeTool: (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>> }
      ).executeTool.bind(worker);
      const conv = env.store.createConversation({ tenantId: env.owner.tenantId, userId: env.owner.id, channel: "pwa", title: "w7-20" });
      const turn = env.store.createTurn({ conversationId: conv.id, userId: env.owner.id, tenantId: env.owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "w7-20-1" }).turn;
      const created = await executeTool(turn, "skill_create", {
        name: "w7-replay-api",
        displayName: "Replay API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [{ id: "create_item", method: "POST", path: "/items", risk: "write", replay_policy: "reexecute" }],
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      const createdDefault = await executeTool(turn, "skill_create", {
        name: "w7-replay-default",
        displayName: "Replay default",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [{ id: "get_items", method: "GET", path: "/items" }],
      });
      assert.equal(createdDefault.ok, true, JSON.stringify(createdDefault));
      const manager = (worker as unknown as { cliSkills: CliSkillManager }).cliSkills;
      const shown = manager.show(env.owner.tenantId, "w7-replay-api") as { manifest: { operations: Array<{ replay_policy?: string }> } };
      assert.equal(shown.manifest.operations[0]?.replay_policy, "reexecute");
      const shownDefault = manager.show(env.owner.tenantId, "w7-replay-default") as { manifest: { operations: Array<{ replay_policy?: string }> } };
      assert.equal(shownDefault.manifest.operations[0]?.replay_policy, "replay");
    } finally {
      await env.cleanup();
    }
  });
});
