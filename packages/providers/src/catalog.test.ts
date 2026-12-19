import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { providerCapabilities, providerDescriptor } from "./capabilities.js";
import { applyModelCatalog, bundledModelCatalog, type CatalogModel } from "./model-catalog.js";

describe("provider capabilities", () => {
  it("deepseek is implemented and honest about missing audio", () => {
    const caps = providerCapabilities("deepseek");
    assert.equal(caps.implemented, true);
    assert.equal(caps.streaming, true);
    assert.equal(caps.tools, true);
    assert.equal(caps.audioIn, false);
    assert.equal(providerDescriptor("anthropic").capabilities.implemented, false);
    assert.ok(providerDescriptor("deepseek").limitations.length > 0);
  });
});

describe("model catalog", () => {
  it("moves default and aliases to the catalog default", () => {
    const models: CatalogModel[] = [
      { slug: "old-default", name: "Old", isDefault: true, aliases: ["legacy-alias"] },
      { slug: "deepseek-chat", name: "Chat" },
      { slug: "retired", name: "Retired" },
    ];
    const catalog = {
      provider: "deepseek" as const,
      updatedAt: "2026-12-18T00:00:00.000Z",
      defaultChatModel: "deepseek-chat",
      models: [
        { slug: "deepseek-chat", name: "Chat", status: "current" as const },
        { slug: "retired", name: "Retired", status: "legacy" as const },
      ],
    };
    const result = applyModelCatalog(models, catalog);
    const chat = result.find((m) => m.slug === "deepseek-chat");
    assert.equal(chat?.isDefault, true);
    assert.deepEqual(chat?.aliases, ["legacy-alias"]);
    assert.equal(result.find((m) => m.slug === "old-default")?.isDefault, undefined);
    assert.equal(result.find((m) => m.slug === "retired")?.isLegacy, true);
    // Bundled DeepSeek catalog now points at current slugs only (R-05).
    const bundled = bundledModelCatalog("deepseek");
    const current = (bundled?.models ?? []).filter((model) => model.status === "current").map((model) => model.slug).sort();
    assert.deepEqual(current, ["deepseek-flash", "deepseek-v4-pro"]);
    assert.equal(bundled?.models.find((model) => model.slug === "deepseek-chat")?.status, "discontinued");
    assert.equal(bundled?.models.find((model) => model.slug === "deepseek-reasoner")?.status, "discontinued");
    assert.equal(bundled?.models.find((model) => model.slug === "deepseek-flash")?.capabilities?.vision, true);
  });
});
