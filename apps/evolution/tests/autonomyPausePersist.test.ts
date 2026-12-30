import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionApp } from "../src/app/main.js";

describe("kill-switch persists across restart", () => {
  it("keeps paused=true after a restart even when the config default is false", async () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-pause-"));
    const cfg = join(dir, "evolution.yaml");
    const dbPath = join(dir, "test.db");
    writeFileSync(
      cfg,
      `evolution:
  enabled: true
  mode: observer
  llm:
    enabled: false
    automatic_analysis: false
    investigation_enabled: false
  github:
    enabled: false
  autonomy:
    paused: false
  observer:
    cooldown_minutes: 60
`,
      "utf8",
    );

    const first = new EvolutionApp(cfg);
    first.db.path = dbPath;
    await first.start();
    expect(first.autonomyStatus().paused).toBe(false);
    first.setAutonomyPaused(true);
    await first.stop();

    const second = new EvolutionApp(cfg);
    second.db.path = dbPath;
    await second.start();
    expect(second.autonomyStatus().paused).toBe(true);
    second.setAutonomyPaused(false);
    await second.stop();

    const third = new EvolutionApp(cfg);
    third.db.path = dbPath;
    await third.start();
    expect(third.autonomyStatus().paused).toBe(false);
    await third.stop();
  });
});
