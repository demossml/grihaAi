/**
 * U05 — owner digest: pure aggregation, formatting, archive counters, ACL.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DocumentsRepository } from "../../../src/services/documents/DocumentsRepository.js";
import type { ChatArchiveRecord } from "../../../src/services/documents/chat-archive.js";
import {
  DEFAULT_DIGEST_HOURS,
  MAX_DIGEST_HOURS,
  clampSinceHours,
  emptyChatDigest,
  formatOwnerDigest,
  sumWorkspace,
  type WorkspaceDigest,
} from "../../../src/services/workspace/digest.js";
import { assertWorkspaceAccess } from "../../../src/services/workspace/scope.js";
import {
  runOwnerDigest,
  type OwnerDigestDeps,
} from "../../../src/services/workspace/ownerDigest.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeRepo(): DocumentsRepository {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owner-digest-"));
  dirs.push(dir);
  return new DocumentsRepository(path.join(dir, "documents.sqlite"));
}

function archive(repo: DocumentsRepository, rec: Partial<ChatArchiveRecord> & { id: string; chatId: string }): void {
  repo.insertArchive({
    kind: "text",
    confidence: 0,
    needsReview: false,
    createdAt: "2026-05-12T08:00:00.000Z",
    ...rec,
  });
}

function fixture(): WorkspaceDigest[] {
  return [
    {
      workspaceId: "cafe-67",
      name: "Cafe 67",
      chats: [
        {
          ...emptyChatDigest("-100", "6.7 Багратиона"),
          messages: 40,
          media: 6,
          expensesCount: 2,
          expensesSum: 4300,
          cleaning: { ok: 2, remarks: 1, bad: 0, unknown: 0 },
        },
        {
          ...emptyChatDigest("-200", "ЦЕХ"),
          messages: 12,
          media: 1,
          cleaning: { ok: 1, remarks: 0, bad: 1, unknown: 0 },
        },
      ],
    },
    {
      workspaceId: "other",
      name: "Другая фирма",
      chats: [
        {
          ...emptyChatDigest("-300"),
          messages: 5,
          media: 0,
          cleaning: { ok: 0, remarks: 0, bad: 0, unknown: 1 },
        },
      ],
    },
  ];
}

describe("clampSinceHours", () => {
  it("default 24, max 168, min 1", () => {
    assert.equal(clampSinceHours(undefined), DEFAULT_DIGEST_HOURS);
    assert.equal(clampSinceHours(Number.NaN), DEFAULT_DIGEST_HOURS);
    assert.equal(clampSinceHours(0), 1);
    assert.equal(clampSinceHours(10_000), MAX_DIGEST_HOURS);
    assert.equal(clampSinceHours(48), 48);
  });
});

describe("sumWorkspace", () => {
  it("складывает counts и cleaning по чатам", () => {
    const [cafe] = fixture();
    const t = sumWorkspace(cafe);
    assert.equal(t.chats, 2);
    assert.equal(t.messages, 52);
    assert.equal(t.media, 7);
    assert.equal(t.expensesCount, 2);
    assert.equal(t.expensesSum, 4300);
    assert.deepEqual(t.cleaning, { ok: 3, remarks: 1, bad: 1, unknown: 0 });
  });
});

describe("formatOwnerDigest", () => {
  it("печатает два workspace с разными счётчиками", () => {
    const text = formatOwnerDigest(fixture(), { sinceHours: 24 });
    assert.match(text, /Сводка за 24 ч \(Europe\/Moscow\)/);
    assert.match(text, /Cafe 67 \(cafe-67\) — чатов 2/);
    assert.match(text, /Сообщений: 52, медиа: 7/);
    assert.match(text, /Расходы: 2 док\. на 4\s300 ₽/);
    assert.match(text, /Уборка: ok 3 · замечания 1 · плохо 1 · не видно 0/);
    assert.match(text, /Другая фирма \(other\)/);
    assert.match(text, /уборка ok 0\/замеч\. 0\/плохо 0\/\? 1/);
  });

  it("пустые workspace не печатаются, нет данных → честная строка", () => {
    const empty: WorkspaceDigest[] = [
      { workspaceId: "cafe", name: "Cafe", chats: [emptyChatDigest("-1")] },
    ];
    const text = formatOwnerDigest(empty, { sinceHours: 12 });
    assert.match(text, /Сводка за 12 ч/);
    assert.match(text, /Данных за период нет\./);
    assert.doesNotMatch(text, /Cafe \(cafe\)/);
  });

  it("в ответе нет сырого текста сообщений", () => {
    const text = formatOwnerDigest(fixture(), { sinceHours: 24 });
    assert.doesNotMatch(text, /привет|raw_text|messageText/);
  });
});

describe("assertWorkspaceAccess (owner/admin vs member)", () => {
  it("owner/admin allow, member своего workspace allow, чужого — deny", async () => {
    const member = {
      canManage: async (id: string) => id === "owner",
      isMemberOfWorkspace: async (id: string, ws: string) => id === "barista" && ws === "cafe-67",
    };
    assert.equal(await assertWorkspaceAccess("owner", "other", member), true);
    assert.equal(await assertWorkspaceAccess("barista", "cafe-67", member), true);
    assert.equal(await assertWorkspaceAccess("barista", "other", member), false);
    assert.equal(await assertWorkspaceAccess("stranger", "cafe-67", member), false);
  });
});

describe("DocumentsRepository.summarizeArchiveSince", () => {
  it("считает messages/media по чатам за период", () => {
    const repo = makeRepo();
    archive(repo, { id: "a1", chatId: "-100", kind: "text" });
    archive(repo, { id: "a2", chatId: "-100", kind: "photo" });
    archive(repo, { id: "a3", chatId: "-100", kind: "document" });
    archive(repo, { id: "b1", chatId: "-200", kind: "text" });
    // Вне периода.
    archive(repo, {
      id: "old",
      chatId: "-100",
      kind: "text",
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const rows = repo.summarizeArchiveSince(["-100", "-200"], "2026-05-12T00:00:00.000Z");
    const byChat = new Map(rows.map((r) => [r.chatId, r]));
    assert.deepEqual(byChat.get("-100"), { chatId: "-100", messages: 3, media: 2 });
    assert.deepEqual(byChat.get("-200"), { chatId: "-200", messages: 1, media: 0 });
    assert.deepEqual(repo.summarizeArchiveSince([], "2026-05-12T00:00:00.000Z"), []);
  });
});


function digestDeps(overrides: Partial<OwnerDigestDeps> = {}): OwnerDigestDeps {
  return {
    canManage: async (id: string) => id === "owner",
    listWorkspaces: () => [
      { id: "cafe-67", name: "Cafe 67", status: "active" },
      { id: "archived", name: "Old", status: "archived" },
    ],
    listBindings: (ws) =>
      ws === "cafe-67" ? [{ chatId: "-100", chatTitle: "6.7 Багратиона" }] : [],
    archiveCounts: () => [{ chatId: "-100", messages: 7, media: 2 }],
    expenses: () => [],
    cleaningChecks: () => [],
    now: () => new Date("2026-05-12T12:00:00.000Z"),
    ...overrides,
  };
}

describe("runOwnerDigest (ACL + агрегаты)", () => {
  it("member получает deny и obs-событие, без данных", async () => {
    const res = await runOwnerDigest(
      { userId: "barista", chatId: "-100" },
      digestDeps(),
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, "forbidden");
    assert.match(res.text, /только владельцу или админу/);
    assert.equal(res.workspaces, 0);
  });

  it("без пользователя — deny (fail closed)", async () => {
    const res = await runOwnerDigest({}, digestDeps());
    assert.equal(res.ok, false);
    assert.equal(res.reason, "no-user");
  });

  it("owner получает сводку; archived workspace исключён", async () => {
    const res = await runOwnerDigest(
      { userId: "owner", chatId: "1", sinceHours: 48 },
      digestDeps(),
    );
    assert.equal(res.ok, true);
    assert.equal(res.workspaces, 1);
    assert.equal(res.hours, 48);
    assert.match(res.text, /Сводка за 48 ч/);
    assert.match(res.text, /Cafe 67 \(cafe-67\)/);
    assert.match(res.text, /Сообщений: 7, медиа: 2/);
    assert.doesNotMatch(res.text, /Old \(archived\)/);
  });

  it("workspaceId фильтрует; пустые данные → честные нули", async () => {
    const res = await runOwnerDigest(
      { userId: "owner", workspaceId: "cafe-67" },
      digestDeps({ archiveCounts: () => [], listBindings: () => [{ chatId: "-100" }] }),
    );
    assert.equal(res.ok, true);
    assert.match(res.text, /Данных за период нет\./);
  });
});
