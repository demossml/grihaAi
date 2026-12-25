import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { readUrlContext, validatePublicUrl } from "./app/url-context/service.js";
import type { WebFetchService } from "@griha/web-tools";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 51);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";
let ownerId = "";

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Cookie: cookie,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
    },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w6-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  ownerId = ((await login.json()) as { user: { id: string } }).user.id;
});

after(() => {
  store?.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W6: URL context, ACP external agent, subagents/teams", () => {
  it("blocks private URLs and caches public URL context", async () => {
    assert.throws(() => validatePublicUrl("http://127.0.0.1/secret"));
    assert.throws(() => validatePublicUrl("file:///etc/passwd"));
    const tenantId = store.getUser(ownerId)!.tenantId;
    let calls = 0;
    const fakeService: WebFetchService = {
      async fetch() {
        calls += 1;
        return { ok: true, url: "https://example.com/", finalUrl: "https://example.com/", status: 200, contentType: "text/html", title: "Example", extractMode: "markdown", extractor: "readability", text: "# Hello", truncated: false, totalChars: 7, bytes: 7, redirects: [], fetchedAt: new Date().toISOString(), tookMs: 1, cached: false, untrusted: true };
      },
      clearCache() {},
    };
    const blocked = await readUrlContext({ store, fetchService: fakeService, tenantId, url: "http://10.0.0.1/" });
    assert.equal(blocked.ok, false);
    assert.equal(calls, 0);
    const first = await readUrlContext({ store, fetchService: fakeService, tenantId, url: "https://example.com/" });
    const second = await readUrlContext({ store, fetchService: fakeService, tenantId, url: "https://example.com/" });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
  });

  it("starts a real ACP subprocess, creates a session and sends a prompt", async () => {
    const script = path.join(home, "mock-acp-agent.mjs");
    fs.writeFileSync(script, `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  let result = {};
  if (req.method === "initialize") result = { protocolVersion: 1 };
  else if (req.method === "session/new") result = { sessionId: "sess-1" };
  else if (req.method === "session/prompt") result = { text: "echo:" + (req.params?.prompt?.[0]?.text ?? "") };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
});
`);
    const backend = await authed("/api/app/acp/backends", { method: "POST", body: JSON.stringify({ name: "mock-acp", command: process.execPath, args: [script] }) });
    assert.equal(backend.status, 201);
    const backendId = ((await backend.json()) as { backend: { id: string } }).backend.id;
    const session = await authed("/api/app/acp/sessions", { method: "POST", body: JSON.stringify({ backendId }) });
    assert.equal(session.status, 201);
    const sessionId = ((await session.json()) as { session: { id: string; external_session_id: string } }).session.id;
    const prompt = await authed(`/api/app/acp/sessions/${sessionId}/prompt`, { method: "POST", body: JSON.stringify({ text: "привет" }) });
    assert.equal(prompt.status, 200);
    const body = (await prompt.json()) as { result: { text: string } };
    assert.equal(body.result.text, "echo:привет");
    const ended = await authed(`/api/app/acp/sessions/${sessionId}`, { method: "DELETE" });
    assert.equal(ended.status, 200);
  });

  it("enforces subagent limits/tools and supports team tasks/mailbox", async () => {
    const deep = await authed("/api/app/subagents", { method: "POST", body: JSON.stringify({ depth: 3, allowedTools: ["task_list"] }) });
    assert.equal(deep.status, 400);
    const unknownTool = await authed("/api/app/subagents", { method: "POST", body: JSON.stringify({ allowedTools: ["not_a_tool"] }) });
    assert.equal(unknownTool.status, 400);
    const created = await authed("/api/app/subagents", { method: "POST", body: JSON.stringify({ role: "researcher", allowedTools: ["task_list", "memory_search"], maxTurns: 3, maxBudgetUsd: 0.5 }) });
    assert.equal(created.status, 201);
    const runId = ((await created.json()) as { run: { id: string; max_turns: number } }).run.id;
    const completed = await authed(`/api/app/subagents/${runId}/complete`, { method: "POST", body: JSON.stringify({ resultSummary: "done" }) });
    assert.equal(completed.status, 200);
    const team = await authed("/api/app/subagents/teams", { method: "POST", body: JSON.stringify({ name: "alpha" }) });
    assert.equal(team.status, 201);
    const teamId = ((await team.json()) as { team: { id: string } }).team.id;
    const task = await authed(`/api/app/subagents/teams/${teamId}/tasks`, { method: "POST", body: JSON.stringify({ title: "research" }) });
    assert.equal(task.status, 201);
    const mail = await authed(`/api/app/subagents/teams/${teamId}/mail`, { method: "POST", body: JSON.stringify({ fromAgent: "coordinator", toAgent: "researcher", body: "start" }) });
    assert.equal(mail.status, 201);
  });
});
