import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan } from "./index.js";
import { PARITY_FIXTURES } from "./parity.fixtures.js";

describe("Telegram/PWA parity", () => {
  for (const fixture of PARITY_FIXTURES) {
    it(`same canonical plan for: ${fixture.text}`, () => {
      const base = {
        tenantId: "t1",
        userId: "u1",
        chatId: "c1",
        sessionId: "s1",
        mode: "auto" as const,
        text: fixture.text,
        isGroupChat: fixture.text.includes("чате"),
      };
      const telegram = buildDecisionPlan({ ...base, channel: "telegram" });
      const pwa = buildDecisionPlan({ ...base, channel: "pwa" });
      for (const plan of [telegram, pwa]) {
        assert.equal(plan.intent.domain, fixture.domain, fixture.text);
        assert.equal(plan.intent.action, fixture.action, fixture.text);
        assert.equal(plan.approval.required, fixture.approval, fixture.text);
        assert.deepEqual(plan.allowedTools, fixture.tools, fixture.text);
        assert.deepEqual(plan.memoryPlan.read.map((item) => item.scope), telegram.memoryPlan.read.map((item) => item.scope));
        assert.equal(plan.mode, telegram.mode);
        assert.equal(plan.skill?.id ?? null, telegram.skill?.id ?? null);
      }
      assert.deepEqual(telegram.allowedTools, pwa.allowedTools);
      assert.deepEqual(telegram.trace.memoryRead, pwa.trace.memoryRead);
      assert.deepEqual(telegram.memoryPlan, pwa.memoryPlan);
    });
  }
});
