import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "public/manifest.webmanifest"), "utf8")) as Record<string, unknown>;
const sw = fs.readFileSync(path.join(root, "public/sw.js"), "utf8");

describe("PWA installable contract", () => {
  it("declares launch, shortcuts, share target and maskable icons", () => {
    assert.equal(manifest.id, "./?app=griha");
    assert.equal(manifest.launch_handler?.client_mode, "focus-existing");
    assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 4);
    assert.equal(manifest.share_target?.method, "GET");
    const icons = manifest.icons as Array<{ purpose?: string; src?: string }>;
    assert.ok(icons.some((icon) => icon.purpose?.includes("maskable")));
    assert.ok(icons.some((icon) => icon.src === "icons/apple-touch-icon.png"));
    assert.ok(fs.existsSync(path.join(root, "public/icons/apple-touch-icon.png")));
  });

  it("controls service worker updates and supports notification actions", () => {
    assert.match(sw, /SKIP_WAITING/);
    assert.doesNotMatch(sw, /install[\s\S]{0,160}skipWaiting\(\)/);
    assert.match(sw, /self\.addEventListener\("message"/);
    assert.match(sw, /actions/);
    assert.match(sw, /notificationclick/);
  });
});
