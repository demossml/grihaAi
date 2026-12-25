import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import type { MiniAppProvider } from "./mini-app/provider.js";

const OWNER = "777000222";
const MASTER = Buffer.alloc(32, 15);

describe("assistant style shared settings", () => {
  let home = "";
  let store: SecretaryStore;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let memberCookie = "";
  const style: Record<string, string> = { tone: "neutral", length: "balanced", language: "auto", emoji: "normal", address: "you" };
  const assistant = (revision: string) => ({
    revision,
    settings: { style: { ...style } },
    extended: {},
    meta: { tools: [] },
  });
  const miniProvider = {
    getAssistant: async () => assistant("r1"),
    updateAssistant: async (input: Record<string, unknown>) => {
      const patch = input.patch && typeof input.patch === "object" ? input.patch : input;
      if ("style" in patch && patch.style && typeof patch.style === "object") {
        for (const [key, value] of Object.entries(patch.style)) {
          if (typeof value === "string") style[key] = value;
        }
      }
      return { ...assistant("r2"), changed: ["style"], requiresRestart: false };
    },
  } as unknown as MiniAppProvider;

  async function request(pathname: string, cookie: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: { Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-style-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER },
      miniProvider,
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";

    const inviteRes = await request("/api/app/invites", ownerCookie, { method: "POST", body: JSON.stringify({ role: "member", ttlHours: 24 }) });
    assert.equal(inviteRes.status, 201);
    const inviteBody = (await inviteRes.json()) as { invite: { code: string } };
    const claimRes = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: inviteBody.invite.code, displayName: "Member" }),
    });
    assert.equal(claimRes.status, 200);
    memberCookie = claimRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("reads for any user, writes for owner/admin only and validates values", async () => {
    const read = await request("/api/app/assistant-style", memberCookie);
    assert.equal(read.status, 200);
    const readBody = (await read.json()) as { style: Record<string, string> };
    assert.deepEqual(readBody.style, style);

    const denied = await request("/api/app/assistant-style", memberCookie, {
      method: "PATCH",
      body: JSON.stringify({ tone: "friendly" }),
    });
    assert.equal(denied.status, 403);
    const deniedBody = (await denied.json()) as { error: string };
    assert.equal(deniedBody.error, "capability_denied");

    const invalid = await request("/api/app/assistant-style", ownerCookie, {
      method: "PATCH",
      body: JSON.stringify({ tone: "rude" }),
    });
    assert.equal(invalid.status, 400);

    const updated = await request("/api/app/assistant-style", ownerCookie, {
      method: "PATCH",
      body: JSON.stringify({ tone: "friendly", length: "short" }),
    });
    assert.equal(updated.status, 200);
    const updatedBody = (await updated.json()) as { style: Record<string, string> };
    assert.equal(updatedBody.style.tone, "friendly");
    assert.equal(updatedBody.style.length, "short");

    const reread = await request("/api/app/assistant-style", memberCookie);
    const rereadBody = (await reread.json()) as { style: Record<string, string> };
    assert.equal(rereadBody.style.tone, "friendly");
  });
});
