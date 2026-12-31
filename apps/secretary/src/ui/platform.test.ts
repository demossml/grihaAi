import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transitionDirection, typedTransitionsSupported, withViewTransition } from "./view-transition.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
const platform = fs.readFileSync(path.join(root, "src/styles/platform.css"), "utf8");
const sw = fs.readFileSync(path.join(root, "public/sw.js"), "utf8");

describe("platform 2027 layer (design foundation)", () => {
  it("is imported from the main stylesheet and ships modern platform features", () => {
    assert.match(css, /@import "\.\/styles\/platform\.css";/);
    for (const marker of [
      "@property --griha-lift",
      "container-type: inline-size",
      "@container page (min-width: 560px)",
      "animation-timeline: view()",
      "@supports (animation-timeline: view())",
      "view-transition-name: page",
      "view-transition-name: appbar",
      "::view-transition-new(page)",
      ":active-view-transition-type(back) ::view-transition-new(page)",
      "@starting-style",
      "[popover]",
      "anchor-name: --griha-anchor",
      "position-try-fallbacks:",
      "prefers-reduced-transparency",
      "prefers-contrast: more",
      "prefers-reduced-motion: reduce",
      "text-wrap: balance",
      "font-variant-numeric: tabular-nums",
      "backdrop-filter:",
    ]) {
      assert.ok(platform.includes(marker), `platform.css missing: ${marker}`);
    }
  });

  it("keeps .card out of size containment (no layout collapse risk)", () => {
    assert.equal(/\.card\s*\{[^}]*container-type/.test(platform), false);
    assert.equal(/@container\s+card\b/.test(platform), false);
  });

  it("bumps the service-worker cache so the new stylesheet is picked up", () => {
    const version = sw.match(/const CACHE = "griha-secretary-v(\d+)";/);
    assert.ok(version, "sw.js must declare a versioned CACHE");
    assert.ok(Number(version![1]) >= 37, `CACHE must be >= v37 (got v${version![1]})`);
    assert.match(sw, /"\.\/styles\.css"/);
  });

  it("computes view-transition direction from navigation order", () => {
    assert.equal(transitionDirection(0, 2), "forward");
    assert.equal(transitionDirection(2, 2), "forward");
    assert.equal(transitionDirection(3, 1), "back");
  });

  it("detects typed view-transition support safely outside the browser", () => {
    assert.equal(typedTransitionsSupported(), false);
  });

  it("falls back to a plain update outside the browser", async () => {
    let updated = false;
    await withViewTransition(() => { updated = true; }, { types: ["back"] });
    assert.equal(updated, true);
  });
});
