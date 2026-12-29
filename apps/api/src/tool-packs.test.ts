import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveStableToolPack, TOOL_PACKS } from "./app/turns/tool-packs.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

function resolveToolPackWithAllPacks(): { packs: string[]; tools: string[] } {
  const packs = ["core", "web", "coffee", "tgcli", "knowledge", "finance", "cron"];
  const tools = packs.flatMap((pack) => TOOL_PACKS[pack] ?? []).slice(0, 24);
  return { packs, tools };
}

describe("stable tool packs (stage 2)", () => {
  it("keeps the advertised tool list stable and only grows when a new pack is needed", () => {
    const core = resolveStableToolPack({
      conversationId: "c1",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["reminder_create"],
      previous: null,
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    assert.ok(core.tools.includes("task_list"));
    assert.ok(core.tools.includes("reminder_create"));
    assert.equal(core.packs.includes("core"), true);

    const same = resolveStableToolPack({
      conversationId: "c1",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["task_list"],
      previous: { packs: core.packs, tools: core.tools },
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    assert.deepEqual(same.tools, core.tools, "within the same pack tools must not change");
    assert.equal(same.changed, false);

    const withWeb = resolveStableToolPack({
      conversationId: "c1",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["http_request"],
      previous: { packs: core.packs, tools: core.tools },
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    assert.ok(withWeb.tools.includes("http_request"));
    assert.ok(withWeb.tools.includes("task_list"), "existing core tools stay in the stable pack");
    assert.equal(withWeb.changed, true);
    assert.deepEqual(withWeb.tools.slice(0, core.tools.length), core.tools, "tool order is deterministic: old prefix is preserved");
    assert.ok(TOOL_PACKS.web!.every((name) => withWeb.tools.includes(name)));
  });

  it("preserves the previous tool prefix when a pack earlier in canonical order is added", () => {
    const skillsFirst = resolveStableToolPack({
      conversationId: "c-order",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["skill_list"],
      previous: null,
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    assert.ok(skillsFirst.tools.includes("skill_list"));
    const coffeeAdded = resolveStableToolPack({
      conversationId: "c-order",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["coffee_sales_sellers"],
      previous: { packs: skillsFirst.packs, tools: skillsFirst.tools },
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    assert.ok(coffeeAdded.tools.includes("coffee_sales_sellers"));
    assert.deepEqual(
      coffeeAdded.tools.slice(0, skillsFirst.tools.length),
      skillsFirst.tools,
      "adding an earlier pack must append tools instead of reordering the cached prefix",
    );
    assert.equal(coffeeAdded.changed, true);
  });

  it("keeps current selected tools even when the accumulated pack hits the size limit", () => {
    const previous = resolveToolPackWithAllPacks();
    const resolved = resolveStableToolPack({
      conversationId: "c-limit",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["cron_create", "task_list"],
      previous,
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    assert.ok(resolved.tools.includes("cron_create"));
    assert.ok(resolved.tools.includes("task_list"));
    assert.ok(resolved.tools.length <= 24);
  });

  it("respects capability and skill allowlists in advertised tools", () => {
    const resolved = resolveStableToolPack({
      conversationId: "c1",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["task_create"],
      previous: null,
      allowedToolNames: new Set(["task_create"]),
      skillToolAllowlist: new Set(["task_create"]),
    });
    assert.deepEqual(resolved.tools, ["task_create"]);
  });

  it("core pack does not advertise unselected write tools", () => {
    const readOnly = resolveStableToolPack({
      conversationId: "c-core",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["web_search"],
      previous: null,
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    for (const writeTool of ["task_create", "reminder_create", "memory_save"]) {
      assert.equal(readOnly.tools.includes(writeTool), false, `${writeTool} must not be advertised without selection`);
    }
    const withWrite = resolveStableToolPack({
      conversationId: "c-core",
      tenantId: "t1",
      mode: "agent",
      selectedToolNames: ["task_create"],
      previous: null,
      allowedToolNames: null,
      skillToolAllowlist: null,
    });
    assert.equal(withWrite.tools.includes("task_create"), true);
  });

  it("keeps advertised tools byte-stable across volatile context changes in a conversation", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900003", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Tools" });
      const firstTurn = store.createTurn({
        conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "tools-1",
      }).turn;
      const first = buildDialogueContext({
        store, turn: firstTurn, user: owner, userMessage: "Напомни завтра позвонить Ивану", requestedMode: "agent",
      });
      assert.ok(first.selectedToolNames.includes("reminder_create"));
      assert.ok(first.advertisedToolNames.includes("task_list"));
      const firstAdvertised = [...first.advertisedToolNames];
      store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Пользователь любит кофе" });

      const secondTurn = store.createTurn({
        conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "tools-2",
      }).turn;
      const second = buildDialogueContext({
        store, turn: secondTurn, user: owner, userMessage: "Покажи список задач", requestedMode: "agent",
      });
      assert.deepEqual(second.advertisedToolNames, firstAdvertised, "volatile memory must not change advertised tools");
      assert.ok(second.selectedToolNames.includes("task_list"), "per-turn decision plan still selects task_list");

      const thirdTurn = store.createTurn({
        conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "tools-3",
      }).turn;
      const third = buildDialogueContext({
        store, turn: thirdTurn, user: owner, userMessage: "Сделай HTTP запрос к https://example.com/api", requestedMode: "agent",
      });
      assert.ok(third.selectedToolNames.includes("http_request"));
      assert.ok(third.advertisedToolNames.includes("http_request"));
      assert.ok(third.advertisedToolNames.includes("task_list"));
      assert.deepEqual(third.advertisedToolNames.slice(0, firstAdvertised.length), firstAdvertised);
    } finally {
      store.close();
    }
  });
});
