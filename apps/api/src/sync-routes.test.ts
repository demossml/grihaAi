import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000555";
const MASTER = Buffer.alloc(32, 21);

function cookieFrom(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("sync routes", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-sync-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(login.status, 200);
    cookie = cookieFrom(login);
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  it("returns a conversation snapshot and applies idempotent commands", async () => {
    const created = await authed("/api/app/chat", {
      method: "POST",
      body: JSON.stringify({ title: "Sync test" }),
    });
    assert.equal(created.status, 200);
    const { conversation } = (await created.json()) as { conversation: { id: string } };

    const first = await authed("/api/app/sync/commands", {
      method: "POST",
      body: JSON.stringify({
        idempotencyKey: "sync-key-1",
        type: "send_message",
        conversationId: conversation.id,
        text: "Hello from sync",
      }),
    });
    assert.equal(first.status, 202);
    const firstBody = (await first.json()) as { turnId: string; idempotent: boolean };
    assert.equal(firstBody.idempotent, false);

    const second = await authed("/api/app/sync/commands", {
      method: "POST",
      body: JSON.stringify({
        idempotencyKey: "sync-key-1",
        type: "send_message",
        conversationId: conversation.id,
        text: "Hello from sync",
      }),
    });
    assert.equal(second.status, 202);
    const secondBody = (await second.json()) as { turnId: string; idempotent: boolean };
    assert.equal(secondBody.idempotent, true);
    assert.equal(secondBody.turnId, firstBody.turnId);

    const snapshot = await authed(`/api/app/sync/snapshot/${encodeURIComponent(conversation.id)}`);
    assert.equal(snapshot.status, 200);
    const snapshotBody = (await snapshot.json()) as {
      snapshot: { messages: Array<{ content: string }>; cursor: { seq: number; eventLogId: string }; activeTurn?: { id: string } };
    };
    assert.equal(snapshotBody.snapshot.messages.length, 1);
    assert.equal(snapshotBody.snapshot.messages[0]?.content, "Hello from sync");
    assert.equal(snapshotBody.snapshot.cursor.eventLogId, conversation.id);
    assert.equal(snapshotBody.snapshot.activeTurn?.id, firstBody.turnId);
  });

  it("creates and revokes a client device and pair code", async () => {
    const created = await authed("/api/app/devices", {
      method: "POST",
      body: JSON.stringify({ name: "iPhone", platform: "ios", scopes: ["read", "chat:write"] }),
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { device: { id: string } };
    const listed = await authed("/api/app/devices");
    assert.equal(listed.status, 200);
    const listedBody = (await listed.json()) as { devices: Array<{ id: string }> };
    assert.equal(listedBody.devices.some((device) => device.id === createdBody.device.id), true);

    const pair = await authed("/api/app/auth/pair/create", { method: "POST", body: "{}" });
    assert.equal(pair.status, 200);
    const pairBody = (await pair.json()) as { code: string };
    assert.ok(pairBody.code.length >= 4);

    const revoked = await authed(`/api/app/devices/${encodeURIComponent(createdBody.device.id)}`, { method: "DELETE" });
    assert.equal(revoked.status, 200);
  });

  it("exposes app MCP tools for knowledge", async () => {
    const saved = await authed("/api/app/knowledge", {
      method: "POST",
      body: JSON.stringify({ name: "mcp-guide", tags: ["mcp"], content: "MCP knowledge content" }),
    });
    assert.equal(saved.status, 201);
    const listed = await authed("/api/app/app-mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(listed.status, 200);
    const listedBody = (await listed.json()) as { result: { tools: Array<{ name: string }> } };
    assert.ok(listedBody.result.tools.some((tool) => tool.name === "griha_knowledge_search"));
    const called = await authed("/api/app/app-mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "griha_knowledge_search", arguments: { query: "mcp" } } }),
    });
    assert.equal(called.status, 200);
    const calledBody = (await called.json()) as { result: { structuredContent: { documents: Array<{ name: string }> } } };
    assert.equal(calledBody.result.structuredContent.documents[0]?.name, "mcp-guide");
  });

  it("stores and searches knowledge documents", async () => {
    const saved = await authed("/api/app/knowledge", {
      method: "POST",
      body: JSON.stringify({
        name: "sixth-cup-external-api",
        description: "Внешний API 6.7 Coffee",
        tags: ["67coffee", "webhooks"],
        content: "GET /v1/me; webhooks require admin scope.",
      }),
    });
    assert.equal(saved.status, 201);
    const savedBody = (await saved.json()) as { document: { id: string } };

    const found = await authed("/api/app/knowledge?q=67coffee");
    assert.equal(found.status, 200);
    const foundBody = (await found.json()) as { documents: Array<{ id: string; name: string }> };
    assert.equal(foundBody.documents.length, 1);
    assert.equal(foundBody.documents[0]?.name, "sixth-cup-external-api");

    const read = await authed(`/api/app/knowledge/${encodeURIComponent(savedBody.document.id)}`);
    assert.equal(read.status, 200);
    const readBody = (await read.json()) as { document: { content: string } };
    assert.match(readBody.document.content, /webhooks/);

    const removed = await authed(`/api/app/knowledge/${encodeURIComponent(savedBody.document.id)}`, { method: "DELETE" });
    assert.equal(removed.status, 200);
  });
});
