import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emit, getSink, resetObsForTests } from "./obs.js";
import { createJsonlSink } from "./jsonl-sink.js";

const dirs: string[] = [];
const savedObs = process.env.GRIHA_OBS;
const savedDir = process.env.GRIHA_OBS_DIR;

function blockedDir(): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "obs-failsafe-"));
  dirs.push(base);
  const notADir = path.join(base, "notadir");
  fs.writeFileSync(notADir, "x", "utf8");
  return path.join(notADir, "obs");
}

afterEach(() => {
  resetObsForTests();
  if (savedObs === undefined) delete process.env.GRIHA_OBS;
  else process.env.GRIHA_OBS = savedObs;
  if (savedDir === undefined) delete process.env.GRIHA_OBS_DIR;
  else process.env.GRIHA_OBS_DIR = savedDir;
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("observability fail-safe (EVR-02)", () => {
  it("emit does not throw when the obs dir path is blocked by a file", () => {
    delete process.env.GRIHA_OBS;
    process.env.GRIHA_OBS_DIR = blockedDir();
    resetObsForTests();
    assert.doesNotThrow(() => emit({ component: "fail-safe", event: "boom" }));
    assert.doesNotThrow(() => getSink().write({ ts: new Date().toISOString(), level: "info", component: "fail-safe", event: "boom" }));
  });

  it("createJsonlSink defers directory errors to write and swallows them", () => {
    const dir = blockedDir();
    let sink: ReturnType<typeof createJsonlSink> | null = null;
    assert.doesNotThrow(() => {
      sink = createJsonlSink({ dir });
    });
    assert.doesNotThrow(() => {
      sink!.write({ ts: new Date().toISOString(), level: "info", component: "fail-safe", event: "boom" });
    });
    assert.equal(fs.existsSync(dir), false);
  });
});
