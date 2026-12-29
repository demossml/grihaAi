import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { defaultObsDir } from "./jsonl-sink.js";

describe("V4-25 defaultObsDir env priority", () => {
  it("prefers GRISH_AI_HOME over deprecated GRIHA_HOME and warns when both differ", () => {
    const saved = {
      GRIHA_OBS_DIR: process.env.GRIHA_OBS_DIR,
      GRISH_AI_HOME: process.env.GRISH_AI_HOME,
      GRIHA_HOME: process.env.GRIHA_HOME,
    };
    const warnings: string[] = [];
    const originalWarn = console.warn;
    try {
      delete process.env.GRIHA_OBS_DIR;
      process.env.GRISH_AI_HOME = "/tmp/griha-new-home";
      process.env.GRIHA_HOME = "/tmp/griha-old-home";
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(" "));
      };
      assert.equal(defaultObsDir(), "/tmp/griha-new-home/.grish-ai/obs");
      assert.ok(warnings.some((line) => line.includes("both GRISH_AI_HOME and GRIHA_HOME")), warnings.join("\n"));
    } finally {
      console.warn = originalWarn;
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
