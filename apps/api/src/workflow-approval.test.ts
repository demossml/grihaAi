import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("workflow approval", () => {
  it("pauses for approval and resumes after owner decision", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-wf-approval-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000401", "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 12), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, async () => sse([]));
      const worker = new TurnWorker(store, providers);
      const run = store.createWorkflowRun({ tenantId: owner.tenantId, userId: owner.id, name: "task_overview_confirm", input: {} });
      await worker.tick();
      assert.equal(store.getWorkflowRun(run.id, owner.tenantId, owner.id)?.status, "waiting_input");
      const approval = store.listApprovals(owner.tenantId, owner.id, "pending")[0];
      assert.ok(approval);
      store.decideApproval(approval.id, owner.tenantId, owner.id, "approve", "ok", owner.id);
      await worker.tick();
      assert.equal(store.getWorkflowRun(run.id, owner.tenantId, owner.id)?.status, "completed");
      const steps = store.listWorkflowSteps(run.id);
      assert.equal(steps.some((step) => String(step.tool) === "approval" && String(step.status) === "done"), true);
      const schedule = store.createWorkflowSchedule({ tenantId: owner.tenantId, userId: owner.id, name: "task_overview", intervalMs: 60_000, nextRunAt: new Date(Date.now() - 1000).toISOString() });
      await worker.tick();
      const runs = store.listWorkflowRuns(owner.tenantId, owner.id, 10);
      assert.ok(runs.some((item) => String(item.name) === "task_overview"));
      assert.ok(store.listWorkflowSchedules(owner.tenantId, owner.id).some((item) => String(item.id) === schedule.id));
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
