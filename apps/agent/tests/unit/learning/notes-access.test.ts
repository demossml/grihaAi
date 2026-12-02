/**
 * Удаление «залипших» заметок: только owner/admin, с поиском по префиксу id.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ClientNote } from "../../../src/types/index.js";
import {
  deleteOwnerNote,
  type NotesAccessDeps,
} from "../../../src/services/learning/notes-access.js";

function note(id: string, content: string): ClientNote {
  return {
    id,
    userId: "owner",
    content,
    category: "fact" as ClientNote["category"],
    createdAt: "2026-05-12T00:00:00.000Z",
    updatedAt: "2026-05-12T00:00:00.000Z",
  };
}

function deps(list: ClientNote[], canManage = true): NotesAccessDeps & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    canManage: async (id: string) => canManage && id === "owner",
    listOwnerNotes: async () => list,
    deleteNote: async (id: string) => {
      deleted.push(id);
    },
  };
}

describe("deleteOwnerNote", () => {
  it("owner удаляет заметку по префиксу id", async () => {
    const d = deps([note("abcdef12-3456", "ремонт кофейни")]);
    const res = await deleteOwnerNote({ userId: "owner", noteId: "abcdef12" }, d);
    assert.equal(res.ok, true);
    assert.deepEqual(d.deleted, ["abcdef12-3456"]);
  });

  it("member получает deny, ничего не удаляется", async () => {
    const d = deps([note("n1", "x")], false);
    const res = await deleteOwnerNote({ userId: "barista", noteId: "n1" }, d);
    assert.equal(res.reason, "forbidden");
    assert.deepEqual(d.deleted, []);
  });

  it("без пользователя — deny", async () => {
    const res = await deleteOwnerNote({ noteId: "n1" }, deps([note("n1", "x")]));
    assert.equal(res.reason, "no-user");
  });

  it("пустой id / ненайденная заметка — invalid/not-found", async () => {
    const d = deps([note("n1", "x")]);
    assert.equal((await deleteOwnerNote({ userId: "owner", noteId: "  " }, d)).reason, "invalid");
    assert.equal((await deleteOwnerNote({ userId: "owner", noteId: "zzz" }, d)).reason, "not-found");
    assert.deepEqual(d.deleted, []);
  });
});
