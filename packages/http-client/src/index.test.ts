import http from "node:http";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { HttpToolClient, HttpToolError, loadHttpToolPolicy } from "./index.js";

describe("HttpToolClient", () => {
  let server: http.Server;
  let port = 0;

  before(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/redirect") {
        res.writeHead(302, { Location: "/json" });
        res.end();
        return;
      }
      if (url.pathname === "/to-metadata") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" });
        res.end();
        return;
      }
      if (url.pathname === "/large") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("x".repeat(1000));
        return;
      }
      if (url.pathname === "/echo") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "session=abc" });
          res.end(JSON.stringify({ authorization: req.headers.authorization ?? "", body: Buffer.concat(chunks).toString("utf8") }));
        });
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "session=abc" });
      res.end(JSON.stringify({ ok: true, path: url.pathname, query: url.searchParams.get("x") }));
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server address unavailable");
    port = address.port;
  });

  after(async () => {
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    await closed.promise;
  });

  it("blocks private/loopback targets by default", async () => {
    const client = new HttpToolClient({ env: {}, policy: { allowHttp: true, allowedPorts: [port] } });
    await assert.rejects(
      () => client.request({ url: `http://127.0.0.1:${port}/json` }),
      (error: unknown) => error instanceof HttpToolError && error.code === "dns_private_forbidden",
    );
  });

  it("blocks DNS rebinding to a private address", async () => {
    const client = new HttpToolClient({
      env: {},
      policy: { allowedPorts: [443], allowedHosts: [] },
      lookup: async () => [{ address: "10.0.0.1", family: 4 }],
    });
    await assert.rejects(
      () => client.request({ url: "https://evil.test/data" }),
      (error: unknown) => error instanceof HttpToolError && error.code === "dns_private_forbidden",
    );
  });

  it("executes GET/POST, redacts secrets and strips sensitive response headers", async () => {
    const client = new HttpToolClient({
      env: { TEST_TOKEN: "super-secret-token" },
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port] },
    });
    const get = await client.request({ url: `http://127.0.0.1:${port}/json`, query: { x: "1" } });
    assert.equal(get.status, 200);
    assert.equal(get.body.includes("session=abc"), false);
    assert.equal(get.headers["set-cookie"], undefined);
    assert.equal(JSON.parse(get.body).query, "1");

    const post = await client.request({
      url: `http://127.0.0.1:${port}/echo`,
      method: "POST",
      json: { hello: "world" },
      auth: { type: "bearer", secretRef: "env:TEST_TOKEN" },
    });
    assert.equal(post.status, 200);
    assert.equal(post.body.includes("super-secret-token"), false);
    assert.match(post.body, /\[REDACTED\]/);
  });

  it("follows redirects, enforces maxBytes and blocks redirects to private hosts", async () => {
    const client = new HttpToolClient({
      env: {},
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port], maxRedirects: 3 },
    });
    const redirected = await client.request({ url: `http://127.0.0.1:${port}/redirect`, followRedirects: true });
    assert.equal(redirected.status, 200);
    assert.equal(redirected.url.endsWith("/json"), true);
    assert.equal(redirected.redirects.length, 1);

    await assert.rejects(
      () => client.request({ url: `http://127.0.0.1:${port}/large`, maxBytes: 100 }),
      (error: unknown) => error instanceof HttpToolError && error.code === "response_too_large",
    );

    const allowlistedOnly = new HttpToolClient({
      env: {},
      policy: { allowHttp: true, allowedPorts: [port], allowedPrivateHosts: ["127.0.0.1"] },
    });
    await assert.rejects(
      () => allowlistedOnly.request({ url: `http://127.0.0.1:${port}/to-metadata`, followRedirects: true }),
      (error: unknown) => error instanceof HttpToolError && (error.code === "dns_private_forbidden" || error.code === "policy_denied"),
    );
  });

  it("enforces rate limit and parses policy env", async () => {
    let now = 1_000_000;
    const client = new HttpToolClient({
      env: {},
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port], rateLimitPerMin: 2 },
      now: () => now,
    });
    await client.request({ url: `http://127.0.0.1:${port}/json` });
    await client.request({ url: `http://127.0.0.1:${port}/json` });
    await assert.rejects(
      () => client.request({ url: `http://127.0.0.1:${port}/json` }),
      (error: unknown) => error instanceof HttpToolError && error.code === "rate_limited",
    );
    now += 61_000;
    const ok = await client.request({ url: `http://127.0.0.1:${port}/json` });
    assert.equal(ok.status, 200);

    const policy = loadHttpToolPolicy({
      GRIHA_HTTP_ALLOWED_HOSTS: "app.67coffee.ru, *.example.com",
      GRIHA_HTTP_ALLOWED_PORTS: "443,8443",
      GRIHA_HTTP_MAX_TIMEOUT_MS: "5000",
    });
    assert.deepEqual(policy.allowedHosts, ["app.67coffee.ru", "*.example.com"]);
    assert.deepEqual(policy.allowedPorts, [443, 8443]);
    assert.equal(policy.maxTimeoutMs, 5000);
  });
});
