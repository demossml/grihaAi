import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan, DEFAULT_TOOL_MANIFEST } from "./index.js";
import { PARITY_FIXTURES } from "./parity.fixtures.js";

const PWA_NAMES = new Set(
  DEFAULT_TOOL_MANIFEST.filter((entry) => entry.channels.includes("pwa")).map((entry) => entry.name),
);

describe("Telegram/PWA parity", () => {
  for (const fixture of PARITY_FIXTURES) {
    it(`same domain/action for: ${fixture.text}`, () => {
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
      assert.equal(telegram.intent.domain, fixture.domain, fixture.text);
      assert.equal(telegram.intent.action, fixture.action, fixture.text);
      assert.equal(telegram.approval.required, fixture.approval, fixture.text);
      assert.deepEqual(telegram.allowedTools, fixture.tools, `telegram tools: ${fixture.text}`);

      assert.equal(pwa.intent.domain, fixture.domain, fixture.text);
      assert.equal(pwa.intent.action, fixture.action, fixture.text);
      assert.equal(pwa.approval.required, fixture.approval, fixture.text);

      const expectedPwa = fixture.tools.filter((name) => PWA_NAMES.has(name));
      assert.deepEqual(pwa.allowedTools, expectedPwa, `pwa tools: ${fixture.text}`);
      assert.equal(pwa.mode, telegram.mode);
      assert.equal(pwa.skill?.id ?? null, telegram.skill?.id ?? null);
    });
  }
});
