import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { MockProviderAdapter } from "@griha/providers";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500034";
const MASTER = Buffer.alloc(32, 84);

describe("G5-22 progress card persistence and ARIA", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function makeTurn(key: string): { turn: unknown; conversationId: string } {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: `Progress ${key}` });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: key }).turn;
    return { turn, conversationId: conv.id };
  }

  async function callProgressCard(turn: unknown, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const worker = runtime.worker as unknown as { executeTool: (turn: unknown, name: string, args: Record<string, unknown>) => Promise<unknown> };
    return (await worker.executeTool(turn, "progress_card", args)) as Record<string, unknown>;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-progress-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    const provider = runtime.providers.create(owner, { kind: "mock", label: "Mock", models: { main: "mock" } });
    runtime.providers.activate(owner, provider.id);
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("stores and replaces a progress card for a turn", async () => {
    const { turn, conversationId } = makeTurn("progress-store");
    const first = await callProgressCard(turn, { plan: [{ step: "Шаг 1", status: "pending" }, { step: "Шаг 2", status: "pending" }], markdown: "Черновик" });
    assert.equal(first.ok, true);
    let cards = runtime.store.listProgressCards(tenantId, conversationId, 20);
    assert.equal(cards.length, 1);
    assert.match(String(cards[0]?.plan_json), /Шаг 1/);
    const second = await callProgressCard(turn, { plan: [{ step: "Шаг 1", status: "completed" }, { step: "Шаг 2", status: "in_progress" }], markdown: "Готово на половину" });
    assert.equal(second.ok, true);
    cards = runtime.store.listProgressCards(tenantId, conversationId, 20);
    assert.equal(cards.length, 1);
    assert.match(String(cards[0]?.markdown), /Готово на половину/);
    assert.match(String(cards[0]?.plan_json), /completed/);
  });

  it("forbids sub-agent progress card", async () => {
    const { turn, conversationId } = makeTurn("progress-subagent");
    const owner = runtime.store.getUser(ownerId)!;
    const providerRuntime = runtime.providers.getRuntime(owner);
    assert.ok(providerRuntime);
    const originalChat = MockProviderAdapter.prototype.chat;
    const requests: Array<Array<{ role: string; content?: string | null; name?: string }>> = [];
    let call = 0;
    MockProviderAdapter.prototype.chat = async function* patched(req) {
      requests.push(req.messages.map((message) => ({ role: message.role, content: message.content, ...(message.name ? { name: message.name } : {}) })));
      call += 1;
      if (call === 1) {
        yield { type: "tool_call", toolCall: { id: "tc-progress", name: "progress_card", arguments: JSON.stringify({ markdown: "нельзя" }) } };
      } else {
        yield { type: "text", text: "Готово" };
      }
      yield { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } };
      yield { type: "done" };
    };
    try {
      const worker = runtime.worker as unknown as {
        runSubagentTask: (parentTurn: unknown, user: unknown, runtime: unknown, task: Record<string, unknown>) => Promise<Record<string, unknown>>;
      };
      const result = await worker.runSubagentTask(turn, owner, providerRuntime, { prompt: "проверь", role: "researcher" });
      assert.ok(result);
      const toolMessage = requests[1]?.find((message) => message.role === "tool" && message.name === "progress_card");
      assert.ok(toolMessage);
      assert.match(String(toolMessage?.content ?? ""), /progress_card_forbidden/);
      assert.equal(runtime.store.listProgressCards(tenantId, conversationId, 20).length, 0);
    } finally {
      MockProviderAdapter.prototype.chat = originalChat;
    }
  });

  it("lists cards by conversation with tenant check", async () => {
    const { turn, conversationId } = makeTurn("progress-list");
    await callProgressCard(turn, { plan: [{ step: "Проверка", status: "completed" }] });
    const res = await api(`/api/app/progress/cards?conversationId=${encodeURIComponent(conversationId)}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; cards: Array<{ plan: Array<{ step: string }>; turnId: string }> };
    assert.equal(body.ok, true);
    assert.equal(body.cards.length, 1);
    assert.equal(body.cards[0]?.plan[0]?.step, "Проверка");
    assert.equal(body.cards[0]?.turnId, (turn as { id: string }).id);
    const other = runtime.store.createUser({ tenantId: "tenant-other-progress", telegramId: "777500080", displayName: "Other", role: "owner" });
    const foreign = runtime.store.createConversation({ tenantId: "tenant-other-progress", userId: other.id, channel: "pwa", title: "Foreign progress" });
    const denied = await api(`/api/app/progress/cards?conversationId=${encodeURIComponent(foreign.id)}`);
    assert.equal(denied.status, 404);
    const missing = await api("/api/app/progress/cards");
    assert.equal(missing.status, 400);
  });

  it("renders aria progressbar", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const modulePath = path.join(root, "apps/secretary/src/ui/transcript-parts.ts");
    const script = `import { progressCardHtml } from ${JSON.stringify(modulePath)}; console.log(progressCardHtml({ plan: [{ step: "Один", status: "completed" }, { step: "Два", status: "pending" }, { step: "Три", status: "pending" }], markdown: "<script>x</script>" }));`;
    const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const html = run.stdout;
    assert.match(html, /role="progressbar"/);
    assert.match(html, /aria-valuenow="1"/);
    assert.match(html, /aria-valuemin="0"/);
    assert.match(html, /aria-valuemax="3"/);
    assert.equal(html.includes("<script>"), false);
    assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  });
});
