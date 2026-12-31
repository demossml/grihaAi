#!/usr/bin/env node
/**
 * Бюджет размера PWA-бандлов (gzip). Аналог size-limit без плагинов.
 * Запуск: node scripts/size-budget.mjs  (или npm run size:pwa)
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUDGETS = [
  { file: "apps/secretary/dist/app.js", limitBytes: 70 * 1024, baselineBytes: 55339 },
  { file: "apps/secretary/dist/griha-runtime.js", limitBytes: 8 * 1024, baselineBytes: 4048 },
  { file: "apps/secretary/dist/styles.css", limitBytes: 35 * 1024, baselineBytes: 23859 },
];

let failed = false;
for (const budget of BUDGETS) {
  const full = path.join(root, budget.file);
  if (!fs.existsSync(full)) {
    console.error(`missing: ${budget.file} (build first)`);
    failed = true;
    continue;
  }
  const gzipBytes = zlib.gzipSync(fs.readFileSync(full)).length;
  const delta = gzipBytes - budget.baselineBytes;
  const status = gzipBytes <= budget.limitBytes ? "ok" : "OVER BUDGET";
  if (gzipBytes > budget.limitBytes) failed = true;
  console.log(`${status}: ${budget.file} gzip ${(gzipBytes / 1024).toFixed(1)} KB (limit ${(budget.limitBytes / 1024).toFixed(0)} KB, baseline ${(budget.baselineBytes / 1024).toFixed(1)} KB, delta ${delta >= 0 ? "+" : ""}${delta} B)`);
}
process.exit(failed ? 1 : 0);
