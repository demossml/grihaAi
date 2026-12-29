import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildProgramSource } from "./app/cli-skills/executor.js";

function runProgram(code: string, input: unknown): { ok: boolean; value?: unknown; message?: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-code-input-"));
  try {
    const file = path.join(dir, "program.mjs");
    fs.writeFileSync(file, buildProgramSource(code, input), "utf8");
    const out = execFileSync(process.execPath, [file], { encoding: "utf8", input: "", timeout: 10_000 });
    const line = out.split("\n").find((item) => item.startsWith("{"));
    assert.ok(line, out);
    return JSON.parse(line!) as { ok: boolean; value?: unknown; message?: string };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("W2-11 FU-CLI-01: skill_run_code must expose input", () => {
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

  it("exposes the input payload to a code-mode program", () => {
    const result = runProgram("async () => input", { a: 1 });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.value, { a: 1 });
  });

  it("defaults to an empty object when no input was passed", () => {
    const result = runProgram("async () => input", undefined);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.value, {});
  });
});
