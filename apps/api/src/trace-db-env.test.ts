import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TraceReader } from "./app/observability/trace-reader.js";
import { TraceWriter } from "./app/observability/trace-writer.js";

describe("GRIHA_TRACE_DB override (TST-01)", () => {
  it("writes and reads traces at the configured path and leaves the default db untouched", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-trace-db-"));
    const previous = {
      GRISH_AI_HOME: process.env.GRISH_AI_HOME,
      GRIHA_TRACE_DB: process.env.GRIHA_TRACE_DB,
    };
    try {
      process.env.GRISH_AI_HOME = home;
      process.env.GRIHA_TRACE_DB = path.join(home, "custom", "traces.sqlite");

      new TraceWriter().save({
        traceId: "trace-env-1",
        sessionId: "session-env-1",
        userId: "user-1",
        chatId: "chat-1",
        agentVersion: "1.0.0",
        status: "success",
        startedAt: "2026-12-28T10:00:00.000Z",
        finishedAt: "2026-12-28T10:00:01.000Z",
        retryCount: 0,
        steps: [{ stepId: "s1", sequence: 1, type: "input", startedAt: "2026-12-28T10:00:00.000Z", status: "success" }],
        final: { success: true },
      });

      assert.equal(fs.existsSync(path.join(home, "custom", "traces.sqlite")), true, "trace db must be created at GRIHA_TRACE_DB");
      assert.equal(
        fs.existsSync(path.join(home, ".grish-ai", "traces.sqlite")),
        false,
        "default trace db must not be created when GRIHA_TRACE_DB is set",
      );
      const listed = new TraceReader().list({ userIds: ["user-1"] });
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.traceId, "trace-env-1");
      assert.equal(new TraceReader().get("trace-env-1")?.status, "success");
    } finally {
      if (previous.GRISH_AI_HOME === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previous.GRISH_AI_HOME;
      if (previous.GRIHA_TRACE_DB === undefined) delete process.env.GRIHA_TRACE_DB;
      else process.env.GRIHA_TRACE_DB = previous.GRIHA_TRACE_DB;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
