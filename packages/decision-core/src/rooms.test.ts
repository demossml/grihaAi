import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan, type DecisionInput } from "./index.js";

const ROOM_TOOLS = ["room_list", "room_history", "room_search"];
const BASE = ["memory_save", "memory_search", "task_list", "http_request", "web_search"];

function input(text: string, availableTools: string[]): DecisionInput {
  return { tenantId: "t1", userId: "u1", chatId: "c1", channel: "pwa", sessionId: "c1", mode: "auto", text, role: "owner", availableTools };
}

describe("rooms domain routing", () => {
  it("routes room history requests to room_history when available", () => {
    const plan = buildDecisionPlan(input("Что писали в комнате Маркетинг про договор?", [...BASE, ...ROOM_TOOLS]));
    assert.equal(plan.intent.domain, "rooms");
    assert.ok(plan.allowedTools.includes("room_history"));
    assert.ok(plan.allowedTools.includes("room_list"));
    assert.equal(plan.allowedTools.includes("room_search"), false);
  });

  it("routes room list and search actions", () => {
    const list = buildDecisionPlan(input("Покажи список комнат", [...BASE, ...ROOM_TOOLS]));
    assert.equal(list.intent.domain, "rooms");
    assert.equal(list.intent.action, "rooms.list");
    assert.ok(list.allowedTools.includes("room_list"));
    const search = buildDecisionPlan(input("Найди в комнатах про договор аренды", [...BASE, ...ROOM_TOOLS]));
    assert.equal(search.intent.domain, "rooms");
    assert.equal(search.intent.action, "rooms.search");
    assert.ok(search.allowedTools.includes("room_search"));
  });

  it("never advertises room tools when they are not available", () => {
    const plan = buildDecisionPlan(input("Что писали в комнате Маркетинг?", BASE));
    assert.equal(plan.allowedTools.some((name) => name.startsWith("room_")), false);
  });
});
