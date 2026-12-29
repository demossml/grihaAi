import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, AppSecretVault } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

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

async function startMockApi(): Promise<{ server: http.Server; baseUrl: string; hits: { items: number }; close: () => Promise<void> }> {
  const hits = { items: 0 };
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith("/items")) {
      if (req.headers.authorization !== "Bearer test-secret") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      hits.items += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [{ id: 1, name: "Coffee" }] }));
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
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    hits,
    close: async () => {
      const closed = Promise.withResolvers<void>();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      await closed.promise;
    },
  };
}

describe("self-authored CLI skills", () => {
  it("creates a standalone CLI package, runs it, versions and deletes it with its files", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-skills-"));
    const mock = await startMockApi();
    const prevHome = process.env.GRISH_AI_HOME;
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevTestBase = process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
    const prevSandboxMode = process.env.GRIHA_SKILL_SANDBOX;
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = mock.baseUrl;
    // CLI-03: tests execute generated skills on the host explicitly.
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // V4-05/D15: shadow→host только с явным opt-in
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000601", "Skills Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 17));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "DEMO_KEY", value: "test-secret", host: "api.example.com" });
      const manager = new CliSkillManager(store, vault);
      const created = manager.create({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "demo-api",
        displayName: "Demo API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [{ id: "get_items", method: "GET", path: "/items", summary: "List items", risk: "read_only" }],
      });
      assert.equal(created.ok, true);
      const skill = created.skill as { skill_name: string; version: string; package_dir: string; status: string; operations: Array<{ id: string }> };
      assert.equal(skill.skill_name, "demo-api");
      assert.equal(skill.version, "1.0.0");
      assert.equal(skill.status, "draft");
      assert.equal(skill.operations[0]?.id, "get_items");
      assert.equal(fs.existsSync(path.join(skill.package_dir, "bin/demo-api.mjs")), true);
      assert.equal(fs.existsSync(path.join(skill.package_dir, "tool.yaml")), true);
      assert.equal(fs.existsSync(path.join(skill.package_dir, "SKILL.md")), true);
      assert.equal(fs.existsSync(path.join(skill.package_dir, "package.json")), true);
      assert.equal(fs.existsSync(path.join(skill.package_dir, "tests/cases.json")), true);
      assert.equal(fs.existsSync(path.join(skill.package_dir, "fixtures/sample.json")), true);

      // CLI-09 (W2-09): draft is listed with status "draft", but not executable until tested and activated.
      const listedDraft = manager.list(owner.tenantId) as { count: number; skills: Array<{ skill_name: string; status: string }> };
      assert.equal(listedDraft.count, 1);
      assert.equal(listedDraft.skills[0]?.status, "draft");
      const untestedRun = await manager.run({ tenantId: owner.tenantId, userId: owner.id, name: "demo-api", operation: "get_items" });
      assert.equal(untestedRun.ok, false);

      const tested = await manager.test(owner.tenantId, owner.id, "demo-api");
      assert.equal(tested.ok, true, JSON.stringify(tested));
      const activated = manager.activate(owner.tenantId, owner.id, "demo-api");
      assert.equal(activated.ok, true);

      const listed = manager.list(owner.tenantId) as { count: number; skills: Array<{ skill_name: string }> };
      assert.equal(listed.count, 1);
      assert.equal(listed.skills[0]?.skill_name, "demo-api");

      const run = await manager.run({ tenantId: owner.tenantId, userId: owner.id, name: "demo-api", operation: "get_items" });
      assert.equal(run.ok, true, JSON.stringify(run));
      assert.equal(run.status, 200);
      const body = run.body as { items?: Array<{ id: number }> };
      assert.equal(body.items?.[0]?.id, 1);
      assert.equal(store.listCliSkillRuns(owner.tenantId, "demo-api", 10).length, 1);

      const updated = manager.create({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "demo-api",
        displayName: "Demo API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:DEMO_KEY",
        operations: [{ id: "get_items", method: "GET", path: "/items" }],
      });
      assert.equal(updated.ok, true);
      assert.equal(updated.version, "1.0.1");
      const tested2 = await manager.test(owner.tenantId, owner.id, "demo-api");
      assert.equal(tested2.ok, true);
      const activated2 = manager.activate(owner.tenantId, owner.id, "demo-api");
      assert.equal(activated2.ok, true);
      const active = store.getActiveCliSkill(owner.tenantId, "demo-api");
      assert.equal(active?.version, "1.0.1");

      const deleted = manager.delete(owner.tenantId, owner.id, "demo-api");
      assert.equal(deleted.ok, true);
      assert.equal(deleted.deleted, true);
      assert.equal(store.listCliSkills(owner.tenantId).length, 0);
      assert.equal(fs.existsSync(skill.package_dir), false);
      const missing = manager.delete(owner.tenantId, owner.id, "demo-api");
      assert.equal(missing.ok, false);
      assert.equal(missing.error, "skill-not-found");
    } finally {
      store.close();
      await mock.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevTestBase === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
      else process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = prevTestBase;
      if (prevSandboxMode === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandboxMode;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("lets the PWA model create, run and delete a CLI skill through tools", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-skills-worker-"));
    const mock = await startMockApi();
    const prevHome = process.env.GRISH_AI_HOME;
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevTestBase = process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
    const prevSandboxMode = process.env.GRIHA_SKILL_SANDBOX;
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = mock.baseUrl;
    // CLI-03: tests execute generated skills on the host explicitly.
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // V4-05/D15: shadow→host только с явным opt-in
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000602", "Worker Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 19));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "WORKER_KEY", value: "test-secret", host: "api.example.com" });
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 19), voiceDir: path.join(home, "voice") });
      let mainCalls = 0;
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ role?: string; content?: string }>;
          tools?: Array<{ function: { name: string } }>;
        };
        const tools = (body.tools ?? []).map((tool) => tool.function.name);
        assert.ok(tools.includes("skill_create") && tools.includes("skill_run") && tools.includes("skill_delete"), "skill tools must be advertised for skill intent");
        mainCalls += 1;
        if (mainCalls === 1) {
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_skill_create", function: { name: "skill_create", arguments: JSON.stringify({
            name: "worker-api",
            displayName: "Worker API",
            baseUrl: "https://api.example.com",
            secretRef: "secret:WORKER_KEY",
            operations: [{ id: "list_items", method: "GET", path: "/items" }],
          }) } }] } }] }]);
        }
        if (mainCalls === 2) {
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_skill_test", function: { name: "skill_test", arguments: JSON.stringify({ name: "worker-api" }) } }] } }] }]);
        }
        if (mainCalls === 3) {
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_skill_activate", function: { name: "skill_activate", arguments: JSON.stringify({ name: "worker-api" }) } }] } }] }]);
        }
        if (mainCalls === 4) {
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_skill_run", function: { name: "skill_run", arguments: JSON.stringify({ name: "worker-api", operation: "list_items" }) } }] } }] }]);
        }
        if (mainCalls === 5) {
          return sse([{ choices: [{ delta: { content: "Навык создан и проверен." } }] }, { usage: { prompt_tokens: 70, completion_tokens: 10 } }]);
        }
        if (mainCalls === 6) {
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_skill_delete", function: { name: "skill_delete", arguments: JSON.stringify({ name: "worker-api" }) } }] } }] }]);
        }
        return sse([{ choices: [{ delta: { content: "Навык удалён." } }] }, { usage: { prompt_tokens: 40, completion_tokens: 8 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Self skills" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "self-skill-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай CLI-навык worker-api для https://api.example.com и проверь его" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      const active = store.getActiveCliSkill(owner.tenantId, "worker-api");
      assert.ok(active, "skill must be registered");
      const runRow = store.listCliSkillRuns(owner.tenantId, "worker-api", 10)[0];
      assert.equal(runRow?.status, "completed");
      const assistant = store.listMessages(conv.id).find((message) => message.role === "assistant" && message.content.includes("Навык создан"));
      assert.ok(assistant);

      const turn2 = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "self-skill-2" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn2.id, role: "user", content: "Удали навык worker-api" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getActiveCliSkill(owner.tenantId, "worker-api"), null);
      assert.equal(store.listCliSkills(owner.tenantId).length, 0);
    } finally {
      store.close();
      await mock.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevTestBase === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
      else process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = prevTestBase;
      if (prevSandboxMode === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandboxMode;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("lets the PWA model run a multi-call skill program in one skill_run_code tool call", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-skills-code-"));
    const mock = await startMockApi();
    const prevHome = process.env.GRISH_AI_HOME;
    const prevTestMode = process.env.GRIHA_CLI_SKILL_TEST_MODE;
    const prevTestBase = process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
    const prevSandboxMode = process.env.GRIHA_SKILL_SANDBOX;
    const prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = mock.baseUrl;
    // CLI-03: tests execute generated skills on the host explicitly.
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // V4-05/D15: shadow→host только с явным opt-in
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000603", "Code Owner");
      const vault = new AppSecretVault(store, Buffer.alloc(32, 23));
      vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "CODE_KEY", value: "test-secret", host: "api.example.com" });
      const manager = new CliSkillManager(store, vault);
      const created = manager.create({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "loop-api",
        displayName: "Loop API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:CODE_KEY",
        operations: [{ id: "get_items", method: "GET", path: "/items", input_schema: { type: "object" }, output_schema: { type: "object", properties: { items: { type: "array" } }, required: ["items"] } }],
      });
      assert.equal(created.ok, true);
      assert.equal((await manager.test(owner.tenantId, owner.id, "loop-api")).ok, true);
      assert.equal(manager.activate(owner.tenantId, owner.id, "loop-api", undefined, { userRole: owner.role }).ok, true);

      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 23), voiceDir: path.join(home, "voice") });
      let mainCalls = 0;
      let sawCodeResult = false;
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ role?: string; content?: string }>;
          tools?: Array<{ function: { name: string } }>;
        };
        const tools = (body.tools ?? []).map((tool) => tool.function.name);
        assert.ok(tools.includes("skill_run_code"), "skill_run_code must be advertised for skill intent");
        mainCalls += 1;
        if (mainCalls === 1) {
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_skill_code", function: { name: "skill_run_code", arguments: JSON.stringify({
            code: 'async () => { const runs = await Promise.all([1,2,3].map(() => skills["loop-api"].get_items({}))); return { total: runs.reduce((acc, r) => acc + r.body.items.length, 0), calls: runs.length }; }',
          }) } }] } }] }]);
        }
        const toolMessages = (body.messages ?? []).filter((message) => message.role === "tool");
        sawCodeResult = toolMessages.some((message) => String(message.content ?? "").includes('"total":3') && String(message.content ?? "").includes('"calls":3'));
        return sse([{ choices: [{ delta: { content: sawCodeResult ? "Собрано 3 позиции за один запуск." : "Не удалось." } }] }, { usage: { prompt_tokens: 60, completion_tokens: 14 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Code skills" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "skill-code-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Собери продажи по всем периодам через навык" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      assert.equal(mainCalls, 2, "code mode must finish in a single tool call instead of exhausting iterations");
      assert.equal(sawCodeResult, true);
      assert.equal(mock.hits.items, 3);
      const assistant = store.listMessages(conv.id).find((message) => message.role === "assistant" && message.content.includes("Собрано 3"));
      assert.ok(assistant);
      const executions = store.listCliSkillExecutions(owner.tenantId, { limit: 10 });
      assert.ok(executions.some((row) => row.kind === "code" && row.status === "completed"));
    } finally {
      store.close();
      await mock.close();
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      if (prevTestMode === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_MODE;
      else process.env.GRIHA_CLI_SKILL_TEST_MODE = prevTestMode;
      if (prevTestBase === undefined) delete process.env.GRIHA_CLI_SKILL_TEST_BASE_URL;
      else process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = prevTestBase;
      if (prevSandboxMode === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
      else process.env.GRIHA_SKILL_SANDBOX = prevSandboxMode;
      if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
      else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
