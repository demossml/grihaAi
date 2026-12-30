import { describe, it, expect } from "vitest";
import { getSettings } from "../src/app/config.js";

describe("W0-3 — autonomy settings in evolution.yaml", () => {
  const evo = getSettings().evolution;

  it("enables github + code generation", () => {
    expect(evo.github.enabled).toBe(true);
    expect(evo.github.repository).toBe("demossml/grihaAi");
    expect(evo.development.code_generation).toBe(true);
  });

  it("reads autonomy limits from yaml", () => {
    const a = evo.autonomy as unknown as Record<string, unknown>;
    expect(a.max_level).toBe("A5");
    expect(a.allow_main_merge).toBe(true);
    expect(a.allow_deploy).toBe(true);
    expect(a.allow_main_write).toBe(false);
    expect(a.max_merges_per_day).toBe(5);
    expect(a.paused).toBe(false);
    expect(Array.isArray(a.auto_merge_paths)).toBe(true);
  });
});
