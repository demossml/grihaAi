#!/usr/bin/env node
/**
 * Системные состояния мобильной версии: тёмная тема, альбомная ориентация, reduced-motion,
 * офлайн, пустые состояния, 320px. Требует поднятый фикстура-сервер на 8795.
 * Запуск: node scripts/mobile-audit-systems.mjs [outDir]
 */
import { chromium, webkit } from "playwright";
const ENGINE = process.env.AUDIT_BROWSER === "webkit" ? webkit : chromium;
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const out = resolve(process.argv[2] ?? "/workspace/reports/systems");
mkdirSync(out, { recursive: true });
const BASE = "http://127.0.0.1:8795";
const result = { checks: [], issues: [] };

const browser = await ENGINE.launch(process.env.AUDIT_BROWSER === "webkit" ? {} : { args: ["--disable-dev-shm-usage"] });

async function makePage(opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    ...opts,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/401/.test(m.text())) errors.push("console: " + m.text()); });
  return { ctx, page, errors };
}
async function login(page) {
  await page.goto(BASE + "/app/");
  await page.locator('[data-action="dev-login"]').click();
  await page.locator(".thread-scroll").waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
}
const overflow = (page) => page.evaluate(() => {
  const vw = innerWidth;
  const bad = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden") continue;
    if (r.right > vw + 1) bad.push(el.tagName.toLowerCase() + "." + String(el.className).split(/\s+/).slice(0, 2).join(".") + ":" + Math.round(r.right));
  }
  return { sw: document.documentElement.scrollWidth, vw, bad: bad.slice(0, 5) };
});
const check = (name, ok, detail) => {
  result.checks.push({ name, ok, detail });
  if (!ok) result.issues.push(name + (detail ? " — " + JSON.stringify(detail) : ""));
};

// 1. Тёмная тема
{
  const { ctx, page, errors } = await makePage({ colorScheme: "dark" });
  await page.addInitScript(() => { try { localStorage.setItem("griha_theme", "dark"); } catch {} });
  await login(page);
  await page.screenshot({ path: `${out}/dark-thread.png` });
  const dark = await page.evaluate(() => ({ attr: document.documentElement.dataset.theme ?? document.documentElement.getAttribute("data-theme") ?? "", bg: getComputedStyle(document.body).backgroundColor, fg: getComputedStyle(document.body).color }));
  check("тёмная тема применяется", /dark/.test(dark.attr) || dark.bg !== "rgb(255, 255, 255)", dark);
  check("тёмная тема без перелива", (await overflow(page)).sw <= 391, await overflow(page));
  check("тёмная тема без ошибок", errors.length === 0, errors);
  await ctx.close();
}

// 2. Альбомная ориентация 844x390
{
  const { ctx, page, errors } = await makePage({ viewport: { width: 844, height: 390 } });
  await login(page);
  await page.screenshot({ path: `${out}/landscape-thread.png` });
  const o = await overflow(page);
  check("альбомная: без перелива", o.sw <= 845, o);
  const composer = await page.evaluate(() => {
    const el = document.querySelector("#composer-form, .composer");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, visible: r.top < innerHeight && r.bottom > 0 };
  });
  check("альбомная: композер виден", Boolean(composer && composer.visible), composer);
  check("альбомная: без ошибок", errors.length === 0, errors);
  await ctx.close();
}

// 3. prefers-reduced-motion
{
  const { ctx, page, errors } = await makePage({ reducedMotion: "reduce" });
  await login(page);
  const anim = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll(".msg, .composer, .ph-nav, .appbar")) {
      const s = getComputedStyle(el);
      if (s.animationName !== "none" && parseFloat(s.animationDuration) > 0.05) out.push((el.className || el.tagName).toString().slice(0, 30) + " " + s.animationName + " " + s.animationDuration);
      if (s.transitionDuration && parseFloat(s.transitionDuration) > 0.2) out.push((el.className || el.tagName).toString().slice(0, 30) + " transition " + s.transitionDuration);
    }
    return out.slice(0, 6);
  });
  check("reduced-motion: анимации отключены", anim.length === 0, anim);
  check("reduced-motion: без ошибок", errors.length === 0, errors);
  await ctx.close();
}

// 4. Офлайн: баннер и отсутствие зависания
{
  const { ctx, page, errors } = await makePage();
  await login(page);
  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/offline-thread.png` });
  const banner = await page.evaluate(() => {
    const el = document.querySelector(".offline-banner, [data-offline-banner], .banner-offline");
    if (!el) return { present: false, text: document.body.innerText.includes("офлайн") || document.body.innerText.includes("Офлайн") };
    const r = el.getBoundingClientRect();
    return { present: true, visible: r.height > 0, text: (el.textContent || "").slice(0, 60) };
  });
  check("офлайн: баннер показан", Boolean(banner.visible || banner.text), banner);
  const alive = await page.evaluate(() => document.querySelector(".thread-scroll") !== null || document.querySelector(".app-shell") !== null).catch(() => false);
  check("офлайн: приложение не падает", alive);
  await ctx.close();
}

// 5. Пустые состояния (свежая БД — сводка/задачи, календарь, комнаты)
{
  const { ctx, page, errors } = await makePage();
  await login(page);
  // Задачи живут в «Сводке дня» (экран digest) — открываем через «Ещё», как это делает пользователь.
  await page.locator('.ph-nav a[href="/more"]').first().click();
  await page.waitForTimeout(600);
  await page.locator('[data-screen="digest"]').first().click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/empty-tasks.png` });
  const text = (await page.locator(".content").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  check("пустое состояние tasks", text.length > 20, text.slice(0, 120));
  for (const [name, href] of [["calendar", "/calendar"], ["rooms", "/rooms"]]) {
    await page.locator(`.ph-nav a[href="${href}"]`).first().click();
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${out}/empty-${name}.png` });
    const t = (await page.locator(".content").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    check(`пустое состояние ${name}`, t.length > 20, t.slice(0, 120));
  }
  check("пустые состояния: без ошибок", errors.length === 0, errors);
  await ctx.close();
}

// 6. 320px все основные экраны
{
  const { ctx, page, errors } = await makePage({ viewport: { width: 320, height: 568 } });
  await login(page);
  for (const [name, href] of [["chat", "/chat"], ["rooms", "/rooms"], ["calendar", "/calendar"], ["more", "/more"]]) {
    await page.locator(`.ph-nav a[href="${href}"]`).first().click().catch(() => {});
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/320-${name}.png` });
    const o = await overflow(page);
    check(`320px ${name}: без перелива`, o.sw <= 321, o);
  }
  check("320px: без ошибок", errors.length === 0, errors);
  await ctx.close();
}

// 7. Safe-area (эмуляция выреза через CSS env — проверяем, что отступы используют env())
{
  const { ctx, page } = await makePage();
  await login(page);
  const safe = await page.evaluate(() => {
    const rules = [];
    for (const sheet of document.styleSheets) {
      let list; try { list = sheet.cssRules; } catch { continue; }
      for (const r of list) {
        const t = r.cssText || "";
        if (/safe-area-inset/.test(t)) rules.push(t.slice(0, 80));
      }
    }
    return rules.length;
  });
  check("safe-area: правила используют env(safe-area-inset-*)", safe > 0, { rules: safe });
  await ctx.close();
}

writeFileSync(`${out}/systems.json`, JSON.stringify(result, null, 2));
for (const c of result.checks) console.log((c.ok ? "OK   " : "FAIL ") + c.name + (c.ok ? "" : " — " + JSON.stringify(c.detail)));
await browser.close();
process.exit(result.issues.length ? 1 : 0);
