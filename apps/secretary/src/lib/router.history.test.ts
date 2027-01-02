import { test } from "node:test";
import assert from "node:assert/strict";
import { screenFromUrl, routeToUrl, parseRoute } from "./router.js";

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
  const screens = ["chat", "rooms", "calendar", "memory", "more", "settings", "providers", "search"] as const;
  for (const screen of screens) {
    const url = routeToUrl({ name: screen, params: {} });
    assert.equal(screenFromUrl(url), screen);
    assert.equal(parseRoute(url)?.name, screen);
  }
});
