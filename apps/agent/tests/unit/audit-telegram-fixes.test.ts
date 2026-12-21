import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDecisionPlan } from "@griha/decision-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import approvalGate from "../../.pi/extensions/approval-gate/index.js";
import gateway from "../../.pi/extensions/gateway/index.js";
import { SqliteRagMemoryService } from "../../.pi/extensions/sqlite-rag-memory/MemoryService.js";
import { CronService } from "../../.pi/extensions/cron/CronService.js";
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
