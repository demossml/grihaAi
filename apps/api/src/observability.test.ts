import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { createApp } from "./index.js";

const OWNER_TG = "777000111";

describe("metrics and readiness (R-34)", () => {
  it("exposes Prometheus metrics for queue depth, memory and uptime", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-metrics-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const app = createApp({
        apiKey: "metrics-key",
        secretary: { store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 81), voiceDir: path.join(home, "voice") } },
      });
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Metrics" });
      store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "metrics-1" });
      store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "noop" });

      const unauthorized = await app.request("/metrics");
      assert.equal(unauthorized.status, 401);
      const res = await app.request("/metrics", { headers: { Authorization: "Bearer metrics-key" } });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
      const text = await res.text();
      for (const metric of ["griha_uptime_seconds", "griha_process_resident_memory_bytes", "griha_turns_queued 1", "griha_jobs_queued 1", "griha_db_healthy 1"]) {
        assert.ok(text.includes(metric), `missing metric: ${metric}`);
      }
      assert.ok(text.includes("# TYPE griha_turns_queued gauge"));
      assert.ok(text.includes("griha_turns_waiting_approval 0"));

      const stats = store.queueStats();
      assert.equal(stats.queuedTurns, 1);
      assert.equal(stats.queuedJobs, 1);
      assert.equal(typeof stats.oldestQueuedTurnAt, "string");
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("reports disk, queue and provider checks in /ready", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-ready-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const app = createApp({
        apiKey: "k",
        secretary: { store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 81), voiceDir: path.join(home, "voice") } },
      });
      const res = await app.request("/ready");
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; status: string; checks: Record<string, { ok: boolean; detail?: string }> };
      assert.equal(body.status, "ready");
      assert.equal(body.checks.disk?.ok, true);
      assert.ok(body.checks.disk?.detail);
      assert.equal(body.checks.queue?.ok, true);
      assert.match(body.checks.queue?.detail ?? "", /queued=\d+,running=\d+,jobs=\d+/);
      assert.equal(body.checks.provider?.ok, true, "devMode mock provider counts as configured");

      // A stuck queued turn makes the queue check non-ok (degraded detail, still readable status).
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Stuck" });
      const db = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } } }).db;
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "stuck-1" }).turn;
      db.prepare("UPDATE turns SET created_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", turn.id);
      const stuck = await app.request("/ready");
      const stuckBody = (await stuck.json()) as { ok: boolean; checks: Record<string, { ok: boolean; detail?: string }> };
      assert.equal(stuckBody.checks.queue?.ok, false);
      assert.match(stuckBody.checks.queue?.detail ?? "", /oldest=\d+s/);
      assert.equal(stuckBody.ok, true, "queue lag is a degradation signal, not a fatal readiness failure");
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
