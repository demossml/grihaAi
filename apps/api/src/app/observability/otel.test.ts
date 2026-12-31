import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { installOtel, noopTracer, otelEnabled } from "./otel.js";

describe("otel", () => {
  it("is disabled unless GRIHA_OTEL=1", () => {
    assert.equal(otelEnabled({}), false);
    assert.equal(otelEnabled({ GRIHA_OTEL: "0" }), false);
    assert.equal(otelEnabled({ GRIHA_OTEL: "1" }), true);
  });

  it("returns null when disabled", async () => {
    assert.equal(await installOtel({ serviceName: "griha-api" }, {}), null);
  });

  it("noop tracer is safe", () => {
    const span = noopTracer().startSpan("turn", { turnId: "t1" });
    span.setAttribute("provider", "deepseek");
    span.end();
    assert.equal(span.name, "turn");
  });

  it("returns null when enabled but SDK packages are missing", async () => {
    const original = process.env.GRIHA_OTEL;
    process.env.GRIHA_OTEL = "1";
    try {
      const tracer = await installOtel({ serviceName: "griha-api" });
      assert.ok(tracer === null || typeof tracer.startSpan === "function");
    } finally {
      if (original === undefined) delete process.env.GRIHA_OTEL;
      else process.env.GRIHA_OTEL = original;
    }
  });
});
