import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { createAppWithRuntime } from "./index.js";
import type { SecretaryRuntime } from "./app/index.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { commandAvailable } from "./app/media/note-media.js";

const OWNER = "777000222";
const MASTER = Buffer.alloc(32, 9);

let home = "";
let app: Hono;
let runtime: SecretaryRuntime | null = null;
let cookie = "";
const hasFfmpeg = commandAvailable("ffmpeg") && commandAvailable("ffprobe");
const requireMedia = process.env.GRIHA_REQUIRE_MEDIA === "1";
const mediaSkip: boolean | string = hasFfmpeg
  ? false
  : requireMedia
    ? false
    : "ffmpeg/ffprobe не установлены: медиа-пайплайн не проверяется (GRIHA_REQUIRE_MEDIA=1 форсирует запуск)";

function makeWav(seconds: number, sampleRate = 16_000): Buffer {
  const samples = Math.round(seconds * sampleRate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
    data.writeInt16LE(value, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function makeCircleMp4(): Buffer {
  const file = path.join(home, "circle.mp4");
  execFileSync(
    "ffmpeg",
    [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=240x240:rate=25:duration=1",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
      "-c:a", "aac", "-shortest", "-movflags", "+faststart", file,
    ],
    { timeout: 30_000 },
  );
  return fs.readFileSync(file);
}

function cookieFrom(res: Response): string {
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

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

async function uploadNote(body: Uint8Array, headers: Record<string, string>): Promise<Response> {
  return authed("/api/app/attachments/notes", { method: "POST", headers, body });
}

async function waitReady(id: string): Promise<{ processingStatus: string; transcriptStatus?: string; mime: string; durationMs?: number; waveform?: number[]; transcript?: string; noteType?: string }> {
  await runtime?.noteMedia.waitForIdle();
  const res = await authed(`/api/app/attachments/${id}/meta`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { attachment: { processingStatus: string; transcriptStatus?: string; mime: string; durationMs?: number; waveform?: number[]; transcript?: string; noteType?: string } };
  return body.attachment;
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-media-notes-"));
  process.env.GRISH_AI_HOME = home;
  const created = createAppWithRuntime({
    apiKey: "test-key",
    secretary: {
      config: {
        enabled: true,
        devMode: true,
        ownerTelegramId: OWNER,
        masterKey: MASTER,
        voiceDir: path.join(home, "voice"),
        attachmentsDir: path.join(home, "attachments"),
        mediaTempDir: path.join(home, "media-tmp"),
        voiceNoteMaxSec: 2,
        videoNotes: true,
        videoNoteMaxSec: 2,
      },
      transcribe: async () => "напомни завтра",
    },
  });
  app = created.app;
  runtime = created.secretaryRuntime;
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = cookieFrom(login);
  const mock = await authed("/api/app/providers", { method: "POST", body: JSON.stringify({ kind: "mock", label: "Mock", models: { main: "mock" }, enabled: true }) });
  assert.equal(mock.status, 200);
  const mockId = ((await mock.json()) as { provider: { id: string } }).provider.id;
  const activate = await authed(`/api/app/providers/${mockId}/activate`, { method: "POST" });
  assert.equal(activate.status, 200);
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("media notes", () => {
  it("disables video circles by default while keeping voice messages enabled", () => {
    const previous = process.env.GRIHA_VIDEO_NOTES;
    delete process.env.GRIHA_VIDEO_NOTES;
    try {
      const defaults = resolveSecretaryConfig({
        enabled: true,
        masterKey: MASTER,
        voiceDir: path.join(home, "voice"),
        attachmentsDir: path.join(home, "attachments"),
      });
      assert.equal(defaults.voiceNotes, true);
      assert.equal(defaults.videoNotes, false);
      process.env.GRIHA_VIDEO_NOTES = "1";
      const enabled = resolveSecretaryConfig({
        enabled: true,
        masterKey: MASTER,
        voiceDir: path.join(home, "voice"),
        attachmentsDir: path.join(home, "attachments"),
      });
      assert.equal(enabled.videoNotes, true);
    } finally {
      if (previous === undefined) delete process.env.GRIHA_VIDEO_NOTES;
      else process.env.GRIHA_VIDEO_NOTES = previous;
    }
  });

  it("processes a voice note into m4a with waveform and supports range playback", { skip: mediaSkip }, async () => {
    const res = await uploadNote(new Uint8Array(makeWav(1)), {
      "Content-Type": "audio/wav",
      "X-Note-Type": "voice_note",
      "X-Note-File-Name": "voice.wav",
    });
    assert.equal(res.status, 201);
    const uploaded = ((await res.json()) as { attachment: { id: string; noteType: string; processingStatus: string } }).attachment;
    assert.equal(uploaded.noteType, "voice_note");
    assert.equal(uploaded.processingStatus, "pending");
    const ready = await waitReady(uploaded.id);
    assert.equal(ready.processingStatus, "ready");
    assert.equal(ready.mime, "audio/mp4");
    assert.ok((ready.durationMs ?? 0) >= 900);
    assert.ok((ready.waveform ?? []).length > 0);

    const range = await authed(`/api/app/attachments/${uploaded.id}`, { headers: { Range: "bytes=0-9" } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range")?.startsWith("bytes 0-9/"), true);
    assert.equal((await range.arrayBuffer()).byteLength, 10);
    const full = await authed(`/api/app/attachments/${uploaded.id}`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.match(full.headers.get("content-disposition") ?? "", /^inline;/);
  });

  it("transcribes an addressed voice note and starts a turn", { skip: mediaSkip }, async () => {
    const convRes = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Голос" }) });
    assert.equal(convRes.status, 200);
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;
    const upload = await uploadNote(new Uint8Array(makeWav(1)), {
      "Content-Type": "audio/wav",
      "X-Note-Type": "voice_note",
      "X-Note-File-Name": "voice.wav",
    });
    assert.equal(upload.status, 201);
    const attachmentId = ((await upload.json()) as { attachment: { id: string } }).attachment.id;
    const send = await authed(`/api/app/chat/${convId}/messages`, {
      method: "POST",
      headers: { "Idempotency-Key": "media-note-1" },
      body: JSON.stringify({ attachments: [{ id: attachmentId }] }),
    });
    assert.equal(send.status, 202);
    const sent = (await send.json()) as { turnId?: string; aiTriggered?: boolean; stored?: boolean };
    assert.ok(sent.turnId);
    assert.equal(sent.aiTriggered, true);
    const meta = await waitReady(attachmentId);
    assert.equal(meta.transcriptStatus, "ready");
    assert.equal(meta.transcript, "напомни завтра");
    const messages = await authed(`/api/app/chat/${convId}/messages?limit=10`);
    assert.equal(messages.status, 200);
    const list = (await messages.json()) as { messages: Array<{ attachments?: Array<{ id: string; noteType?: string; transcript?: string }> }> };
    const note = list.messages.flatMap((message) => message.attachments ?? []).find((item) => item.id === attachmentId);
    assert.equal(note?.noteType, "voice_note");
    assert.equal(note?.transcript, "напомни завтра");
    const tick = await authed("/api/app/dev/tick", { method: "POST", body: "{}" });
    assert.equal(tick.status, 200);
  });

  it("normalizes a video circle, creates a poster and rejects mixed notes", { skip: mediaSkip }, async () => {
    const upload = await uploadNote(new Uint8Array(makeCircleMp4()), {
      "Content-Type": "video/mp4",
      "X-Note-Type": "video_note",
      "X-Note-File-Name": "circle.mp4",
    });
    assert.equal(upload.status, 201);
    const attachment = ((await upload.json()) as { attachment: { id: string; noteType: string } }).attachment;
    assert.equal(attachment.noteType, "video_note");
    const ready = await waitReady(attachment.id);
    assert.equal(ready.processingStatus, "ready");
    assert.equal(ready.mime, "video/mp4");
    const thumb = await authed(`/api/app/attachments/${attachment.id}?variant=thumb`);
    assert.equal(thumb.status, 200);
    assert.equal(thumb.headers.get("content-type"), "image/jpeg");

    const convRes = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Кружок" }) });
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;
    const mixed = await authed(`/api/app/chat/${convId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "подпись", attachments: [{ id: attachment.id }] }),
    });
    assert.equal(mixed.status, 400);
    assert.equal(((await mixed.json()) as { error: string }).error, "note_must_be_exclusive");
  });

  it("keeps passive room voice notes silent for LLM and supports on-demand transcription", { skip: mediaSkip }, async () => {
    const spaceRes = await authed("/api/app/spaces", { method: "POST", body: JSON.stringify({ name: "Команда медиа", kind: "business" }) });
    assert.equal(spaceRes.status, 201);
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    const roomRes = await authed(`/api/app/spaces/${spaceId}/rooms`, {
      method: "POST",
      body: JSON.stringify({ title: "Тихая комната", visibility: "members", postingMode: "all_members", aiMode: "mention_only" }),
    });
    assert.equal(roomRes.status, 201);
    const roomId = ((await roomRes.json()) as { room: { id: string } }).room.id;
    const upload = await uploadNote(new Uint8Array(makeWav(1)), {
      "Content-Type": "audio/wav",
      "X-Note-Type": "voice_note",
      "X-Note-File-Name": "voice.wav",
    });
    assert.equal(upload.status, 201);
    const attachmentId = ((await upload.json()) as { attachment: { id: string } }).attachment.id;
    const send = await authed(`/api/app/rooms/${roomId}/messages`, {
      method: "POST",
      body: JSON.stringify({ attachments: [{ id: attachmentId }] }),
    });
    assert.equal(send.status, 202);
    const sent = (await send.json()) as { aiTriggered?: boolean; stored?: boolean };
    assert.equal(sent.stored, true);
    assert.equal(sent.aiTriggered, false);
    assert.equal(runtime?.store.listTurns(roomId).length ?? 0, 0);
    const ready = await waitReady(attachmentId);
    assert.equal(ready.processingStatus, "ready");
    assert.equal(ready.transcriptStatus, "none");
    const transcribe = await authed(`/api/app/attachments/${attachmentId}/transcribe`, { method: "POST" });
    assert.equal(transcribe.status, 200);
    const transcribed = (await transcribe.json()) as { transcript: string; attachment: { transcriptStatus: string } };
    assert.equal(transcribed.transcript, "напомни завтра");
    assert.equal(transcribed.attachment.transcriptStatus, "ready");
  });

  it("rejects unsupported mime, invalid note type and too-long recordings", { skip: mediaSkip }, async () => {
    const badMime = await uploadNote(new Uint8Array([1, 2, 3]), {
      "Content-Type": "text/plain",
      "X-Note-Type": "voice_note",
      "X-Note-File-Name": "voice.txt",
    });
    assert.equal(badMime.status, 415);
    const badType = await uploadNote(new Uint8Array([1, 2, 3]), {
      "Content-Type": "audio/wav",
      "X-Note-Type": "other",
    });
    assert.equal(badType.status, 400);
    const long = await uploadNote(new Uint8Array(makeWav(3)), {
      "Content-Type": "audio/wav",
      "X-Note-Type": "voice_note",
      "X-Note-File-Name": "long.wav",
    });
    assert.equal(long.status, 201);
    const longId = ((await long.json()) as { attachment: { id: string } }).attachment.id;
    const ready = await waitReady(longId);
    assert.equal(ready.processingStatus, "failed");
  });
});
