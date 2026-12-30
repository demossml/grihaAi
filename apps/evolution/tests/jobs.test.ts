import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/storage/database.js";
import { JobStore } from "../src/core/jobs.js";

describe("W4-1 — JobStore (durable queue)", () => {
  let dir: string;
  let db: Database;
  let jobs: JobStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "evo-jobs-"));
    db = new Database(join(dir, "t.db"));
    db.connect();
    jobs = new JobStore(db);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("enqueues, claims once and completes", () => {
    const j = jobs.enqueue("patch", { title: "t" });
    expect(j.status).toBe("queued");
    const claimed = jobs.claim("patch", 5);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ job_id: j.job_id, status: "running", attempts: 1 });
    expect(jobs.claim("patch", 5)).toHaveLength(0);
    jobs.complete(j.job_id);
    expect(jobs.get(j.job_id)?.status).toBe("done");
  });

  it("requeues until attempts are exhausted, then fails", () => {
    const j = jobs.enqueue("patch", {});
    for (let i = 0; i < 3; i += 1) {
      const [c] = jobs.claim("patch", 1);
      expect(c).toBeTruthy();
      jobs.fail(c.job_id, "boom", true);
    }
    const rec = jobs.get(j.job_id);
    expect(rec?.status).toBe("failed");
    expect(rec?.attempts).toBe(3);
    expect(rec?.last_error).toBe("boom");
  });

  it("markInterrupted fails running jobs", () => {
    jobs.enqueue("patch", {});
    jobs.enqueue("outbox", {});
    jobs.claim("patch", 1);
    jobs.claim("outbox", 1);
    expect(jobs.markInterrupted()).toBe(2);
    expect(jobs.listByStatus("patch", "failed")).toHaveLength(1);
    expect(jobs.listByStatus("outbox", "failed")[0].last_error).toBe("interrupted_by_restart");
  });

  it("todayCount counts jobs created today", () => {
    jobs.enqueue("auto_merge", {});
    expect(jobs.todayCount("auto_merge")).toBe(1);
    expect(jobs.todayCount("patch")).toBe(0);
  });

  it("findByPayload matches nested keys", () => {
    const j = jobs.enqueue("auto_patch", { findingId: "fnd_1" });
    expect(jobs.findByPayload("auto_patch", "findingId", "fnd_1")?.job_id).toBe(j.job_id);
    expect(jobs.findByPayload("auto_patch", "findingId", "fnd_2")).toBeNull();
  });
});
