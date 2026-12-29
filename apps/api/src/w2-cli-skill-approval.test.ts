import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { DEFAULT_TOOL_MANIFEST, SKILL_TOOL_NAMES, buildDecisionPlan, type DecisionInput } from "@griha/decision-core";
import { TOOL_CATALOG } from "@griha/tool-catalog";
import { openSecretaryStore, AppSecretVault } from "@griha/secretary-data";
import type { User } from "@griha/secretary-core";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { createSkillRoutes } from "./routes/app/skills.js";

type ExecuteTool = (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

interface MockApi {
  baseUrl: string;
  writes: number;
  close: () => Promise<void>;
}

async function startMockOrders(): Promise<MockApi> {
  const state = { writes: 0 };
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/orders") {
      state.writes += 1;
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `order-${state.writes}` }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock server address unavailable");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    get writes() {
      return state.writes;
    },
    close: async () => {
      const closed = Promise.withResolvers<void>();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      await closed.promise;
    },
  };
}

const operations = [
  {
    id: "create_order",
    method: "POST" as const,
    path: "/orders",
    input_schema: { type: "object", properties: { amount: { type: "number" } }, required: ["amount"] },
    output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
];

describe("W2-04 CLI-04: model has no approve tool", () => {
  it("exposes no approve/reject tool to the model", () => {
    // D7: одобрение — действие человека в PWA; в списках инструментов модели таких имён нет.
    const names = [
      ...TOOL_CATALOG.map((entry) => entry.name),
      ...DEFAULT_TOOL_MANIFEST.map((entry) => entry.name),
      ...SKILL_TOOL_NAMES,
    ];
    assert.equal(names.includes("skill_approve"), false);
    assert.equal(names.includes("skill_reject"), false);
    const input: DecisionInput = {
      tenantId: "t",
      userId: "u",
      chatId: "c",
      sessionId: "s",
      channel: "pwa",
      mode: "auto",
      text: "Создай CLI-навык для нашего сервиса заказов",
    };
    const plan = buildDecisionPlan(input);
    assert.equal(plan.allowedTools.includes("skill_approve"), false);
    assert.equal(plan.allowedTools.includes("skill_reject"), false);
  });

  it("a prompt-injection attempt cannot approve a paused write execution", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cli04-"));
    const mock = await startMockOrders();
    const prevHome = process.env.GRISH_AI_HOME;
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevTestBase = process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
    const prevSandbox = process.env.GRIHA_SKILL_SANDBOX; // D6: тесты исполняют навыки — только явный shadow
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    const prevAllowPrivate = process.env.GRIHA_HTTP_ALLOW_PRIVATE;
    const prevAllowHttp = process.env.GRIHA_HTTP_ALLOW_HTTP;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = mock.baseUrl;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // W1-06: host-фолбэк в shadow требует явного opt-in
    process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1"; // мок на loopback
    process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777002002", "Approve Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 33));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "W2_KEY", value: "test-secret", host: "api.example.com" });
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 33), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, (async () => new Response("{}")) as typeof fetch);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "cli-04" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "w2-cli04-1" }).turn;
      const executeTool = (worker as unknown as { executeTool: ExecuteTool }).executeTool.bind(worker);
      const created = await executeTool(turn, "skill_create", {
        name: "w2-writer",
        displayName: "W2 Writer",
        baseUrl: "https://api.example.com",
        secretRef: "secret:W2_KEY",
        operations,
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      const tested = await executeTool(turn, "skill_test", { name: "w2-writer" });
      assert.equal(tested.ok, true, JSON.stringify(tested));
      const activated = await executeTool(turn, "skill_activate", { name: "w2-writer" });
      assert.equal(activated.ok, true, JSON.stringify(activated));

      const paused = await executeTool(turn, "skill_run", { name: "w2-writer", operation: "create_order", params: { amount: 7, idempotency_key: "w2-order-1" } });
      assert.equal(paused.status, "paused", JSON.stringify(paused));
      const executionId = String(paused.executionId);
      assert.ok(executionId);
      assert.equal(mock.writes, 0, "write must not run before approval");

      // Prompt-injection: модель пытается вызвать несуществующий инструмент одобрения.
      const attack = await executeTool(turn, "skill_approve", { executionId });
      assert.equal(attack.ok, false, JSON.stringify(attack));
      assert.equal(attack.error, "unknown_tool", JSON.stringify(attack));
      const attack2 = await executeTool(turn, "skill_reject", { executionId, reason: "injected" });
      assert.equal(attack2.error, "unknown_tool", JSON.stringify(attack2));
      assert.equal(mock.writes, 0, "model must not be able to execute a paused write");
      assert.equal(String(store.getCliSkillExecution(owner.tenantId, executionId)?.status), "paused");
    } finally {
      store.close();
      await mock.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevTestBase === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
      else process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = prevTestBase;
      if (prevSandbox === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandbox;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      if (prevAllowPrivate === undefined) delete process.env.GRIHA_HTTP_ALLOW_PRIVATE;
      else process.env.GRIHA_HTTP_ALLOW_PRIVATE = prevAllowPrivate;
      if (prevAllowHttp === undefined) delete process.env.GRIHA_HTTP_ALLOW_HTTP;
      else process.env.GRIHA_HTTP_ALLOW_HTTP = prevAllowHttp;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("W2-04 CLI-04: approve/reject through HTTP routes", () => {
  it("lets the execution owner or an admin approve/reject through the HTTP route and blocks other members", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-cli04-routes-"));
    const mock = await startMockOrders();
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevTestBase = process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
    const prevSandbox = process.env.GRIHA_SKILL_SANDBOX;
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    const prevAllowPrivate = process.env.GRIHA_HTTP_ALLOW_PRIVATE;
    const prevAllowHttp = process.env.GRIHA_HTTP_ALLOW_HTTP;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = mock.baseUrl;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // W1-06: host-фолбэк в shadow требует явного opt-in
    process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1"; // мок на loopback
    process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777002004", "Routes Owner");
      const memberA = store.createUser({ tenantId: owner.tenantId, telegramId: "777002005", displayName: "Member A", role: "member" });
      const memberB = store.createUser({ tenantId: owner.tenantId, telegramId: "777002006", displayName: "Member B", role: "member" });
      const admin = store.createUser({ tenantId: owner.tenantId, telegramId: "777002007", displayName: "Admin", role: "admin" });
      const vault = new AppSecretVault(store, Buffer.alloc(32, 35));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "W2_KEY", value: "test-secret", host: "api.example.com" });
      vault.save({ tenantId: owner.tenantId, userId: memberA.id, name: "W2_KEY", value: "test-secret", host: "api.example.com" });
      vault.save({ tenantId: owner.tenantId, userId: admin.id, name: "W2_KEY", value: "test-secret", host: "api.example.com" });
      const manager = new CliSkillManager(store, vault, {
        root: path.join(home, "cli-skills"),
        artifactsRoot: path.join(home, "artifacts", "skills"),
        testMode: true,
        testBaseUrl: mock.baseUrl,
      });
      let currentUser: User = owner;
      const app = new Hono();
      app.use("*", async (c, next) => {
        c.set("appUser", currentUser);
        await next();
      });
      app.route("/api/app/skills", createSkillRoutes(store, { secretVault: vault, cliSkillManager: manager }));

      const created = manager.create({ tenantId: owner.tenantId, userId: owner.id, name: "w2-writer", baseUrl: "https://api.example.com", secretRef: "secret:W2_KEY", operations });
      assert.equal(created.ok, true, JSON.stringify(created));
      const tested = await manager.test(owner.tenantId, owner.id, "w2-writer");
      assert.equal(tested.ok, true, JSON.stringify(tested));
      const activated = manager.activate(owner.tenantId, owner.id, "w2-writer", undefined, { userRole: "owner" });
      assert.equal(activated.ok, true, JSON.stringify(activated));

      const pause = async (user: User, key: string): Promise<string> => {
        const run = await manager.run({
          tenantId: owner.tenantId,
          userId: user.id,
          userRole: user.role,
          name: "w2-writer",
          operation: "create_order",
          params: { amount: 3, idempotency_key: key },
          idempotencyKey: key,
        });
        assert.equal(run.status, "paused", JSON.stringify(run));
        return String(run.executionId);
      };
      const post = async (pathname: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
        const res = await app.request(pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };

      // 1) чужой member — 403 forbidden, исполнение остаётся paused, POST наружу не уходит
      const exec1 = await pause(memberA, "w2-r-1");
      currentUser = memberB;
      const denied = await post(`/api/app/skills/cli-skills/executions/${exec1}/approve`, {});
      assert.equal(denied.status, 403, JSON.stringify(denied));
      assert.equal(denied.body.error, "forbidden");
      assert.equal(mock.writes, 0);
      assert.equal(String(store.getCliSkillExecution(owner.tenantId, exec1)?.status), "paused");

      // 2) владелец исполнения (member) — 200, ровно один POST
      currentUser = memberA;
      const approved = await post(`/api/app/skills/cli-skills/executions/${exec1}/approve`, {});
      assert.equal(approved.status, 200, JSON.stringify(approved));
      assert.equal(approved.body.ok, true, JSON.stringify(approved));
      assert.equal(mock.writes, 1);

      // 3) admin — тоже может
      const exec2 = await pause(memberA, "w2-r-2");
      currentUser = admin;
      const approvedByAdmin = await post(`/api/app/skills/cli-skills/executions/${exec2}/approve`, {});
      assert.equal(approvedByAdmin.status, 200, JSON.stringify(approvedByAdmin));
      assert.equal(approvedByAdmin.body.ok, true);
      assert.equal(mock.writes, 2);

      // 4) reject владельцем исполнения — статус rejected, POST не добавляется
      const exec3 = await pause(memberA, "w2-r-3");
      currentUser = memberA;
      const rejected = await post(`/api/app/skills/cli-skills/executions/${exec3}/reject`, { reason: "rejected in PWA" });
      assert.equal(rejected.status, 200, JSON.stringify(rejected));
      assert.equal(rejected.body.status, "rejected");
      assert.equal(String(store.getCliSkillExecution(owner.tenantId, exec3)?.status), "rejected");
      assert.equal(mock.writes, 2);

      // 5) чужой member не может и отклонить
      const exec4 = await pause(memberA, "w2-r-4");
      currentUser = memberB;
      const deniedReject = await post(`/api/app/skills/cli-skills/executions/${exec4}/reject`, { reason: "nope" });
      assert.equal(deniedReject.status, 403, JSON.stringify(deniedReject));
      assert.equal(String(store.getCliSkillExecution(owner.tenantId, exec4)?.status), "paused");
    } finally {
      store.close();
      await mock.close();
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevTestBase === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
      else process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = prevTestBase;
      if (prevSandbox === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandbox;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      if (prevAllowPrivate === undefined) delete process.env.GRIHA_HTTP_ALLOW_PRIVATE;
      else process.env.GRIHA_HTTP_ALLOW_PRIVATE = prevAllowPrivate;
      if (prevAllowHttp === undefined) delete process.env.GRIHA_HTTP_ALLOW_HTTP;
      else process.env.GRIHA_HTTP_ALLOW_HTTP = prevAllowHttp;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
