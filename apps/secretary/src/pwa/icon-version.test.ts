import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error plain ESM build helper without a TypeScript declaration
import {
  applyIconVersionToDist,
  computeIconVersion,
  rewriteIndexHtml,
  rewriteManifestIcons,
  rewriteServiceWorker,
  versionedIconName,
  versionedIconSrc,
} from "../../scripts/icon-version.mjs";

describe("PWA icon versioning (auto-update on build)", () => {
  it("builds content-addressed icon filenames and rewrites manifest/HTML/SW", () => {
    assert.equal(versionedIconName("icon-192.png", "abc123"), "icon-192.vabc123.png");
    assert.equal(versionedIconSrc("icons/icon-192.png", "abc123"), "icons/icon-192.vabc123.png");
    assert.equal(versionedIconSrc("./icons/apple-touch-icon.png", "abc123"), "./icons/apple-touch-icon.vabc123.png");
    const manifest = rewriteManifestIcons(
      {
        icons: [{ src: "icons/icon-192.png", sizes: "192x192" }, { src: "icons/apple-touch-icon.png", sizes: "180x180" }],
        shortcuts: [{ name: "Чат", url: "./?shortcut=chat", icons: [{ src: "icons/icon-192.png", sizes: "192x192" }] }],
      },
      "abc123",
    ) as { icons: Array<{ src: string }>; shortcuts: Array<{ icons: Array<{ src: string }> }> };
    assert.equal(manifest.icons[0]?.src, "icons/icon-192.vabc123.png");
    assert.equal(manifest.icons[1]?.src, "icons/apple-touch-icon.vabc123.png");
    assert.equal(manifest.shortcuts[0]?.icons[0]?.src, "icons/icon-192.vabc123.png");

    const html = rewriteIndexHtml(
      '<link rel="icon" href="./icons/icon-192.png" /><link rel="apple-touch-icon" sizes="180x180" href="./icons/apple-touch-icon.png" /><link rel="manifest" href="./manifest.webmanifest" />',
      "abc123",
    );
    assert.match(html, /href="\.\/icons\/icon-192\.vabc123\.png"/);
    assert.match(html, /href="\.\/icons\/apple-touch-icon\.vabc123\.png"/);
    assert.match(html, /href="\.\/manifest\.webmanifest\?v=abc123"/);

    const withShots = rewriteManifestIcons({ screenshots: [{ src: "screenshots/chat.png", sizes: "780x1688" }] }, "abc123") as { screenshots: Array<{ src: string }> };
    assert.equal(withShots.screenshots[0]?.src, "screenshots/chat.vabc123.png");

    const sw = rewriteServiceWorker(
      'const CACHE = "griha-secretary-v36";\nconst SHELL = ["./icons/icon-192.png"];\nicon: "./icons/icon-192.png",',
      "abc123",
    );
    assert.match(sw, /const CACHE = "griha-secretary-v36-abc123";/);
    assert.match(sw, /"\.\/icons\/icon-192\.vabc123\.png"/);
    assert.match(sw, /icon: "\.\/icons\/icon-192\.vabc123\.png"/);
  });

  it("copies versioned icons in dist and changes version when icon bytes change", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "griha-icon-version-"));
    try {
      const iconsDir = path.join(temp, "icons");
      const dist = path.join(temp, "dist");
      fs.mkdirSync(iconsDir, { recursive: true });
      fs.mkdirSync(path.join(dist, "icons"), { recursive: true });
      fs.writeFileSync(path.join(iconsDir, "icon-192.png"), Buffer.from("icon-a"));
      fs.writeFileSync(path.join(iconsDir, "icon-512.png"), Buffer.from("icon-b"));
      fs.writeFileSync(path.join(iconsDir, "apple-touch-icon.png"), Buffer.from("icon-c"));
      const versionA = computeIconVersion(iconsDir);
      fs.writeFileSync(path.join(iconsDir, "apple-touch-icon.png"), Buffer.from("icon-new"));
      const versionB = computeIconVersion(iconsDir);
      assert.notEqual(versionA, versionB);
      for (const name of ["icon-192.png", "icon-512.png", "apple-touch-icon.png"]) {
        fs.copyFileSync(path.join(iconsDir, name), path.join(dist, "icons", name));
      }
      fs.mkdirSync(path.join(dist, "screenshots"), { recursive: true });
      fs.writeFileSync(path.join(dist, "screenshots/chat.png"), Buffer.from("shot"));
      fs.writeFileSync(path.join(dist, "manifest.webmanifest"), JSON.stringify({ icons: [{ src: "icons/icon-192.png" }], screenshots: [{ src: "screenshots/chat.png" }] }));
      fs.writeFileSync(path.join(dist, "index.html"), '<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png" /><link rel="manifest" href="./manifest.webmanifest" />');
      fs.writeFileSync(path.join(dist, "sw.js"), 'const CACHE = "griha-secretary-v36";\nconst S = ["./icons/icon-192.png", "./icons/apple-touch-icon.png"];');
      applyIconVersionToDist({ distDir: dist, version: versionB });
      assert.ok(fs.existsSync(path.join(dist, "icons", `icon-192.v${versionB}.png`)));
      assert.ok(fs.existsSync(path.join(dist, "icons", `apple-touch-icon.v${versionB}.png`)));
      assert.ok(fs.existsSync(path.join(dist, "screenshots", `chat.v${versionB}.png`)));
      assert.match(fs.readFileSync(path.join(dist, "manifest.webmanifest"), "utf8"), new RegExp(`icon-192\\.v${versionB}\\.png`));
      assert.match(fs.readFileSync(path.join(dist, "manifest.webmanifest"), "utf8"), new RegExp(`chat\\.v${versionB}\\.png`));
      assert.match(fs.readFileSync(path.join(dist, "index.html"), "utf8"), new RegExp(`manifest\\.webmanifest\\?v=${versionB}`));
      assert.match(fs.readFileSync(path.join(dist, "sw.js"), "utf8"), new RegExp(`griha-secretary-v36-${versionB}`));
      // A-01: повторная сборка не размножает уже версионированные файлы.
      assert.equal(fs.readdirSync(path.join(dist, "screenshots")).filter((name) => name.startsWith("chat")).length, 2);
      applyIconVersionToDist({ distDir: dist, version: versionB });
      assert.deepEqual(fs.readdirSync(path.join(dist, "screenshots")).sort(), ["chat.png", `chat.v${versionB}.png`]);
      assert.equal(fs.readdirSync(path.join(dist, "icons")).filter((name) => name.startsWith("icon-192")).length, 2);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
