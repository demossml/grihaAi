import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { assertDevAccess } from "./app/auth/routes.js";
import { resolveSecretaryConfig } from "./app/config.js";
import type { SecretaryAppConfig } from "./app/config.js";

interface FakeCtx {
  req: { url: string; header: (name: string) => string | undefined };
  env?: { incoming?: { socket?: { remoteAddress?: string } } };
}

function ctx(input: { remote?: string; headers?: Record<string, string>; url?: string }): FakeCtx {
  const headers = input.headers ?? {};
  return {
    req: {
      url: input.url ?? "http://localhost/api/app/auth/dev-login",
      header: (name: string) => headers[name.toLowerCase()],
    },
    ...(input.remote ? { env: { incoming: { socket: { remoteAddress: input.remote } } } } : {}),
  };
}

const savedEnv = { ...process.env };
afterEach(() => {
  process.env = { ...savedEnv };
});

describe("W4-02 AUTH-03 dev access guard", () => {
  it("rejects loopback peer when a proxy header is present", () => {
    const config = { devMode: true } as unknown as SecretaryAppConfig;
    assert.throws(
      () => assertDevAccess(ctx({ remote: "127.0.0.1", headers: { "x-forwarded-for": "8.8.8.8" } }), config),
      (error: unknown) => (error as { status?: number }).status === 403,
    );
    assert.doesNotThrow(() => assertDevAccess(ctx({ remote: "127.0.0.1" }), config));
  });

  it("requires dev token when configured", () => {
    const config = { devMode: true, devToken: "test-dev-token-123456" } as unknown as SecretaryAppConfig;
    assert.throws(
      () => assertDevAccess(ctx({ remote: "127.0.0.1" }), config),
      (error: unknown) => (error as { status?: number }).status === 403,
    );
    assert.doesNotThrow(() =>
      assertDevAccess(ctx({ remote: "127.0.0.1", headers: { "x-griha-dev-token": "test-dev-token-123456" } }), config),
    );
  });

  it("forbids devMode in PWA mode", () => {
    process.env.NODE_ENV = "development";
    process.env.GRIHA_SECRETARY_DEV = "1";
    process.env.GRIHA_SECRETARY_PWA = "1";
    assert.throws(() => resolveSecretaryConfig({ masterKey: Buffer.alloc(32, 5) }), /GRIHA_SECRETARY_DEV is forbidden/);
    delete process.env.GRIHA_SECRETARY_PWA;
    assert.throws(
      () => resolveSecretaryConfig({ masterKey: Buffer.alloc(32, 5), devMode: true, enabled: true }),
      /GRIHA_SECRETARY_DEV is forbidden/,
      "V4-30: programmatic PWA enabled + devMode must be rejected",
    );
    assert.doesNotThrow(() => resolveSecretaryConfig({ masterKey: Buffer.alloc(32, 5), devMode: true, }));
  });
});
