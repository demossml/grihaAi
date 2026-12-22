import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseEvolutionCommand } from "./evolution-trigger.js";

const NOW = new Date("2026-12-22T12:00:00.000Z");

describe("parseEvolutionCommand", () => {
  it("recognizes owner investigation commands", () => {
    const start = parseEvolutionCommand({
      text: "Гриша, подними контур исследования",
      conversationId: "pwa:1",
      turnId: "turn_1",
      channel: "pwa",
      now: NOW,
    });
    assert.equal(start?.trigger, "manual");
    assert.equal(start?.scope.kind, "last_window");
    assert.equal(start?.scope.from, "2026-12-21T12:00:00.000Z");
    assert.equal(start?.scope.to, NOW.toISOString());
    assert.equal(start?.context.conversation_id, "pwa:1");

    const messages = parseEvolutionCommand({
      text: "Исследуй последние 10 сообщений",
      conversationId: "tg:42",
      channel: "telegram",
      now: NOW,
    });
    assert.equal(messages?.scope.kind, "last_messages");
    assert.equal(messages?.scope.count, 10);
    assert.equal(messages?.scope.conversation_id, "tg:42");
  });

  it("maps errors and feedback to scoped investigations", () => {
    const errors = parseEvolutionCommand({
      text: "Проверь ошибки за час",
      conversationId: "pwa:1",
      channel: "pwa",
      now: NOW,
    });
    assert.equal(errors?.scope.kind, "last_window");
    assert.equal(errors?.scope.severity, "ERROR");
    assert.equal(errors?.scope.from, "2026-12-22T11:00:00.000Z");

    const feedback = parseEvolutionCommand({
      text: "Гриша, ты ошибся, продажи не за тот день",
      conversationId: "tg:42",
      turnId: "turn_9",
      messageIds: ["m1", "m2"],
      channel: "telegram",
      now: NOW,
    });
    assert.equal(feedback?.trigger, "user_feedback");
    assert.equal(feedback?.scope.kind, "last_messages");
    assert.equal(feedback?.scope.count, 10);
    assert.equal(feedback?.context.turn_id, "turn_9");
    assert.deepEqual(feedback?.context.message_ids, ["m1", "m2"]);
    assert.match(String(feedback?.context.correction), /продажи не за тот день/);
  });

  it("routes requests to hand current errors over to Evolution", () => {
    const transfer = parseEvolutionCommand({
      text: "Какие ошибки у тебя произошли передай их в исследовательский контур",
      conversationId: "pwa:1",
      turnId: "turn_10",
      channel: "pwa",
      now: NOW,
    });
    assert.equal(transfer?.trigger, "manual");
    assert.equal(transfer?.scope.kind, "last_messages");
    assert.equal(transfer?.scope.conversation_id, "pwa:1");
    assert.equal(transfer?.context.turn_id, "turn_10");

    const explicit = parseEvolutionCommand({
      text: "подними исследовательский контур",
      conversationId: "pwa:1",
      channel: "pwa",
      now: NOW,
    });
    assert.equal(explicit?.scope.kind, "last_window");
    assert.equal(transfer?.budget.max_tokens, 32000);

    const pastTense = parseEvolutionCommand({
      text: "Гриша ты ошибался что было не так",
      conversationId: "pwa:1",
      channel: "pwa",
      now: NOW,
    });
    assert.equal(pastTense?.trigger, "user_feedback");
    assert.equal(pastTense?.scope.kind, "last_messages");
  });

  it("ignores normal messages", () => {
    assert.equal(parseEvolutionCommand({ text: "Как дела?" }), null);
    assert.equal(parseEvolutionCommand({ text: "Рейтинг продавцов за месяц" }), null);
  });
});
