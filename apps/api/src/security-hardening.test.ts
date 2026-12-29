import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { AUTH_RATE_RULES, createRateLimiter, MemoryRateLimitStore, resolveClientIp, trustedProxyHops, type RateLimitStore } from "./app/rate-limit.js";
import { createSecretaryRuntime } from "./app/index.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { createApp } from "./index.js";
import { AuthStore } from "./auth-store.js";
import { keysEqual } from "./auth.js";

const OWNER_TG = "777000111";

describe("rate-limit IP resolution and control-auth limiter (R-29)", () => {
  it("ignores X-Forwarded-For without trusted hops and honours configured hops", () => {
    const headers = (xff: string) => ({ get: (name: string) => (name === "x-forwarded-for" ? xff : undefined) });
    assert.equal(trustedProxyHops({} as NodeJS.ProcessEnv), 0);
    assert.equal(trustedProxyHops({ GRIHA_TRUSTED_PROXY_HOPS: "2" } as NodeJS.ProcessEnv), 2);
    // Direct connection: spoofed header is ignored, socket address wins.
    assert.equal(resolveClientIp(headers("1.2.3.4"), "10.0.0.5", 0), "10.0.0.5");
    // One trusted proxy: the client is the right-most entry added by our proxy chain.
    assert.equal(resolveClientIp(headers("6.6.6.6, 203.0.113.7"), "127.0.0.1", 1), "203.0.113.7");
    assert.equal(resolveClientIp(headers("6.6.6.6, 203.0.113.7"), "127.0.0.1", 2), "6.6.6.6");
    // No socket (embedded call) falls back to a stable key.
    assert.equal(resolveClientIp(headers("1.2.3.4"), undefined, 0), "local");
  });

  it("does not let a rotating X-Forwarded-For bypass the invite-claim limit", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-hardening-"));
    process.env.GRISH_AI_HOME = home;
    delete process.env.GRIHA_TRUSTED_PROXY_HOPS;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 31), voiceDir: path.join(home, "voice") } });
      const app = new Hono().route("/api/app", runtime.routes);
      const claim = (xff: string, code: string) =>
        app.request("/api/app/auth/invite/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Forwarded-For": xff },
          body: JSON.stringify({ code, displayName: "X" }),
        });
      for (let i = 0; i < 10; i++) {
        const res = await claim(`203.0.113.${i}`, `WRONG${i}`);
        assert.equal(res.status, 400, "invalid code is rejected before the limit");
      }
      const limited = await claim("203.0.113.200", "WRONG-LAST");
      assert.equal(limited.status, 429);
      const body = (await limited.json()) as { error: string };
      assert.equal(body.error, "rate_limited");
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("rate limits the /api/auth control routes", async () => {
    const app = createApp({ apiKey: "admin-key", secretary: null });
    const call = () =>
      app.request("/api/auth/pairing/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "WRONG" }) });
    let limited = false;
    for (let i = 0; i < 12; i++) {
      const res = await call();
      if (res.status === 429) {
        limited = true;
        break;
      }
      assert.equal(res.status, 401, "invalid pairing code");
    }
    assert.equal(limited, true, "control auth claims must be rate limited");
    // Sanity: the auth rules are exported and also cover oauth/token.
    assert.ok(AUTH_RATE_RULES.some((rule) => rule.pattern.test("/api/auth/oauth/token")));
    // Direct limiter usage matches the exported rules.
    const limiter = createRateLimiter({ rules: AUTH_RATE_RULES, now: () => 1_000_000 });
    assert.equal(typeof limiter, "function");
  });
});

describe("auth hardening: pairing code entropy, timing-safe keys, dev-guard, path allowlist (R-29)", () => {
  it("refuses dev mode in production config", () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      assert.throws(
        () => resolveSecretaryConfig({ devMode: true, masterKey: Buffer.alloc(32, 31) }),
        /GRIHA_SECRETARY_DEV is forbidden when NODE_ENV=production/,
      );
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });

  it("issues pairing codes with at least 16 hex characters and compares keys in constant time", () => {
    const authStore = new AuthStore();
    const pair = authStore.createPairingCode({ userId: "u1" } as unknown as Parameters<AuthStore["createPairingCode"]>[0]);
    assert.ok(pair.code.length >= 16, `pairing code too short: ${pair.code}`);
    assert.match(pair.code, /^[0-9A-F]{16,}$/);
    assert.equal(keysEqual("secret", "secret"), true);
    assert.equal(keysEqual("secret", "secreT"), false);
    assert.equal(keysEqual("short", "longer-key"), false);
  });

  it("denies dev-login from a non-loopback peer and requires a session for look-alike paths", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-paths-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 31) } });
      const app = new Hono().route("/api/app", runtime.routes);

      // Proxied dev-login attempt (header guard).
      const proxied = await app.request("/api/app/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.5" },
        body: "{}",
      });
      assert.equal(proxied.status, 403);

      // Paths that merely end with /meta or contain /auth/ must NOT bypass the session middleware.
      for (const pathname of ["/api/app/attachments/meta", "/api/app/chat/auth/whatever", "/api/app/foo/meta"]) {
        const res = await app.request(pathname, { headers: { Cookie: "" } });
        assert.equal(res.status, 401, `${pathname} must require a session`);
      }
      // The real public paths still work.
      const meta = await app.request("/api/app/meta");
      assert.equal(meta.status, 200);
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("rate-limit store seam (R-44)", () => {
  it("accepts an injected RateLimitStore (e.g. a future Redis adapter) without changing routes", async () => {
    const memory = new MemoryRateLimitStore();
    let setCalls = 0;
    const custom: RateLimitStore = {
      get: (key) => memory.get(key),
      set: (key, timestamps) => {
        setCalls++;
        memory.set(key, timestamps);
      },
      keys: () => memory.keys(),
      delete: (key) => memory.delete(key),
      get size() {
        return memory.size;
      },
    };
    const app = new Hono();
    app.use("*", createRateLimiter({ store: custom, rules: [{ id: "seam", methods: ["GET"], pattern: /^\/seam$/, limit: 2, windowMs: 60_000 }] }));
    app.get("/seam", (c) => c.json({ ok: true }));
    assert.equal((await app.request("/seam")).status, 200);
    assert.equal((await app.request("/seam")).status, 200);
    assert.equal((await app.request("/seam")).status, 429);
    assert.ok(setCalls >= 2, "the injected store must receive counter updates");
    assert.ok([...memory.keys()].some((key) => key.startsWith("seam:")));
  });
});

describe("legacy AuthStore cross-process claim lock (AUTH-07)", () => {
  it("claimPairingCode refuses to consume a code while another process holds the lock", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-auth-lock-"));
    try {
      const filePath = path.join(dir, "auth.json");
      const store = new AuthStore({ filePath });
      const code = store.createPairingCode().code;
      const lockPath = `${filePath}.lock`;
      fs.writeFileSync(lockPath, "busy");
      const busy = store.claimPairingCode(code);
      assert.deepEqual(busy, { ok: false, error: "auth_store_busy" });
      fs.unlinkSync(lockPath);
      const claimed = store.claimPairingCode(code);
      assert.equal(claimed.ok, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
