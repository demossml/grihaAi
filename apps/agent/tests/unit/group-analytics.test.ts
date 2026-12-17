import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GroupAnalyticsService } from "../../src/services/analytics/GroupAnalyticsService.js";
import { GroupMemoryService } from "../../src/services/memory/GroupMemoryService.js";
import { ModerationService } from "../../src/services/moderation/ModerationService.js";
import { HandoffService } from "../../src/services/handoff/HandoffService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("GroupAnalyticsService", () => {
  it("aggregates memory, moderation and handoffs without raw text", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "analytics-"));
    dirs.push(dir);
    const memory = new GroupMemoryService(path.join(dir, "memory.sqlite"), () => "2026-12-17T10:00:00.000Z");
    memory.observeMessage({
      chatId: "-1001",
      messageId: "1",
      userId: "u1",
      text: "Решили: запустить проект в пятницу",
    });
    const moderation = new ModerationService(path.join(dir, "moderation.sqlite"));
    moderation.addRule({ workspaceId: "-1001", chatId: "-1001", kind: "links", action: "delete" });
    moderation.checkMessage({
      workspaceId: "-1001",
      chatId: "-1001",
      messageId: "2",
      userId: "u1",
      text: "https://example.com",
    });
    const handoffs = new HandoffService(path.join(dir, "handoffs.sqlite"), () => new Date("2026-12-17T10:00:00.000Z"));
    handoffs.create({ workspaceId: "-1001", chatId: "-1001", reason: "question" });

    const analytics = new GroupAnalyticsService({
      memory,
      moderation,
      handoffs,
      now: () => new Date("2026-12-17T12:00:00.000Z"),
    });
    const insights = await analytics.buildInsights("-1001", 24);
    assert.equal(insights.messages, 0);
    assert.equal(insights.decisions, 1);
    assert.equal(insights.moderation.queued, 1);
    assert.equal(insights.handoffs.open, 1);
    assert.equal(JSON.stringify(insights).includes("Решили"), false);
    moderation.close();
    memory.close();
    handoffs.close();
  });
});
