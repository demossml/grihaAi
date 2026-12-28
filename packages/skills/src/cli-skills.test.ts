import { describe, it } from "node:test";
import assert from "node:assert/strict";
import YAML from "yaml";
import {
  DEFAULT_SKILL_LIMITS,
  cliSkillNameValid,
  generateCliSkillPackage,
  hashCliSkillFiles,
  nextCliSkillVersion,
  validateCliSkillManifest,
  validateJsonSchema,
  type CliSkillManifestV2,
} from "./index.js";

function baseManifest(overrides: Partial<CliSkillManifestV2> = {}): CliSkillManifestV2 {
  return {
    schema_version: 2,
    name: "demo-api",
    display_name: "Demo API",
    description: "Demo",
    base_url: "https://api.example.com",
    auth: { type: "secret_ref", secret_ref: "secret:DEMO_KEY", placement: "bearer" },
    allowed_hosts: ["api.example.com"],
    risk: "read_only",
    runtime: { kind: "node", version: "1.0.0", entrypoint: "bin/demo-api.mjs", command: "demo-api", sandbox: "strict" },
    limits: { ...DEFAULT_SKILL_LIMITS },
    operations: [
      {
        id: "get_items",
        method: "GET",
        path: "/items",
        input_schema: { type: "object", properties: { store: { type: "string" } } },
        output_schema: { type: "object", properties: { items: { type: "array" } } },
        risk: "read_only",
        requires_approval: false,
        replay_policy: "replay",
      },
    ],
    provenance: { source_type: "explicit", generator_version: 2 },
    ...overrides,
  };
}

describe("CLI skill manifest v2", () => {
  it("generates a standalone package with manifest v2, schemas, fixtures and broker CLI", () => {
    const pkg = generateCliSkillPackage({
      name: "demo-api",
      displayName: "Demo API",
      baseUrl: "https://api.example.com",
      secretRef: "secret:DEMO_KEY",
      operations: [
        { id: "get_items", method: "GET", path: "/items", summary: "List items" },
        {
          id: "create_order",
          method: "POST",
          path: "/orders",
          summary: "Create order",
          revert_ref: "cancel_order",
          input_schema: { type: "object", properties: { idempotency_key: { type: "string" }, amount: { type: "number" } }, required: ["idempotency_key", "amount"] },
          output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        },
        { id: "cancel_order", method: "POST", path: "/orders/{id}/cancel", summary: "Cancel order" },
      ],
      version: "1.2.3",
      sourceType: "explicit",
    });
    assert.equal(pkg.manifest.schema_version, 2);
    assert.equal(pkg.manifest.runtime.sandbox, "strict");
    assert.equal(pkg.manifest.runtime.entrypoint, "bin/demo-api.mjs");
    assert.equal(pkg.manifest.risk, "mixed");
    const createOrder = pkg.manifest.operations.find((op) => op.id === "create_order")!;
    assert.equal(createOrder.requires_approval, true);
    assert.equal(createOrder.idempotency_key, "required");
    assert.equal(createOrder.revert_ref, "cancel_order");
    assert.ok(pkg.files["tool.yaml"]);
    assert.ok(pkg.files["SKILL.md"]);
    assert.ok(pkg.files["package.json"]);
    assert.ok(pkg.files["tests/cases.json"]);
    assert.ok(pkg.files["fixtures/sample.json"]);
    assert.ok(pkg.files["bin/demo-api.mjs"]);
    const parsed = YAML.parse(pkg.files["tool.yaml"]!) as CliSkillManifestV2;
    assert.equal(parsed.schema_version, 2);
    assert.equal(parsed.name, "demo-api");
    // CLI never does direct fetch and always goes through the stdio host broker.
    assert.match(pkg.files["bin/demo-api.mjs"]!, /GRIHA_SKILL_BROKER/);
    assert.equal(pkg.files["bin/demo-api.mjs"]!.includes("fetch("), false);
    assert.equal(pkg.files["SKILL.md"]!.includes("API_APP_67COFFEE"), false);
    assert.equal(typeof hashCliSkillFiles(pkg.files), "string");
    assert.equal(hashCliSkillFiles(pkg.files).length, 64);
  });

  it("validates manifest v2 rules: approval, hosts, secrets, path, revert refs and limits", () => {
    assert.doesNotThrow(() => validateCliSkillManifest(baseManifest()));
    const invalid = (mutate: (manifest: CliSkillManifestV2) => void, expected: string) => {
      const manifest = baseManifest();
      mutate(manifest);
      assert.throws(() => validateCliSkillManifest(manifest), (error: unknown) => (error as Error).message.includes(expected), expected);
    };
    invalid((m) => { m.base_url = "https://127.0.0.1"; m.allowed_hosts = ["127.0.0.1"]; }, "manifest_ssrf");
    invalid((m) => { m.allowed_hosts = ["evil.example.com"]; }, "manifest_allowed_hosts");
    invalid((m) => { m.description = "token sk-abcdefgh12345678"; }, "manifest_secret");
    invalid((m) => { m.auth = { type: "secret_ref", secret_ref: "plain-token" }; }, "manifest_auth");
    invalid((m) => { m.runtime = { ...m.runtime, sandbox: "danger" as "strict" }; }, "manifest_runtime");
    invalid((m) => { m.runtime = { ...m.runtime, entrypoint: "bin/../escape.mjs" }; }, "manifest_runtime");
    invalid((m) => { m.operations[0]!.path = "/items?x=1"; }, "manifest_operation_path");
    invalid((m) => { m.operations = [{ ...m.operations[0]!, id: "create_order", method: "POST", path: "/orders", risk: "write", requires_approval: false }]; }, "manifest_approval");
    invalid((m) => { m.operations[0]!.revert_ref = "missing"; }, "manifest_revert_ref");
    invalid((m) => { m.limits = { ...m.limits, timeout_ms: 999_999_999 }; }, "manifest_limits");
    invalid((m) => { m.operations = []; }, "manifest_operations");
    assert.equal(cliSkillNameValid("demo-api"), true);
    assert.equal(cliSkillNameValid("Bad Name"), false);
    assert.equal(nextCliSkillVersion([]), "1.0.0");
    assert.equal(nextCliSkillVersion(["1.0.0", "1.0.1"]), "1.0.2");
  });

  it("builds sanitized fixtures from captured calls and infers output schema", () => {
    const pkg = generateCliSkillPackage({
      calls: [
        {
          method: "GET",
          url: "https://api.example.com/items?token=secret-token",
          status: 200,
          requestHeaders: { authorization: "Bearer very-secret-token", accept: "application/json" },
          responseBody: { items: [{ id: 1, name: "Coffee" }] },
          responseContentType: "application/json",
        },
      ],
      secretRef: "secret:DEMO_KEY",
    });
    assert.equal(pkg.manifest.schema_version, 2);
    assert.equal(pkg.manifest.name, "api-example-com");
    assert.equal(pkg.manifest.provenance.source_type, "captures");
    const op = pkg.manifest.operations[0]!;
    assert.equal(op.risk, "read_only");
    assert.equal(op.method, "GET");
    assert.ok(op.input_schema);
    assert.ok(op.output_schema);
    assert.equal(JSON.stringify(pkg.files).includes("very-secret-token"), false);
    const fixtures = JSON.parse(pkg.files["fixtures/sample.json"]!) as { responses: Record<string, unknown> };
    const fixture = fixtures.responses[op.id] ?? Object.values(fixtures.responses)[0];
    assert.deepEqual(fixture, { items: [{ id: 1, name: "Coffee" }] });
    assert.equal(validateJsonSchema(op.output_schema, fixture).length, 0);
  });

  it("validates JSON schemas used for typed operation contracts", () => {
    const schema = {
      type: "object",
      properties: { items: { type: "array", items: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } } },
      required: ["items"],
      additionalProperties: false,
    };
    assert.deepEqual(validateJsonSchema(schema, { items: [{ id: 1 }] }), []);
    assert.ok(validateJsonSchema(schema, { items: [{ id: "x" }] }).length > 0);
    assert.ok(validateJsonSchema(schema, {}).length > 0);
    assert.ok(validateJsonSchema(schema, { items: [], extra: true }).length > 0);
  });
});
