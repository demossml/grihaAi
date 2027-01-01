#!/usr/bin/env node
/**
 * Полный аудит мобильной версии на поднятом фикстуре (e2e/fixture-server.mjs, порт 8795).
 * Делает скриншоты и собирает метрики: перелив, нижний бар, скролл, отправка сообщения.
 * Запуск: node scripts/mobile-audit-run.mjs [outDir]
 */
import { chromium, webkit } from "playwright";
const ENGINE = process.env.AUDIT_BROWSER === "webkit" ? webkit : chromium;
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const out = resolve(process.argv[2] ?? "/workspace/reports/shots");
mkdirSync(out, { recursive: true });
const BASE = "http://127.0.0.1:8795";
const metrics = { shots: [], screens: [], nav: {}, scroll: {}, composer: {}, errors: [] };

const browser = await ENGINE.launch(process.env.AUDIT_BROWSER === "webkit" ? {} : { args: ["--disable-dev-shm-usage"] });
const ctx = await browser.newContext({
  viewport: (() => { const [w, h] = (process.env.AUDIT_VIEWPORT ?? "390x844").split("x").map(Number); return { width: w, height: h }; })(),
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
});
const page = await ctx.newPage();
page.on("pageerror", (e) => metrics.errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") metrics.errors.push("console: " + m.text()); });

const shot = async (name) => {
  const file = `${out}/${name}.png`;
  await page.screenshot({ path: file, fullPage: false });
  metrics.shots.push(file);
};

async function overflow() {
  return page.evaluate(() => {
    const vw = innerWidth, bad = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const s = getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden") continue;
      if (r.right > vw + 1) {
        // Дети горизонтально прокручиваемых контейнеров (например, ленты дней в календаре) — не перелив.
        let inScroller = false;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const ox = getComputedStyle(p).overflowX;
          if (ox === "auto" || ox === "scroll") { inScroller = true; break; }
        }
        if (inScroller) continue;
        bad.push({ sel: el.tagName.toLowerCase() + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : ""), right: Math.round(r.right) });
      }
    }
    return { vw, sw: document.documentElement.scrollWidth, bad: bad.slice(0, 6) };
  });
}
async function navState() {
  return page.evaluate(() => {
    const el = document.querySelector("#mobile-nav-2027, .ph-nav");
    if (!el) return { present: false };
    const r = el.getBoundingClientRect();
    return { present: true, hidden: el.hidden === true, top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), vh: innerHeight };
  });
}
const sleep = (ms) => page.waitForTimeout(ms);

// 1. Первый экран (до входа)
await page.goto(BASE + "/app/", { waitUntil: "domcontentloaded" });
await sleep(300);
await shot("01-boot");
metrics.screens.push({ name: "boot", ...(await overflow()) });

// 2. Вход
await page.locator('[data-action="dev-login"]').click();
await page.locator(".thread-scroll").waitFor({ timeout: 15000 });
await sleep(500);
await shot("02-thread-first");
metrics.screens.push({ name: "thread", ...(await overflow()) });
metrics.nav.afterLogin = await navState();

// 3. Отправка сообщения
const input = page.locator("#composer-input").first();
await input.click();
await input.fill("Напомни завтра в 10:00 позвонить Ивану");
await sleep(300);
metrics.nav.withKeyboardFocus = await navState();
await shot("03-composer-typed");
await page.locator("#send-btn").first().click();
await sleep(2500);
await shot("04-thread-after-send");
metrics.composer = await page.evaluate(() => ({
  messages: document.querySelectorAll(".msg").length,
  streaming: Boolean(document.querySelector("#streaming-bubble")),
  composerVisible: Boolean(document.querySelector("#composer-form")),
  inputValue: document.querySelector("#composer-input")?.value ?? null,
  lastText: (document.querySelector(".msg:last-of-type")?.textContent ?? "").slice(0, 160),
}));

// 4. Скролл
metrics.scroll = await page.evaluate(async () => {
  const el = document.querySelector(".thread-scroll");
  if (!el) return { error: "no .thread-scroll" };
  const before = el.scrollTop;
  el.scrollTop = 0;
  const atTop = el.scrollTop;
  el.scrollTop = el.scrollHeight;
  const atBottom = el.scrollTop;
  return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, before, atTop, atBottom, scrollable: el.scrollHeight > el.clientHeight + 2 };
});
await shot("05-thread-scrolled");

// 5. Экраны через нижнюю навигацию
for (const [name, href] of [["rooms", "/rooms"], ["calendar", "/calendar"], ["more", "/more"], ["chat", "/chat"]]) {
  const link = page.locator(`.ph-nav a[href="${href}"]`).first();
  if (await link.count()) {
    await link.click();
    await sleep(1200);
    await shot(`06-${name}`);
    metrics.screens.push({ name, ...(await overflow()) });
    metrics.nav["after_" + name] = await navState();
  } else {
    metrics.errors.push(`no nav link for ${name}`);
  }
}

// 6. Настройки и «Ещё» → настройки
await page.goto(BASE + "/app/settings");
await sleep(1200);
await shot("07-settings");
metrics.screens.push({ name: "settings", ...(await overflow()) });

// 7. Тред после перезагрузки (сохранение)
await page.goto(BASE + "/app/");
await sleep(1500);
await shot("08-thread-reloaded");
metrics.composer.afterReload = await page.evaluate(() => ({ messages: document.querySelectorAll(".msg").length, text: (document.querySelector(".thread-scroll")?.textContent ?? "").includes("позвонить Ивану") }));
metrics.nav.afterReload = await navState();

writeFileSync(`${out}/metrics.json`, JSON.stringify(metrics, null, 2));
console.log(JSON.stringify(metrics, null, 2));
await browser.close();
