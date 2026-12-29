import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const STORE_MODULE = path.join(REPO_ROOT, "packages/secretary-data/src/store.ts");

const CHILD = `
const { openSecretaryStore } = await import(process.env.GRIHA_TEST_STORE_MODULE);
const store = openSecretaryStore(process.env.GRIHA_TEST_STORE_DB);
store.close();
console.log("open-ok");
`;

function openInChild(dbPath: string): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", CHILD],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, GRIHA_TEST_STORE_DB: dbPath, GRIHA_TEST_STORE_MODULE: STORE_MODULE },
        timeout: 60_000,
      },
      (error, _stdout, stderr) => {
        const raw = (error as NodeJS.ErrnoException | null)?.code;
        resolve({ code: error ? (typeof raw === "number" ? raw : 1) : 0, stderr });
      },
    );
  });
}

describe("W5-12 FU-COF-02 concurrent store open", () => {
  it("opens a fresh store concurrently from several processes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-store-race-"));
    try {
      for (let round = 0; round < 6; round += 1) {
        const dbPath = path.join(dir, `secretary-${round}.sqlite`);
        const results = await Promise.all(Array.from({ length: 6 }, () => openInChild(dbPath)));
        const failed = results.filter((r) => r.code !== 0);
        assert.equal(
          failed.length,
          0,
          `round ${round}: ${failed.length}/6 opens failed: ${failed.map((f) => f.stderr).join(" | ").slice(0, 600)}`,
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
