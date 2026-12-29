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

  it("precache covers every client module", () => {
    const srcDir = path.join(root, "src");
    const modules: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts") || entry.name.endsWith(".d.ts") || entry.name === "widgets-renderer.ts") continue;
        const rel = path.relative(srcDir, full).split(path.sep).join("/");
        modules.push(`./${rel.replace(/\.ts$/, ".js")}`);
      }
    };
    walk(srcDir);
    assert.ok(modules.length > 0);
    for (const mod of modules) assert.ok(sw.includes(`"${mod}"`), `SHELL must precache ${mod}`);
    assert.match(sw, /"\.\/griha-runtime\.js"/);
    assert.match(sw, /"\.\/griha-widgets\.js"/);
    assert.match(sw, /griha-secretary-v36/);
  });

  it("sends signed approval decisions from push notification actions", () => {
    assert.match(sw, /\/api\/app\/approvals\/\$\{encodeURIComponent\(approvalId\)\}\/decide/);
    assert.match(sw, /JSON\.stringify\(\{ decision: action \}\)/);
    assert.doesNotMatch(sw, /\?approval=/);
    assert.match(sw, /approvalId:\s*typeof data\.approvalId === "string"/);
    assert.match(sw, /actionToken:\s*typeof data\.actionToken === "string"/);
    assert.match(sw, /"x-griha-push-action": "1"/);
    assert.match(sw, /"x-griha-approval-token": actionToken/);
    assert.match(sw, /actionToken && \(action === "approve" \|\| action === "reject"\)/);
  });

  it("controls service worker updates and supports notification actions", () => {
    assert.match(sw, /SKIP_WAITING/);
    assert.doesNotMatch(sw, /install[\s\S]{0,160}skipWaiting\(\)/);
    assert.match(sw, /self\.addEventListener\("message"/);
    assert.match(sw, /actions/);
    assert.match(sw, /notificationclick/);
  });
});
