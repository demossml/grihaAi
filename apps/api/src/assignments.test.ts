import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 14);

describe("employee assignments and scoped capabilities", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";

  async function request(pathname: string, cookie: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: { Cookie: cookie, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-assignments-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("invites an employee with limited capabilities and scoped assignments", async () => {
    const inviteRes = await request("/api/app/invites", ownerCookie, {
      method: "POST",
      body: JSON.stringify({ role: "employee", ttlHours: 24 }),
    });
    assert.equal(inviteRes.status, 201);
    const inviteBody: unknown = await inviteRes.json();
    assert.ok(inviteBody && typeof inviteBody === "object" && "invite" in inviteBody && inviteBody.invite && typeof inviteBody.invite === "object" && "code" in inviteBody.invite && typeof inviteBody.invite.code === "string");
    const claimRes = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: inviteBody.invite.code, displayName: "Employee" }),
    });
    assert.equal(claimRes.status, 200);
    const employeeCookie = claimRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    const claimBody: unknown = await claimRes.json();
    assert.ok(claimBody && typeof claimBody === "object" && "user" in claimBody && claimBody.user && typeof claimBody.user === "object" && "id" in claimBody.user && typeof claimBody.user.id === "string" && "role" in claimBody.user && claimBody.user.role === "employee");
    const employeeId = claimBody.user.id;

    const me = await request("/api/app/me", employeeCookie);
    const meBody: unknown = await me.json();
    assert.ok(meBody && typeof meBody === "object" && "capabilities" in meBody && Array.isArray(meBody.capabilities));
    assert.ok(meBody.capabilities.includes("chat"));
    assert.equal(meBody.capabilities.includes("providers.manage"), false);

    const createRes = await request("/api/app/assignments", ownerCookie, {
      method: "POST",
      body: JSON.stringify({
        assigneeUserId: employeeId,
        title: "Подготовить отчёт",
        instructions: "Собери список задач и покажи краткий отчёт.",
        allowedTools: ["task_list", "memory_search"],
      }),
    });
    assert.equal(createRes.status, 201);
    const createBody: unknown = await createRes.json();
    assert.ok(createBody && typeof createBody === "object" && "assignment" in createBody && createBody.assignment && typeof createBody.assignment === "object" && "id" in createBody.assignment && typeof createBody.assignment.id === "string");
    const assignmentId = createBody.assignment.id;

    const mine = await request("/api/app/assignments/mine", employeeCookie);
    assert.equal(mine.status, 200);
    const mineBody: unknown = await mine.json();
    assert.ok(mineBody && typeof mineBody === "object" && "assignments" in mineBody && Array.isArray(mineBody.assignments));
    assert.equal(mineBody.assignments.length, 1);

    const forbiddenCreate = await request("/api/app/assignments", employeeCookie, {
      method: "POST",
      body: JSON.stringify({ assigneeUserId: employeeId, title: "Нельзя", instructions: "Нельзя" }),
    });
    assert.equal(forbiddenCreate.status, 403);

    const eventRes = await request(`/api/app/assignments/${assignmentId}/events`, employeeCookie, {
      method: "POST",
      body: JSON.stringify({ type: "progress", payload: { text: "Сделал половину" } }),
    });
    assert.equal(eventRes.status, 201);
    const eventsRes = await request(`/api/app/assignments/${assignmentId}/events`, ownerCookie);
    const eventsBody: unknown = await eventsRes.json();
    assert.ok(eventsBody && typeof eventsBody === "object" && "events" in eventsBody && Array.isArray(eventsBody.events));
    assert.ok(eventsBody.events.some((event: unknown) => event && typeof event === "object" && "type" in event && event.type === "progress"));

    const employee = store.getUser(employeeId);
    assert.ok(employee);
    const conv = store.createConversation({ tenantId: employee.tenantId, userId: employee.id, channel: "pwa" });
    const turn = store.createTurn({ conversationId: conv.id, userId: employee.id, tenantId: employee.tenantId, channel: "pwa", idempotencyKey: "employee-turn" });
    const ctx = buildDialogueContext({ store, turn: turn.turn, user: employee, userMessage: "Что мне делать?", requestedMode: "agent" });
    assert.ok(ctx.messages.some((m) => m.role === "system" && m.content.includes("Активные поручения")));

    const denyRes = await request(`/api/app/members/${employeeId}`, ownerCookie, {
      method: "PATCH",
      body: JSON.stringify({ capabilities: [{ capability: "assignments.read", effect: "deny" }] }),
    });
    assert.equal(denyRes.status, 200);
    const denied = await request("/api/app/assignments/mine", employeeCookie);
    assert.equal(denied.status, 403);
  });
});
