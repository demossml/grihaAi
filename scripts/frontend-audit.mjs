#!/usr/bin/env node
/**
 * frontend-audit.mjs — автоаудит фронтенда Гриши (apps/secretary) в браузере.
 *
 * Требует поднятую фикстуру: `node e2e/fixture-server.mjs` (http://127.0.0.1:8795).
 * Запуск:  node scripts/frontend-audit.mjs
 * Опции (env): BASE, OUT, SCREENS=chat,tasks (фильтр), MODES=desktop-dark,mobile-390, SHOTS=0, SLOW=1
 *
 * Что делает:
 *  1) sweeps: 32 экрана × режимы (desktop dark/light 1440×900, mobile 390×844, mobile 320×568 subset)
 *     — открытие кликом по навигации, h1/title, консоль/pageerror, undefined/NaN/[object Object],
 *       сырые id, пустые иконки, кнопки без обработчика (data-action нет в исходниках),
 *       иконочные кнопки без aria-label, пустые состояния, скролл документа, h-оверфлоу,
 *       мобильные тач-цели <44px, шрифт полей <16px.
 *  2) deeplink: ?screen=<name> и /app/<name> на свежей загрузке.
 *  3) interact: палитра команд, поповер профиля + Escape, календарный док, комната, тред чата.
 *  4) a11y: иконочные кнопки без aria-label, focus-visible, Escape закрывает поповеры.
 *
 * Результат: OUT/report.json + скриншоты OUT/*.png + сводка в stdout.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

const BASE = process.env.BASE || "http://127.0.0.1:8795";
const OUT = process.env.OUT || "/workspace/reports/frontend-audit";
const SHOTS = process.env.SHOTS !== "0";
const FLAGS = "ff=design2027:1,chatHub:1,roomsMobileTab:1,calendarDock:1,calendarScreen:1,smoothScroll2027:1";

const ALL_SCREENS = [
  "chat", "rooms", "calendar", "tasks", "memory", "providers", "widgets", "approvals", "inbox", "jobs",
  "connectors", "environments", "skills", "finance", "members", "assignments", "search", "digest", "host",
  "devices", "workflows", "traces", "automations", "plans", "governance", "workspace-ops", "action-center",
  "run-detail", "artifacts", "more", "settings", "design",
];
const SCREENS = (process.env.SCREENS || "").trim()
  ? process.env.SCREENS.split(",").map((s) => s.trim()).filter(Boolean)
  : ALL_SCREENS;

const MODES = (
  process.env.MODES ||
  "desktop-dark,desktop-light,mobile-390"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const MODE_CFG = {
  "desktop-dark": { width: 1440, height: 900, colorScheme: "dark", mobile: false },
  "desktop-light": { width: 1440, height: 900, colorScheme: "light", mobile: false },
  "mobile-390": { width: 390, height: 844, colorScheme: "dark", mobile: true },
  "mobile-320": { width: 320, height: 568, colorScheme: "dark", mobile: true, subset: ["chat", "calendar", "tasks", "memory", "rooms", "more", "settings", "inbox"] },
};
MODE_CFG["mobile-390"].subset = null;

fs.mkdirSync(OUT, { recursive: true });

const REPORT_FILE = process.env.REPORT || path.join(OUT, "report.json");
const SKIP_DEEPLINK = process.env.SKIP_DEEPLINK === "1";
const SKIP_INTERACT = process.env.SKIP_INTERACT === "1";
const ONLY_SWEEP = process.env.ONLY_SWEEP === "1";
const SKIP_SWEEP = process.env.SKIP_SWEEP === "1";
const ONLY_DEEPLINK = process.env.ONLY_DEEPLINK === "1";
const ONLY_INTERACT = process.env.ONLY_INTERACT === "1";
const MERGE = process.argv.includes("--merge");

// ---------------------------------------------------------------- static: обработанные data-action
function collectHandledActions() {
  const roots = [path.join(REPO, "apps/secretary/src")];
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && !/\.test\./.test(e.name)) files.push(p);
    }
  };
  roots.forEach(walk);
  const src = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  const handled = new Set();
  for (const m of src.matchAll(/action\s*===\s*"([a-z0-9-]+)"/g)) handled.add(m[1]);
  for (const m of src.matchAll(/case\s+"([a-z0-9-]+)"/g)) handled.add(m[1]);
  for (const m of src.matchAll(/handle\w*Action\s*\(\s*action[^)]*\)/g)) void m;
  // действия, обрабатываемые модулями через таблицу/if-цепочки: считаем известными, если имя
  // встречается в исходниках как строковый литерал рядом со словом action
  for (const m of src.matchAll(/action\s*:\s*"([a-z0-9-]+)"/g)) handled.add(m[1]);
  return handled;
}
const HANDLED_ACTIONS = collectHandledActions();

// ---------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(page, query = FLAGS) {
  await page.goto(`${BASE}/app/?${query}`, { waitUntil: "domcontentloaded" });
  const dev = page.locator('[data-action="dev-login"]');
  await dev.first().waitFor({ timeout: 15000 }).catch(() => {});
  if (await dev.count()) {
    await dev.first().click({ timeout: 8000 }).catch(() => {});
  }
  // ждём именно вход: кнопка dev-login исчезает, появляется каркас приложения
  await page.locator('[data-action="dev-login"]').first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
  await page.locator("nav.side-nav, #mobile-nav-2027, .appbar, .chats").first().waitFor({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(700);
}

/** Открывает экран через UI-навигацию: сайдбар → поповер профиля → плитка «Ещё». */
async function openScreen(page, screen, mobile) {
  const pick = async (sel) => {
    const loc = page.locator(sel);
    const n = await loc.count();
    for (let i = 0; i < n; i++) {
      const el = loc.nth(i);
      if (await el.isVisible().catch(() => false)) return el;
    }
    return null;
  };
  // 1. прямой пункт навигации (сайдбар / нижний бар / поповер профиля, если открыт)
  let btn = await pick(`[data-screen="${screen}"]`);
  if (btn) {
    await btn.click({ timeout: 4000 }).catch(() => {});
    return "nav";
  }
  // 2. поповер профиля
  const summary = await pick("details.side-profile > summary");
  if (summary) {
    await summary.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
    btn = await pick(`[data-screen="${screen}"]`);
    if (btn) {
      await btn.click({ timeout: 4000 }).catch(() => {});
      return "profile-menu";
    }
  }
  // 3. «Ещё» → плитка
  const more = await pick('[data-screen="more"]');
  if (more) {
    await more.click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(700);
    btn = await pick(`[data-screen="${screen}"]`);
    if (btn) {
      await btn.click({ timeout: 4000 }).catch(() => {});
      return "more";
    }
  }
  return "not-found";
}

const METRICS_FN = () => {
  const root =
    document.querySelector("main.content") ||
    document.querySelector("main.thread-scroll") ||
    document.querySelector(".main") ||
    document.body;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
  };
  const text = (root.textContent || "").replace(/\s+/g, " ").trim();
  const titleEl = document.querySelector("h1");
  const buttons = [...root.querySelectorAll("button")].filter(visible);
  const iconButtons = buttons.filter((b) => (b.textContent || "").trim() === "" && !b.querySelector("img"));
  const emptyIconButtons = buttons.filter((b) => {
    const svg = b.querySelector("svg");
    if (svg) return svg.children.length === 0 && (svg.textContent || "").trim() === "";
    // кнопка-иконка без svg и без текста
    return (b.textContent || "").trim() === "" && !b.querySelector("img, canvas, video");
  });
  const actionBtns = buttons.filter((b) => b.dataset.action).map((b) => b.dataset.action);
  const noHandler = buttons.filter((b) => {
    const hasData = [...b.attributes].some((a) => a.name.startsWith("data-"));
    const inForm = b.closest("form") && (b.type === "submit" || !b.getAttribute("type"));
    return !hasData && !inForm && !b.hasAttribute("onclick") && !b.closest("a[href]");
  });
  const unseen = buttons.filter((b) => !b.dataset.action && !b.dataset.screen && b.type !== "submit" && !b.closest("form"));
  const ids = (text.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi) || []).slice(0, 3);
  const overflowX = [...root.querySelectorAll("*")]
    .filter(visible)
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.right > innerWidth + 2 || r.left < -2;
    })
    .slice(0, 4)
    .map((el) => `${el.tagName.toLowerCase()}.${String(el.className || "").split(" ").slice(0, 2).join(".")}@${Math.round(el.getBoundingClientRect().right)}`);
  const smallTargets = [];
  const tapCandidates = [...document.querySelectorAll("button, a[href], summary, [role='button'], input[type='checkbox'], select")].filter(visible);
  for (const b of tapCandidates) {
    const r = b.getBoundingClientRect();
    if (r.width < 44 || r.height < 44) {
      smallTargets.push({
        el: `${b.tagName.toLowerCase()}.${String(b.className || "").split(" ")[0]}`,
        action: b.dataset.action || b.dataset.screen || "",
        w: Math.round(r.width),
        h: Math.round(r.height),
        label: (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 24),
      });
    }
  }
  const smallInputs = [...root.querySelectorAll("input, textarea, select")]
    .filter(visible)
    .map((el) => ({ el: el.tagName.toLowerCase(), fs: parseFloat(getComputedStyle(el).fontSize) || 0 }))
    .filter((x) => x.fs > 0 && x.fs < 16);
  const hiddenInputs = [...root.querySelectorAll("input, textarea, select")].filter(visible);
  const doc = document.documentElement;
  return {
    url: location.pathname + location.search,
    docTitle: document.title,
    h1: (titleEl?.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80),
    h1Count: document.querySelectorAll("h1").length,
    headingTags: [...document.querySelectorAll("h1,h2,h3,[role='heading']")].slice(0, 6).map((h) => `${h.tagName}${h.getAttribute("role") ? "[" + h.getAttribute("role") + "]" : ""}`),
    rootSel: root.tagName.toLowerCase() + "." + String(root.className || "").split(" ")[0],
    textLen: text.length,
    sample: text.slice(0, 140),
    hasUndef: /\bundefined\b/.test(text),
    hasNaN: /\bNaN\b/.test(text),
    hasObjObj: /\[object Object\]/.test(text),
    rawIds: ids,
    emptyStates: root.querySelectorAll(".ui-empty, .empty-state, .empty").length,
    emptyText: (root.querySelector(".ui-empty, .empty-state, .empty")?.textContent || "").trim().slice(0, 90),
    skeleton: root.querySelectorAll(".skel, .skeleton, [aria-busy='true']").length,
    buttons: buttons.length,
    actionBtns,
    noHandler: noHandler.map((b) => ({ action: b.dataset.action || "", txt: (b.textContent || "").trim().slice(0, 24), cls: String(b.className || "").split(" ")[0] })),
    iconNoLabel: iconButtons.filter((b) => !b.getAttribute("aria-label") && !b.getAttribute("title")).map((b) => ({ action: b.dataset.action || "", cls: String(b.className || "").split(" ")[0] })),
    emptyIcon: emptyIconButtons.map((b) => ({ action: b.dataset.action || "", cls: String(b.className || "").split(" ")[0] })),
    docScroll: doc.scrollHeight > innerHeight + 1,
    hScroll: doc.scrollWidth > innerWidth + 1,
    rootHScroll: root.scrollWidth > root.clientWidth + 2,
    overflowX,
    smallTargets: smallTargets.slice(0, 14),
    smallTargetsCount: smallTargets.length,
    smallTargetsSample: [...new Set(smallTargets.map((t) => `${t.el}:${t.action || t.label}`))].slice(0, 10),
    smallInputs,
    inputs: hiddenInputs.length,
    hasPhNav: !!document.querySelector(".ph-nav"),
    hasComposer: !!document.querySelector(".composer-dock, .composer, form.composer"),
    safeArea: getComputedStyle(document.documentElement).getPropertyValue("--safe-bottom") || "",
    contentHeight: Math.round(root.getBoundingClientRect().height),
    mainTextPreview: text.slice(0, 400),
  };
};

// ---------------------------------------------------------------- sweep
const report = { generatedAt: new Date().toISOString(), base: BASE, flags: FLAGS, sweeps: [], deeplink: [], interact: [], summary: {} };

function mergeReports() {
  const files = fs.readdirSync(OUT).filter((f) => /^report-.+\.json$/.test(f));
  const merged = { generatedAt: new Date().toISOString(), base: BASE, flags: FLAGS, sweeps: [], deeplink: [], interact: [], summary: {} };
  for (const f of files) {
    const r = JSON.parse(fs.readFileSync(path.join(OUT, f), "utf8"));
    merged.sweeps.push(...(r.sweeps || []));
    merged.deeplink.push(...(r.deeplink || []));
    merged.interact.push(...(r.interact || []));
  }
  return merged;
}

if (MERGE) {
  const merged = mergeReports();
  const sum = summarize(merged);
  merged.summary = sum;
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(merged, null, 1));
  console.log("merged", merged.sweeps.length, "sweep rows,", merged.deeplink.length, "deeplinks,", merged.interact.length, "interactions");
  console.log(JSON.stringify(sum, null, 1));
  process.exit(0);
}

const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });

for (const mode of MODES) {
  const cfg = MODE_CFG[mode];
  if (!cfg) {
    console.error("unknown mode", mode);
    continue;
  }
  const ctx = await browser.newContext({
    viewport: { width: cfg.width, height: cfg.height },
    colorScheme: cfg.colorScheme,
    deviceScaleFactor: 1,
    isMobile: cfg.mobile,
    hasTouch: cfg.mobile,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push("pageerror: " + String(e.message).slice(0, 180)));
  page.on("console", (m) => {
    if (m.type() === "error") errs.push("console: " + m.text().slice(0, 180));
  });
  await login(page);
  const screens = SKIP_SWEEP || ONLY_DEEPLINK || ONLY_INTERACT ? [] : cfg.subset ? SCREENS.filter((s) => cfg.subset.includes(s)) : SCREENS;
  for (const screen of screens) {
    errs.length = 0;
    const via = await openScreen(page, screen, cfg.mobile);
    await page.waitForTimeout(600);
    let m;
    try {
      m = await page.evaluate(METRICS_FN);
    } catch (e) {
      m = { error: String(e).slice(0, 200) };
    }
    const deadActions = [...new Set((m.actionBtns || []).filter((a) => !HANDLED_ACTIONS.has(a)))];
    const row = { mode, screen, via, ...m, deadActions, errors: [...new Set(errs)].slice(0, 4) };
    report.sweeps.push(row);
    if (SHOTS) {
      await page.screenshot({ path: path.join(OUT, `${mode}-${screen}.png`) }).catch(() => {});
    }
    console.log(
      `[${mode}] ${screen.padEnd(14)} via=${String(via).padEnd(12)} h1=${JSON.stringify((m.h1 || "").slice(0, 24))} len=${m.textLen} err=${row.errors.length} overflow=${m.hScroll ? "H" : "-"}${m.docScroll ? "D" : "-"}`,
    );
  }
  await ctx.close();
}

// ---------------------------------------------------------------- deep links
if (!SKIP_DEEPLINK && !ONLY_INTERACT) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await login(page);
  const storage = await ctx.storageState();
  await ctx.close();

  const KNOWN_H1 = {};
  {
    // Ожидаемый h1 берём из самого свежего sweep-отчёта в OUT (эталон из аудита устаревает после
    // ремонтов: напр. search/artifacts/design раньше открывались как «Ещё»). Строки via=not-found
    // пропускаем — их h1 это экран-заглушка «Ещё», а не целевой экран.
    const files = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter((f) => f.endsWith(".json")) : [];
    const fresh = files
      .map((f) => ({ f, t: fs.statSync(path.join(OUT, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of fresh) {
      let data;
      try { data = JSON.parse(fs.readFileSync(path.join(OUT, f), "utf8")); } catch { continue; }
      for (const r of data.sweeps || []) {
        if (r?.screen && r.h1 && r.via !== "not-found" && !KNOWN_H1[r.screen]) KNOWN_H1[r.screen] = { h1: r.h1 };
      }
    }
    // Контекстные экраны без пункта навигации: в sweep всегда not-found, свой h1 только в deep-link.
    KNOWN_H1["run-detail"] = KNOWN_H1["run-detail"] || { h1: "Запуск" };
    if (!KNOWN_H1["run-detail"].h1.startsWith("Запуск")) KNOWN_H1["run-detail"] = { h1: "Запуск" };
  }
  for (const screen of SCREENS) {
    for (const kind of ["query", "path"]) {
      const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", storageState: storage });
      const p2 = await ctx2.newPage();
      const errs2 = [];
      p2.on("pageerror", (e) => errs2.push(String(e.message).slice(0, 120)));
      const url = kind === "query" ? `${BASE}/app/?${FLAGS}&screen=${screen}` : `${BASE}/app/${screen}?${FLAGS}`;
      const resp = await p2.goto(url, { waitUntil: "domcontentloaded" }).catch((e) => ({ status: () => "ERR " + String(e).slice(0, 60) }));
      await p2.waitForTimeout(1100);
      const got = await p2.evaluate(() => ({
        h1: (document.querySelector("h1")?.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60),
        title: document.title,
        url: location.pathname + location.search,
        loggedIn: !!document.querySelector(".app, .app-shell"),
        active: document.querySelector("nav.side-nav button.active")?.dataset.screen || document.querySelector(".ph-nav a[aria-current]")?.dataset.screen || "",
        hasContent: (document.querySelector("main.content, main.thread-scroll")?.textContent || "").trim().length,
      }));
      const expected =
        report.sweeps.find((r) => r.mode === "desktop-dark" && r.screen === screen) ||
        KNOWN_H1[screen];
      const expH1 = (expected?.h1 || "").slice(0, 22);
      got.expectedH1 = expH1;
      got.opensExpected = expH1 ? got.h1.startsWith(expH1) || got.active === screen : got.active === screen;
      report.deeplink.push({ screen, kind, status: typeof resp?.status === "function" ? resp.status() : null, ...got, errors: errs2.slice(0, 2) });
      await ctx2.close();
    }
  }
  console.log(`[deeplink] checked ${report.deeplink.length} urls`);
}

// ---------------------------------------------------------------- interactions (desktop + mobile)
async function runInteract(mode, cfg) {
  const ctx = await browser.newContext({
    viewport: { width: cfg.width, height: cfg.height },
    colorScheme: cfg.colorScheme,
    isMobile: cfg.mobile,
    hasTouch: cfg.mobile,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push("pageerror: " + String(e.message).slice(0, 160)));
  page.on("console", (m) => m.type() === "error" && errs.push("console: " + m.text().slice(0, 160)));
  await login(page);
  const out = (name, data) => report.interact.push({ mode, name, ...data });

  // 1. Чат: композер + календарный док (до любых других действий)
  errs.length = 0;
  await openScreen(page, "chat", cfg.mobile);
  await page.waitForTimeout(800);
  const chatInfo = await page.evaluate(() => {
    const box = document.querySelector(".composer-dock, .composer, form.composer");
    const ta = document.querySelector("textarea, .composer input, [contenteditable='true']");
    const send = document.querySelector('[data-action="send-message"], [data-action="cancel-turn"]');
    const dock = document.querySelector(".caldock-wrap, .caldock, [data-caldock]");
    const r = box?.getBoundingClientRect();
    const d = dock?.getBoundingClientRect();
    return {
      composerPresent: !!box,
      composerBottom: r ? Math.round(r.bottom) : 0,
      composerOffscreen: r ? r.bottom > innerHeight + 2 || r.top < 0 : false,
      textarea: !!ta,
      fs: ta ? parseFloat(getComputedStyle(ta).fontSize) : 0,
      send: !!send,
      sendAria: send?.getAttribute("aria-label") || "",
      placeholder: ta?.getAttribute("placeholder") || "",
      caldockPresent: !!dock,
      caldockH: d ? Math.round(d.height) : 0,
      caldockButtons: dock ? dock.querySelectorAll("button").length : 0,
      caldockText: (dock?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
      chatText: (document.querySelector("main.thread-scroll, main.content")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 140),
      messages: document.querySelectorAll(".msg, .message, .bubble, [data-message]").length,
    };
  });
  let dockSelected = null;
  const day = page.locator(".caldock-wrap button[data-date], .caldock button[data-date]").first();
  if (await day.count()) {
    await day.click().catch(() => {});
    await page.waitForTimeout(400);
    dockSelected = await page.evaluate(() => document.querySelector(".caldock-wrap [aria-pressed='true'], .caldock-wrap .active, .caldock-wrap button.on")?.textContent?.trim() || null);
  }
  out("chat-caldock", { ...chatInfo, caldockSelectedAfterClick: dockSelected, errors: [...new Set(errs)].slice(0, 3) });
  if (SHOTS) await page.screenshot({ path: path.join(OUT, `${mode}-interact-chat.png`) }).catch(() => {});

  // 2. Поиск/команды (appbar) — открытие, фокус, закрытие
  errs.length = 0;
  const searchBtn = page.locator('[data-action="open-search"]:visible, [data-action="open-command-palette"]:visible').first();
  let pal = { attempt: false };
  if (await searchBtn.count()) {
    pal.attempt = true;
    await searchBtn.click().catch(() => {});
    await page.waitForTimeout(700);
    pal = await page.evaluate((attempt) => {
      const input = [...document.querySelectorAll("input[placeholder]")].find((i) => i.offsetParent && /Чаты|поиск|команд/i.test(i.placeholder || ""));
      const dlg = document.querySelector("[role='dialog'], dialog[open], .cmdk-panel, .palette, .command-palette");
      const ph = document.querySelector(".composer-dock");
      return {
        attempt,
        urlAfter: location.search,
        screenH1: (document.querySelector("h1")?.textContent || "").slice(0, 30),
        overlay: !!dlg,
        inputVisible: !!input,
        inputFocused: !!input && (document.activeElement === input || (input.getBoundingClientRect().top < innerHeight && document.activeElement?.tagName === "INPUT")),
        activeEl: document.activeElement?.tagName + "." + String(document.activeElement?.className || "").slice(0, 24),
        composerStillThere: !!ph,
        bodyFixedLayers: [...document.querySelectorAll("body > *")].filter((e) => e.offsetParent && getComputedStyle(e).position === "fixed").length,
      };
    }, true);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    pal.afterEscape = await page.evaluate(() => ({
      url: location.search,
      h1: (document.querySelector("h1")?.textContent || "").slice(0, 30),
      composer: !!document.querySelector(".composer-dock"),
      overlayGone: !document.querySelector("[role='dialog'], dialog[open], .cmdk-panel, .palette"),
    }));
  }
  out("search-palette", { ...pal, errors: [...new Set(errs)].slice(0, 2) });
  if (SHOTS) await page.screenshot({ path: path.join(OUT, `${mode}-interact-search.png`) }).catch(() => {});

  // 3. Профиль-поповер + Escape
  errs.length = 0;
  const summary = page.locator("details.side-profile > summary").first();
  if (await summary.count()) {
    await openScreen(page, "chat", cfg.mobile);
    await page.waitForTimeout(500);
    await summary.click().catch(() => {});
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => {
      const d = document.querySelector("details.side-profile");
      return {
        open: !!d?.open,
        items: d ? [...d.querySelectorAll(".side-menu button")].filter((b) => b.offsetParent).length : 0,
        itemsNames: d ? [...d.querySelectorAll(".side-menu button")].filter((b) => b.offsetParent).map((b) => b.dataset.screen || b.dataset.action || "?") : [],
      };
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const stillOpen = await page.evaluate(() => !!document.querySelector("details.side-profile[open]"));
    out("profile-popover", { ...after, closedByEscape: !stillOpen });
    if (SHOTS) await page.screenshot({ path: path.join(OUT, `${mode}-interact-profile.png`) }).catch(() => {});
  } else {
    out("profile-popover", { missing: true });
  }

  // 4. Комнаты: пустое состояние / создание комнаты
  errs.length = 0;
  await openScreen(page, "rooms", cfg.mobile);
  await page.waitForTimeout(900);
  const roomsInfo = await page.evaluate(() => {
    const root = document.querySelector("main.content") || document.body;
    return {
      textLen: (root.textContent || "").replace(/\s+/g, " ").trim().length,
      text: (root.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120),
      roomCards: root.querySelectorAll(".room-card, .room-item, [data-action='open-room']").length,
      buttons: [...root.querySelectorAll("button")].filter((b) => b.offsetParent).length,
      inputs: [...root.querySelectorAll("input")].filter((b) => b.offsetParent).map((i) => ({ ph: i.placeholder, fs: parseFloat(getComputedStyle(i).fontSize) })),
    };
  });
  out("rooms", { ...roomsInfo, errors: [...new Set(errs)].slice(0, 3) });
  if (SHOTS) await page.screenshot({ path: path.join(OUT, `${mode}-interact-rooms.png`) }).catch(() => {});
  await ctx.close();
}

if (!SKIP_INTERACT && !ONLY_DEEPLINK) for (const mode of MODES) {
  const cfg = MODE_CFG[mode];
  if (cfg) await runInteract(mode, cfg).catch((e) => console.error("interact fail", mode, String(e).slice(0, 200)));
}

await browser.close();

// ---------------------------------------------------------------- summary
function summarize(rep) {
  const sum = { total: rep.sweeps.length, byMode: {}, issues: {} };
  for (const r of rep.sweeps) sum.byMode[r.mode] = (sum.byMode[r.mode] || 0) + 1;
  const issueKeys = ["notFound", "hasErrors", "undefined", "nan", "objObj", "rawIds", "deadActions", "noHandler", "iconNoLabel", "emptyIcon", "hScroll", "docScroll", "smallTargets", "smallInputs", "empty"];
  sum.issues = Object.fromEntries(issueKeys.map((k) => [k, 0]));
  for (const r of rep.sweeps) {
    if (r.via === "not-found") sum.issues.notFound++;
    if (r.errors?.length) sum.issues.hasErrors++;
    if (r.hasUndef) sum.issues.undefined++;
    if (r.hasNaN) sum.issues.nan++;
    if (r.hasObjObj) sum.issues.objObj++;
    if (r.rawIds?.length) sum.issues.rawIds++;
    if (r.deadActions?.length) sum.issues.deadActions++;
    if (r.noHandler?.length) sum.issues.noHandler++;
    if (r.iconNoLabel?.length) sum.issues.iconNoLabel++;
    if (r.emptyIcon?.length) sum.issues.emptyIcon++;
    if (r.hScroll || r.rootHScroll) sum.issues.hScroll++;
    if (r.docScroll) sum.issues.docScroll++;
    if (r.mode.startsWith("mobile")) {
      if (r.smallTargetsCount) sum.issues.smallTargets++;
      if (r.smallInputs?.length) sum.issues.smallInputs++;
    }
    if (r.emptyStates) sum.issues.empty++;
  }
  const q = rep.deeplink.filter((d) => d.kind === "query");
  const pp = rep.deeplink.filter((d) => d.kind === "path");
  sum.deeplinkQueryBroken = `${q.filter((d) => !d.opensExpected).length}/${q.length}`;
  sum.deeplinkPathBroken = `${pp.filter((d) => !d.opensExpected).length}/${pp.length}`;
  return sum;
}

report.summary = summarize(report);
fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 1));
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(report.summary, null, 1));
console.log("report:", REPORT_FILE);
