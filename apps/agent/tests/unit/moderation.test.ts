import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ModerationService } from "../../src/services/moderation/ModerationService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(): ModerationService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moderation-"));
  dirs.push(dir);
  return new ModerationService(path.join(dir, "moderation.sqlite"));
}

describe("ModerationService", () => {
  it("creates dry-run decisions, requires approval and executes once", async () => {
    const svc = makeService();
    const rule = svc.addRule({
      workspaceId: "w1",
      chatId: "-1001",
      kind: "links",
      action: "delete",
    });
    const decision = svc.checkMessage({
      workspaceId: "w1",
      chatId: "-1001",
      messageId: "10",
      userId: "u1",
      text: "see https://example.com",
    });
    assert.ok(decision);
    assert.equal(decision.status, "queued");
    assert.equal(decision.dryRun, true);
    assert.equal(decision.ruleId, rule.id);

    let executed = 0;
    svc.setExecutor({
      execute: async () => {
        executed += 1;
        return { ok: true };
      },
    });
    assert.equal((await svc.executeDecision(decision.id, "owner", false)).reason, "not_approved");
    assert.equal(svc.decide(decision.id, true, "owner"), true);
    const dry = await svc.executeDecision(decision.id, "owner", true);
    assert.equal(dry.ok, true);
    assert.equal(dry.executed, false);
    assert.equal(executed, 0);

    // Second decision is approved then executed for real once.
    const decision2 = svc.checkMessage({
      workspaceId: "w1",
      chatId: "-1001",
      messageId: "11",
      userId: "u1",
      text: "https://example.org",
    })!;
    svc.decide(decision2.id, true, "owner");
    const live = await svc.executeDecision(decision2.id, "owner", false);
    assert.equal(live.ok, true);
    assert.equal(live.executed, true);
    assert.equal(executed, 1);
    assert.equal(svc.getDecision(decision2.id)?.status, "executed");
    assert.equal((await svc.executeDecision(decision2.id, "owner", false)).reason, "not_approved");
    assert.equal(svc.stats("-1001").executed, 1);
    svc.close();
  });

  it("detects keyword and flood rules deterministically", () => {
    const svc = makeService();
    svc.addRule({
      workspaceId: "w1",
      chatId: "-1002",
      kind: "keyword",
      pattern: "scam",
      action: "notify_owner",
    });
    assert.equal(
      svc.checkMessage({ workspaceId: "w1", chatId: "-1002", messageId: "1", userId: "u", text: "hello" }),
      undefined,
    );
    assert.equal(
      svc.checkMessage({ workspaceId: "w1", chatId: "-1002", messageId: "2", userId: "u", text: "SCAM now" })?.reason,
      "keyword",
    );

    svc.addRule({
      workspaceId: "w2",
      chatId: "-1003",
      kind: "flood",
      threshold: 2,
      windowSeconds: 60,
      action: "delete",
    });
    assert.equal(
      svc.checkMessage({ workspaceId: "w2", chatId: "-1003", messageId: "1", userId: "u", text: "a" }),
      undefined,
    );
    assert.equal(
      svc.checkMessage({ workspaceId: "w2", chatId: "-1003", messageId: "2", userId: "u", text: "b" })?.reason,
      "flood",
    );
    svc.close();
  });
});
