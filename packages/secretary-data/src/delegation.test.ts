import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DelegationService } from "./delegation.js";
import { openSecretaryStore } from "./store.js";

describe("DelegationService", () => {
  const setup = () => {
    const store = openSecretaryStore(":memory:");
    const owner = store.ensureOwner("777000111", "Owner");
    const service = new DelegationService(store, {
      maxDepth: 2,
      timeoutMs: 30,
      budgetTokens: 10,
      maxWorkers: 2,
    });
    return { store, owner, service };
  };

  it("submits, lists, gets and cancels subagent jobs", () => {
    const { store, owner, service } = setup();
    try {
      assert.throws(
        () => service.submit({ tenantId: owner.tenantId, userId: owner.id, tasks: [] }),
        /delegation_no_tasks/,
      );
      assert.throws(
        () => service.submit({ tenantId: owner.tenantId, userId: owner.id, tasks: [{ goal: "  " }] }),
        /delegation_goal_required/,
      );
      assert.throws(
        () =>
          service.submit({
            tenantId: owner.tenantId,
            userId: owner.id,
            tasks: [{ goal: "x", context: "y".repeat(5000) }],
          }),
        /prompt_too_long/,
      );

      const jobs = service.submit({
        tenantId: owner.tenantId,
        userId: owner.id,
        conversationId: "c1",
        source: "test",
        tasks: [
          { goal: " first ", context: "ctx", role: "worker" },
          { goal: "second" },
        ],
      });
      assert.equal(jobs.length, 2);
      assert.equal(jobs[0]?.kind, "subagent");
      assert.equal(jobs[0]?.input.goal, "first");
      assert.equal(jobs[0]?.input.prompt, "Context:\nctx\n\nGoal:\nfirst");
      assert.equal(jobs[0]?.input.depth, 0);
      assert.equal(jobs[0]?.input.source, "test");
      assert.equal(jobs[1]?.input.prompt, "second");

      assert.equal(service.list(owner.tenantId, owner.id).length, 2);
      assert.equal(service.list(owner.tenantId, owner.id, "test").length, 2);
      assert.equal(service.get(owner.tenantId, owner.id, jobs[0]!.id)?.id, jobs[0]!.id);
      assert.equal(service.get("other", owner.id, jobs[0]!.id), null);
      assert.equal(service.get(owner.tenantId, "other", jobs[0]!.id), null);

      // worker limit: two active workers are allowed; third is rejected
      assert.equal(service.list(owner.tenantId, owner.id).filter((j) => j.status === "queued").length, 2);
      assert.throws(
        () =>
          service.submit({
            tenantId: owner.tenantId,
            userId: owner.id,
            tasks: [{ goal: "third" }],
          }),
        /maxWorkers/,
      );

      // Depth increments for child jobs; above maxDepth is rejected.
      store.finishJob(jobs[1]!.id, "completed");
      const parent = jobs[0]!;
      const child = service.submit({
        tenantId: owner.tenantId,
        userId: owner.id,
        parentJobId: parent.id,
        tasks: [{ goal: "child" }],
      })[0]!;
      assert.equal(child.input.depth, 1);
      assert.equal(child.parentJobId, parent.id);
      store.finishJob(child.id, "completed");
      const grandchild = service.submit({
        tenantId: owner.tenantId,
        userId: owner.id,
        parentJobId: child.id,
        tasks: [{ goal: "grandchild" }],
      })[0]!;
      assert.equal(grandchild.input.depth, 2);
      store.finishJob(grandchild.id, "completed");
      assert.throws(
        () =>
          service.submit({
            tenantId: owner.tenantId,
            userId: owner.id,
            parentJobId: grandchild.id,
            tasks: [{ goal: "too deep" }],
          }),
        /recursion protection/,
      );

      const cancelled = service.cancel(owner.tenantId, owner.id, jobs[0]!.id);
      assert.equal(cancelled?.status, "cancelled");
      assert.equal(service.cancel("other", owner.id, jobs[0]!.id), null);
      const completed = service.cancel(owner.tenantId, owner.id, grandchild.id);
      assert.equal(completed?.status, "completed");
      // non-subagent jobs are hidden from get/list
      const otherJob = store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "noop" });
      assert.equal(service.get(owner.tenantId, owner.id, otherJob.id), null);
      assert.equal(service.list(owner.tenantId, owner.id).some((j) => j.id === otherJob.id), false);
    } finally {
      store.close();
    }
  });

  it("waits for completion and handles timeout/missing jobs", async () => {
    const { store, owner, service } = setup();
    try {
      await assert.rejects(() => service.waitFor("missing", 5, 1), /job_not_found/);
      const job = service.submit({
        tenantId: owner.tenantId,
        userId: owner.id,
        tasks: [{ goal: "wait" }],
      })[0]!;
      store.finishJob(job.id, "completed", { result: "ok" });
      const finished = await service.waitFor(job.id, 100, 1);
      assert.equal(finished.status, "completed");

      const slow = service.submit({
        tenantId: owner.tenantId,
        userId: owner.id,
        tasks: [{ goal: "slow" }],
      })[0]!;
      await assert.rejects(() => service.waitFor(slow.id, 5, 1), /delegation_timeout/);
      assert.equal(store.getJob(slow.id)?.status, "failed");
      assert.equal(store.getJob(slow.id)?.error, "delegation_timeout");

      const runningFail = service.submit({
        tenantId: owner.tenantId,
        userId: owner.id,
        tasks: [{ goal: "running fail" }],
      })[0]!;
      store.claimNextJob("worker");
      await assert.rejects(() => service.waitFor(runningFail.id, 5, 1), /delegation_timeout/);
      assert.equal(store.getJob(runningFail.id)?.status, "failed");
    } finally {
      store.close();
    }
  });
});
