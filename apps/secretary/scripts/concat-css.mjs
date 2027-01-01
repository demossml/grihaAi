#!/usr/bin/env node
/**
 * Склеивает dist/styles.base.css (Tailwind + легаси) и dist/styles.p27.css (2027-слой)
 * в dist/styles.css. 2027-слой идёт последним — прототип всегда побеждает легаси
 * при равной специфичности, без !important.
 */
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
const base = readFileSync(resolve(dist, "styles.base.css"), "utf8");
const p27 = readFileSync(resolve(dist, "styles.p27.css"), "utf8");
const out = `${base.trimEnd()}\n${p27.trimEnd()}\n`;
writeFileSync(resolve(dist, "styles.css"), out);
rmSync(resolve(dist, "styles.base.css"), { force: true });
rmSync(resolve(dist, "styles.p27.css"), { force: true });
console.log(`styles.css: ${Buffer.byteLength(out, "utf8")} bytes (base + 2027 layer)`);
