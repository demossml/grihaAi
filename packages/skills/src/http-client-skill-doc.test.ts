import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-21 / D5 http-client SKILL.md and tool-catalog docs", () => {
  it("does not teach sensitive env secret refs to the model", () => {
    const skill = fs.readFileSync(path.join(ROOT, "packages/skills/skills/http-client/SKILL.md"), "utf8");
    const catalog = fs.readFileSync(path.join(ROOT, "packages/tool-catalog/src/index.ts"), "utf8");
    const contextBuilder = fs.readFileSync(path.join(ROOT, "apps/api/src/app/turns/context-builder.ts"), "utf8");
    const agentExtension = fs.readFileSync(path.join(ROOT, "apps/agent/.pi/extensions/http-client/index.ts"), "utf8");
    assert.equal(/env:GRIHA_/.test(skill), false);
    assert.equal(/env:GRIHA_/.test(catalog), false);
    assert.equal(/env:GRIHA_/.test(contextBuilder), false);
    assert.equal(/env:NAME|env:GRIHA_/.test(agentExtension), false);
    assert.match(skill, /secret:NAME/);
    assert.match(skill, /secret:MY_API_TOKEN/);
    assert.match(catalog, /secret:NAME/);
    assert.match(agentExtension, /secret:NAME/);
  });
});
