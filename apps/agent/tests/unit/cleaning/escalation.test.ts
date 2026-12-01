import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cleaningCallbackData,
  cleaningEscalationKeyboard,
  formatEscalationMessage,
  maybeEscalateCleaningCheck,
  resolveEscalationPolicy,
  shouldEscalate,
  telegramMessageLink,
} from "../../../src/services/cleaning/escalation.js";
import type { CleaningCheckRecord } from "../../../src/services/cleaning/types.js";

function record(patch: Partial<CleaningCheckRecord> = {}): CleaningCheckRecord {
  return {
    id: "c1",
    chatId: "-1001234567890",
    messageId: "77",
    zone: "санузел",
    verdict: "bad",
    ok: [],
    issues: ["грязь на полу"],
    confidence: 0.8,
    status: "new",
    source: "telegram",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...patch,
  };
}

describe("escalation policy", () => {
  it("default dm; off/confirm читаются из правил", () => {
    assert.equal(resolveEscalationPolicy([]), "dm");
    assert.equal(resolveEscalationPolicy([{ key: "cleaning_escalation", value: "off" } as never]), "off");
    assert.equal(
      resolveEscalationPolicy([{ key: "cleaning_escalation", value: "confirm" } as never]),
      "confirm",
    );
  });

  it("shouldEscalate: bad и low-confidence unknown; ok/remarks — нет", () => {
    assert.equal(shouldEscalate({ verdict: "bad", confidence: 0.8 }), true);
    assert.equal(shouldEscalate({ verdict: "unknown", confidence: 0.4 }), true);
    assert.equal(shouldEscalate({ verdict: "unknown", confidence: 0.9 }), false);
    assert.equal(shouldEscalate({ verdict: "ok", confidence: 1 }), false);
    assert.equal(shouldEscalate({ verdict: "remarks", confidence: 0.8 }), false);
  });

  it("format: факты, без имён", () => {
    const text = formatEscalationMessage(record(), { chatTitle: "6.7 Багратиона" });
    assert.match(text, /санузел/);
    assert.match(text, /грязь на полу/);
    assert.match(text, /6\.7 Багратиона/);
    assert.doesNotMatch(text, /Маша/);
  });

  it("callback data ≤ 64 байт и кнопки confirm/dismiss", () => {
    const data = cleaningCallbackData("123e4567-e89b-12d3-a456-426614174000");
    assert.ok(Buffer.byteLength(data.confirm) <= 64);
    assert.ok(Buffer.byteLength(data.dismiss) <= 64);
    assert.equal(cleaningEscalationKeyboard("c1")[0].length, 2);
  });

  it("message link только для supergroup", () => {
    assert.equal(telegramMessageLink("-1001234567890", "77"), "https://t.me/c/1234567890/77");
    assert.equal(telegramMessageLink("-5400215325", "77"), undefined);
  });
});

describe("maybeEscalateCleaningCheck", () => {
  it("policy off → не отправляет", async () => {
    let sent = 0;
    const out = await maybeEscalateCleaningCheck(record(), {
      policy: "off",
      ownerId: "1",
      send: async () => {
        sent++;
        return true;
      },
      markEscalated: () => undefined,
    });
    assert.equal(out.escalated, false);
    assert.equal(sent, 0);
  });

  it("bad + dm → отправляет owner без кнопок, помечает escalated", async () => {
    const calls: Array<{ to: number; text: string; buttons?: unknown }> = [];
    let marked = "";
    const out = await maybeEscalateCleaningCheck(record(), {
      policy: "dm",
      ownerId: "5700958253",
      chatTitle: "6.7",
      send: async (to, text, extra) => {
        calls.push({ to, text, buttons: extra?.inlineButtons });
        return true;
      },
      markEscalated: (id) => {
        marked = id;
      },
    });
    assert.equal(out.escalated, true);
    assert.equal(calls[0].to, 5700958253);
    assert.equal(calls[0].buttons, undefined);
    assert.equal(marked, "c1");
  });

  it("confirm → кнопки confirm/dismiss", async () => {
    let buttons: unknown;
    await maybeEscalateCleaningCheck(record(), {
      policy: "confirm",
      ownerId: "1",
      send: async (_to, _text, extra) => {
        buttons = extra?.inlineButtons;
        return true;
      },
      markEscalated: () => undefined,
    });
    assert.equal(Array.isArray(buttons), true);
  });

  it("ok → не эскалирует", async () => {
    let sent = 0;
    await maybeEscalateCleaningCheck(record({ verdict: "ok", issues: [] }), {
      policy: "dm",
      ownerId: "1",
      send: async () => {
        sent++;
        return true;
      },
      markEscalated: () => undefined,
    });
    assert.equal(sent, 0);
  });

  it("нет получателя → no-recipient", async () => {
    const out = await maybeEscalateCleaningCheck(record(), {
      policy: "dm",
      send: async () => true,
      markEscalated: () => undefined,
    });
    assert.equal(out.reason, "no-recipient");
  });

  it("send failed → не помечает escalated", async () => {
    let marked = false;
    const out = await maybeEscalateCleaningCheck(record(), {
      policy: "dm",
      ownerId: "1",
      send: async () => false,
      markEscalated: () => {
        marked = true;
      },
    });
    assert.equal(out.reason, "send-failed");
    assert.equal(marked, false);
  });

  it("повторная эскалация того же check id → already-escalated", async () => {
    const out = await maybeEscalateCleaningCheck(record({ status: "escalated" }), {
      policy: "dm",
      ownerId: "1",
      send: async () => true,
      markEscalated: () => undefined,
    });
    assert.equal(out.reason, "already-escalated");
  });
});
