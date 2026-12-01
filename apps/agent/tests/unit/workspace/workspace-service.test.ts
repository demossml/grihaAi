import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_WORKSPACE_ID,
  WorkspaceService,
  slugifyWorkspace,
} from "../../../src/services/workspace/WorkspaceService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(): WorkspaceService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-"));
  dirs.push(dir);
  const svc = new WorkspaceService(path.join(dir, "workspaces.sqlite"));
  svc.init();
  return svc;
}

describe("WorkspaceService (U01)", () => {
  it("ensureDefault идемпотентен", () => {
    const svc = makeService();
    const a = svc.ensureDefault();
    const b = svc.ensureDefault();
    assert.equal(a.id, DEFAULT_WORKSPACE_ID);
    assert.equal(b.id, DEFAULT_WORKSPACE_ID);
    assert.equal(svc.list().filter((w) => w.id === DEFAULT_WORKSPACE_ID).length, 1);
    svc.close();
  });

  it("create: slug, уникальность, кириллица fallback", () => {
    const svc = makeService();
    const cafe = svc.create("Cafe 67");
    assert.equal(cafe.id, "cafe-67");
    assert.equal(cafe.slug, "cafe-67");
    const dup = svc.create("Cafe 67");
    assert.notEqual(dup.id, cafe.id);
    const ru = svc.create("Фирма Ромашка");
    assert.match(ru.id, /^workspace-[a-z0-9]{8}$/);
    svc.close();
  });

  it("bindChat/getByChat/listBindings + unbind", () => {
    const svc = makeService();
    const w = svc.create("A");
    svc.bindChat({ chatId: "-1001", workspaceId: w.id, chatTitle: "A1", chatType: "supergroup" });
    svc.bindChat({ chatId: "-1002", workspaceId: w.id, chatTitle: "A2" });
    assert.equal(svc.getByChat("-1001")?.id, w.id);
    assert.equal(svc.getBinding("-1001")?.chatTitle, "A1");
    assert.equal(svc.listBindings(w.id).length, 2);
    assert.equal(svc.unbindChat("-1002"), true);
    assert.equal(svc.getByChat("-1002"), undefined);
    assert.throws(() => svc.bindChat({ chatId: "-1003", workspaceId: "missing" }));
    svc.close();
  });

  it("migrateChats: существующие чаты → default, повторно 0", () => {
    const svc = makeService();
    const chats = [
      { chatId: "-1", title: "One", chatType: "group" },
      { chatId: "-2", title: "Two", chatType: "supergroup" },
    ];
    assert.equal(svc.migrateChats(chats), 2);
    assert.equal(svc.migrateChats(chats), 0);
    assert.equal(svc.getByChat("-1")?.id, DEFAULT_WORKSPACE_ID);
    assert.equal(svc.getBinding("-2")?.chatTitle, "Two");
    svc.close();
  });

  it("skills: undefined = legacy all; явный список фильтрует", () => {
    const svc = makeService();
    const w = svc.create("A");
    assert.equal(svc.enabledSkillIds(w.id), undefined);
    svc.setSkill(w.id, "cleaning-check", true);
    svc.setSkill(w.id, "expenses", false);
    assert.deepEqual(svc.enabledSkillIds(w.id), ["cleaning-check"]);
    assert.equal(svc.listSkills(w.id).length, 2);
    svc.close();
  });

  it("slugifyWorkspace: ascii и fallback", () => {
    assert.equal(slugifyWorkspace("Cafe 67"), "cafe-67");
    assert.match(slugifyWorkspace("Фирма"), /^workspace-/);
  });
});
