import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 71);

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
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w8-"));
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
  delete process.env.GRIHA_QA_RUNNER;
  delete process.env.GRIHA_QA_ALLOWED_TARGETS;
  delete process.env.GRIHA_QA_HARNESS;
  fs.rmSync(home, { recursive: true, force: true });
});

function initGitRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "griha@example.test"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Griha Test"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "# repo\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
}

describe("W8: worktree Kanban, watch rules, QA runner", () => {
  it("creates isolated git worktrees for kanban tasks and cleans up", async () => {
    const repoDir = path.join(home, "kanban-repo");
    initGitRepo(repoDir);
    const workspaceRes = await authed("/api/app/workspaces", { method: "POST", body: JSON.stringify({ name: "kanban", path: repoDir }) });
    const workspaceId = ((await workspaceRes.json()) as { workspace: { id: string } }).workspace.id;
    const created = await authed("/api/app/kanban/tasks", { method: "POST", body: JSON.stringify({ workspaceId, title: "Fix bug" }) });
    assert.equal(created.status, 201);
    const task = (await created.json()) as { task: { id: string; worktree_path: string; branch: string } };
    assert.equal(fs.existsSync(task.task.worktree_path), true);
    assert.ok(task.task.branch.startsWith("griha/task-"));
    const updated = await authed(`/api/app/kanban/tasks/${task.task.id}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
    assert.equal(updated.status, 200);
    assert.equal(((await updated.json()) as { task: { status: string } }).task.status, "done");
    const deleted = await authed(`/api/app/kanban/tasks/${task.task.id}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(fs.existsSync(task.task.worktree_path), false);
  });

  it("scans watch rules and enqueues turns for marker files idempotently", async () => {
    const dir = path.join(home, "watch-repo");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "task.ts"), "// AI! fix this bug\nexport const x = 1;\n");
    const workspaceRes = await authed("/api/app/workspaces", { method: "POST", body: JSON.stringify({ name: "watch", path: dir }) });
    const workspaceId = ((await workspaceRes.json()) as { workspace: { id: string } }).workspace.id;
    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "watch chat" });
    const rule = await authed("/api/app/watch/rules", { method: "POST", body: JSON.stringify({ workspaceId, pathGlob: "**/*.ts", marker: "AI!", conversationId: conv.id }) });
    assert.equal(rule.status, 201);
    const scan = await authed("/api/app/watch/scan", { method: "POST", body: JSON.stringify({ workspaceId }) });
    assert.equal(scan.status, 200);
    const body = (await scan.json()) as { triggered: Array<{ path: string; turnId?: string }> };
    assert.equal(body.triggered.some((item) => item.path === "task.ts"), true);
    assert.ok(body.triggered[0]?.turnId);
    const second = await authed("/api/app/watch/scan", { method: "POST", body: JSON.stringify({ workspaceId }) });
    assert.equal(second.status, 200);
    assert.equal(store.listTurns(conv.id, 20).filter((turn) => turn.idempotencyKey.startsWith("watch:")).length, 1);
  });

  it("runs allowlisted QA harness and records results", async () => {
    const script = path.join(home, "qa-harness.mjs");
    fs.writeFileSync(script, "const target = process.argv[2]; process.stdout.write(JSON.stringify({ ok: true, target }));\n");
    process.env.GRIHA_QA_RUNNER = "1";
    process.env.GRIHA_QA_ALLOWED_TARGETS = "https://example.com";
    process.env.GRIHA_QA_HARNESS = script;
    const denied = await authed("/api/app/qa/runs", { method: "POST", body: JSON.stringify({ target: "https://evil.example/" }) });
    assert.equal(denied.status, 400);
    const created = await authed("/api/app/qa/runs", { method: "POST", body: JSON.stringify({ target: "https://example.com/app" }) });
    assert.equal(denied.status, 400);
    const ok = await authed("/api/app/qa/runs", { method: "POST", body: JSON.stringify({ target: "https://example.com" }) });
    assert.equal(ok.status, 201);
    const body = (await ok.json()) as { run: { status: string; result_json: string } };
    assert.equal(body.run.status, "completed");
    assert.equal(JSON.parse(body.run.result_json).ok, true);
    assert.equal(created.status, 400);
  });
});
