import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ICON_FILES = ["apple-touch-icon.png", "icon-192.png", "icon-512.png"];

/** Content hash of the public icon set. Changes whenever any icon file changes. */
export function computeIconVersion(iconsDir) {
  const hash = crypto.createHash("sha256");
  const root = path.dirname(iconsDir);
  const dirs = [
    { dir: iconsDir, prefix: "icons/" },
    { dir: path.join(root, "screenshots"), prefix: "screenshots/" },
  ];
  for (const { dir, prefix } of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter((entry) => entry.toLowerCase().endsWith(".png")).sort()) {
      const file = path.join(dir, name);
      hash.update(`${prefix}${name}`);
      hash.update(fs.readFileSync(file));
    }
  }
  return hash.digest("hex").slice(0, 10);
}

export function versionedIconName(name, version) {
  if (!/\.png$/i.test(name)) return name;
  return name.replace(/\.png$/i, `.v${version}.png`);
}

/** Rewrites icon references while preserving leading path form ("./", "icons/", "/app/"). */
export function versionedIconSrc(src, version) {
  return String(src).replace(/(^|\/)icons\/([A-Za-z0-9._-]+)\.png(\?[^"']*)?$/i, (_match, slash, name) => `${slash}icons/${versionedIconName(`${name}.png`, version)}`);
}

export function versionedScreenshotSrc(src, version) {
  return String(src).replace(/(^|\/)screenshots\/([A-Za-z0-9._-]+)\.png(\?[^"']*)?$/i, (_match, slash, name) => `${slash}screenshots/${versionedIconName(`${name}.png`, version)}`);
}

export function rewriteManifestIcons(manifest, version) {
  const rewriteEntry = (entry) => {
    if (!entry || typeof entry !== "object" || typeof entry.src !== "string") return entry;
    return { ...entry, src: versionedIconSrc(entry.src, version) };
  };
  return {
    ...manifest,
    ...(Array.isArray(manifest.icons) ? { icons: manifest.icons.map(rewriteEntry) } : {}),
    ...(Array.isArray(manifest.shortcuts)
      ? { shortcuts: manifest.shortcuts.map((shortcut) => ({ ...shortcut, ...(Array.isArray(shortcut.icons) ? { icons: shortcut.icons.map(rewriteEntry) } : {}) })) }
      : {}),
    ...(Array.isArray(manifest.screenshots)
      ? {
          screenshots: manifest.screenshots.map((entry) =>
            entry && typeof entry === "object" && typeof entry.src === "string"
              ? { ...entry, src: versionedScreenshotSrc(entry.src, version) }
              : entry,
          ),
        }
      : {}),
  };
}

export function rewriteIndexHtml(html, version) {
  let out = html.replace(/(["'])(\.?\/?icons\/[A-Za-z0-9._-]+\.png)\1/g, (_match, quote, src) => `${quote}${versionedIconSrc(src, version)}${quote}`);
  out = out.replace(/href="(\.?\/?manifest\.webmanifest)(\?[^"]*)?"/i, (_match, href) => `href="${href}?v=${version}"`);
  return out;
}

export function rewriteServiceWorker(sw, version) {
  let out = sw.replace(/(["'])(\.?\/?icons\/[A-Za-z0-9._-]+\.png)\1/g, (_match, quote, src) => `${quote}${versionedIconSrc(src, version)}${quote}`);
  out = out.replace(/const CACHE = "([^"]+)";/, (_match, name) => `const CACHE = "${name}-${version}";`);
  return out;
}

/** Copy versioned icon filenames and rewrite dist HTML/manifest/SW so installed clients fetch new icons. */
function isVersionedPng(name) {
  return /\.v[0-9a-f]+\.png$/i.test(name);
}

export function applyIconVersionToDist({ distDir, version }) {
  const iconsDst = path.join(distDir, "icons");
  fs.mkdirSync(iconsDst, { recursive: true });
  for (const name of fs.readdirSync(iconsDst).filter((entry) => isVersionedPng(entry))) {
    fs.rmSync(path.join(iconsDst, name), { force: true });
  }
  for (const name of fs.readdirSync(iconsDst).filter((entry) => entry.toLowerCase().endsWith(".png"))) {
    const source = path.join(iconsDst, name);
    if (fs.statSync(source).isFile()) fs.copyFileSync(source, path.join(iconsDst, versionedIconName(name, version)));
  }
  const screenshotsDst = path.join(distDir, "screenshots");
  if (fs.existsSync(screenshotsDst)) {
    for (const name of fs.readdirSync(screenshotsDst).filter((entry) => isVersionedPng(entry))) {
      fs.rmSync(path.join(screenshotsDst, name), { force: true });
    }
    for (const name of fs.readdirSync(screenshotsDst).filter((entry) => entry.toLowerCase().endsWith(".png"))) {
      const source = path.join(screenshotsDst, name);
      if (fs.statSync(source).isFile()) fs.copyFileSync(source, path.join(screenshotsDst, versionedIconName(name, version)));
    }
  }
  const manifestPath = path.join(distDir, "manifest.webmanifest");
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    fs.writeFileSync(manifestPath, `${JSON.stringify(rewriteManifestIcons(manifest, version), null, 2)}\n`);
  }
  const htmlPath = path.join(distDir, "index.html");
  if (fs.existsSync(htmlPath)) {
    fs.writeFileSync(htmlPath, rewriteIndexHtml(fs.readFileSync(htmlPath, "utf8"), version));
  }
  const swPath = path.join(distDir, "sw.js");
  if (fs.existsSync(swPath)) {
    fs.writeFileSync(swPath, rewriteServiceWorker(fs.readFileSync(swPath, "utf8"), version));
  }
  return { version };
}
