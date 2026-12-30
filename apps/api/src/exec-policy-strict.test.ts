import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500023";
const MASTER = Buffer.alloc(32, 73);

describe("G5-15 exec allowlist and strict policy explain", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";

  async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  async function createSet(name: string, document: Record<string, unknown>): Promise<string> {
    const res = await api("/api/app/policy/exec-policy/sets", { method: "POST", body: JSON.stringify({ name, document }) });
    assert.equal(res.status, 201);
    return (((await res.json()) as { set: { id: string } }).set.id);
  }

  async function clearSets(): Promise<void> {
    const res = await api("/api/app/policy/exec-policy/sets");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { sets: Array<{ id: string }> };
    for (const set of body.sets) {
      const del = await api(`/api/app/policy/exec-policy/sets/${encodeURIComponent(set.id)}`, { method: "DELETE" });
      assert.equal(del.status, 200);
    }
  }

  async function check(command: string): Promise<{ decision: string; reasons: string[] }> {
    const res = await api("/api/app/policy/exec-policy/check", { method: "POST", body: JSON.stringify({ command, includeAnalyzer: false }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { evaluation: { decision: string; reasons: string[] } };
    return body.evaluation;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-policy-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    store.ensureOwner(OWNER, "Owner");
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("allows commands in allowlist", async () => {
    await clearSets();
    await createSet("allowlist", { version: 1, allow: ["git status"], ask: "on-miss" });
    const result = await check("git status --short");
    assert.equal(result.decision, "allow");
  });

  it("asks when not in allowlist and ask=on-miss", async () => {
    await clearSets();
    await createSet("allowlist-on-miss", { version: 1, allow: ["git status"], ask: "on-miss" });
    const result = await check("npm test");
    assert.equal(result.decision, "prompt");
  });

  it("always asks when ask=always", async () => {
    await clearSets();
    await createSet("ask-always", { version: 1, allow: ["git status"], ask: "always" });
    const result = await check("git status");
    assert.equal(result.decision, "prompt");
  });

  it("stricter policy wins on conflict", async () => {
    await clearSets();
    await createSet("allow-conflict", { version: 1, allow: ["git status"], ask: "on-miss" });
    await createSet("deny-conflict", { version: 1, rules: [{ pattern: ["git", "status"], decision: "forbidden" }], defaultDecision: "allow" });
    const result = await check("git status");
    assert.equal(result.decision, "forbidden");
  });

  it("explain returns reasons without secrets", async () => {
    await clearSets();
    await createSet("explain-policy", { version: 1, allow: ["git status"], ask: "on-miss" });
    const res = await api(`/api/app/policy/explain?sessionId=sess-1&tool=host_exec&command=${encodeURIComponent("git status --short")}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; decision: string; reasons: Array<{ rule: string; source: string; effect: string }>; hints: unknown[] };
    assert.equal(body.ok, true);
    assert.equal(body.decision, "allow");
    assert.ok(Array.isArray(body.reasons) && body.reasons.length > 0);
    assert.ok(body.reasons.every((reason) => typeof reason.rule === "string" && typeof reason.source === "string" && typeof reason.effect === "string"));
    assert.deepEqual(body.hints, []);
    const missing = await api("/api/app/policy/explain?command=git%20status");
    assert.equal(missing.status, 400);
    assert.equal(JSON.stringify(body).includes("sk-"), false);
  });
});
