import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { filterPaletteCommands, navigationPaletteCommands, paletteRowsHtml } from "./command-palette.js";
import { parseShareTarget, protocolTextFromSearch, sharePayloadToText, shortcutFromSearch } from "../pwa/share-target.js";
import { normalizePushPayload } from "../pwa/push.js";
import { readThemePreference, resolveTheme } from "./theme.js";
import { detectBuiltinAi, localSummarize } from "./builtin-ai.js";
import { registerWebMcpTools, webMcpRegistry } from "./webmcp.js";
import { withViewTransition, viewTransitionName } from "./view-transition.js";

describe("UI 2026 platform contracts", () => {
  it("filters command palette navigation by capability and query", () => {
    const owner = navigationPaletteCommands((capability) => !capability || capability === "approvals.read" || capability === "chat");
    assert.ok(owner.some((item) => item.id === "nav:approvals"));
    assert.equal(owner.some((item) => item.id === "nav:providers"), false);
    assert.equal(filterPaletteCommands(owner, "approval").some((item) => item.id === "nav:approvals"), true);
    assert.match(paletteRowsHtml(owner.slice(0, 1)), /data-action="palette-run"/);
    const admin = navigationPaletteCommands((capability) => !capability || capability === "rooms", { people: true });
    const people = admin.find((item) => item.id === "nav:people");
    assert.equal(people?.screen, "rooms");
    assert.equal(navigationPaletteCommands((capability) => !capability || capability === "rooms").some((item) => item.id === "nav:people"), false);
  });

  it("parses share target payloads and shortcuts without losing URL", () => {
    const shared = parseShareTarget("?share=1&title=Hello&text=Body&url=https%3A%2F%2Fexample.com");
    assert.deepEqual(shared, { title: "Hello", text: "Body", url: "https://example.com" });
    assert.equal(sharePayloadToText(shared!), "Hello\nBody\nhttps://example.com");
    assert.equal(parseShareTarget("?share=1"), null);
    assert.equal(shortcutFromSearch("?shortcut=approvals"), "approvals");
    assert.equal(protocolTextFromSearch("?protocol=web%2Bgriha%3A%2F%2Fopen%3Ftext%3Dhi"), "web+griha://open?text=hi");
    assert.equal(protocolTextFromSearch("?protocol="), null);
  });

  it("normalizes push payload and caps notification actions to two", () => {
    const payload = normalizePushPayload({
      title: "Approval",
      body: "Allow tool?",
      url: "/app/approvals",
      actions: [
        { action: "approve", title: "Approve" },
        { action: "reject", title: "Reject" },
        { action: "extra", title: "Ignored" },
      ],
    });
    assert.equal(payload.title, "Approval");
    assert.equal(payload.actions?.length, 2);
    assert.equal(normalizePushPayload(null).title, "Гриша");
  });

  it("resolves system theme preference and keeps explicit overrides", () => {
    assert.equal(readThemePreference({ getItem: () => null }), "system");
    assert.equal(readThemePreference({ getItem: () => "dark" }), "dark");
    assert.equal(resolveTheme("system", false), "light");
    assert.equal(resolveTheme("system", true), "dark");
  });

  it("feature-detects built-in AI and WebMCP without throwing in unsupported environments", async () => {
    const caps = detectBuiltinAi();
    assert.equal(typeof caps.prompt, "boolean");
    assert.equal(await localSummarize("hello"), null);
    assert.equal(webMcpRegistry(), null);
    const dispose = registerWebMcpTools([], true);
    dispose();
  });

  it("falls back to plain updates and produces valid view-transition names", async () => {
    let updated = false;
    await withViewTransition(() => { updated = true; });
    assert.equal(updated, true);
    assert.equal(viewTransitionName("room/123"), "vt-room-123");
  });
});
