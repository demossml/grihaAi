import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { TokenVault } from "../../src/services/connectors/TokenVault.js";
import { ConnectorStore } from "../../src/services/connectors/ConnectorStore.js";
import { OAuthService, pkceChallenge } from "../../src/services/connectors/OAuthService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "connectors-"));
  dirs.push(dir);
  return dir;
}

describe("TokenVault", () => {
  it("encrypts and decrypts without exposing plaintext", () => {
    const vault = new TokenVault(randomBytes(32));
    const token = vault.encrypt("access-secret");
    assert.notEqual(token.ciphertext, "access-secret");
    assert.equal(vault.decrypt(token), "access-secret");
  });
});

describe("OAuthService", () => {
  it("builds a PKCE authorize URL and stores encrypted tokens after callback", async () => {
    const dir = tmpDir();
    const store = new ConnectorStore(
      path.join(dir, "connectors.sqlite"),
      () => "2026-12-17T00:00:00.000Z",
    );
    const vault = new TokenVault(randomBytes(32));
    const requests: Array<{ url: string; body: string }> = [];
    const service = new OAuthService(store, vault, {
      providers: [
        {
          id: "google",
          name: "Google",
          authType: "oauth2",
          authorizeUrl: "https://accounts.example/auth",
          tokenUrl: "https://accounts.example/token",
          scopes: ["email"],
          enabled: true,
        },
      ],
      clientId: "client-1",
      fetchImpl: async (url, init) => {
        requests.push({ url, body: init.body });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: "access-123",
            refresh_token: "refresh-456",
            expires_in: 3600,
          }),
        };
      },
      now: () => new Date("2026-12-17T00:00:00.000Z"),
    });

    const auth = service.createAuthorizationUrl({
      provider: "google",
      userId: "u1",
      redirectUri: "https://app.example/callback",
    });
    const parsed = new URL(auth.url);
    assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
    assert.equal(parsed.searchParams.get("state"), auth.state);
    assert.ok(parsed.searchParams.get("code_challenge"));

    const connector = await service.handleCallback({ code: "code-1", state: auth.state });
    assert.equal(connector.provider, "google");
    assert.equal(connector.status, "active");
    assert.equal(connector.hasRefreshToken, true);
    assert.equal(requests.length, 1);
    assert.match(requests[0]!.body, /code_verifier=/);
    assert.equal(service.getAccessToken("u1", "google"), "access-123");

    // Plaintext token never appears in the stored row or public connector list.
    const listed = store.listUserConnectors("u1");
    assert.equal(JSON.stringify(listed).includes("access-123"), false);
    assert.equal(store.listUserConnectors("u1").length, 1);

    // State is one-time.
    await assert.rejects(() => service.handleCallback({ code: "code-2", state: auth.state }), /state/);
    store.close();
  });

  it("pkceChallenge is deterministic per verifier", () => {
    assert.equal(pkceChallenge("abc"), pkceChallenge("abc"));
    assert.notEqual(pkceChallenge("abc"), pkceChallenge("abd"));
  });
});
