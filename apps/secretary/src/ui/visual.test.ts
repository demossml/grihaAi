import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
const app = fs.readFileSync(path.join(root, "src/app.ts"), "utf8");
const thread = fs.readFileSync(path.join(root, "src/screens/thread.ts"), "utf8");
const more = fs.readFileSync(path.join(root, "src/screens/more.ts"), "utf8");

describe("visual redesign contracts", () => {
  it("ships the modern workspace shell, cards, chat and mobile rules", () => {
    assert.match(css, /2026 visual system/);
    assert.match(css, /\.ov-command-trigger\s*\{/);
    assert.match(css, /\.msg\.assistant:not\(\.media\):not\(\.deleted\)::before/);
    assert.match(css, /\.composer-card\s*\{/);
    assert.match(css, /\.room-card:hover/);
    assert.match(css, /@media \(max-width: 699px\)/);
    assert.match(css, /--primary:\s*oklch/);
  });

  it("exposes command palette from the shell and keeps Tailwind primitives in use", () => {
    assert.match(app, /ov-command-trigger/);
    assert.match(app, /data-action="open-command-palette"/);
    assert.match(app, /screenSubtitle\(\)/);
    assert.match(more, /more-screen/);
    assert.match(more, /more-grid/);
    assert.match(more, /btn sec more-item/);
  });

  it("uses thumbnails in chat while keeping full image for lightbox", () => {
    assert.match(thread, /variant=thumb/);
    assert.match(thread, /data-src="\$\{esc\(base\)\}"/);
    assert.match(thread, /src="\$\{esc\(safeUrl\(thumb\)\)\}"/);
    assert.equal(thread.includes('class="msg-image"${dimensions} src="${esc(base)}"'), false);
  });
});
