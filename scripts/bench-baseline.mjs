#!/usr/bin/env node
/**
 * Снимает базовые метрики:
 *  - размеры PWA-бандлов (gzip), если dist собран;
 *  - zod-микробенч;
 *  - /metrics, если задан GRIHA_METRICS_URL (+ GRIHA_METRICS_KEY).
 * Вывод: JSON в stdout и docs/backend-baseline.json.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const result = { generatedAt: new Date().toISOString(), commit: null, bundles: {}, zod: null, metrics: null };

try {
  result.commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
} catch { /* git может быть недоступен */ }

for (const rel of ["apps/secretary/dist/app.js", "apps/secretary/dist/griha-runtime.js", "apps/secretary/dist/styles.css"]) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) continue;
  result.bundles[rel] = { gzipBytes: zlib.gzipSync(fs.readFileSync(full)).length };
}

try {
  const output = execFileSync(process.execPath, [path.join(root, "scripts/bench-zod.mjs")], { cwd: root, encoding: "utf8" });
  const line = output.split("\n").find((l) => l.trim().startsWith("{")) ?? output;
  result.zod = JSON.parse(line.slice(line.indexOf("{"), line.lastIndexOf("}") + 1));
} catch (error) {
  result.zod = { error: String(error) };
}

const metricsUrl = process.env.GRIHA_METRICS_URL;
if (metricsUrl) {
  try {
    const res = await fetch(metricsUrl, { headers: process.env.GRIHA_METRICS_KEY ? { Authorization: `Bearer ${process.env.GRIHA_METRICS_KEY}` } : {} });
    result.metrics = { status: res.status, body: (await res.text()).slice(0, 8000) };
  } catch (error) {
    result.metrics = { error: String(error) };
  }
}

fs.mkdirSync(path.join(root, "docs"), { recursive: true });
fs.writeFileSync(path.join(root, "docs/backend-baseline.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
