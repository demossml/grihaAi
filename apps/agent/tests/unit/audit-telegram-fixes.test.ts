import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDecisionPlan, FORBIDDEN_MODEL_TOOLS, toolManifestFor } from "@griha/decision-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import approvalGate from "../../.pi/extensions/approval-gate/index.js";
import gateway from "../../.pi/extensions/gateway/index.js";
import { SqliteRagMemoryService } from "../../.pi/extensions/sqlite-rag-memory/MemoryService.js";
import { CronService } from "../../.pi/extensions/cron/CronService.js";
import { openSecretaryStore } from "@griha/secretary-data";
import { addSharedMemory, deleteSharedMemory, recallSharedMemoryPort, searchSharedMemory } from "../../src/services/memory/SecretaryMemoryBridge.js";
import { addSharedCommitment, listSharedCommitments, updateSharedCommitment } from "../../src/services/tasks/SecretaryTaskBridge.js";
import { setSessionDecisionPlan, clearSessionDecisionPlan } from "../../src/runtime/decision/plan-registry.js";

const tmpDirs: string[] = [];
after(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

interface CapturedExtension {
  tools: Set<string>;
  commands: Set<string>;
  handlers: Map<string, Array<(...args: unknown[]) => unknown>>;
}

function isBlockedDecision(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && "block" in value && value.block === true);
}

function captureExtension(register: (pi: ExtensionAPI) => void): CapturedExtension {
  const tools = new Set<string>();
  const commands = new Set<string>();
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const pi = {
    registerTool: (tool: { name: string }) => {
      tools.add(tool.name);
    },
    registerCommand: (name: string) => {
      commands.add(name);
    },
    on: (name: string, fn: (...args: unknown[]) => unknown) => {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
    },
  } as unknown as ExtensionAPI;
  register(pi);
  return { tools, commands, handlers };
}

describe("Telegram audit fixes", () => {
  it("does not expose approval grant/deny/consume or policy_set to the model", () => {
    const captured = captureExtension(approvalGate);
    assert.equal(captured.tools.has("approval_grant"), false);
    assert.equal(captured.tools.has("approval_deny"), false);
    assert.equal(captured.tools.has("approval_consume"), false);
    assert.equal(captured.tools.has("approval_cancel"), false);
    assert.equal(captured.tools.has("policy_set"), false);
    assert.equal(captured.tools.has("approval_required"), true);
    assert.equal(captured.tools.has("approval_status"), true);
    assert.equal(captured.commands.has("approve"), true);
    assert.equal(captured.commands.has("deny"), true);
  });

  it("blocks forbidden tools and tools outside the decision plan in gateway", async () => {
    const captured = captureExtension(gateway);
    const sessionId = "sess-gateway-plan";
    const plan = buildDecisionPlan({
      tenantId: "t1",
      userId: "u1",
      chatId: "c1",
      channel: "telegram",
      sessionId,
      mode: "auto",
      text: "Запиши расход 100 рублей",
    });
    setSessionDecisionPlan(sessionId, plan);
    const handlers = captured.handlers.get("tool_call") ?? [];
    const handler = handlers[0]!;
    const ctx = { sessionManager: { getSessionId: () => sessionId } };
    const forbidden = handler({ toolName: "approval_grant" }, ctx);
    assert.deepEqual(forbidden, {
      block: true,
      reason: "tool approval_grant is not available to the model; approval/policy changes require an explicit user action",
    });
    const disallowed = handler({ toolName: "memory_search" }, ctx);
    assert.equal(isBlockedDecision(disallowed), true);
    const allowed = handler({ toolName: "expense_add" }, ctx);
    assert.deepEqual(allowed, {});
    const unknown = handler({ toolName: "not_in_manifest_tool" }, ctx);
    assert.equal(isBlockedDecision(unknown), true);
    clearSessionDecisionPlan(sessionId);
  });

  it("isolates Telegram memory facts by owner and chat scope", async () => {
    const svc = new SqliteRagMemoryService();
    const dbPath = path.join(tempDir("memory-scope-"), "memory.sqlite");
    await svc.init(dbPath);
    const a = await svc.addFact({ content: "alpha personal fact", category: "fact", ownerId: "u1" });
    await svc.addFact({ content: "alpha other user fact", category: "fact", ownerId: "u2" });
    await svc.addFact({ content: "alpha group fact", category: "fact", ownerId: "u1", chatScope: "-100" });
    const personal = await svc.searchWithStats("alpha", { ownerId: "u1", chatScope: null });
    assert.equal(personal.results.length, 1);
    assert.equal(personal.results[0]?.id, a.id);
    const group = await svc.searchWithStats("alpha", { ownerId: "u1", chatScope: "-100" });
    assert.equal(group.results.length, 2);
    assert.equal(await svc.deleteFact(a.id, "u2"), false);
    assert.equal(await svc.deleteFact(a.id, "u1"), true);
    await svc.close();
  });

  it("scopes cron jobs to their owner", async () => {
    const svc = new CronService(path.join(tempDir("cron-scope-"), "cron.sqlite"));
    await svc.init();
    const a = await svc.createJob({ name: "a", schedule: "every 60 minutes", prompt: "a", ownerId: "u1" });
    const b = await svc.createJob({ name: "b", schedule: "every 60 minutes", prompt: "b", ownerId: "u2" });
    assert.deepEqual((await svc.listJobs("u1")).map((job) => job.id), [a.id]);
    assert.deepEqual((await svc.listJobs("u2")).map((job) => job.id), [b.id]);
    assert.equal(await svc.getJob(a.id, "u2"), null);
    assert.equal(await svc.setEnabled(a.id, false, "u2"), null);
    assert.equal((await svc.getJob(a.id, "u1"))?.enabled, true);
    await svc.close();
  });
});


describe("parity contracts", () => {
  it("covers every registered Telegram extension tool in the shared manifest", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.pi/extensions");
    const names = new Set<string>();
    const visit = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) visit(full);
        else if (entry.name.endsWith(".ts")) {
          const text = fs.readFileSync(full, "utf8");
          for (const match of text.matchAll(/pi\.registerTool\(\{[\s\S]{0,500}?name:\s*"([^"]+)"/g)) names.add(match[1]!);
        }
      }
    };
    visit(root);
    const missing = [...names].filter((name) => !toolManifestFor(name));
    assert.deepEqual(missing, []);
    assert.equal(FORBIDDEN_MODEL_TOOLS.has("expense_policy_set"), true);
    assert.equal(FORBIDDEN_MODEL_TOOLS.has("budget_set"), true);
  });

  it("bridges Telegram personal memory to the shared secretary store", () => {
    const home = tempDir("memory-bridge-");
    const previousHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = home;
    try {
      const store = openSecretaryStore();
      store.ensureOwner("777001", "Owner");
      store.close();
      const id = addSharedMemory("777001", { text: "Пользователь любит кофе", category: "fact" });
      assert.ok(id);
      const found = searchSharedMemory("777001", "кофе");
      assert.equal(found.length, 1);
      assert.equal(found[0]?.content, "Пользователь любит кофе");
      const recalled = recallSharedMemoryPort("777001", { query: "кофе" });
      assert.equal(recalled.length, 1);
      assert.match(recalled[0]?.text ?? "", /кофе/);
      assert.equal(deleteSharedMemory("777001", id!), true);
      assert.equal(searchSharedMemory("777001", "кофе").length, 0);
    } finally {
      if (previousHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previousHome;
    }
  });
});


describe("shared task bridge", () => {
  it("stores Telegram commitments as secretary tasks", () => {
    const home = tempDir("task-bridge-");
    const previousHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = home;
    try {
      const store = openSecretaryStore();
      store.ensureOwner("777002", "Owner");
      store.close();
      const added = addSharedCommitment("777002", { text: "Позвонить клиенту", dueDate: "2026-12-30T09:00:00.000Z" });
      assert.ok(added);
      const listed = listSharedCommitments("777002");
      assert.equal(listed?.length, 1);
      assert.equal(listed?.[0]?.text, "Позвонить клиенту");
      const updated = updateSharedCommitment("777002", added!.id, { status: "completed" });
      assert.equal(updated?.status, "completed");
    } finally {
      if (previousHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previousHome;
    }
  });
});
