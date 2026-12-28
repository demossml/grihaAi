import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildCoffee67SkillInput,
  convertMcpToolsToSkill,
  convertOpenApiToSkill,
  importApiSkillManifestToV2,
  type ApiSkillManifest,
} from "../index.js";

describe("skill connectors", () => {
  it("converts OpenAPI 3 operations into typed read/write skill operations", () => {
    const spec = {
      openapi: "3.0.0",
      info: { title: "Shop API", version: "1.0.0" },
      servers: [{ url: "https://shop.example.com/api" }],
      paths: {
        "/items/{id}": {
          get: {
            operationId: "get_item",
            summary: "Get item",
            parameters: [
              { name: "id", in: "path", required: true, schema: { type: "string" } },
              { name: "expand", in: "query", schema: { type: "boolean" } },
            ],
            responses: {
              "200": {
                description: "ok",
                content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
              },
            },
          },
        },
        "/orders": {
          post: {
            operationId: "create_order",
            summary: "Create order",
            requestBody: {
              required: true,
              content: { "application/json": { schema: { type: "object", properties: { amount: { type: "number" }, idempotency_key: { type: "string" } }, required: ["amount"] } } },
            },
            responses: { "201": { description: "created" } },
          },
        },
      },
    };
    const converted = convertOpenApiToSkill({ spec, secretRef: "secret:SHOP_KEY" });
    assert.equal(converted.baseUrl, "https://shop.example.com/api");
    assert.equal(converted.name, "shop-api");
    assert.equal(converted.secretRef, "secret:SHOP_KEY");
    assert.equal(converted.operations.length, 2);
    const get = converted.operations.find((op) => op.id === "get_item")!;
    assert.equal(get.method, "GET");
    assert.equal(get.path, "/items/{id}");
    assert.deepEqual((get.input_schema as { required?: string[] }).required, ["id"]);
    assert.equal((get.output_schema as { type?: string }).type, "object");
    const create = converted.operations.find((op) => op.id === "create_order")!;
    assert.equal(create.method, "POST");
    assert.equal(create.risk, "write");
    assert.equal(create.requires_approval, true);
    assert.equal(create.idempotency_key, "required");
    assert.ok((create.input_schema as { properties: Record<string, unknown> }).properties.amount);
  });

  it("converts Swagger 2 specs using host/basePath/schemes", () => {
    const spec = {
      swagger: "2.0",
      info: { title: "Legacy API", version: "1" },
      host: "legacy.example.com",
      basePath: "/v2",
      schemes: ["https"],
      paths: {
        "/status": { get: { responses: { "200": { description: "ok", schema: { type: "object", properties: { ok: { type: "boolean" } } } } } } },
      },
    };
    const converted = convertOpenApiToSkill({ spec });
    assert.equal(converted.baseUrl, "https://legacy.example.com/v2");
    assert.equal(converted.operations[0]!.id, "get_status");
    assert.equal(converted.operations[0]!.risk, "read_only");
  });

  it("converts MCP tools preserving read hints and marking unclassified tools as write", () => {
    const converted = convertMcpToolsToSkill({
      baseUrl: "https://mcp.example.com",
      pathPrefix: "/rpc/tools",
      tools: [
        { name: "list_tickets", description: "List tickets", inputSchema: { properties: { status: { type: "string" } } } },
        { name: "create_ticket", description: "Create ticket", inputSchema: { properties: { title: { type: "string" } }, required: ["title"] } },
      ],
    });
    assert.equal(converted.name, "mcp-example-com");
    assert.equal(converted.operations.length, 2);
    const list = converted.operations.find((op) => op.id === "list_tickets")!;
    assert.equal(list.method, "GET");
    assert.equal(list.path, "/rpc/tools/list_tickets");
    assert.equal(list.risk, "read_only");
    assert.equal(list.requires_approval, false);
    const create = converted.operations.find((op) => op.id === "create_ticket")!;
    assert.equal(create.method, "POST");
    assert.equal(create.risk, "write");
    assert.equal(create.requires_approval, true);
  });

  it("imports a v1 api skill manifest and ships the coffee67 migration definition", () => {
    const manifest: ApiSkillManifest = {
      schema_version: 1,
      name: "old-api",
      display_name: "Old API",
      base_url: "https://old.example.com",
      auth: { type: "secret_ref", secret_ref: "secret:OLD_KEY", placement: "bearer" },
      allowed_hosts: ["old.example.com"],
      risk: "mixed",
      operations: [
        { id: "get_items", method: "GET", path: "/items" },
        { id: "create_item", method: "POST", path: "/items" },
      ],
    };
    const converted = importApiSkillManifestToV2(manifest);
    assert.equal(converted.name, "old-api");
    assert.equal(converted.operations.length, 2);
    const post = converted.operations.find((op) => op.id === "create_item")!;
    assert.equal(post.requires_approval, true);
    assert.equal(post.idempotency_key, "required");
    assert.ok(post.input_schema);
    assert.ok(post.output_schema);
    const coffee = buildCoffee67SkillInput();
    assert.equal(coffee.name, "coffee67");
    assert.equal(coffee.baseUrl, "https://app.67coffee.ru/api/agent/v1");
    assert.deepEqual(
      coffee.operations.map((op) => op.id).sort(),
      ["me", "sales_sellers", "stores", "timesheet", "timesheet_periods"],
    );
    assert.ok(coffee.operations.every((op) => op.risk === "read_only" && op.requires_approval === false));
  });
});
