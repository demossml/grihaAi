import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { convertMcpToolsToSkill } from "./connectors/mcp.js";
import { generateApiSkillPackage } from "./api-skills.js";

describe("W2-08 CLI-07: base path is preserved", () => {
  it("keeps the base path in the mcp connector base url", () => {
    const converted = convertMcpToolsToSkill({
      baseUrl: "https://mcp.example.com/api/v1/",
      name: "prefixed-mcp",
      tools: [{ name: "list_items", description: "List items", risk: "read_only", inputSchema: { type: "object", properties: {} } }],
    });
    assert.equal(converted.baseUrl, "https://mcp.example.com/api/v1");
    assert.equal(converted.operations[0]!.path, "/tools/list_items");
  });

  it("ignores the path when the mcp base url has none", () => {
    const converted = convertMcpToolsToSkill({
      baseUrl: "https://mcp.example.com",
      name: "root-mcp",
      tools: [{ name: "list_items", description: "List items", risk: "read_only", inputSchema: { type: "object", properties: {} } }],
    });
    assert.equal(converted.baseUrl, "https://mcp.example.com");
  });

  it("moves the common path prefix into base_url for captured calls", () => {
    const pkg = generateApiSkillPackage({
      name: "prefixed-api",
      calls: [
        { method: "GET", url: "https://api.example.com/api/v1/items", status: 200, responseBody: { items: [] } },
        { method: "GET", url: "https://api.example.com/api/v1/orders", status: 200, responseBody: { orders: [] } },
      ],
    });
    assert.equal(pkg.manifest.base_url, "https://api.example.com/api/v1");
    const paths = pkg.manifest.operations.map((op) => op.path).sort();
    assert.deepEqual(paths, ["/items", "/orders"]);
    assert.deepEqual(
      pkg.tests.map((test) => test.request.url).sort(),
      ["https://api.example.com/api/v1/items", "https://api.example.com/api/v1/orders"],
    );
  });

  it("keeps root paths when captured calls share no directory prefix", () => {
    const pkg = generateApiSkillPackage({
      name: "mixed-api",
      calls: [
        { method: "GET", url: "https://api.example.com/v1/items", status: 200, responseBody: { items: [] } },
        { method: "GET", url: "https://api.example.com/v2/orders", status: 200, responseBody: { orders: [] } },
      ],
    });
    assert.equal(pkg.manifest.base_url, "https://api.example.com");
    const paths = pkg.manifest.operations.map((op) => op.path).sort();
    assert.deepEqual(paths, ["/v1/items", "/v2/orders"]);
  });
});
