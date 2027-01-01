import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveBootScreen, screenFromUrl, routeToUrl, parseRoute } from "./router.js";

test("screenFromUrl: извлекает экран из ?screen=", () => {
  assert.equal(screenFromUrl("/app/?screen=rooms"), "rooms");
  assert.equal(screenFromUrl("/app/?screen=settings&x=1", "https://griha.example"), "settings");
});

test("screenFromUrl: служебные маршруты и мусор → null", () => {
  assert.equal(screenFromUrl("/app/?screen=login"), null);
  assert.equal(screenFromUrl("/app/?screen=nope"), null);
  assert.equal(screenFromUrl("/app/?screen=room&room=r1"), null);
  assert.equal(screenFromUrl("/app/?room=r1"), null);
});

test("routeToUrl + screenFromUrl — round-trip для всех экранов из NAV-списка", () => {
  const screens = ["chat", "rooms", "tasks", "memory", "more", "settings", "providers", "search"] as const;
  for (const screen of screens) {
    const url = routeToUrl({ name: screen, params: {} });
    assert.equal(screenFromUrl(url), screen);
    assert.equal(parseRoute(url)?.name, screen);
  }
});

test("resolveBootScreen: AUD-01/02 — ?screen= и /app/<name> при загрузке", () => {
  assert.equal(resolveBootScreen("/app/", "?ff=design2027:1&screen=tasks"), "tasks");
  assert.equal(resolveBootScreen("/app/", "?screen=artifacts"), "artifacts");
  assert.equal(resolveBootScreen("/app/", "?screen=design"), "design");
  assert.equal(resolveBootScreen("/app/tasks", "?ff=design2027:1"), "tasks");
  assert.equal(resolveBootScreen("/app/", "", "#/memory"), "memory");
  assert.equal(resolveBootScreen("/app/calendar", "?d=2026-12-31"), "calendar");
});

test("resolveBootScreen: неизвестный/служебный маршрут → null (дефолт chat)", () => {
  assert.equal(resolveBootScreen("/app/", "?screen=nonexistent"), null);
  assert.equal(resolveBootScreen("/app/", "?screen=login"), null);
  assert.equal(resolveBootScreen("/app/", ""), null);
  assert.equal(resolveBootScreen("/app/nope", ""), null);
  assert.equal(resolveBootScreen("/app/task/t-1", ""), null);
  assert.equal(resolveBootScreen("/app/tasks/extra", ""), null);
});
