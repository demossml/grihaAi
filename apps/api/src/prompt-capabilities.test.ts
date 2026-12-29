import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore, AppSecretVault } from "@griha/secretary-data";
import { buildDialogueContext } from "./app/turns/context-builder.js";

describe("W7-12 CTX-01 static prompt capability claims", () => {
  it("static prompt does not claim coffee or tgcli without those tools", () => {
    const saved = {
      GRIHA_COFFEE_TOKEN: process.env.GRIHA_COFFEE_TOKEN,
      GRIHA_APP_API_TOKEN: process.env.GRIHA_APP_API_TOKEN,
      GRIHA_COFFEE_BASE_URL: process.env.GRIHA_COFFEE_BASE_URL,
      GRIHA_COFFEE_AGENT_SECRET_REF: process.env.GRIHA_COFFEE_AGENT_SECRET_REF,
      GRIHA_COFFEE_STORE_UUID: process.env.GRIHA_COFFEE_STORE_UUID,
    };
    for (const key of Object.keys(saved) as Array<keyof typeof saved>) delete process.env[key];
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900012", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "caps" });
      const makeTurn = (key: string) =>
        store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: key }).turn;
      const before = buildDialogueContext({ store, turn: makeTurn("caps-1"), user: owner, userMessage: "Привет, как дела?", requestedMode: "agent" });
      const beforeText = before.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
      assert.equal(beforeText.includes("coffee_sales_sellers"), false);
      assert.equal(beforeText.includes("tgcli_status"), false);
      assert.equal(beforeText.includes("Для 6.7 Coffee с одноразовым ключом"), false);

      const vault = new AppSecretVault(store, Buffer.alloc(32, 71));
      vault.save({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "API_APP_67COFFEE_RU",
        value: "agt_test_value",
        host: "app.67coffee.ru",
      });
      const after = buildDialogueContext({ store, turn: makeTurn("caps-2"), user: owner, userMessage: "Привет, как дела?", requestedMode: "agent" });
      const afterText = after.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
      assert.equal(afterText.includes("## 6.7 Coffee"), true);
      assert.equal(afterText.includes("coffee_sales_sellers"), true);
      assert.equal(afterText.includes("Для одноразового ключа 6.7 Coffee"), true);
    } finally {
      store.close();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
