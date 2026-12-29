import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const testRoot = mkdtempSync(join(tmpdir(), "evolution-test-"));
process.env.EVOLUTION_DATA_DIR = join(testRoot, "data");
process.env.EVOLUTION_LOGS_DIR = join(testRoot, "logs");
if (!process.env.EVOLUTION_DB_PATH) process.env.EVOLUTION_DB_PATH = join(testRoot, "evolution.db");

afterAll(() => {
  rmSync(testRoot, { recursive: true, force: true });
});
