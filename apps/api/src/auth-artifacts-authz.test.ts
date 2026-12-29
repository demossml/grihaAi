import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { requiredCapabilityForRequest } from "./app/auth/permissions.js";
import { APP_SESSION_COOKIE } from "./app/auth/middleware.js";

const OWNER = "777000444";
const MASTER = Buffer.alloc(32, 11);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let ownerCookie = "";

function cookieFrom(res: Response): string {
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}
function cookieHeader(token: string): string {
  return `${APP_SESSION_COOKIE}=${token}`;
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w4-auth02-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER },
  });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 200);
  ownerCookie = cookieFrom(login);
});

after(() => {
  store.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W4-01 AUTH-02 artifacts authz", () => {
  it("requires usage.read for artifacts/runs/action-center routes", () => {
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/artifacts"), "usage.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/artifacts/art_1"), "usage.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/runs"), "usage.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/runs/run_1"), "usage.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/action-center"), "usage.read");
  });

  it("denies viewer and member, hides artifacts of other users", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const viewer = store.createUser({ tenantId: owner.tenantId, telegramId: "777000445", displayName: "Viewer", role: "viewer" });
    const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "777000446", displayName: "Employee", role: "employee" });
    const viewerCookie = cookieHeader(store.createSession(viewer.id).token);
    const employeeCookie = cookieHeader(store.createSession(employee.id).token);
    const ownerArtifact = await runtime.kernel.artifacts.put({
      tenantId: owner.tenantId,
      ownerUserId: owner.id,
      kind: "test",
      mime: "text/plain",
      data: "owner secret artifact",
    });
    const employeeArtifact = await runtime.kernel.artifacts.put({
      tenantId: owner.tenantId,
      ownerUserId: employee.id,
      kind: "test",
      mime: "text/plain",
      data: "employee artifact",
    });

    for (const pathname of ["/api/app/artifacts", "/api/app/runs", "/api/app/action-center"]) {
      const denied = await app.request(pathname, { headers: { Cookie: viewerCookie } });
      assert.equal(denied.status, 403, `viewer must be denied ${pathname}`);
    }

    const list = await app.request("/api/app/artifacts", { headers: { Cookie: employeeCookie } });
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { artifacts: Array<{ id: string }> };
    assert.ok(listBody.artifacts.some((item) => item.id === employeeArtifact.id));
    assert.equal(listBody.artifacts.some((item) => item.id === ownerArtifact.id), false, "employee must not see another user's artifact");

    const foreign = await app.request(`/api/app/artifacts/${ownerArtifact.id}`, { headers: { Cookie: employeeCookie } });
    assert.equal(foreign.status, 404);
    const own = await app.request(`/api/app/artifacts/${employeeArtifact.id}`, { headers: { Cookie: employeeCookie } });
    assert.equal(own.status, 200);

    const ownerList = await app.request("/api/app/artifacts", { headers: { Cookie: ownerCookie } });
    const ownerBody = (await ownerList.json()) as { artifacts: Array<{ id: string }> };
    assert.ok(ownerBody.artifacts.some((item) => item.id === ownerArtifact.id));
  });
});
