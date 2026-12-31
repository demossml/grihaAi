import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSchemaRegistry } from "./validation.js";

function fakeSchema(compileMode: "ok" | "throw" | "none") {
  let compileCalls = 0;
  const parse = (input: unknown): { value: string } => {
    if (input && typeof input === "object" && "value" in input && typeof (input as { value: unknown }).value === "string") {
      return { value: (input as { value: string }).value };
    }
    throw new Error("invalid");
  };
  const schema = { parse } as { parse(input: unknown): { value: string }; compile?: () => { parse(input: unknown): { value: string } } };
  if (compileMode !== "none") {
    schema.compile = () => {
      compileCalls += 1;
      if (compileMode === "throw") throw new Error("compile failed");
      return { parse };
    };
  }
  return { schema, compileCalls: () => compileCalls };
}

describe("schema registry", () => {
  it("uses compiled parser when available", () => {
    const registry = createSchemaRegistry({ compile: true });
    const { schema, compileCalls } = fakeSchema("ok");
    const parser = registry.register("turn.create", schema);
    assert.equal(parser.parse({ value: "x" }).value, "x");
    assert.equal(compileCalls(), 1);
    assert.equal(registry.entries()[0]?.compiled, true);
    assert.equal(registry.entries()[0]?.stats().calls, 1);
  });

  it("falls back to the plain schema when compile throws", () => {
    const registry = createSchemaRegistry({ compile: true });
    const { schema } = fakeSchema("throw");
    const parser = registry.register("bad", schema);
    assert.equal(parser.parse({ value: "y" }).value, "y");
    assert.equal(registry.entries()[0]?.compiled, false);
  });

  it("skips compile when disabled and behaves identically on errors", () => {
    const registry = createSchemaRegistry({ compile: false });
    const { schema, compileCalls } = fakeSchema("ok");
    const parser = registry.register("off", schema);
    assert.equal(compileCalls(), 0);
    assert.throws(() => parser.parse({ value: 1 }), /invalid/);
    assert.equal(registry.entries()[0]?.compiled, false);
  });

  it("compiled and plain paths return the same errors", () => {
    const on = createSchemaRegistry({ compile: true });
    const off = createSchemaRegistry({ compile: false });
    const a = on.register("a", fakeSchema("ok").schema);
    const b = off.register("b", fakeSchema("ok").schema);
    assert.throws(() => a.parse(null), /invalid/);
    assert.throws(() => b.parse(null), /invalid/);
    assert.deepEqual(a.parse({ value: "z" }), b.parse({ value: "z" }));
  });
});
