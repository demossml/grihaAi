import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError,
  api,
  authWidgetSession,
  authWithTelegram,
  getApiToken,
  setApiToken,
  setWidgetSession,
  widgetApi,
} from "../src/api.js";

const originalFetch = globalThis.fetch;
const originalWindow = (globalThis as { window?: unknown }).window;

interface Call {
  url: string;
  init: RequestInit;
}

function mockFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const options = init ?? {};
    calls.push({ url, init: options });
    return handler(url, options);
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = originalWindow;
  setApiToken("");
  setWidgetSession("", "");
});

describe("mini-app api client", () => {
  it("attaches session token, prefixes pult path and parses success responses", async () => {
    (globalThis as { window?: unknown }).window = { location: { pathname: "/pult/widget" } };
    setApiToken("token-1");
    assert.equal(getApiToken(), "token-1");
    const calls = mockFetch(() => new Response(JSON.stringify({ ok: true, me: { userId: "1", role: "owner" } }), { status: 200 }));
    const result = await api.me();
    assert.equal(result.me.userId, "1");
    assert.equal(calls[0]?.url, "/pult/api/mini/me");
    const headers = calls[0]?.init.headers as Headers;
    assert.equal(headers.get("Authorization"), "Bearer token-1");
    assert.equal(headers.get("Content-Type"), "application/json");

    (globalThis as { window?: unknown }).window = { location: { pathname: "/griha" } };
    await api.meta();
    assert.equal(calls[1]?.url, "/griha/api/mini/meta");
    delete (globalThis as { window?: unknown }).window;
    await api.meta();
    assert.equal(calls[2]?.url, "/api/mini/meta");
  });

  it("maps network and HTTP errors to ApiError", async () => {
    mockFetch(() => {
      throw new Error("offline");
    });
    await assert.rejects(
      () => api.me(),
      (err: unknown) => err instanceof ApiError && err.status === 0 && err.code === "network_error",
    );

    mockFetch(() => new Response(JSON.stringify({ ok: false, error: "bad_request", message: "no", extra: 1 }), { status: 400 }));
    await assert.rejects(
      () => api.me(),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 400 &&
        err.code === "bad_request" &&
        err.details?.extra === 1 &&
        !("error" in (err.details ?? {})),
    );

    mockFetch(() => new Response("not-json", { status: 500 }));
    await assert.rejects(
      () => api.me(),
      (err: unknown) => err instanceof ApiError && err.status === 500 && err.code === "http_500",
    );

    mockFetch(() => new Response("not-json", { status: 400 }));
    await assert.rejects(() => api.me(), (err: unknown) => err instanceof ApiError && err.code === "http_400");
  });

  it("builds every api route with expected method, query and body", async () => {
    const calls = mockFetch(() => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await api.chats("foo bar", "active");
    await api.chats();
    await api.chat("chat/1");
    await api.updateChatSettings("c1", "rev1", [{ id: "s", value: true }]);
    await api.undo("undo1");
    await api.previewPreset("c1", "p1");
    await api.applyPreset("c1", "p1", "rev1");
    await api.simulate("c1", { text: "hi", flags: { mention: true, reply: false, owner: false, bot: false, otherMention: false } });
    await api.addCustomRule("c1", "rule");
    await api.updateCustomRule("c1", "r1", { enabled: false });
    await api.deleteCustomRule("c1", "r1");
    await api.inbox();
    await api.approvalDecision("a1", "approve");
    await api.moderationDecision("m1", "reject");
    await api.learningDecision("l1", "approve");
    await api.handoffAction("h1", "close");
    await api.memory({ chatId: "c1", kind: "decision", status: "open" });
    await api.memory();
    await api.updateMemoryStatus("mem1", "done");
    await api.deleteMemory("mem1");
    await api.insights("c1", "7d");
    await api.insights();
    await api.assistant();
    await api.updateAssistant("rev", { patch: true });
    await api.widgets();
    await api.createWidget("Title", "Desc");
    await api.createWidget("Title2");
    await api.deleteWidget("w1");
    await api.integrations();
    await api.toggleIntegration("i1", true);
    await api.diagnostics();
    await api.audit(5);

    assert.equal(calls[0]?.url, "/api/mini/chats?query=foo+bar&status=active");
    assert.equal(calls[1]?.url, "/api/mini/chats");
    assert.equal(calls[2]?.url, "/api/mini/chats/chat%2F1");
    assert.equal(calls[3]?.url, "/api/mini/chats/c1/settings");
    assert.equal(calls[3]?.init.method, "PATCH");
    assert.equal(calls[4]?.url, "/api/mini/undo");
    assert.equal(calls[5]?.url, "/api/mini/chats/c1/preset/preview");
    assert.equal(calls[6]?.url, "/api/mini/chats/c1/preset");
    assert.equal(calls[7]?.url, "/api/mini/chats/c1/simulate");
    assert.equal(calls[8]?.url, "/api/mini/chats/c1/rules");
    assert.equal(calls[9]?.url, "/api/mini/chats/c1/rules/r1");
    assert.equal(calls[10]?.init.method, "DELETE");
    assert.equal(calls[11]?.url, "/api/mini/inbox");
    assert.equal(calls[12]?.url, "/api/mini/approvals/a1/decision");
    assert.equal(calls[15]?.url, "/api/mini/handoffs/h1/action");
    assert.equal(calls[16]?.url, "/api/mini/memory?chatId=c1&kind=decision&status=open");
    assert.equal(calls[17]?.url, "/api/mini/memory");
    assert.equal(calls[18]?.url, "/api/mini/memory/mem1");
    assert.equal(calls[20]?.url, "/api/mini/insights?period=7d&chatId=c1");
    assert.equal(calls[21]?.url, "/api/mini/insights?period=24h");
    assert.equal(calls[22]?.url, "/api/mini/assistant");
    assert.equal(calls[23]?.url, "/api/mini/assistant");
    assert.equal(calls[25]?.url, "/api/mini/widgets");
    assert.equal(calls[27]?.url, "/api/mini/widgets/w1");
    assert.equal(calls[29]?.url, "/api/mini/integrations/i1");
    assert.equal(calls[31]?.url, "/api/mini/audit?limit=5");
    assert.equal(calls[25]?.init.body, JSON.stringify({ title: "Title", description: "Desc" }));
    assert.equal(calls[27]?.init.body, undefined);
  });

  it("auth calls and widget API handle headers and failures", async () => {
    const calls = mockFetch(() => new Response(JSON.stringify({ ok: true, token: "t", expiresAt: "e", me: { userId: "1", role: "owner" } }), { status: 200 }));
    const me = await authWithTelegram("init");
    assert.equal(me.token, "t");
    assert.equal(calls[0]?.url, "/api/mini/auth/telegram");
    const w = await authWidgetSession("init");
    assert.equal(w.token, "t");
    assert.equal(calls[1]?.url, "/api/widgets/auth");

    mockFetch(() => new Response(JSON.stringify({ ok: false, error: "denied" }), { status: 403 }));
    await assert.rejects(() => authWithTelegram("x"), (err: unknown) => err instanceof ApiError && err.code === "denied" && err.status === 403);
    await assert.rejects(() => authWidgetSession("x"), (err: unknown) => err instanceof ApiError && err.code === "denied");
    mockFetch(() => new Response("bad", { status: 500 }));
    await assert.rejects(() => authWithTelegram("x"), (err: unknown) => err instanceof ApiError && err.code === "http_500");
    await assert.rejects(() => authWidgetSession("x"), (err: unknown) => err instanceof ApiError && err.code === "http_500");
    mockFetch(() => {
      throw new Error("net");
    });
    await assert.rejects(() => authWithTelegram("x"), (err: unknown) => err instanceof ApiError && err.status === 0);
    await assert.rejects(() => authWidgetSession("x"), (err: unknown) => err instanceof ApiError && err.status === 0);

    setWidgetSession("ws", "launch");
    const widgetCalls = mockFetch(() => new Response(JSON.stringify({ ok: true, widget: { id: "w1" }, actionId: "a" }), { status: 200 }));
    await widgetApi.get("w/1");
    await widgetApi.refresh("w1");
    await widgetApi.action("w1", "a/1", { x: 1 }, "idem");
    await widgetApi.action("w1", "a1");
    assert.equal(widgetCalls[0]?.url, "/api/widgets/w%2F1");
    const headers = widgetCalls[0]?.init.headers as Headers;
    assert.equal(headers.get("Authorization"), "Bearer ws");
    assert.equal(headers.get("X-Widget-Launch-Token"), "launch");
    assert.equal(widgetCalls[1]?.init.method, "POST");
    assert.equal(widgetCalls[1]?.init.body, "{}");
    assert.equal(widgetCalls[2]?.url, "/api/widgets/w1/actions/a%2F1");
    const actionHeaders = widgetCalls[2]?.init.headers as Headers;
    assert.equal(actionHeaders.get("Idempotency-Key"), "idem");
    assert.equal((widgetCalls[3]?.init.headers as Headers).get("Idempotency-Key"), null);
    assert.equal(widgetCalls[3]?.init.body, JSON.stringify({ payload: {} }));

    mockFetch(() => new Response(JSON.stringify({ ok: false, error: "forbidden", x: 1 }), { status: 403 }));
    await assert.rejects(
      () => widgetApi.get("w1"),
      (err: unknown) => err instanceof ApiError && err.status === 403 && err.code === "forbidden" && err.details?.x === 1,
    );
    mockFetch(() => {
      throw new Error("offline");
    });
    await assert.rejects(() => widgetApi.get("w1"), (err: unknown) => err instanceof ApiError && err.status === 0);
    mockFetch(() => new Response("oops", { status: 500 }));
    await assert.rejects(() => widgetApi.get("w1"), (err: unknown) => err instanceof ApiError && err.code === "http_500");
  });
});
