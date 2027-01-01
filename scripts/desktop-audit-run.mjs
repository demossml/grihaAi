#!/usr/bin/env node
/** Быстрый десктопный прогон 1280×900: перелив и скриншоты основных экранов. */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const out = resolve(process.argv[2] ?? "/workspace/reports/desktop-shots");
mkdirSync(out, { recursive: true });
const BASE = "http://127.0.0.1:8795";
const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/401/.test(m.text())) errors.push(m.text()); });
const result = { screens: [], errors };

await page.goto(BASE + "/app/");
await page.locator('[data-action="dev-login"]').click();
await page.locator(".thread-scroll").waitFor();
await page.waitForTimeout(500);
const measure = async (name) => {
  await page.screenshot({ path: `${out}/${name}.png` });
  result.screens.push(await page.evaluate((n) => ({ name: n, sw: document.documentElement.scrollWidth, vw: innerWidth, sh: document.documentElement.scrollHeight, vh: innerHeight }), name));
};
await measure("thread");
for (const screen of ["rooms", "calendar", "more", "settings"]) {
  await page.goto(`${BASE}/${screen}`);
  await page.waitForTimeout(900);
  await measure(screen);
}
writeFileSync(`${out}/desktop.json`, JSON.stringify(result, null, 2));
for (const s of result.screens) console.log((s.sw <= s.vw + 1 ? "OK   " : "FAIL ") + s.name, s.sw + "/" + s.vw, s.sh + "/" + s.vh);
console.log("errors", errors);
await browser.close();
