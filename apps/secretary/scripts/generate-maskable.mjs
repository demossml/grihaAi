/**
 * Generates safe-zone maskable icons from the regular PWA icons.
 * Usage: node apps/secretary/scripts/generate-maskable.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, Image, loadImage } from "@napi-rs/canvas";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = path.join(root, "public/icons");
const CONFIGS = [
  { source: "icon-192.png", target: "maskable-192.png", size: 192 },
  { source: "icon-512.png", target: "maskable-512.png", size: 512 },
];

async function backgroundFor(image, size) {
  const probe = createCanvas(size, size);
  const ctx = probe.getContext("2d");
  ctx.drawImage(image, 0, 0, size, size);
  const pixel = ctx.getImageData(4, 4, 1, 1).data;
  return `rgb(${pixel[0] ?? 255}, ${pixel[1] ?? 255}, ${pixel[2] ?? 255})`;
}

for (const config of CONFIGS) {
  const sourcePath = path.join(iconsDir, config.source);
  const image = await loadImage(sourcePath);
  const background = await backgroundFor(image, config.size);
  const canvas = createCanvas(config.size, config.size);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, config.size, config.size);
  // Maskable safe zone: keep artwork within the inner 80% (10% padding each side).
  const inner = Math.round(config.size * 0.8);
  const offset = Math.round((config.size - inner) / 2);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, offset, offset, inner, inner);
  fs.writeFileSync(path.join(iconsDir, config.target), canvas.toBuffer("image/png"));
  console.log(`Generated ${config.target} (${config.size}x${config.size})`);
}
// Keep Image import referenced for tooling compatibility.
void Image;
