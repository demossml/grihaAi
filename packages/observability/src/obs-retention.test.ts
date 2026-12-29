import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJsonlSink, pruneObsFiles } from "./jsonl-sink.js";
import { listObsEventFiles, readObsEvents } from "./query.js";

const dirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "obs-retention-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("observability retention and file pre-filter (EVR-03)", () => {
  it("pruneObsFiles removes files older than the retention window", () => {
    const dir = tmpDir();
    const old = "events-2000-01-01.jsonl";
    fs.writeFileSync(path.join(dir, old), "", "utf8");
    const today = new Date().toISOString().slice(0, 10);
    const todayFile = `events-${today}.jsonl`;
    fs.writeFileSync(path.join(dir, todayFile), "", "utf8");
    fs.writeFileSync(path.join(dir, "notes.txt"), "keep", "utf8");

    const removed = pruneObsFiles(dir, 14);
    assert.deepEqual(removed, [old]);
    assert.equal(fs.existsSync(path.join(dir, old)), false);
    assert.equal(fs.existsSync(path.join(dir, todayFile)), true);
    assert.equal(fs.existsSync(path.join(dir, "notes.txt")), true);
  });

  it("listObsEventFiles skips files outside the query window", () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "events-2000-01-01.jsonl"), "", "utf8");
    const today = new Date().toISOString().slice(0, 10);
    const todayFile = `events-${today}.jsonl`;
    fs.writeFileSync(path.join(dir, todayFile), "", "utf8");

    assert.deepEqual(listObsEventFiles(dir, 60), [todayFile]);
  });

  it("createJsonlSink prunes old files on first write", () => {
    const dir = tmpDir();
    const old = "events-2000-01-02.jsonl";
    fs.writeFileSync(path.join(dir, old), "", "utf8");
    const sink = createJsonlSink({ dir });
    sink.write({ ts: new Date().toISOString(), level: "info", component: "c", event: "e" });
    assert.equal(fs.existsSync(path.join(dir, old)), false);
    assert.ok(readObsEvents({ dir }).length >= 1);
  });
});
