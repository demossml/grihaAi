import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateToolPolicy } from "./tool-policy.js";

const MANIFEST = {
  coffee_sales_sellers: { name: "coffee_sales_sellers" },
  http_request: { name: "http_request" },
  legacy_alias: { name: "canonical_tool", aliases: ["legacy_alias"] },
};

describe("evaluateToolPolicy", () => {
  it("allows a tool from the plan and its aliases", () => {
    assert.equal(
      evaluateToolPolicy({
        toolName: "coffee_sales_sellers",
        allowedTools: ["coffee_sales_sellers"],
        lookupManifest: (name) => MANIFEST[name as keyof typeof MANIFEST],
        enforce: true,
      }).allowed,
      true,
    );
    assert.equal(
      evaluateToolPolicy({
        toolName: "legacy_alias",
        allowedTools: ["canonical_tool"],
        lookupManifest: (name) => MANIFEST[name as keyof typeof MANIFEST],
        enforce: true,
      }).allowed,
      true,
    );
  });

  it("blocks undeclared and disallowed tools with distinct reasons", () => {
    assert.deepEqual(
      evaluateToolPolicy({
        toolName: "unknown_tool",
        allowedTools: ["coffee_sales_sellers"],
        lookupManifest: (name) => MANIFEST[name as keyof typeof MANIFEST],
        enforce: true,
      }),
      { allowed: false, reason: "tool_not_in_manifest" },
    );
    assert.deepEqual(
      evaluateToolPolicy({
        toolName: "http_request",
        allowedTools: ["coffee_sales_sellers"],
        lookupManifest: (name) => MANIFEST[name as keyof typeof MANIFEST],
        enforce: true,
      }),
      { allowed: false, reason: "tool_not_allowed_by_plan" },
    );
  });
});
