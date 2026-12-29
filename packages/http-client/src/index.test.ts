import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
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
      if (url.pathname === "/to-other" && process.env.NOOP === undefined) {
        res.writeHead(302, { Location: req.headers["x-other-location"] ?? "/json" });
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
      env: { DEMO_PUBLIC_VALUE: "super-secret-token" },
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port], allowedSecretRefs: ["env:DEMO_PUBLIC_VALUE"] },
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
      auth: { type: "bearer", secretRef: "env:DEMO_PUBLIC_VALUE" },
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


  it("strips auth headers on cross-origin redirects", async () => {
    const other = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ authorization: req.headers.authorization ?? "" }));
    });
    const listening = Promise.withResolvers<void>();
    other.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    const otherAddress = other.address();
    if (!otherAddress || typeof otherAddress === "string") throw new Error("other server address unavailable");
    const otherPort = otherAddress.port;
    const client = new HttpToolClient({
      env: { DEMO_PUBLIC_VALUE: "super-secret-token" },
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port, otherPort], allowedSecretRefs: ["env:DEMO_PUBLIC_VALUE"] },
    });
    const result = await client.request({
      url: `http://127.0.0.1:${port}/to-other`,
      headers: { "x-other-location": `http://127.0.0.1:${otherPort}/echo` },
      auth: { type: "bearer", secretRef: "env:DEMO_PUBLIC_VALUE" },
      followRedirects: true,
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.includes("super-secret-token"), false);
    assert.equal(JSON.parse(result.body).authorization, "");
    const closed = Promise.withResolvers<void>();
    other.close(() => closed.resolve());
    await closed.promise;
  });

  it("rejects raw sensitive headers, untrusted env secrets and IPv6-mapped private addresses", async () => {
    const client = new HttpToolClient({
      env: { GRIHA_TEST_TOKEN: "secret", DEEPSEEK_API_KEY: "do-not-leak" },
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port] },
    });
    await assert.rejects(
      () => client.request({ url: `http://127.0.0.1:${port}/json`, headers: { Authorization: "Bearer raw" } }),
      (error: unknown) => error instanceof HttpToolError && error.code === "policy_denied",
    );
    await assert.rejects(
      () => client.request({
        url: `http://127.0.0.1:${port}/echo`,
        auth: { type: "bearer", secretRef: "env:DEEPSEEK_API_KEY" },
      }),
      (error: unknown) => error instanceof HttpToolError && error.code === "secret_not_allowed",
    );
    const mapped = new HttpToolClient({
      env: {},
      policy: { allowedPorts: [443] },
      lookup: async () => [{ address: "::ffff:7f00:1", family: 6 }],
    });
    await assert.rejects(
      () => mapped.request({ url: "https://mapped.test/" }),
      (error: unknown) => error instanceof HttpToolError && error.code === "dns_private_forbidden",
    );
  });

  it("resolves user-vault secret refs per request and passes target host", async () => {
    const calls: Array<{ ref: string; host: string }> = [];
    const client = new HttpToolClient({
      env: {},
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port] },
    });
    const result = await client.request(
      {
        url: `http://127.0.0.1:${port}/echo`,
        auth: { type: "bearer", secretRef: "secret:API_LOCAL_TOKEN" },
      },
      {
        secretResolver: (ref, context) => {
          calls.push({ ref, host: context.targetHost });
          return "vault-secret-token";
        },
      },
    );
    assert.deepEqual(calls, [{ ref: "secret:API_LOCAL_TOKEN", host: "127.0.0.1" }]);
    assert.match(result.body, /Bearer \[REDACTED\]/);
    assert.equal(result.body.includes("vault-secret-token"), false);
    await assert.rejects(
      () =>
        client.request(
          {
            url: `http://127.0.0.1:${port}/echo`,
            auth: { type: "bearer", secretRef: "secret:API_LOCAL_TOKEN" },
          },
          { secretResolver: () => undefined },
        ),
      (error: unknown) => error instanceof HttpToolError && error.code === "secret_not_found",
    );
  });

  it("restricts file secrets to configured roots", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "griha-http-secret-"));
    const allowedDir = path.join(dir, "allowed");
    await fs.mkdir(allowedDir);
    const tokenFile = path.join(allowedDir, "token");
    await fs.writeFile(tokenFile, "file-secret\n", { mode: 0o600 });
    const outsideFile = path.join(dir, "outside");
    await fs.writeFile(outsideFile, "outside-secret\n", { mode: 0o600 });
    const client = new HttpToolClient({
      env: {},
      policy: { allowHttp: true, allowPrivate: true, allowedPorts: [port], allowedSecretRoots: [allowedDir] },
    });
    const result = await client.request({
      url: `http://127.0.0.1:${port}/echo`,
      auth: { type: "bearer", secretRef: `file:${tokenFile}` },
    });
    assert.equal(result.body.includes("file-secret"), false);
    await assert.rejects(
      () => client.request({
        url: `http://127.0.0.1:${port}/echo`,
        auth: { type: "bearer", secretRef: `file:${outsideFile}` },
      }),
      (error: unknown) => error instanceof HttpToolError && error.code === "secret_not_allowed",
    );
    await fs.rm(dir, { recursive: true, force: true });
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
