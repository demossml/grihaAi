import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveActorId } from "../../.pi/extensions/users-acl/index.js";
import { setSessionContext } from "../../.pi/extensions/user-rules/context.js";
import { UsersService } from "../../src/services/UsersService.js";

const fakeCtx = (sessionId: string) => ({ sessionManager: { getSessionId: () => sessionId } }) as never;

describe("W4-14 FU-A-02 users-acl default deny", () => {
  it("denies users tool calls when the session has no context", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "users-acl-"));
    try {
      const svc = new UsersService(path.join(dir, "users.json"), { aclMode: "closed" });
      const actor = resolveActorId(fakeCtx("sess-without-context"));
      assert.equal(actor, "");
      assert.equal(await svc.canManage(actor), false);
      assert.equal(resolveActorId(fakeCtx("sess-without-context"), { actorKind: "operator" }), "owner");

      setSessionContext("sess-tg", { chatId: "-100", userId: "42" });
      assert.equal(resolveActorId(fakeCtx("sess-tg")), "42");
      setSessionContext("sess-tg", undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
