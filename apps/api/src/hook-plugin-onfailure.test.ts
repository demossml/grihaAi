import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { evaluateHooksWithPlugins } from "./app/hooks/service.js";
import { installLocalPlugin } from "./app/plugins/service.js";

const OWNER = "777000777";

describe("W4-10 CON-05 plugin onFailure", () => {
  let home = "";
  let store: SecretaryStore;

  before(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w4-con05-"));
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("blocks when a failing plugin declares onFailure block", async () => {
    const user = store.ensureOwner(OWNER, "Owner");
    const pluginDir = path.join(home, "failing-plugin");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, "manifest.json"),
      JSON.stringify({ name: "failing-plugin", version: "1.0.0", entry: "index.mjs", capabilities: ["hooks"], hooks: ["PreToolUse"], onFailure: "block" }),
    );
    fs.writeFileSync(path.join(pluginDir, "index.mjs"), "export default { hooks: { PreToolUse() { throw new Error('boom'); } } };\n");
    installLocalPlugin(store, { tenantId: user.tenantId, userId: user.id, sourcePath: pluginDir });

    const evaluation = await evaluateHooksWithPlugins(store, { tenantId: user.tenantId, event: "PreToolUse", payload: { toolName: "host_exec" } });
    assert.equal(evaluation.decision, "deny");
    assert.ok(evaluation.reasons.includes("plugin_hook_failed"));
  });
});
