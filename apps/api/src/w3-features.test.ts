import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";
import { compactConversation } from "./app/turns/compaction.js";
import { runEditVerification } from "./app/workspace/verify.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 21);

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
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w3-"));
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
  delete process.env.GRIHA_TOOL_DEFERRAL;
  delete process.env.GRIHA_RUN_QUEUE_MAX_PENDING;
  delete process.env.GRIHA_REPO_MAP;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W3: compaction, verification, queue, deferral, repo map", () => {
  it("builds a structured compaction record and preserves extractive fallback", async () => {
    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "compact chat" });
    for (let index = 0; index < 16; index += 1) {
      store.appendMessage({ conversationId: conv.id, role: index % 2 === 0 ? "user" : "assistant", content: `message ${index}: нужно исправить ошибку в src/app.ts`, authorId: ownerId });
    }
    const result = await compactConversation({ store, tenantId: user.tenantId, userId: ownerId, conversationId: conv.id, force: true, reason: "test" });
    assert.equal(result.compacted, true);
    assert.equal(result.strategy, "structured");
    assert.ok(result.summaryText?.includes("message"));
    const state = store.getDialogueState(conv.id);
    assert.ok(state?.summary);
    assert.ok(state?.lastSummarizedMessageId);
    assert.equal(store.listContextCompactions(user.tenantId, conv.id).length, 1);
  });

  it("runs configured verification commands with injectable runner", async () => {
    const calls: string[] = [];
    const ok = await runEditVerification({
      workspaceRoot: home,
      lint: ["lint-cmd"],
      test: ["test-cmd"],
      runner: async (request) => {
        calls.push(request.command);
        return { command: request.command, ok: true, exitCode: 0, stdout: "ok", stderr: "", durationMs: 1 };
      },
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(calls, ["lint-cmd", "test-cmd"]);
    const failed = await runEditVerification({
      workspaceRoot: home,
      lint: ["bad-lint"],
      test: [],
      runner: async (request) => ({ command: request.command, ok: false, exitCode: 1, stdout: "", stderr: "lint failed", durationMs: 1 }),
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.issues[0]?.startsWith("lint_failed:"), true);
  });

  it("stores verification config through the workspace API", async () => {
    const workspaceDir = path.join(home, "workspace-verify");
    fs.mkdirSync(workspaceDir, { recursive: true });
    const created = await authed("/api/app/workspaces", { method: "POST", body: JSON.stringify({ name: "verify-ws", path: workspaceDir }) });
    assert.equal(created.status, 201);
    const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    const put = await authed(`/api/app/workspaces/${workspaceId}/verify-config`, { method: "PUT", body: JSON.stringify({ lint: ["echo lint"], test: ["echo test"], enabled: true }) });
    assert.equal(put.status, 200);
    const got = await authed(`/api/app/workspaces/${workspaceId}/verify-config`);
    assert.equal(got.status, 200);
    const body = (await got.json()) as { config: { lint: string[]; test: string[]; enabled: boolean } };
    assert.deepEqual(body.config.lint, ["echo lint"]);
    assert.equal(body.config.enabled, true);
  });

  it("enforces queue capacity, idempotency and run status", async () => {
    process.env.GRIHA_RUN_QUEUE_MAX_PENDING = "1";
    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "queue chat" });
    const first = await authed("/api/app/sync/commands", { method: "POST", body: JSON.stringify({ idempotencyKey: "q1", type: "send_message", conversationId: conv.id, text: "one" }) });
    assert.equal(first.status, 202);
    const firstBody = (await first.json()) as { runId: string; queuePosition: number; acceptedAt: string };
    assert.ok(firstBody.runId);
    assert.ok(firstBody.queuePosition >= 1);
    assert.ok(firstBody.acceptedAt);
    const second = await authed("/api/app/sync/commands", { method: "POST", body: JSON.stringify({ idempotencyKey: "q2", type: "send_message", conversationId: conv.id, text: "two" }) });
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("Retry-After") !== null, true);
    const duplicate = await authed("/api/app/sync/commands", { method: "POST", body: JSON.stringify({ idempotencyKey: "q1", type: "send_message", conversationId: conv.id, text: "one" }) });
    assert.equal(duplicate.status, 202);
    const run = await authed(`/api/app/sync/runs/${firstBody.runId}`);
    assert.equal(run.status, 200);
  });

  it("injects repo map/pins and supports deferred tool groups", async () => {
    process.env.GRIHA_REPO_MAP = "1";
    process.env.GRIHA_TOOL_DEFERRAL = "1";
    const workspaceDir = path.join(home, "workspace-map");
    fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "src", "core.ts"), "export function coreFn() { return 1; }\n");
    const created = await authed("/api/app/workspaces", { method: "POST", body: JSON.stringify({ name: "map-ws", path: workspaceDir }) });
    const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    const map = await authed(`/api/app/workspaces/${workspaceId}/repo-map`, { method: "POST", body: "{}" });
    assert.equal(map.status, 200);
    const pin = await authed(`/api/app/workspaces/${workspaceId}/pins`, { method: "POST", body: JSON.stringify({ path: "src/core.ts", mode: "read_only", label: "core" }) });
    assert.equal(pin.status, 201);
    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "map chat" });
    store.bindConversationWorkspace({ conversationId: conv.id, tenantId: user.tenantId, workspaceId, userId: ownerId });
    const turn = store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId: user.tenantId, channel: "pwa", idempotencyKey: "map-turn" }).turn;
    const context = buildDialogueContext({ store, turn, user, userMessage: "проверь проект", requestedMode: "agent" });
    assert.ok(context.messages.some((message) => message.content.includes("Repo map")));
    assert.ok(context.messages.some((message) => message.content.includes("Read-only context pins")));
    assert.equal(context.selectedToolNames.includes("enable_tools"), true);
    assert.ok(context.messages.some((message) => message.content.includes("Deferred tool groups")));
    assert.equal(context.selectedToolNames.includes("fin_placeholder"), false);
    store.addConversationDeferredGroup(conv.id, user.tenantId, "finance");
    const next = buildDialogueContext({ store, turn, user, userMessage: "проверь проект", requestedMode: "agent" });
    assert.equal(next.selectedToolNames.includes("expense_list"), true);
  });

  it("pin path cannot escape the workspace through a symlink", async () => {
    const workspaceDir = path.join(home, "workspace-pin");
    const outsideDir = path.join(home, "outside-pin");
    fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "src", "core.ts"), "export const core = 1;\n");
    fs.writeFileSync(path.join(outsideDir, "secret.ts"), "export const secret = 1;\n");
    fs.symlinkSync(outsideDir, path.join(workspaceDir, "escape"));
    const created = await authed("/api/app/workspaces", { method: "POST", body: JSON.stringify({ name: "pin-ws", path: workspaceDir }) });
    assert.equal(created.status, 201);
    const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    const escaped = await authed(`/api/app/workspaces/${workspaceId}/pins`, {
      method: "POST",
      body: JSON.stringify({ path: "escape", mode: "read_only" }),
    });
    assert.equal(escaped.status, 400);
    assert.equal(((await escaped.json()) as { error: string }).error, "path_outside_workspace");
    const inside = await authed(`/api/app/workspaces/${workspaceId}/pins`, {
      method: "POST",
      body: JSON.stringify({ path: "src/core.ts", mode: "read_only" }),
    });
    assert.equal(inside.status, 201);
  });
});
