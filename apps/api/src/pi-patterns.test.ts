import { after, before, describe, it } from "node:test";
import type { Hono } from "hono";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./index.js";

const OWNER = "777000321";
const MASTER = Buffer.alloc(32, 11);
let home = "";
let app: Hono;
let cookie = "";

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: { ...(init.headers ?? {}), Cookie: cookie, ...(init.body ? { "Content-Type": "application/json" } : {}) },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-pi-patterns-"));
  process.env.GRISH_AI_HOME = home;
  app = createApp({
    apiKey: "test-key",
    secretary: {
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
      transcribe: async () => "ok",
    },
  });
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("Pi Roam patterns API", () => {
  it("creates, lists and answers inbox requests", async () => {
    const empty = await authed("/api/app/inbox");
    assert.equal(empty.status, 200);
    const created = await authed("/api/app/inbox", {
      method: "POST",
      body: JSON.stringify({ kind: "question", title: "Какой файл открыть?" }),
    });
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string; status: string } };
    assert.equal(body.item.status, "pending");
    const listed = await authed("/api/app/inbox");
    const listedBody = (await listed.json()) as { items: Array<{ id: string }>; counts: { pendingRequests: number } };
    assert.ok(listedBody.items.some((item) => item.id === body.item.id));
    assert.equal(listedBody.counts.pendingRequests, 1);
    const answered = await authed(`/api/app/inbox/${body.item.id}/answer`, {
      method: "POST",
      body: JSON.stringify({ status: "answered", response: { answer: "отчёт.pdf" } }),
    });
    assert.equal(answered.status, 200);
    const answeredBody = (await answered.json()) as { item: { status: string; response?: { answer: string } } };
    assert.equal(answeredBody.item.status, "answered");
    assert.equal(answeredBody.item.response?.answer, "отчёт.pdf");
    const again = await authed(`/api/app/inbox/${body.item.id}/answer`, {
      method: "POST",
      body: JSON.stringify({ status: "rejected" }),
    });
    assert.equal(again.status, 409);
  });

  it("manages tool sets and switches and resolves effective tools", async () => {
    const setRes = await authed("/api/app/tool-sets/sets", {
      method: "POST",
      body: JSON.stringify({ id: "room_tools", workspaceId: "room-1", name: "room", tools: ["task_list", "task_create"] }),
    });
    assert.equal(setRes.status, 201);
    const switchRes = await authed("/api/app/tool-sets/switches", {
      method: "POST",
      body: JSON.stringify({ workspaceId: "room-1", tool: "task_create", enabled: false, reason: "readonly room" }),
    });
    assert.equal(switchRes.status, 201);
    const listed = await authed("/api/app/tool-sets?workspaceId=room-1");
    assert.equal(listed.status, 200);
    const body = (await listed.json()) as { sets: unknown[]; switches: unknown[]; effective: { tools: string[]; reasons: string[] } };
    assert.equal(body.sets.length, 1);
    assert.equal(body.switches.length, 1);
    assert.deepEqual(body.effective.tools, ["task_list"]);
    assert.ok(body.effective.reasons.some((reason) => reason.includes("readonly room")));
  });

  it("tracks desired/observed session state with fencing and stop", async () => {
    const created = await authed("/api/app/session-states", {
      method: "POST",
      body: JSON.stringify({ sessionId: "sess-1", desired: { model: "main" }, workerId: "w1", incarnation: 1 }),
    });
    assert.equal(created.status, 201);
    const observed = await authed("/api/app/session-states/sess-1/observe", {
      method: "POST",
      body: JSON.stringify({ workerId: "w1", incarnation: 1, seq: 1, observed: { status: "working" }, status: "running" }),
    });
    assert.equal(observed.status, 200);
    const staleSeq = await authed("/api/app/session-states/sess-1/observe", {
      method: "POST",
      body: JSON.stringify({ workerId: "w1", incarnation: 1, seq: 1, observed: { status: "late" } }),
    });
    assert.equal(staleSeq.status, 409);
    const staleWorker = await authed("/api/app/session-states/sess-1/observe", {
      method: "POST",
      body: JSON.stringify({ workerId: "w2", incarnation: 2, seq: 2, observed: { status: "wrong" } }),
    });
    assert.equal(staleWorker.status, 409);
    const stopped = await authed("/api/app/session-states/sess-1/stop", { method: "POST" });
    assert.equal(stopped.status, 200);
    const state = (await stopped.json()) as { state: { status: string; stop_count: number } };
    assert.equal(state.state.status, "stopped");
    assert.equal(state.state.stop_count, 1);
    const afterStop = await authed("/api/app/session-states/sess-1/observe", {
      method: "POST",
      body: JSON.stringify({ workerId: "w1", incarnation: 1, seq: 2, observed: { status: "late" } }),
    });
    assert.equal(afterStop.status, 409);
    const read = await authed("/api/app/session-states/sess-1");
    const readBody = (await read.json()) as { state: { desired: { stop?: boolean } } };
    assert.equal(readBody.state.desired.stop, true);
  });
});
