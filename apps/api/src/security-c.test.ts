import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";
import { sanitizeReturnTo, escapeHtml } from "./routes/app/connectors.js";
import { CONTENT_SECURITY_POLICY } from "./routes/app-static.js";
import { isAllowedPushEndpoint } from "./routes/app/push.js";
import { isAllowedTranscribePath } from "./routes/transcribe.js";
import { PeerLinkStore } from "./peer-links.js";
import { ProviderUrlError, assertPublicHostResolution } from "@griha/providers";

const OWNER_TG = "777000111";

async function setup(): Promise<{ home: string; store: ReturnType<typeof openSecretaryStore>; app: Hono; cookie: string; cleanup: () => void }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-secc-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 51), voiceDir: path.join(home, "voice") } });
  const app = new Hono().route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return {
    home,
    store,
    app,
    cookie,
    cleanup: () => {
      store.close();
      delete process.env.GRISH_AI_HOME;
      delete process.env.GRIHA_TRANSCRIBE_ROOTS;
      delete process.env.GRIHA_SSRF_DNS;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("XSS / CSP hardening (R-31)", () => {
  it("only allows same-origin /app paths as connector returnTo and escapes HTML", () => {
    assert.equal(sanitizeReturnTo("/app/"), "/app/");
    assert.equal(sanitizeReturnTo("/app/chats?x=1"), "/app/chats?x=1");
    for (const evil of ["javascript:alert(1)", "//evil.example/app", "https://evil.example/app", "/app/\" onmouseover=alert(1)", "/app//evil", "<script>alert(1)</script>", ""]) {
      assert.equal(sanitizeReturnTo(evil), "/app/", `evil returnTo rejected: ${evil}`);
    }
    assert.equal(escapeHtml(`<script>"x"&'y'</script>`), "&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;");
  });

  it("serves the PWA shell with a strict CSP and hardening headers", async () => {
    const ctx = await setup();
    try {
      const res = await ctx.app.request("/api/app/meta");
      assert.equal(res.status, 200);
      // Build a static route app to inspect headers (dist may not exist in tests → index fallback).
      const { appStaticRoutes } = await import("./routes/app-static.js");
      const staticApp = new Hono().route("/", appStaticRoutes());
      const shell = await staticApp.request("/app/");
      assert.equal(shell.status, 200);
      const csp = shell.headers.get("content-security-policy") ?? "";
      assert.equal(csp, CONTENT_SECURITY_POLICY);
      assert.ok(csp.includes("script-src 'self'"));
      assert.ok(csp.includes("frame-ancestors 'none'"));
      assert.equal(shell.headers.get("x-content-type-options"), "nosniff");
      assert.equal(shell.headers.get("referrer-policy"), "no-referrer");
      assert.equal(shell.headers.get("cache-control"), "no-store");
      assert.equal(shell.headers.get("x-frame-options"), "DENY");
    } finally {
      ctx.cleanup();
    }
  });
});

describe("SSRF / allowlists (R-31)", () => {
  it("rejects hosts that resolve to private/loopback addresses via DNS", async () => {
    await assert.rejects(
      () => assertPublicHostResolution("evil.example", async () => [{ address: "127.0.0.1" }]),
      (error: unknown) => error instanceof ProviderUrlError && error.code === "base_url_private_forbidden",
    );
    await assert.rejects(
      () => assertPublicHostResolution("metadata.example", async () => [{ address: "169.254.169.254" }]),
      (error: unknown) => error instanceof ProviderUrlError && error.code === "base_url_private_forbidden",
    );
    await assert.rejects(
      () => assertPublicHostResolution("v6.example", async () => [{ address: "fd00::1" }]),
      (error: unknown) => error instanceof ProviderUrlError && error.code === "base_url_private_forbidden",
    );
    // Public resolution passes.
    await assertPublicHostResolution("api.deepseek.com", async () => [{ address: "203.0.113.10" }]);
    // Unresolvable host is not blocked here (the fetch itself will fail).
    await assertPublicHostResolution("does-not-exist.invalid", async () => {
      throw new Error("ENOTFOUND");
    });
    // Escape hatch for tests/local setups.
    process.env.GRIHA_SSRF_DNS = "0";
    try {
      await assertPublicHostResolution("evil.example", async () => [{ address: "127.0.0.1" }]);
    } finally {
      delete process.env.GRIHA_SSRF_DNS;
    }
  });

  it("allows only well-known push endpoints", () => {
    assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"), true);
    assert.equal(isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"), true);
    assert.equal(isAllowedPushEndpoint("https://web.push.apple.com/QGx"), true);
    assert.equal(isAllowedPushEndpoint("https://abc.notify.windows.com/w/?token=x"), true);
    assert.equal(isAllowedPushEndpoint("http://127.0.0.1:9000/push"), false);
    assert.equal(isAllowedPushEndpoint("https://evil.example/push"), false);
    assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.example/x"), false);
    assert.equal(isAllowedPushEndpoint("not a url"), false);
  });

  it("rejects private peer links and accepts public ones", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-peers-"));
    try {
      const store = new PeerLinkStore({ filePath: path.join(home, "peers.json") });
      assert.throws(() => store.add({ name: "local", baseUrl: "http://127.0.0.1:9000", token: "t" }), (error: unknown) => error instanceof ProviderUrlError);
      assert.throws(() => store.add({ name: "meta", baseUrl: "https://169.254.169.254", token: "t" }), (error: unknown) => error instanceof ProviderUrlError);
      const ok = store.add({ name: "office", baseUrl: "https://office.example", token: "t" });
      assert.equal(ok.baseUrl, "https://office.example");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("secret filter, telegramId visibility and /transcribe paths (R-31)", () => {
  it("rejects wider secret patterns in memory", async () => {
    const ctx = await setup();
    try {
      const post = (text: string) =>
        ctx.app.request("/api/app/memory", { method: "POST", headers: { Cookie: ctx.cookie, "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      for (const secret of [
        "мой api key: abc123",
        "bearer eyJhbGciOiJIUzI1NiJ9.abcdefghijklmnop",
        "-----BEGIN RSA PRIVATE KEY-----",
        "token: supersecrettoken123",
      ]) {
        const res = await post(secret);
        assert.equal(res.status, 400, `secret must be rejected: ${secret}`);
        assert.equal(((await res.json()) as { error: string }).error, "secret_not_allowed");
      }
      const ok = await post("Люблю кофе без сахара");
      assert.equal(ok.status, 200);
    } finally {
      ctx.cleanup();
    }
  });

  it("hides other members' telegramId from regular conversation members", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUserByTelegramId(OWNER_TG)!;
      const employee = ctx.store.createUser({ tenantId: owner.tenantId, telegramId: "777000999", displayName: "Emp", role: "employee" });
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Group" });
      ctx.store.addConversationMember({ conversationId: conv.id, tenantId: owner.tenantId, userId: employee.id, role: "editor" });
      const session = ctx.store.createSession(employee.id);
      const asEmployee = await ctx.app.request(`/api/app/chat/${conv.id}/members`, { headers: { Cookie: `griha_app_session=${session.token}` } });
      assert.equal(asEmployee.status, 200);
      const body = (await asEmployee.json()) as { members: Array<{ userId: string; telegramId?: string }> };
      const ownerEntry = body.members.find((member) => member.userId === owner.id)!;
      assert.equal(ownerEntry.telegramId, undefined, "other members' telegramId must be hidden");
      const ownEntry = body.members.find((member) => member.userId === employee.id)!;
      assert.equal(ownEntry.telegramId, "777000999", "a member still sees their own telegramId");

      const asOwner = await ctx.app.request(`/api/app/chat/${conv.id}/members`, { headers: { Cookie: ctx.cookie } });
      const ownerBody = (await asOwner.json()) as { members: Array<{ userId: string; telegramId?: string }> };
      assert.ok(ownerBody.members.some((member) => member.telegramId === "777000999"), "owner still sees telegramId");
    } finally {
      ctx.cleanup();
    }
  });

  it("restricts /transcribe filePath to allowed roots", () => {
    assert.equal(isAllowedTranscribePath("/etc/passwd"), false);
    assert.equal(isAllowedTranscribePath("../../etc/passwd"), false);
    const tmpFile = path.join(os.tmpdir(), "voice-ok.ogg");
    assert.equal(isAllowedTranscribePath(tmpFile), true);
    process.env.GRIHA_TRANSCRIBE_ROOTS = "/srv/voice-in";
    try {
      assert.equal(isAllowedTranscribePath("/srv/voice-in/clip.wav"), true);
      assert.equal(isAllowedTranscribePath("/srv/voice-in/../etc/passwd"), false);
      assert.equal(isAllowedTranscribePath(path.join(os.tmpdir(), "voice-ok.ogg")), false);
    } finally {
      delete process.env.GRIHA_TRANSCRIBE_ROOTS;
    }
  });
});
