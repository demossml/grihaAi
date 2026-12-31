import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyIconVersionToDist, computeIconVersion } from "./icon-version.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });
for (const file of ["index.html", "public/manifest.webmanifest", "public/sw.js", "public/live-pcm-worklet.js"]) {
  const src = path.join(root, file);
  const target = path.join(dist, path.basename(file));
  fs.copyFileSync(src, target);
}
const iconsSrc = path.join(root, "public/icons");
const iconsDst = path.join(dist, "icons");
fs.rmSync(iconsDst, { recursive: true, force: true });
fs.mkdirSync(iconsDst, { recursive: true });
for (const file of fs.readdirSync(iconsSrc)) {
  fs.copyFileSync(path.join(iconsSrc, file), path.join(iconsDst, file));
}
const screenshotsSrc = path.join(root, "public/screenshots");
const screenshotsDst = path.join(dist, "screenshots");
if (fs.existsSync(screenshotsSrc)) {
  fs.mkdirSync(screenshotsDst, { recursive: true });
  for (const file of fs.readdirSync(screenshotsSrc)) {
    fs.copyFileSync(path.join(screenshotsSrc, file), path.join(screenshotsDst, file));
  }
}
const version = computeIconVersion(iconsSrc);
applyIconVersionToDist({ distDir: dist, version });
console.log(`PWA icon version: ${version}`);
