import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./index.js";

describe("listTasks room visibility (STR-3)", () => {
  it("room tasks are visible to every member with room access", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000555", "Owner");
      const barista = store.createUser({ tenantId: owner.tenantId, displayName: "Barista", role: "employee" });
      const outsider = store.createUser({ tenantId: owner.tenantId, displayName: "Outsider", role: "employee" });
      const space = store.ensureDefaultSpaceForTenant(owner.tenantId);
      assert.ok(space, "у тенанта должно быть дефолтное пространство");
      // createUser auto-joins every tenant user to the default space; remove outsider so they are truly outside it.
      store.removeSpaceMember({ spaceId: space!.id, tenantId: owner.tenantId, actorId: owner.id, userId: outsider.id });
      store.addSpaceMember({ spaceId: space!.id, tenantId: owner.tenantId, userId: barista.id, role: "member", addedBy: owner.id });
      const room = store.createRoom({
        tenantId: owner.tenantId,
        spaceId: space!.id,
        creatorId: owner.id,
        title: "Смена",
        visibility: "space",
        memberIds: [barista.id],
      });
      store.createTask({ tenantId: owner.tenantId, userId: barista.id, title: "Задача от бариста", conversationId: room.id });

      assert.equal(store.listTasks(owner.tenantId, owner.id).some((t) => t.title === "Задача от бариста"), true, "владелец должен видеть задачу комнаты");
      assert.equal(store.listTasks(owner.tenantId, outsider.id).some((t) => t.title === "Задача от бариста"), false, "посторонний не должен видеть задачу комнаты");
      assert.equal(store.listTasks(owner.tenantId, barista.id).some((t) => t.title === "Задача от бариста"), true);
    } finally {
      store.close();
    }
  });
});
