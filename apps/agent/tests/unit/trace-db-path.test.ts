import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import { TraceStore, defaultTraceDbPath } from "../../src/runtime/observability/trace-store.js";

describe("trace db path override (EVR-07)", () => {
  const saved = process.env.GRIHA_TRACE_DB;
  const dirs: string[] = [];

  afterEach(() => {
    if (saved === undefined) delete process.env.GRIHA_TRACE_DB;
    else process.env.GRIHA_TRACE_DB = saved;
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("TraceStore writes to GRIHA_TRACE_DB when the override is set", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-trace-db-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "custom-traces.sqlite");
    process.env.GRIHA_TRACE_DB = dbPath;

    assert.equal(defaultTraceDbPath(), dbPath);
    const store = new TraceStore({ retentionDays: 30 });
    try {
      assert.equal(fs.existsSync(dbPath), true, "TraceStore должен открыть файл по GRIHA_TRACE_DB");
    } finally {
      store.close();
    }
  });

  it("falls back to the config dir when the override is empty", () => {
    delete process.env.GRIHA_TRACE_DB;
    assert.equal(defaultTraceDbPath(), path.join(getConfigDir(), "traces.sqlite"));
  });
});
