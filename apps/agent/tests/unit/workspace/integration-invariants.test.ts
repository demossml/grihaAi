/**
 * H1 — offline integration invariants for the multi-workspace layer.
 *
 * Real services on temp SQLite, no network, no Telegram. Each block mirrors a
 * deploy-risk from docs/HARDENING-UNIVERSAL-OFFLINE.md.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UserRule } from "@griha/shared-types";
import { WorkspaceService } from "../../../src/services/workspace/WorkspaceService.js";
import { TopicPolicyService } from "../../../src/services/workspace/TopicPolicyService.js";
import { runOwnerDigest } from "../../../src/services/workspace/ownerDigest.js";
import { scopeAllows } from "../../../src/services/workspace/scope.js";
import {
  filterSkillsForWorkspace,
  getEnabledSkillsForChat,
} from "../../../src/services/workspace/skills.js";
import {
  getWorkspaceService,
  resetWorkspaceServiceForTests,
} from "../../../src/services/workspace/WorkspaceService.js";
import {
  bindChatHandler,
  createWorkspaceHandler,
  type OnboardingDeps,
} from "../../../src/services/workspace/onboarding.js";
import { evaluatePreFilter } from "../../../.pi/extensions/user-rules/prefilter.js";
import { DocumentsRepository } from "../../../src/services/documents/DocumentsRepository.js";
import type { ChatArchiveRecord } from "../../../src/services/documents/chat-archive.js";
import type { SkillMeta } from "@griha/skills";

const dirs: string[] = [];
const prevHome = process.env.GRISH_AI_HOME;

afterEach(() => {
  resetWorkspaceServiceForTests();
  if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
  else process.env.GRISH_AI_HOME = prevHome;
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeWorkspaces(prefix = "griha-inv-"): WorkspaceService {
  const svc = new WorkspaceService(path.join(tempDir(prefix), "workspaces.sqlite"));
  svc.init();
  return svc;
}

function rule(key: string, value: string | boolean): UserRule {
  return {
    id: `chat:${key}`,
    scope: "chat",
    chatId: "-100",
    text: "",
    kind: "hard",
    enabled: true,
    createdAt: "2026-05-12T00:00:00.000Z",
    updatedAt: "2026-05-12T00:00:00.000Z",
    key,
    value,
  };
}

describe("H1.1 — межфирменная изоляция", () => {
  it("member получает deny на digest; owner видит оба workspace counts-only", async () => {
    const svc = makeWorkspaces();
    const cafe = svc.create("Cafe 67");
    const bar = svc.create("Bar 67");
    svc.bindChat({ chatId: "-100111", workspaceId: cafe.id, chatTitle: "6.7" });
    svc.bindChat({ chatId: "-100222", workspaceId: bar.id, chatTitle: "Бар" });

    const deps = {
      canManage: async (id: string) => id === "owner",
      listWorkspaces: () => svc.list(),
      listBindings: (ws: string) => svc.listBindings(ws),
      archiveCounts: (chatIds: string[]) =>
        chatIds.map((chatId) => ({ chatId, messages: 2, media: 1 })),
      expenses: () => [],
      cleaningChecks: () => [{ verdict: "ok" }],
    };

    // Member не видит ни одного workspace.
    const denied = await runOwnerDigest({ userId: "barista" }, deps);
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "forbidden");
    assert.equal(denied.workspaces, 0);
    assert.doesNotMatch(denied.text, /Cafe 67|Bar 67/);

    // Owner видит оба, только агрегаты.
    const allowed = await runOwnerDigest({ userId: "owner" }, deps);
    assert.equal(allowed.ok, true);
    assert.equal(allowed.workspaces, 2);
    assert.match(allowed.text, /Cafe 67 \(cafe-67\)/);
    assert.match(allowed.text, /Bar 67 \(bar-67\)/);
    assert.match(allowed.text, /Сообщений: 2, медиа: 1/);
    // Только названия групп и счётчики: без chat_id, имён сотрудников и текста.
    assert.doesNotMatch(allowed.text, /-100111|-100222|barista|rawText/);

    // Scope: записи чужого workspace не проходят.
    assert.equal(scopeAllows({ workspaceId: cafe.id }, { workspaceId: bar.id }), false);
    assert.equal(
      scopeAllows({ workspaceId: cafe.id, chatId: "-100111" }, { workspaceId: cafe.id, chatId: "-100222" }),
      false,
    );
  });
});

describe("H1.2 — topic policy: T1 override, T2 default", () => {
  it("T1 без @ обрабатывается, T2 требует @, без thread — правило чата", () => {
    const topic = new TopicPolicyService(path.join(tempDir("griha-inv-topic-"), "workspaces.sqlite"));
    topic.init();
    topic.set("-100", "11", [{ key: "require_mention", value: false }]);

    const chatRules = [rule("require_mention", true)];
    const merge = (threadId?: string) => [...chatRules, ...topic.get("-100", threadId)];

    const inT1 = evaluatePreFilter(merge("11"), {
      chatId: "-100",
      fromUserId: "1",
      text: "фото",
      isGroup: true,
      groupConfigured: true,
      botMentioned: false,
      threadId: "11",
    });
    assert.equal(inT1.process, true);

    const inT2 = evaluatePreFilter(merge("12"), {
      chatId: "-100",
      fromUserId: "1",
      text: "болтовня",
      isGroup: true,
      groupConfigured: true,
      botMentioned: false,
      threadId: "12",
    });
    assert.equal(inT2.process, false);
    assert.equal(inT2.reason, "require_mention");

    const noThread = evaluatePreFilter(merge(undefined), {
      chatId: "-100",
      fromUserId: "1",
      text: "без темы",
      isGroup: true,
      groupConfigured: true,
      botMentioned: false,
    });
    assert.equal(noThread.process, false);
    assert.equal(noThread.reason, "require_mention");

    // Удаление политики возвращает правило чата.
    assert.equal(topic.delete("-100", "11"), true);
    const afterDelete = evaluatePreFilter(merge("11"), {
      chatId: "-100",
      fromUserId: "1",
      text: "фото",
      isGroup: true,
      groupConfigured: true,
      botMentioned: false,
      threadId: "11",
    });
    assert.equal(afterDelete.process, false);
    topic.close();
  });
});

describe("H1.3 — skill registry per workspace", () => {
  it("disable non-core скрывает skill; core и cleaning-default по контракту", () => {
    process.env.GRISH_AI_HOME = tempDir("griha-inv-home-");
    const svc = getWorkspaceService();
    const ws = svc.create("Cafe 67");
    svc.bindChat({ chatId: "-100111", workspaceId: ws.id });

    // Пока строк нет — legacy: все skills.
    assert.equal(getEnabledSkillsForChat("-100111"), undefined);

    svc.setSkill(ws.id, "cleaning-check", true);
    svc.setSkill(ws.id, "expenses", false);

    const skills: SkillMeta[] = ["core", "cleaning-check", "expenses"].map((name) => ({
      name,
      description: name,
      path: `/skills/${name}/SKILL.md`,
    }));
    const visible = filterSkillsForWorkspace(skills, getEnabledSkillsForChat("-100111"));
    assert.deepEqual(visible.map((s) => s.name), ["core", "cleaning-check"]);
    // Cleaning остаётся доступным по умолчанию.
    assert.ok(visible.some((s) => s.name === "cleaning-check"));
  });
});

describe("H1.4 — миграция идемпотентна, unbind не трогает архив", () => {
  it("второй migrateChats = 0; unbind сохраняет archive", () => {
    const svc = makeWorkspaces();
    const chats = [
      { chatId: "-100111", title: "6.7", chatType: "group" },
      { chatId: "-100222", title: "ЦЕХ", chatType: "supergroup" },
    ];
    assert.equal(svc.migrateChats(chats), 2);
    assert.equal(svc.migrateChats(chats), 0);
    assert.equal(svc.listBindings("default").length, 2);

    const repo = new DocumentsRepository(path.join(tempDir("griha-inv-docs-"), "documents.sqlite"));
    const rec: ChatArchiveRecord = {
      id: "a1",
      chatId: "-100111",
      kind: "text",
      confidence: 0,
      needsReview: false,
      createdAt: "2026-05-12T08:00:00.000Z",
    };
    repo.insertArchive(rec);
    assert.equal(repo.countArchive("-100111"), 1);

    assert.equal(svc.unbindChat("-100111"), true);
    assert.equal(svc.getByChat("-100111"), undefined);
    assert.equal(repo.countArchive("-100111"), 1);
    repo.close();
  });
});

describe("H1.5 — onboarding: invalid/duplicate/deny без побочных эффектов", () => {
  it("не создаёт и не привязывает при ошибках", async () => {
    const svc = makeWorkspaces();
    const deps: OnboardingDeps = {
      canManage: async (id: string) => id === "owner",
      svc,
    };

    const created = await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, deps);
    assert.equal(created.ok, true);

    const dup = await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, deps);
    assert.equal(dup.ok, false);
    assert.equal(svc.list().length, 1);

    assert.equal(
      (await bindChatHandler({ userId: "owner", chatId: "not-a-chat", workspaceId: "cafe-67" }, deps))
        .reason,
      "invalid",
    );
    assert.equal(svc.listBindings().length, 0);

    const denied = await createWorkspaceHandler({ userId: "barista", name: "Bar 67" }, deps);
    assert.equal(denied.reason, "forbidden");
    assert.equal(svc.list().length, 1);
  });
});
