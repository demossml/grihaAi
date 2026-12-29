import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DATA_DIR, ROOT } from "../src/app/config.js";

describe("TST-06 evolution test tree hygiene", () => {
  it("uses a temporary data directory and never creates apps/evolution/data during the run", () => {
    expect(DATA_DIR.startsWith(tmpdir())).toBe(true);
    expect(resolve(ROOT, "data")).not.toBe(DATA_DIR);
    if (process.env.EVOLUTION_TEST_DATA_PREEXISTED !== "1") {
      expect(fs.existsSync(resolve(ROOT, "data"))).toBe(false);
    }
  });
});
