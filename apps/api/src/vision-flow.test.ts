import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 15);

describe("PWA image attachment -> DeepSeek Vision", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  const captured: Array<Record<string, unknown>> = [];

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-vision-"));
    process.env.GRISH_AI_HOME = home;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "deepseek-flash" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      captured.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      const body = [
        'data: {"choices":[{"delta":{"content":"Вижу изображение"}}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":3}}',
        "data: [DONE]",
        "",
      ].join("\n\n");
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
      fetchImpl,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, attachmentsDir: path.join(home, "attachments") },
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const provider = await app.request("/api/app/providers", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "deepseek", apiKey: "sk-test-vision", baseUrl: "https://api.deepseek.com" }),
    });
    assert.equal(provider.status, 200);
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("passes uploaded image as image_url to deepseek-flash", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "photo.png", { type: "image/png" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const uploadBody: unknown = await upload.json();
    assert.ok(uploadBody && typeof uploadBody === "object" && "attachment" in uploadBody && uploadBody.attachment && typeof uploadBody.attachment === "object" && "id" in uploadBody.attachment && typeof uploadBody.attachment.id === "string");
    const attachmentId = uploadBody.attachment.id;

    const convRes = await app.request("/api/app/chat", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Vision" }),
    });
    const convBody: unknown = await convRes.json();
    assert.ok(convBody && typeof convBody === "object" && "conversation" in convBody && convBody.conversation && typeof convBody.conversation === "object" && "id" in convBody.conversation && typeof convBody.conversation.id === "string");
    const conversationId = convBody.conversation.id;
    const sent = await app.request(`/api/app/chat/${conversationId}/messages`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Что на фото?", attachments: [{ id: attachmentId }], dialogueMode: "agent" }),
    });
    assert.equal(sent.status, 202);
    const sentBody: unknown = await sent.json();
    assert.ok(sentBody && typeof sentBody === "object" && "turnId" in sentBody && typeof sentBody.turnId === "string");
    const tick = await app.request("/api/app/dev/tick", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(tick.status, 200);
    const turn = runtime.store.getTurn(sentBody.turnId);
    assert.equal(turn?.status, "completed");
    assert.ok(captured.length >= 1);
    const request = captured[captured.length - 1]!;
    assert.equal(request.model, "deepseek-flash");
    const messages = request.messages as Array<{ role: string; content: unknown }>;
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    assert.ok(Array.isArray(lastUser?.content));
    const blocks = lastUser.content as Array<Record<string, unknown>>;
    const imageBlock = blocks.find((block) => block.type === "image_url");
    assert.ok(imageBlock);
    const image = imageBlock.image_url as { url?: string };
    assert.ok(image.url?.startsWith("data:image/png;base64,"));
  });
});
