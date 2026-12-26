import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { createAppWithRuntime } from "./index.js";
import type { SecretaryRuntime } from "./app/index.js";
import { createKernelStoreAdapters } from "@griha/secretary-data";
import { BudgetService } from "@griha/agent-kernel";

const OWNER = "777000333";
const MASTER = Buffer.alloc(32, 7);

let home = "";
let app: Hono;
let runtime: SecretaryRuntime | null = null;
let cookie = "";

function cookieFrom(res: Response): string {
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Cookie: cookie,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
    },
  });
}

async function pollRun(runId: string, predicate: (run: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  for (let i = 0; i < 30; i += 1) {
    await runtime!.worker.tick();
    const res = await authed(`/api/app/runs/${runId}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { run: Record<string, unknown> };
    if (predicate(body.run)) return body.run;
  }
  throw new Error(`run_timeout:${runId}`);
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-kernel-routes-"));
  process.env.GRISH_AI_HOME = home;
  const created = createAppWithRuntime({
    apiKey: "test-key",
    secretary: {
      config: {
        enabled: true,
        devMode: true,
        ownerTelegramId: OWNER,
        masterKey: MASTER,
        voiceDir: path.join(home, "voice"),
        attachmentsDir: path.join(home, "attachments"),
        kernelMode: "shadow",
        runGraphMode: "enforce",
        actionCenter: true,
      },
    },
  });
  app = created.app;
  runtime = created.secretaryRuntime;
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = cookieFrom(login);
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("agent kernel API surfaces", () => {
  it("creates a durable run, executes it in the worker and exposes it in Action Center", async () => {
    const create = await authed("/api/app/runs", {
      method: "POST",
      body: JSON.stringify({
        planId: "plan-test",
        workflowName: "Kernel route test",
        nodes: [{ id: "list", kind: "tool", toolName: "task_list", input: {} }],
      }),
    });
    assert.equal(create.status, 201);
    const created = (await create.json()) as { run: { runId: string; status: string } };
    assert.equal(created.run.status, "queued");
    const run = await pollRun(created.run.runId, (item) => item.status === "succeeded" || item.status === "failed");
    assert.equal(run.status, "succeeded");

    const detail = await authed(`/api/app/runs/${created.run.runId}`);
    const detailBody = (await detail.json()) as { nodes: Array<{ nodeId: string; status: string }>; effects: unknown[] };
    assert.equal(detailBody.nodes[0]?.status, "succeeded");

    const center = await authed("/api/app/action-center");
    assert.equal(center.status, 200);
    const snapshot = (await center.json()) as { counts: { completed: number }; items: Array<{ type: string; id: string }> };
    assert.ok(snapshot.counts.completed >= 1);
    assert.ok(snapshot.items.some((item) => item.type === "run" && item.id === created.run.runId));

    const pause = await authed(`/api/app/runs/${created.run.runId}/pause`, { method: "POST" });
    assert.equal(pause.status, 409);
  });

  it("lists, serves raw and deletes kernel artifacts", async () => {
    const ref = await runtime!.kernel.artifacts.put({ tenantId: runtime!.store.getUserByTelegramId(OWNER)!.tenantId, kind: "test", mime: "text/plain", data: "hello artifact" });
    const list = await authed("/api/app/artifacts");
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { artifacts: Array<{ id: string }> };
    assert.ok(listBody.artifacts.some((item) => item.id === ref.id));

    const raw = await authed(`/api/app/artifacts/${ref.id}?raw=1`);
    assert.equal(raw.status, 200);
    assert.equal(await raw.text(), "hello artifact");
    assert.equal(raw.headers.get("x-content-type-options"), "nosniff");

    const meta = await authed(`/api/app/artifacts/${ref.id}`);
    const metaBody = (await meta.json()) as { text: string; artifact: { id: string } };
    assert.equal(metaBody.text, "hello artifact");

    const del = await authed(`/api/app/artifacts/${ref.id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    const gone = await authed(`/api/app/artifacts/${ref.id}`);
    assert.equal(gone.status, 404);
  });

  it("lists and decides canonical kernel approvals through the approvals API", async () => {
    const owner = runtime!.store.getUserByTelegramId(OWNER)!;
    const approval = await runtime!.kernel.approvals.request({
      tenantId: owner.tenantId,
      runId: "run-approval-test",
      nodeId: "approve",
      planHash: "plan-hash",
      action: "workflow:approve",
      args: { step: 1 },
      actorId: owner.id,
      reason: "test approval",
    });
    const list = await authed("/api/app/approvals?status=pending");
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { approvals: Array<{ id: string; toolName: string }> };
    const found = listBody.approvals.find((item) => item.id === approval.approvalId);
    assert.ok(found);
    assert.equal(found?.toolName, "workflow:approve");

    const decide = await authed(`/api/app/approvals/${approval.approvalId}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(decide.status, 200);
    const decided = (await decide.json()) as { approval: { status: string } };
    assert.equal(decided.approval.status, "approved");
    const second = await authed(`/api/app/approvals/${approval.approvalId}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(second.status, 409);
  });

  it("persists budget units in SQLite and blocks daily overspend", async () => {
    const adapters = createKernelStoreAdapters(runtime!.store);
    const budgets = new BudgetService({ persistence: adapters.budgets, now: () => new Date("2026-12-26T12:00:00.000Z"), limits: { maxUnitsPerDay: 1 } });
    const tenantId = "budget-test-tenant";
    const first = await budgets.reserve({ runId: "budget-sqlite-1", tenantId, userId: "u1", units: 1 });
    assert.equal(first.allowed, true);
    if (!first.allowed) return;
    const stored = await budgets.get(first.reservation.reservationId);
    assert.equal(stored?.units, 1);
    const second = await budgets.reserve({ runId: "budget-sqlite-2", tenantId, userId: "u1", units: 1 });
    assert.equal(second.allowed, false);
    await budgets.settle(first.reservation.reservationId, { units: 1, amountUsd: 0 });
    const third = await budgets.reserve({ runId: "budget-sqlite-3", tenantId, userId: "u1", units: 1 });
    assert.equal(third.allowed, false);
  });

  it("keeps a paused run paused across worker ticks and resumes it explicitly", async () => {
    const create = await authed("/api/app/runs", {
      method: "POST",
      body: JSON.stringify({ workflowName: "pause-test", nodes: [{ id: "step", kind: "tool", toolName: "task_list", input: {} }] }),
    });
    assert.equal(create.status, 201);
    const created = (await create.json()) as { run: { runId: string } };
    const pause = await authed(`/api/app/runs/${created.run.runId}/pause`, { method: "POST" });
    assert.equal(pause.status, 200);
    await runtime!.worker.tick();
    await runtime!.worker.tick();
    const whilePaused = await authed(`/api/app/runs/${created.run.runId}`);
    const pausedBody = (await whilePaused.json()) as { run: { status: string } };
    assert.equal(pausedBody.run.status, "paused");
    const resume = await authed(`/api/app/runs/${created.run.runId}/resume`, { method: "POST" });
    assert.equal(resume.status, 200);
    const finished = await pollRun(created.run.runId, (run) => run.status === "succeeded");
    assert.equal(finished.status, "succeeded");
  });

  it("returns kernel flags in /meta", async () => {
    const meta = await app.request("/api/app/meta");
    const body = (await meta.json()) as { features: { actionCenter?: boolean; agentKernel?: boolean; kernelMode?: string; runGraphMode?: string } };
    assert.equal(body.features.actionCenter, true);
    assert.equal(body.features.agentKernel, true);
    assert.equal(body.features.kernelMode, "shadow");
    assert.equal(body.features.runGraphMode, "enforce");
  });
});
