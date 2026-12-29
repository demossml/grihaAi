import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonlSink, defaultObsDir } from "./jsonl-sink.js";
import { emit, resetObsForTests } from "./obs.js";
import { redactData, redactString } from "./redact.js";
import { readObsEvents, summarizeObsEvents } from "./query.js";

const originalEnv = {
  GRIHA_OBS_DIR: process.env.GRIHA_OBS_DIR,
  GRIHA_HOME: process.env.GRIHA_HOME,
  GRISH_AI_HOME: process.env.GRISH_AI_HOME,
};
afterEach(() => {
  resetObsForTests();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("observability edge coverage", () => {
  it("redacts strings and nested data while preserving non-secret counters", () => {
    assert.equal(redactString("Bearer abc.def"), "[REDACTED_BEARER]");
    assert.equal(redactString("123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ"), "[REDACTED_TOKEN]");
    assert.equal(redactString("x".repeat(600)).length, 501);
    assert.equal(redactData(undefined), undefined);
    const redacted = redactData({
      maxTokens: 10,
      outputTokens: 2,
      password: "p",
      nested: { apiKey: "k", api_key: "k", message: "ghp_secret 123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
      list: [{ token: "t" }, "Bearer abc"],
      number: 3,
      nil: null,
    });
    assert.equal(redacted?.maxTokens, 10);
    assert.equal(redacted?.outputTokens, 2);
    assert.equal(redacted?.password, "[REDACTED]");
    const nested = redacted?.nested as Record<string, unknown>;
    assert.equal(nested.apiKey, "[REDACTED]");
    assert.equal(nested.api_key, "[REDACTED]");
    assert.match(String(nested.message), /\[REDACTED_TOKEN\]/);
    assert.deepEqual((redacted?.list as unknown[])[0], { token: "[REDACTED]" });
    assert.equal(redacted?.number, 3);
    assert.equal(redacted?.nil, null);
  });

  it("writes JSONL files and reads/filters/summarizes events", () => {
    const dir = mkdtempSync(join(tmpdir(), "obs-edge-"));
    try {
      process.env.GRIHA_OBS_DIR = dir;
      assert.equal(defaultObsDir(), dir);
      delete process.env.GRIHA_OBS_DIR;
      process.env.GRIHA_HOME = join(dir, "home");
      assert.equal(defaultObsDir(), join(dir, "home", "obs"));
      process.env.GRISH_AI_HOME = join(dir, "home2");
      assert.equal(defaultObsDir(), join(dir, "home2", ".grish-ai", "obs"));
      delete process.env.GRISH_AI_HOME;
      delete process.env.GRIHA_HOME;

      const sink = createJsonlSink({ dir });
      const now = new Date();
      const ts = now.toISOString();
      const oldTs = new Date(now.getTime() - 2 * 3600_000).toISOString();
      sink.write({ ts, level: "info", component: "c1", event: "evt.a", correlationId: "cor1", chatId: "-1", code: "OK", ok: true });
      sink.write({ ts, level: "error", component: "c2", event: "evt.b", ok: false, data: { x: 1 } });
      sink.write({ ts, level: "error", component: "c2", event: "evt.b2", ok: true });
      const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
      assert.equal(files.length, 1);
      assert.equal(readFileSync(join(dir, files[0]!), "utf8").trim().split("\n").length, 3);

      // Add a malformed line and an old line in a second file.
      const day2 = "2000-01-01";
      writeFileSync(
        join(dir, `events-${day2}.jsonl`),
        `${JSON.stringify({ ts: oldTs, level: "info", component: "old", event: "old.evt" })}\nnot-json\n\n`,
        "utf8",
      );

      assert.equal(readObsEvents({ dir }).length, 3);
      assert.equal(readObsEvents({ dir, filter: { sinceMinutes: 60 } }).every((e) => e.event !== "old.evt"), true);
      assert.equal(readObsEvents({ dir, filter: { event: "evt.a" } }).length, 1);
      assert.equal(readObsEvents({ dir, filter: { eventPrefix: "evt.b" } }).length, 2);
      assert.equal(readObsEvents({ dir, filter: { component: "c2" } }).length, 2);
      assert.equal(readObsEvents({ dir, filter: { chatId: "-1" } }).length, 1);
      assert.equal(readObsEvents({ dir, filter: { correlationId: "cor1" } }).length, 1);
      assert.equal(readObsEvents({ dir, filter: { code: "OK" } }).length, 1);
      assert.equal(readObsEvents({ dir, filter: { sinceMinutes: 60, limit: 1 } }).length, 1);
      assert.equal(readObsEvents({ dir: join(dir, "missing") }).length, 0);

      const summary = summarizeObsEvents(readObsEvents({ dir, filter: { sinceMinutes: 120 } }));
      assert.equal(summary.total, 3);
      assert.equal(summary.byEvent["evt.a"], 1);
      assert.equal(summary.byComponent.c2, 2);
      assert.equal(summary.lastErrors.length, 2);
      assert.ok(summary.lastErrors.some((e) => e.event === "evt.b"));

      const manyErrors = Array.from({ length: 12 }, (_, i) => ({
        ts,
        level: "error" as const,
        component: "c",
        event: `e${i}`,
      }));
      assert.equal(summarizeObsEvents(manyErrors).lastErrors.length, 10);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not throw when the obs dir is unusable", () => {
    const dir = mkdtempSync(join(tmpdir(), "obs-edge-err-"));
    try {
      const asFile = join(dir, "not-a-dir");
      writeFileSync(asFile, "x", "utf8");
      process.env.GRIHA_OBS_DIR = asFile;
      resetObsForTests();
      assert.doesNotThrow(() => emit({ component: "c", event: "evt.err" }));
    } finally {
      resetObsForTests();
      delete process.env.GRIHA_OBS_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
