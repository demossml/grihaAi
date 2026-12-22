import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createPiToolBridge, getPiToolRegistry, registerPiToolRegistry, clearPiToolRegistry } from "../../.pi/extensions/telegram-bot/pi-tool-bridge.js";

describe("PiToolBridge", () => {
  it("captures pi.registerTool definitions into the shared ToolRegistry", () => {
    const registered: unknown[] = [];
    const fakePi = {
      registerTool(tool: unknown) {
        registered.push(tool);
      },
    } as unknown as ExtensionAPI;
    const extension: ExtensionFactory = (pi) => {
      pi.registerTool({
        name: "coffee_sales_sellers",
        label: "Coffee sales",
        description: "Seller sales rating",
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: [], details: undefined }),
      } as unknown as Parameters<ExtensionAPI["registerTool"]>[0]);
    };
    const bridge = createPiToolBridge([extension]);
    void bridge.extensions[0]!(fakePi);
    assert.equal(registered.length, 1);
    assert.equal(bridge.registry.has("coffee_sales_sellers"), true);
    const definitions = bridge.registry.definitionsFor(["coffee_sales_sellers"]);
    assert.equal(definitions[0]?.function.name, "coffee_sales_sellers");
    assert.equal(bridge.registry.metaFor("coffee_sales_sellers")?.write, false);
  });

  it("stores and clears session registries", () => {
    const bridge = createPiToolBridge([]);
    registerPiToolRegistry("session-1", bridge.registry);
    assert.equal(getPiToolRegistry("session-1"), bridge.registry);
    clearPiToolRegistry("session-1");
    assert.equal(getPiToolRegistry("session-1"), undefined);
  });
});
