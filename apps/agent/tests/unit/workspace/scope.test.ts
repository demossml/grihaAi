/**
 * U03 — memory scope guard tests.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertWorkspaceAccess,
  buildScopeKey,
  resolveChatScope,
  scopeAllows,
} from "../../../src/services/workspace/scope.js";
import {
  getWorkspaceService,
  resetWorkspaceServiceForTests,
} from "../../../src/services/workspace/WorkspaceService.js";

const dirs: string[] = [];
const prevHome = process.env.GRISH_AI_HOME;

afterEach(() => {
  resetWorkspaceServiceForTests();
  if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
  else process.env.GRISH_AI_HOME = prevHome;
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-scope-"));
  dirs.push(dir);
  return dir;
}

describe("scope.ts (U03)", () => {
  it("buildScopeKey: workspace обязателен, chat/thread опциональны", () => {
    assert.equal(buildScopeKey({ workspaceId: "cafe-67" }), "ws:cafe-67");
    assert.equal(buildScopeKey({ workspaceId: "cafe-67", chatId: "-100" }), "ws:cafe-67:chat:-100");
    assert.equal(
      buildScopeKey({ workspaceId: "cafe-67", chatId: "-100", threadId: "5" }),
      "ws:cafe-67:chat:-100:thread:5",
    );
    assert.throws(() => buildScopeKey({ workspaceId: "  " }));
  });

  it("scopeAllows: тот же workspace — ok", () => {
    assert.equal(
      scopeAllows({ workspaceId: "a" }, { workspaceId: "a", chatId: "-1", threadId: "2" }),
      true,
    );
    assert.equal(
      scopeAllows({ workspaceId: "a", chatId: "-1" }, { workspaceId: "a", chatId: "-1" }),
      true,
    );
  });

  it("scopeAllows: другой workspace — deny", () => {
    assert.equal(scopeAllows({ workspaceId: "a" }, { workspaceId: "b" }), false);
    assert.equal(scopeAllows({ workspaceId: "" }, { workspaceId: "" }), false);
  });

  it("scopeAllows: thread mismatch — deny", () => {
    assert.equal(
      scopeAllows(
        { workspaceId: "a", chatId: "-1", threadId: "2" },
        { workspaceId: "a", chatId: "-1", threadId: "3" },
      ),
      false,
    );
    // Запись без темы не подходит под запрос темы.
    assert.equal(
      scopeAllows({ workspaceId: "a", chatId: "-1", threadId: "2" }, { workspaceId: "a", chatId: "-1" }),
      false,
    );
    // Chat mismatch — deny.
    assert.equal(
      scopeAllows({ workspaceId: "a", chatId: "-1" }, { workspaceId: "a", chatId: "-2" }),
      false,
    );
  });

  it("assertWorkspaceAccess: owner/admin — allow, member — allow, иначе deny", async () => {
    const ownerOnly = { canManage: async (id: string) => id === "1" };
    assert.equal(await assertWorkspaceAccess("1", "a", ownerOnly), true);

    const member = {
      canManage: async () => false,
      isMemberOfWorkspace: async (userId: string, ws: string) => userId === "2" && ws === "a",
    };
    assert.equal(await assertWorkspaceAccess("2", "a", member), true);
    assert.equal(await assertWorkspaceAccess("3", "a", member), false);
    assert.equal(await assertWorkspaceAccess("2", "b", member), false);

    // fail closed: пустой workspace / нет deps.
    assert.equal(await assertWorkspaceAccess("1", "", ownerOnly), false);
    assert.equal(await assertWorkspaceAccess("", "a", ownerOnly), false);
    assert.equal(await assertWorkspaceAccess("2", "a", { canManage: async () => false }), false);
  });

  it("resolveChatScope: unbound chat → default workspace, topic сохраняется", () => {
    process.env.GRISH_AI_HOME = makeHome();
    const svc = getWorkspaceService();
    const cafe = svc.create("Cafe 67");
    svc.bindChat({
      chatId: "-100",
      workspaceId: cafe.id,
      chatTitle: "6.7 Багратиона",
      chatType: "supergroup",
    });

    assert.deepEqual(resolveChatScope("-100", "5"), {
      workspaceId: cafe.id,
      chatId: "-100",
      threadId: "5",
    });
    assert.deepEqual(resolveChatScope("-999"), {
      workspaceId: "default",
      chatId: "-999",
    });
  });
});
