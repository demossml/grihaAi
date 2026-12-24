import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CliToolError, type CliManifest } from "./types.js";
import { buildArgv, compiledRisk, manifestHashFor, validateManifest } from "./manifest.js";

function fixtureManifest(overrides: Partial<CliManifest> = {}): CliManifest {
  return {
    schemaVersion: 1,
    app: "fixture",
    displayName: "Fixture",
    actions: [
      {
        name: "cli_fixture_echo",
        description: "Echo a message.",
        parameters: {
          type: "object",
          properties: {
            message: { type: "string", maxLength: 100 },
            upper: { type: "boolean" },
            tags: { type: "array", items: { type: "string" }, maxItems: 3 },
            format: { type: "string", enum: ["json", "text"] },
          },
          required: ["message"],
          additionalProperties: false,
        },
        argv: [
          { param: "upper", option: "--upper" },
          { param: "format", option: "--format", map: { json: "json", text: "text" } },
          { param: "tags", option: "--tag", repeat: true },
          { param: "message", positional: true, after: "--" },
        ],
        risk: "low",
        write: false,
        requiresApproval: false,
        timeoutMs: 30000,
      },
    ],
    ...overrides,
  };
}

describe("CLI manifest", () => {
  it("validates a manifest and builds argv deterministically", () => {
    const manifest = validateManifest(fixtureManifest());
    assert.equal(manifest.app, "fixture");
    assert.equal(manifest.actions[0]?.parameters.additionalProperties, false);
    const { argv, args } = buildArgv(manifest.actions[0]!, {
      message: "hello",
      upper: true,
      format: "json",
      tags: ["a", "b"],
    });
    assert.deepEqual(argv, ["--upper", "--format", "json", "--tag", "a", "--tag", "b", "--", "hello"]);
    assert.equal(args.message, "hello");
    assert.ok(manifestHashFor(manifest).length === 64);
  });

  it("rejects unknown arguments, missing required and wrong types", () => {
    const action = validateManifest(fixtureManifest()).actions[0]!;
    assert.throws(() => buildArgv(action, { message: "x", extra: "y" }), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");
    assert.throws(() => buildArgv(action, {}), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");
    assert.throws(() => buildArgv(action, { message: "x", format: "xml" }), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");
    assert.throws(() => buildArgv(action, { message: "x", message2: "x" }), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");
  });

  it("blocks option-like positional arguments unless placed after --", () => {
    const action = validateManifest(fixtureManifest()).actions[0]!;
    const unsafe = { ...action, argv: [{ param: "message", positional: true } as const] };
    assert.throws(() => buildArgv(unsafe, { message: "--rm" }), (error: unknown) => error instanceof CliToolError && error.code === "cli_arg_injection");
    assert.throws(() => buildArgv(action, { message: "bad\0value" }), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");
  });

  it("rejects unsafe manifest shapes and invalid tool names", () => {
    const schema = fixtureManifest();
    schema.actions[0]!.parameters.properties = { message: { type: "string", pattern: ".*" } };
    assert.throws(() => validateManifest(schema), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");

    const badName = fixtureManifest();
    badName.actions[0]!.name = "rm_rf";
    assert.throws(() => validateManifest(badName), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");

    const extraProps = fixtureManifest();
    extraProps.actions[0]!.parameters.additionalProperties = true;
    assert.throws(() => validateManifest(extraProps), (error: unknown) => error instanceof CliToolError && error.code === "cli_manifest_invalid");
  });

  it("escalates write/approval actions to high risk", () => {
    const action = validateManifest(fixtureManifest()).actions[0]!;
    assert.equal(compiledRisk(action), "low");
    assert.equal(compiledRisk({ ...action, write: true }), "high");
    assert.equal(compiledRisk({ ...action, requiresApproval: true }), "high");
  });
});
