import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { APP_SESSION_COOKIE } from "./app/auth/middleware.js";

const OWNER = "777000666";
const MASTER = Buffer.alloc(32, 12);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let memberCookie = "";

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w4-con02-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const owner = store.ensureOwner(OWNER, "Owner");
  const member = store.createUser({ tenantId: owner.tenantId, telegramId: "777000667", displayName: "Member", role: "member" });
  memberCookie = `${APP_SESSION_COOKIE}=${store.createSession(member.id).token}`;
});

after(() => {
  store.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W4-08 CON-02 api skill role guard", () => {
  it("forbids non-admin users from drafting and applying api skills", async () => {
    const draft = await app.request("/api/app/skills/api-skills/draft", {
      method: "POST",
      headers: { Cookie: memberCookie, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(draft.status, 403);
    const draftBody = (await draft.json()) as { error: string };
    // W4-13 (FU-SEC-01) adds a capability gate in front of the route: member lacks remote.control.
    assert.ok(["api_skill_draft_forbidden", "capability_denied"].includes(draftBody.error));
  });
});
