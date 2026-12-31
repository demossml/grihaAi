import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createNavigationAdapter, isRouteName, navigationApiEnabled, parseRoute, routeToUrl } from "./router.js";

describe("router", () => {
  it("builds and parses screen urls", () => {
    const url = routeToUrl({ name: "rooms", params: {} });
    assert.equal(url, "/app/?screen=rooms");
    const entry = parseRoute(url);
    assert.equal(entry?.name, "rooms");
  });

  it("keeps deep-link params", () => {
    const entry = parseRoute("/app/?screen=chat&room=r1&message=m2");
    assert.equal(entry?.name, "chat");
    assert.equal(entry?.params.room, "r1");
    assert.equal(entry?.params.message, "m2");
  });

  it("falls back to chat for unknown screen and room for ?room=", () => {
    assert.equal(parseRoute("/app/?screen=nope")?.name, "chat");
    assert.equal(parseRoute("/app/?room=r1")?.name, "room");
    assert.equal(parseRoute("/app/")?.name, "chat");
  });

  it("knows route names", () => {
    assert.equal(isRouteName("rooms"), true);
    assert.equal(isRouteName("bogus"), false);
  });

  it("adapter works without Navigation API (Node)", async () => {
    const adapter = createNavigationAdapter();
    assert.equal(adapter.supported, false);
    await adapter.navigate({ name: "rooms", params: {}, url: "/app/?screen=rooms" }, { replace: true });
    assert.equal(navigationApiEnabled(adapter), false);
    const stop = adapter.onIntercept(() => undefined);
    stop();
  });
});
