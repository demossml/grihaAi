import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { createCanvas } from "@napi-rs/canvas";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 12);

function withExifOrientation(jpeg: Buffer, orientation: number): Buffer {
  const payload = Buffer.alloc(32);
  payload.write("Exif\0\0", 0, "ascii");
  payload.write("II", 6, "ascii");
  payload.writeUInt16LE(42, 8);
  payload.writeUInt32LE(8, 10);
  payload.writeUInt16LE(1, 14);
  payload.writeUInt16LE(0x0112, 16);
  payload.writeUInt16LE(3, 18);
  payload.writeUInt32LE(1, 20);
  payload.writeUInt16LE(orientation, 24);
  payload.writeUInt32LE(0, 28);
  const segment = Buffer.alloc(4 + payload.length);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment.writeUInt16BE(payload.length + 2, 2);
  payload.copy(segment, 4);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

function makePdf(pageTexts: string[]): string {
  const pageCount = pageTexts.length;
  const fontObj = 3 + pageCount * 2;
  const objects: string[] = [];
  objects.push("1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj");
  objects.push(`2 0 obj<</Type/Pages/Kids[${pageTexts.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}]/Count ${pageCount}>>endobj`);
  pageTexts.forEach((text, index) => {
    const pageObj = 3 + index * 2;
    const contentObj = pageObj + 1;
    const content = `BT /F1 24 Tf 40 100 Td (${text}) Tj ET`;
    objects.push(`${pageObj} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents ${contentObj} 0 R/Resources<</Font<</F1 ${fontObj} 0 R>>>>>>endobj`);
    objects.push(`${contentObj} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj`);
  });
  objects.push(`${fontObj} 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj`);
  let body = "";
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body += `${object}\n`;
  }
  let pdf = `%PDF-1.4\n${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF`;
      return pdf;
}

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
    const attachedFile = await app.request(`/api/app/attachments/${attachment.id}`, { headers: { Cookie: cookie } });
    assert.equal(attachedFile.status, 200);
    assert.equal(await attachedFile.text(), "hello attachment");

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
    const thumbBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const form = new FormData();
    form.append("file", new File([png], "photo.png", { type: "image/png" }));
    form.append("thumbnail", new File([thumbBytes], "thumb.jpg", { type: "image/jpeg" }));
    form.append("width", "1");
    form.append("height", "1");
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const body = (await upload.json()) as { attachment: { id: string; kind: string; mime: string; width?: number; height?: number } };
    assert.equal(body.attachment.kind, "image");
    assert.equal(body.attachment.mime, "image/png");
    assert.equal(body.attachment.width, 1);
    assert.equal(body.attachment.height, 1);

    const inline = await app.request(`/api/app/attachments/${body.attachment.id}`, { headers: { Cookie: cookie } });
    assert.equal(inline.status, 200);
    assert.equal(inline.headers.get("content-type"), "image/png");
    assert.match(inline.headers.get("content-disposition") ?? "", /^inline;/);
    assert.deepEqual(Buffer.from(await inline.arrayBuffer()), png);

    const thumb = await app.request(`/api/app/attachments/${body.attachment.id}?variant=thumb`, { headers: { Cookie: cookie } });
    assert.equal(thumb.status, 200);
    assert.equal(thumb.headers.get("content-type"), "image/jpeg");
    assert.match(thumb.headers.get("content-disposition") ?? "", /^inline;/);
    assert.deepEqual(Buffer.from(await thumb.arrayBuffer()), thumbBytes);

    const download = await app.request(`/api/app/attachments/${body.attachment.id}?download=1`, { headers: { Cookie: cookie } });
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), png);

    const thumbDownload = await app.request(`/api/app/attachments/${body.attachment.id}?variant=thumb&download=1`, { headers: { Cookie: cookie } });
    assert.equal(thumbDownload.status, 200);
    assert.match(thumbDownload.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.deepEqual(Buffer.from(await thumbDownload.arrayBuffer()), png);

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

    const exifPayload = Buffer.from("Exif\0\0GPS-SECRET-LOCATION", "binary");
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x00]), exifPayload]);
    app1.writeUInt16BE(exifPayload.length + 2, 2);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9])]);
    const jpegForm = new FormData();
    jpegForm.append("file", new File([jpeg], "secret.jpg", { type: "image/jpeg" }));
    const jpegUpload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: jpegForm });
    assert.equal(jpegUpload.status, 201);
    const jpegBody = (await jpegUpload.json()) as { attachment: { id: string } };
    const jpegRes = await app.request(`/api/app/attachments/${jpegBody.attachment.id}`, { headers: { Cookie: cookie } });
    const storedJpeg = Buffer.from(await jpegRes.arrayBuffer());
    assert.equal(storedJpeg.includes(Buffer.from("GPS-SECRET-LOCATION")), false);
    assert.equal(storedJpeg[0], 0xff);
    assert.equal(storedJpeg[1], 0xd8);

    const quotaRuntime = createSecretaryRuntime({
      store,
      config: {
        enabled: true,
        devMode: true,
        ownerTelegramId: OWNER,
        masterKey: MASTER,
        attachmentsDir: path.join(home, "attachments"),
        attachmentUserQuotaBytes: 1,
      },
    });
    const quotaApp = new Hono();
    quotaApp.route("/api/app", quotaRuntime.routes);
    const quotaForm = new FormData();
    quotaForm.append("file", new File(["too big for quota"], "quota.txt", { type: "text/plain" }));
    const quotaRes = await quotaApp.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: quotaForm });
    assert.equal(quotaRes.status, 413);
    assert.equal(((await quotaRes.json()) as { error: string }).error, "attachment_quota_exceeded");
  });

  it("normalizes EXIF orientation and stores rotated dimensions", async () => {
    const canvas = createCanvas(10, 5);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ff0000";
    context.fillRect(0, 0, 10, 5);
    const raw = Buffer.from(await canvas.encode("jpeg", 90));
    const rotated = withExifOrientation(raw, 6);
    const form = new FormData();
    form.append("file", new File([new Uint8Array(rotated)], "portrait.jpg", { type: "image/jpeg" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const body = (await upload.json()) as { attachment: { id: string; width?: number; height?: number } };
    assert.equal(body.attachment.width, 5);
    assert.equal(body.attachment.height, 10);
    const record = store.getAttachment(body.attachment.id)!;
    const stored = fs.readFileSync(record.path);
    assert.equal(stored.includes(Buffer.from("Exif\0\0")), false);
  });

  it("deletes a personal chat message and its attachment files", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xh3sAAAAAElFTkSuQmCC", "base64");
    const form = new FormData();
    form.append("file", new File([png], "delete-me.png", { type: "image/png" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const uploaded = (await upload.json()) as { attachment: { id: string; url: string } };
    const record = store.getAttachment(uploaded.attachment.id)!;
    assert.equal(fs.existsSync(record.path), true);

    const convRes = await app.request("/api/app/chat", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Delete photo chat" }),
    });
    const convBody = (await convRes.json()) as { conversation: { id: string } };
    const sent = await app.request(`/api/app/chat/${convBody.conversation.id}/messages`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "", attachments: [{ id: uploaded.attachment.id }] }),
    });
    assert.equal(sent.status, 202);
    const stored = store.listMessages(convBody.conversation.id).find((message) => message.attachments?.length);
    assert.ok(stored);
    const deleted = await app.request(`/api/app/chat/${convBody.conversation.id}/messages/${stored.id}`, { method: "DELETE", headers: { Cookie: cookie } });
    assert.equal(deleted.status, 200);
    const after = store.getMessage(stored.id)!;
    assert.ok(after.deletedAt);
    assert.equal(after.content, "");
    assert.equal(after.attachments, undefined);
    assert.equal(fs.existsSync(record.path), false);
    const list = await app.request(`/api/app/chat/${convBody.conversation.id}/messages`, { headers: { Cookie: cookie } });
    const listBody = (await list.json()) as { messages: Array<{ id: string; deletedAt?: string; attachments?: unknown[] }> };
    const visible = listBody.messages.find((message) => message.id === stored.id);
    assert.ok(visible?.deletedAt);
    assert.equal(visible?.attachments, undefined);
  });

  it("renders PDF pages and exposes page count", async () => {
    const pdf = makePdf(["Page one", "Page two"]);
    const form = new FormData();
    form.append("file", new File([pdf], "report.pdf", { type: "application/pdf" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const body = (await upload.json()) as { attachment: { id: string; kind: string; pageCount?: number } };
    assert.equal(body.attachment.kind, "pdf");
    assert.equal(body.attachment.pageCount, 2);

    const info = await app.request(`/api/app/attachments/${body.attachment.id}/pdf-info`, { headers: { Cookie: cookie } });
    assert.equal(info.status, 200);
    assert.deepEqual(await info.json(), { ok: true, pages: 2 });

    const first = await app.request(`/api/app/attachments/${body.attachment.id}/pages/1`, { headers: { Cookie: cookie } });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("content-type"), "image/jpeg");
    const firstBytes = Buffer.from(await first.arrayBuffer());
    assert.ok(firstBytes.length > 100);
    const second = await app.request(`/api/app/attachments/${body.attachment.id}/pages/2`, { headers: { Cookie: cookie } });
    assert.equal(second.status, 200);
    assert.ok(Buffer.from(await second.arrayBuffer()).length > 100);
    const missing = await app.request(`/api/app/attachments/${body.attachment.id}/pages/3`, { headers: { Cookie: cookie } });
    assert.equal(missing.status, 404);

    const record = store.getAttachment(body.attachment.id)!;
    const deleted = await app.request(`/api/app/attachments/${body.attachment.id}`, { method: "DELETE", headers: { Cookie: cookie } });
    assert.equal(deleted.status, 200);
    assert.equal(fs.existsSync(`${record.path}.page-1.jpg`), false);
    assert.equal(fs.existsSync(`${record.path}.page-2.jpg`), false);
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
