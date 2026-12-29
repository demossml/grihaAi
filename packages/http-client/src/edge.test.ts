import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpToolClient, HttpToolError, SERVER_TRUSTED_SECRET_REF, loadHttpToolPolicy } from "./index.js";

let server: http.Server;
let port = 0;
const seen: Array<{ method?: string; headers: http.IncomingHttpHeaders; body: string }> = [];

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/303") {
        res.writeHead(303, { Location: "/ok" });
        res.end();
      } else if (url.pathname === "/loop") {
        res.writeHead(302, { Location: "/loop" });
        res.end();
      } else if (url.pathname === "/binary") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.from([0, 1, 2, 255]));
      } else if (url.pathname === "/bad-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("not json");
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  port = addr.port;
});

after(async () => {
  const closed = Promise.withResolvers<void>();
  server.close(() => closed.resolve());
  await closed.promise;
});

const base = () => `http://127.0.0.1:${port}`;
const policy = (extra: Record<string, unknown> = {}) => ({
  allowHttp: true,
  allowPrivate: true,
  allowedPorts: [port],
  rateLimitPerMin: 1000,
  ...extra,
});
const expectCode = async (fn: () => Promise<unknown>, code: string) => {
  await assert.rejects(fn, (err: unknown) => err instanceof HttpToolError && err.code === code);
};

describe("HttpToolClient edge validation", () => {
  it("validates URL target policy and DNS errors", async () => {
    const client = new HttpToolClient({ env: {}, policy: policy() });
    await expectCode(() => client.request({ url: "" }), "invalid_url");
    await expectCode(() => client.request({ url: "ftp://example.com" }), "invalid_url");
    await expectCode(() => client.request({ url: "http://user:pass@127.0.0.1/x" }), "invalid_url");
    const noHttp = new HttpToolClient({ env: {}, policy: policy({ allowHttp: false }) });
    await expectCode(() => noHttp.request({ url: base() }), "policy_denied");
    const allowlisted = new HttpToolClient({ env: {}, policy: policy({ allowedHosts: ["example.com"] }) });
    await expectCode(() => allowlisted.request({ url: base() }), "policy_denied");
    const portLimited = new HttpToolClient({ env: {}, policy: policy({ allowedPorts: [443] }) });
    await expectCode(() => portLimited.request({ url: base() }), "policy_denied");
    const dnsFail = new HttpToolClient({
      env: {},
      policy: policy({ allowedPorts: [443] }),
      lookup: async () => {
        throw new Error("dns");
      },
    });
    await expectCode(() => dnsFail.request({ url: "https://example.com" }), "dns_failed");
    const dnsEmpty = new HttpToolClient({
      env: {},
      policy: policy({ allowedPorts: [443] }),
      lookup: async () => [],
    });
    await expectCode(() => dnsEmpty.request({ url: "https://example.com" }), "dns_failed");
    const privateBlocked = new HttpToolClient({ env: {}, policy: policy({ allowPrivate: false }) });
    await expectCode(() => privateBlocked.request({ url: base() }), "dns_private_forbidden");
    const privateCidr = new HttpToolClient({
      env: {},
      policy: policy({ allowPrivate: false, allowedPrivateCidrs: ["127.0.0.0/8"] }),
    });
    assert.equal((await privateCidr.request({ url: base() })).status, 200);
    const privateHost = new HttpToolClient({
      env: {},
      policy: policy({ allowPrivate: false, allowedPrivateHosts: ["127.0.0.1"] }),
    });
    assert.equal((await privateHost.request({ url: base() })).status, 200);
    const invalidMethod = new HttpToolClient({ env: {}, policy: policy() });
    await expectCode(() => invalidMethod.request({ url: base(), method: "TRACE" }), "policy_denied");
    await expectCode(() => invalidMethod.request({ url: base(), headers: { "Bad Header": "x" } }), "invalid_header");
    await expectCode(() => invalidMethod.request({ url: base(), headers: { Host: "x" } }), "policy_denied");
    await expectCode(() => invalidMethod.request({ url: base(), json: {}, body: "x" }), "invalid_body");
    await expectCode(() => invalidMethod.request({ url: base(), auth: { type: "bearer", secretRef: "secret:bad name" } }), "invalid_secret_ref");
    await expectCode(() => invalidMethod.request({ url: base(), auth: { type: "bearer", secretRef: "secret:MY" } }), "secret_not_found");
    await expectCode(() => invalidMethod.request({ url: base(), auth: { type: "bearer", secretRef: "env:BAD" } }), "secret_not_allowed");
    await expectCode(() => invalidMethod.request({ url: base(), auth: { type: "bearer", secretRef: "env:BAD NAME" } }), "invalid_secret_ref");
    await expectCode(() => invalidMethod.request({ url: base(), auth: { type: "bearer", secretRef: "env:GRIHA_MISSING" } }), "secret_not_allowed");
    const envClient = new HttpToolClient({
      env: { DEMO_LINE_VALUE: "line\nbreak" },
      policy: policy({ allowedSecretRefs: ["env:DEMO_LINE_VALUE"] }),
    });
    await expectCode(() => envClient.request({ url: base(), auth: { type: "bearer", secretRef: "env:DEMO_LINE_VALUE" } }), "invalid_secret");
    await expectCode(() => invalidMethod.request({ url: base(), auth: { type: "header", secretRef: "secret:MY", header: "Bad Header" } }, { secretResolver: async () => "x" }), "invalid_auth");
    await expectCode(() => invalidMethod.request({ url: base(), auth: { type: "other" as never, secretRef: "secret:MY" } }), "invalid_auth");
    await expectCode(
      () =>
        new HttpToolClient({ env: {}, policy: policy() }).request({
          url: base(),
          auth: { type: "bearer", secretRef: "secret:MY" },
        }, { secretResolver: async () => "line\nbreak" }),
      "invalid_secret",
    );
    await expectCode(
      () =>
        new HttpToolClient({ env: {}, policy: policy() }).request({
          url: base(),
          auth: { type: "bearer", secretRef: "secret:MY" },
        }, { secretResolver: async () => { throw new Error("vault down"); } }),
      "secret_resolution_failed",
    );
    await expectCode(
      () =>
        new HttpToolClient({ env: {}, policy: policy() }).request({
          url: base(),
          auth: { type: "bearer", secretRef: "secret:MY" },
        }, { secretResolver: async () => { throw new HttpToolError("vault_code", "denied"); } }),
      "vault_code",
    );
    await expectCode(
      () =>
        new HttpToolClient({ env: {}, policy: policy({ allowedSecretRefs: ["secret:OTHER"] }) }).request({
          url: base(),
          auth: { type: "bearer", secretRef: "secret:MY" },
        }, { secretResolver: async () => "x" }),
      "secret_not_allowed",
    );
    await expectCode(
      () =>
        new HttpToolClient({ env: {}, policy: policy({ allowedSecretRefs: ["env:OTHER"] }) }).request({
          url: base(),
          auth: { type: "bearer", secretRef: "env:GRIHA_TOKEN" },
        }),
      "secret_not_allowed",
    );
  });

  it("refuses env: secret refs without an explicit allowlist entry", async () => {
    const secretEnv = { GRIHA_MASTER_KEY: "test-master-key", DEMO_PUBLIC_VALUE: "test-demo-value" };
    const open = new HttpToolClient({ env: secretEnv, policy: policy() });
    await expectCode(
      () => open.request({ url: base(), auth: { type: "bearer", secretRef: "env:GRIHA_MASTER_KEY" } }),
      "secret_not_allowed",
    );
    const allowlistedSensitive = new HttpToolClient({
      env: secretEnv,
      policy: policy({ allowedSecretRefs: ["env:GRIHA_MASTER_KEY"] }),
    });
    await expectCode(
      () => allowlistedSensitive.request({ url: base(), auth: { type: "bearer", secretRef: "env:GRIHA_MASTER_KEY" } }),
      "secret_not_allowed",
    );
    const allowlistedSafe = new HttpToolClient({
      env: secretEnv,
      policy: policy({ allowedSecretRefs: ["env:DEMO_PUBLIC_VALUE"] }),
    });
    const res = await allowlistedSafe.request({
      url: base(),
      auth: { type: "bearer", secretRef: "env:DEMO_PUBLIC_VALUE" },
    });
    assert.equal(res.status, 200);
  });

  it("never exposes a trusted server secret to model-supplied arguments", async () => {
    const secretEnv = {
      GRIHA_MASTER_KEY: "test-master-key",
      GRIHA_COFFEE_TOKEN: "test-coffee-token",
      GRIHA_APP_API_TOKEN: "test-app-api-token",
    };
    const open = new HttpToolClient({ env: secretEnv, policy: policy() });
    for (const ref of ["env:GRIHA_COFFEE_TOKEN", "env:GRIHA_APP_API_TOKEN", "server:trusted"]) {
      await expectCode(
        () => open.request({ url: base(), auth: { type: "bearer", secretRef: ref } }),
        "secret_not_allowed",
      );
    }
    const allowlisted = new HttpToolClient({
      env: secretEnv,
      policy: loadHttpToolPolicy({ GRIHA_HTTP_ALLOWED_SECRET_REFS: "env:GRIHA_MASTER_KEY,GRIHA_COFFEE_TOKEN" }),
    });
    await expectCode(
      () => allowlisted.request({ url: base(), auth: { type: "bearer", secretRef: "env:GRIHA_MASTER_KEY" } }),
      "secret_not_allowed",
    );
    await expectCode(
      () => allowlisted.request({ url: base(), auth: { type: "bearer", secretRef: "env:GRIHA_COFFEE_TOKEN" } }),
      "secret_not_allowed",
    );
    const server = new HttpToolClient({ env: {}, policy: policy() });
    const res = await server.request(
      { url: base(), auth: { type: "bearer", secretRef: SERVER_TRUSTED_SECRET_REF } },
      { resolvedSecret: "test-coffee-token" },
    );
    assert.equal(res.status, 200);
    await expectCode(
      () => server.request({ url: base(), auth: { type: "bearer", secretRef: SERVER_TRUSTED_SECRET_REF } }),
      "secret_not_allowed",
    );
    const smuggled = {
      url: base(),
      auth: { type: "bearer" as const, secretRef: SERVER_TRUSTED_SECRET_REF },
      resolvedSecret: "test-attacker-value",
    } as unknown as Parameters<HttpToolClient["request"]>[0];
    await expectCode(() => server.request(smuggled), "secret_not_allowed");
  });

  it("resolves file secrets safely and sends custom auth headers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "http-secret-"));
    try {
      const file = join(dir, "token.txt");
      writeFileSync(file, "file-secret");
      const client = new HttpToolClient({
        env: {},
        policy: policy({ allowedSecretRoots: [dir] }),
      });
      await expectCode(
        () => client.request({
          url: base(),
          auth: { type: "bearer", secretRef: `file:${join(dir, "missing.txt")}` },
        }),
        "secret_not_found",
      );
      await expectCode(
        () => client.request({
          url: base(),
          auth: { type: "bearer", secretRef: "file:relative.txt" },
        }),
        "invalid_secret_ref",
      );
      await expectCode(
        () => new HttpToolClient({ env: {}, policy: policy({ allowedSecretRoots: [] }) }).request({
          url: base(),
          auth: { type: "bearer", secretRef: `file:${file}` },
        }),
        "secret_not_allowed",
      );
      const result = await client.request({
        url: base(),
        method: "POST",
        json: { hello: "world" },
        auth: { type: "header", secretRef: `file:${file}`, header: "X-Api-Key" },
      });
      assert.equal(result.status, 200);
      const last = seen.at(-1);
      assert.equal(last?.headers["x-api-key"], "file-secret");
      assert.equal(last?.body, JSON.stringify({ hello: "world" }));

      const b64 = await client.request({
        url: `${base()}/binary`,
        method: "POST",
        body: Buffer.from("binary").toString("base64"),
        bodyEncoding: "base64",
        responseFormat: "base64",
      });
      assert.equal(b64.bodyEncoding, "base64");
      assert.equal(b64.body, Buffer.from([0, 1, 2, 255]).toString("base64"));
      const text = await client.request({ url: `${base()}/binary`, responseFormat: "text" });
      assert.equal(text.body.length, 4);
      const badJson = await client.request({ url: `${base()}/bad-json`, responseFormat: "json" });
      assert.equal(badJson.body, "not json");
      assert.equal(badJson.bodyEncoding, "text");
      const auto = await client.request({ url: `${base()}/ok` });
      assert.equal(auto.body.includes("ok"), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles redirects, 303 method conversion and redirect limits", async () => {
    const client = new HttpToolClient({ env: {}, policy: policy({ maxRedirects: 2 }) });
    const redirected = await client.request({
      url: `${base()}/303`,
      method: "POST",
      json: { x: 1 },
      followRedirects: true,
    });
    assert.equal(redirected.status, 200);
    assert.equal(redirected.redirects.length, 1);
    assert.equal(seen.at(-1)?.method, "GET");
    await expectCode(
      () => client.request({ url: `${base()}/loop`, followRedirects: true }),
      "redirect_blocked",
    );
    const notFollowed = await client.request({ url: `${base()}/303` });
    assert.equal(notFollowed.status, 303);
  });
});
