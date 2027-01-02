import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const hash = crypto.createHash("sha256");
const assets = ["app.js", "styles.css", "griha-runtime.js", "griha-widgets.js"];
for (const name of assets) {
  const file = path.join(dist, name);
  if (!fs.existsSync(file)) continue;
  hash.update(name);
  hash.update(fs.readFileSync(file));
}
const version = hash.digest("hex").slice(0, 10);

const htmlPath = path.join(dist, "index.html");
if (fs.existsSync(htmlPath)) {
  let html = fs.readFileSync(htmlPath, "utf8");
  for (const name of assets) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    html = html.replace(new RegExp(`(\\./${esc})(["'])`, "g"), `$1?v=${version}$2`);
  }
  fs.writeFileSync(htmlPath, html);
}

const swPath = path.join(dist, "sw.js");
if (fs.existsSync(swPath)) {
  let sw = fs.readFileSync(swPath, "utf8");
  for (const name of assets) {
    sw = sw.replaceAll(`"./${name}"`, `"./${name}?v=${version}"`);
  }
  sw = sw.replace(/const CACHE = "([^"]+)";/, (_match, name) => `const CACHE = "${name}-${version}";`);
  fs.writeFileSync(swPath, sw);
}
console.log(`PWA asset version: ${version}`);
