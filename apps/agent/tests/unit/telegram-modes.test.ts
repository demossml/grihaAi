import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BusinessModeService,
  CommunitiesService,
  GuestModeService,
  ManagedBotService,
} from "../../src/services/telegram/TelegramModesService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-modes-"));
  dirs.push(dir);
  return dir;
}

describe("BusinessModeService", () => {
  it("tracks connection permissions and the 24h reply window", () => {
    const dir = tmpDir();
    let now = new Date("2026-12-17T10:00:00.000Z");
    const svc = new BusinessModeService(path.join(dir, "business.sqlite"), () => now);
    const conn = svc.handleConnection({
      businessConnectionId: "bc1",
      userId: "owner",
      canReply: true,
      canReadMessages: true,
    });
    assert.equal(conn.canReply, true);
    assert.equal(svc.canReply("bc1").allowed, true);
    svc.observeMessage("bc1", now);
    now = new Date("2026-12-18T11:00:00.000Z");
    assert.equal(svc.canReply("bc1").reason, "window_expired");
    assert.equal(svc.canReply("missing").reason, "unknown_connection");
    svc.close();
  });
});

describe("GuestModeService", () => {
  it("rate-limits and never persists message text", async () => {
    const dir = tmpDir();
    const dbPath = path.join(dir, "guest.sqlite");
    let now = new Date("2026-12-17T10:00:00.000Z");
    const svc = new GuestModeService(dbPath, () => now, 2);
    const answer = async () => "ok";
    assert.equal((await svc.handleMessage({ userId: "u1", chatId: "-1", text: "secret text" }, answer)).allowed, true);
    assert.equal((await svc.handleMessage({ userId: "u1", chatId: "-1", text: "secret text 2" }, answer)).allowed, true);
    assert.equal((await svc.handleMessage({ userId: "u1", chatId: "-1", text: "secret text 3" }, answer)).reason, "rate_limited");
    svc.close();
    const raw = fs.readFileSync(dbPath).toString("latin1");
    assert.equal(raw.includes("secret text"), false);
  });
});

describe("CommunitiesService", () => {
  it("adds, removes and resolves community chats", () => {
    const dir = tmpDir();
    const svc = new CommunitiesService(path.join(dir, "communities.sqlite"));
    svc.handleChatAdded({ communityId: "c1", chatId: "-1001", title: "Group A", addedBy: "u1" });
    assert.equal(svc.findCommunityForChat("-1001"), "c1");
    assert.equal(svc.listChats("c1").length, 1);
    assert.equal(svc.handleChatRemoved("c1", "-1001"), true);
    assert.equal(svc.findCommunityForChat("-1001"), undefined);
    assert.equal(svc.listChats("c1").length, 0);
    svc.close();
  });
});

describe("ManagedBotService", () => {
  it("stores only token hashes and resolves enabled tenants", () => {
    const dir = tmpDir();
    const svc = new ManagedBotService(path.join(dir, "managed.sqlite"));
    const tenant = svc.register({
      tenantId: "t1",
      token: "123:secret-token",
      displayName: "White Label",
      branding: { name: "WL", color: "#000" },
    });
    assert.equal(tenant.tenantId, "t1");
    assert.equal(svc.resolveByToken("123:secret-token")?.tenantId, "t1");
    assert.equal(svc.resolveByToken("wrong"), undefined);
    assert.equal(JSON.stringify(svc.list()).includes("secret-token"), false);
    assert.equal(svc.disable("t1"), true);
    assert.equal(svc.resolveByToken("123:secret-token"), undefined);
    svc.close();
  });
});
