import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 12);

describe("PWA attachments and skills API", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-attach-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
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
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("uploads, serves, attaches and deletes a file", async () => {
    const form = new FormData();
    form.append("file", new File(["hello attachment"], "note.txt", { type: "text/plain" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const uploadBody: unknown = await upload.json();
    assert.ok(uploadBody && typeof uploadBody === "object" && "attachment" in uploadBody && uploadBody.attachment && typeof uploadBody.attachment === "object");
    const attachment = uploadBody.attachment as { id: string; name: string; kind: string };
    assert.equal(attachment.name, "note.txt");
    assert.equal(attachment.kind, "text");

    const fileRes = await app.request(`/api/app/attachments/${attachment.id}`, { headers: { Cookie: cookie } });
    assert.equal(fileRes.status, 200);
    assert.equal(await fileRes.text(), "hello attachment");

    const convRes = await app.request("/api/app/chat", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "File chat" }),
    });
    const convBody: unknown = await convRes.json();
    assert.ok(convBody && typeof convBody === "object" && "conversation" in convBody && convBody.conversation && typeof convBody.conversation === "object" && "id" in convBody.conversation && typeof convBody.conversation.id === "string");
    const conversationId = convBody.conversation.id;
    const messageRes = await app.request(`/api/app/chat/${conversationId}/messages`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "", attachments: [{ id: attachment.id }] }),
    });
    assert.equal(messageRes.status, 202);
    const listRes = await app.request(`/api/app/chat/${conversationId}/messages`, { headers: { Cookie: cookie } });
    const listBody: unknown = await listRes.json();
    assert.ok(listBody && typeof listBody === "object" && "messages" in listBody && Array.isArray(listBody.messages));
    const first: unknown = listBody.messages[0];
    assert.ok(first && typeof first === "object" && "attachments" in first && Array.isArray(first.attachments));
    const attached: unknown = first.attachments[0];
    assert.ok(attached && typeof attached === "object" && "id" in attached && attached.id === attachment.id);

    const del = await app.request(`/api/app/attachments/${attachment.id}`, { method: "DELETE", headers: { Cookie: cookie } });
    assert.equal(del.status, 409);
    assert.equal(((await del.json()) as { error: string }).error, "attachment_in_use");

    const pendingForm = new FormData();
    pendingForm.append("file", new File(["pending"], "pending.txt", { type: "text/plain" }));
    const pendingUpload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: pendingForm });
    const pendingBody = (await pendingUpload.json()) as { attachment: { id: string } };
    const pendingDel = await app.request(`/api/app/attachments/${pendingBody.attachment.id}`, { method: "DELETE", headers: { Cookie: cookie } });
    assert.equal(pendingDel.status, 200);
    const gone = await app.request(`/api/app/attachments/${pendingBody.attachment.id}`, { headers: { Cookie: cookie } });
    assert.equal(gone.status, 404);
  });

  it("serves safe images inline with optional thumbnail and forced download", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xh3sAAAAAElFTkSuQmCC", "base64");
    const form = new FormData();
    form.append("file", new File([png], "photo.png", { type: "image/png" }));
    form.append("thumbnail", new File(["thumb-data"], "thumb.jpg", { type: "image/jpeg" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const body = (await upload.json()) as { attachment: { id: string; kind: string; mime: string } };
    assert.equal(body.attachment.kind, "image");
    assert.equal(body.attachment.mime, "image/png");

    const inline = await app.request(`/api/app/attachments/${body.attachment.id}`, { headers: { Cookie: cookie } });
    assert.equal(inline.status, 200);
    assert.equal(inline.headers.get("content-type"), "image/png");
    assert.match(inline.headers.get("content-disposition") ?? "", /^inline;/);
    assert.deepEqual(Buffer.from(await inline.arrayBuffer()), png);

    const thumb = await app.request(`/api/app/attachments/${body.attachment.id}?variant=thumb`, { headers: { Cookie: cookie } });
    assert.equal(thumb.status, 200);
    assert.equal(thumb.headers.get("content-type"), "image/jpeg");
    assert.match(thumb.headers.get("content-disposition") ?? "", /^inline;/);
    assert.equal(await thumb.text(), "thumb-data");

    const download = await app.request(`/api/app/attachments/${body.attachment.id}?download=1`, { headers: { Cookie: cookie } });
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), png);

    const svgForm = new FormData();
    svgForm.append("file", new File(["<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"], "x.svg", { type: "image/svg+xml" }));
    const svgUpload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: svgForm });
    assert.equal(svgUpload.status, 201);
    const svgBody = (await svgUpload.json()) as { attachment: { id: string } };
    const svgRes = await app.request(`/api/app/attachments/${svgBody.attachment.id}`, { headers: { Cookie: cookie } });
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get("content-disposition") ?? "", /^attachment;/);

    const record = store.getAttachment(body.attachment.id)!;
    const thumbPath = `${record.path}.thumb.jpg`;
    assert.equal(fs.existsSync(record.path), true);
    assert.equal(fs.existsSync(thumbPath), true);
    const del = await app.request(`/api/app/attachments/${body.attachment.id}`, { method: "DELETE", headers: { Cookie: cookie } });
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(record.path), false);
    assert.equal(fs.existsSync(thumbPath), false);
  });

  it("lists discovered skills without exposing filesystem paths", async () => {
    const res = await app.request("/api/app/skills", { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const body: unknown = await res.json();
    assert.ok(body && typeof body === "object" && "skills" in body && Array.isArray(body.skills));
    assert.ok(body.skills.length > 0);
    const first: unknown = body.skills[0];
    assert.ok(first && typeof first === "object" && "name" in first && typeof first.name === "string");
    assert.equal("path" in first, false);
  });
});
