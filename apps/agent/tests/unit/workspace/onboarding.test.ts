/**
 * U10 — onboarding handlers: create / bind / list / show + ACL.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceService } from "../../../src/services/workspace/WorkspaceService.js";
import {
  bindChatHandler,
  createWorkspaceHandler,
  listWorkspacesHandler,
  normalizeChatId,
  showWorkspaceHandler,
  type OnboardingDeps,
} from "../../../src/services/workspace/onboarding.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function deps(canManage = true): OnboardingDeps {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-onboarding-"));
  dirs.push(dir);
  const svc = new WorkspaceService(path.join(dir, "workspaces.sqlite"));
  svc.init();
  return {
    canManage: async (id: string) => canManage && id === "owner",
    svc,
  };
}

describe("normalizeChatId", () => {
  it("принимает числовые id (в т.ч. отрицательные), режет мусор", () => {
    assert.equal(normalizeChatId(" -1001234567890 "), "-1001234567890");
    assert.equal(normalizeChatId("123456"), "123456");
    assert.equal(normalizeChatId("abc"), undefined);
    assert.equal(normalizeChatId(""), undefined);
    assert.equal(normalizeChatId(undefined), undefined);
    assert.equal(normalizeChatId("-10"), undefined);
  });
});

describe("createWorkspaceHandler", () => {
  it("owner создаёт workspace и получает id + подсказку про binding", async () => {
    const d = deps();
    const res = await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, d);
    assert.equal(res.ok, true);
    assert.equal(res.workspaceId, "cafe-67");
    assert.match(res.text, /Workspace создан: Cafe 67 \(cafe-67\)/);
    assert.match(res.text, /workspace_bind_chat/);
  });

  it("member получает deny, workspace не создаётся", async () => {
    const d = deps(false);
    const res = await createWorkspaceHandler({ userId: "barista", name: "Cafe 67" }, d);
    assert.equal(res.ok, false);
    assert.equal(res.reason, "forbidden");
    assert.equal(d.svc.list().length, 0);
  });

  it("без пользователя — deny", async () => {
    const res = await createWorkspaceHandler({ name: "X" }, deps());
    assert.equal(res.reason, "no-user");
  });

  it("пустое имя и дубликат — invalid", async () => {
    const d = deps();
    assert.equal((await createWorkspaceHandler({ userId: "owner", name: "  " }, d)).reason, "invalid");
    await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, d);
    const dup = await createWorkspaceHandler({ userId: "owner", name: "cafe 67" }, d);
    assert.equal(dup.ok, false);
    assert.equal(dup.workspaceId, "cafe-67");
    assert.equal(d.svc.list().length, 1);
  });
});

describe("bindChatHandler", () => {
  it("owner привязывает чат к workspace", async () => {
    const d = deps();
    const ws = await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, d);
    const res = await bindChatHandler(
      { userId: "owner", chatId: "-1001234567890", workspaceId: ws.workspaceId!, chatTitle: "6.7" },
      d,
    );
    assert.equal(res.ok, true);
    assert.equal(res.chatId, "-1001234567890");
    assert.equal(d.svc.getByChat("-1001234567890")?.id, "cafe-67");
  });

  it("некорректный chatId / неизвестный workspace — invalid", async () => {
    const d = deps();
    await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, d);
    assert.equal(
      (await bindChatHandler({ userId: "owner", chatId: "hello", workspaceId: "cafe-67" }, d)).reason,
      "invalid",
    );
    assert.equal(
      (await bindChatHandler({ userId: "owner", chatId: "-1001", workspaceId: "nope" }, d)).reason,
      "invalid",
    );
    assert.equal(
      (await bindChatHandler({ userId: "owner", chatId: "-1001", workspaceId: "" }, d)).reason,
      "invalid",
    );
  });

  it("member не может привязать чужой чат", async () => {
    const d = deps(false);
    const res = await bindChatHandler(
      { userId: "barista", chatId: "-1001234567890", workspaceId: "default" },
      d,
    );
    assert.equal(res.reason, "forbidden");
  });
});

describe("listWorkspacesHandler / showWorkspaceHandler", () => {
  it("список: чаты + состояние skills, без секретов", async () => {
    const d = deps();
    const ws = await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, d);
    await bindChatHandler(
      { userId: "owner", chatId: "-1001234567890", workspaceId: ws.workspaceId!, chatTitle: "6.7" },
      d,
    );
    d.svc.setSkill(ws.workspaceId!, "cleaning-check", true);

    const res = await listWorkspacesHandler({ userId: "owner" }, d);
    assert.equal(res.ok, true);
    assert.match(res.text, /Cafe 67 \(cafe-67\)/);
    assert.match(res.text, /6\.7 \(-1001234567890\)/);
    assert.match(res.text, /skills: ограничены/);
    assert.doesNotMatch(res.text, /token|secret|apiKey/i);
  });

  it("пустой список — подсказка создать workspace", async () => {
    const res = await listWorkspacesHandler({ userId: "owner" }, deps());
    assert.match(res.text, /workspace_create/);
  });

  it("show: детали и включённые skills", async () => {
    const d = deps();
    const ws = await createWorkspaceHandler({ userId: "owner", name: "Cafe 67" }, d);
    d.svc.setSkill(ws.workspaceId!, "cleaning-check", true);
    const res = await showWorkspaceHandler({ userId: "owner", workspaceId: ws.workspaceId! }, d);
    assert.equal(res.ok, true);
    assert.match(res.text, /Skills: cleaning-check/);
    // member — deny
    const denied = await showWorkspaceHandler(
      { userId: "barista", workspaceId: ws.workspaceId! },
      deps(false),
    );
    assert.equal(denied.reason, "forbidden");
  });
});
