import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildProgramSource } from "./app/cli-skills/executor.js";

function runProgram(code: string): { ok: boolean; errorCode?: string; value?: unknown } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-code-"));
  try {
    const file = path.join(dir, "program.mjs");
    fs.writeFileSync(file, buildProgramSource(code), "utf8");
    const out = execFileSync(process.execPath, [file], { encoding: "utf8", input: "", timeout: 10_000 });
    const line = out.split("\n").find((item) => item.startsWith("{"));
    assert.ok(line, out);
    return JSON.parse(line!) as { ok: boolean; errorCode?: string; value?: unknown };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("W2-07 CLI-05: empty code-mode scripts must fail loudly", () => {
  // D6: тест исполняет сгенерированную программу напрямую через node, но режим задаётся явно (не из окружения).
  let prevSandbox: string | undefined;
  before(() => {
    prevSandbox = process.env.GRIHA_SKILL_SANDBOX;
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
  });
  after(() => {
    if (prevSandbox === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
    else process.env.GRIHA_SKILL_SANDBOX = prevSandbox;
  });

  it("rejects a script that performs no skill calls", () => {
    const result = runProgram("async () => { const x = 1; };");
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.errorCode, "script_no_calls", JSON.stringify(result));
  });

  it("keeps accepting a script that returns a value", () => {
    const result = runProgram("async () => ({ hello: \"world\" })");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.value, { hello: "world" });
  });
});
