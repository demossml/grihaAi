import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.env.EVOLUTION_TEST_DATA_PREEXISTED = existsSync(join(repoRoot, "data")) ? "1" : "";
const testRoot = mkdtempSync(join(tmpdir(), "evolution-test-"));
process.env.EVOLUTION_DATA_DIR = join(testRoot, "data");
process.env.EVOLUTION_LOGS_DIR = join(testRoot, "logs");
if (!process.env.EVOLUTION_DB_PATH) process.env.EVOLUTION_DB_PATH = join(testRoot, "evolution.db");

afterAll(() => {
  rmSync(testRoot, { recursive: true, force: true });
  delete process.env.EVOLUTION_TEST_DATA_PREEXISTED;
});
