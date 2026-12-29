import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("rotate-master-key script (CFG-02)", () => {
  it("does not depend on apps/api/dist", () => {
    const tsScript = path.join(REPO_ROOT, "scripts/rotate-master-key.ts");
    assert.equal(fs.existsSync(tsScript), true, "скрипт должен быть .ts");
    assert.equal(fs.existsSync(path.join(REPO_ROOT, "scripts/rotate-master-key.mjs")), false, "старый .mjs удалён");
    const source = fs.readFileSync(tsScript, "utf8");
    assert.equal(/apps\/api\/dist/.test(source), false, "импорт из dist запрещён");
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    assert.match(pkg.scripts["rotate-master-key"] ?? "", /tsx scripts\/rotate-master-key\.ts/);
  });

  it("runs with fake keys on a temp db", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-rotate-"));
    try {
      const dbPath = path.join(dir, "secretary.sqlite");
      const output = execFileSync("npx", ["tsx", "scripts/rotate-master-key.ts"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          GRISH_AI_SECRETARY_DB: dbPath,
          GRIHA_MASTER_KEY_OLD: Buffer.alloc(32, 7).toString("base64"),
          GRIHA_MASTER_KEY_NEW: Buffer.alloc(32, 9).toString("base64"),
        },
      });
      const parsed = JSON.parse(output) as { providers: number; connectors: number; appSecrets: number; errors: unknown[] };
      assert.equal(parsed.providers, 0);
      assert.equal(parsed.connectors, 0);
      assert.equal(parsed.appSecrets, 0);
      assert.deepEqual(parsed.errors, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
