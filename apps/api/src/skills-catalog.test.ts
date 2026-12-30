import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500041";
const MASTER = Buffer.alloc(32, 91);

describe("G5-30 skills catalog", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let tenantId = "";
  let ownerId = "";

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

  function addSkill(targetTenant: string, name: string, createdBy: string): void {
    runtime.store.upsertCliSkillVersion({
      tenantId: targetTenant,
      skillName: name,
      version: "1.0.0",
      scopeType: "tenant",
      scopeId: "",
      displayName: `Skill ${name}`,
      manifestJson: JSON.stringify({ schema_version: 2, name, display_name: `Skill ${name}`, version: "1.0.0", base_url: "https://api.example.com", auth: { type: "bearer", secret_ref: "secret:X" }, risk: "read_only", operations: [] }),
      toolYaml: `name: ${name}\n`,
      skillMd: `# ${name}`,
      packageDir: "/tmp/none",
      entrypoint: "main.ts",
      contentHash: `hash-${name}`,
      status: "active",
      createdBy,
    });
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-skills-catalog-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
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

  it("lists installed skills", async () => {
    addSkill(tenantId, "installed-one", ownerId);
    const res = await api("/api/app/skills/catalog");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; skills: Array<{ name: string; version: string; status: string; source: string; description?: string }> };
    assert.equal(body.ok, true);
    const skill = body.skills.find((item) => item.name === "installed-one");
    assert.ok(skill);
    assert.equal(skill?.version, "1.0.0");
    assert.equal(skill?.status, "active");
    assert.equal(skill?.source, "explicit");
    assert.equal(skill?.description, "Skill installed-one");
  });

  it("is tenant-scoped", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-catalog", telegramId: "777500074", displayName: "Other", role: "owner" });
    addSkill("tenant-other-catalog", "foreign-skill", other.id);
    addSkill(tenantId, "own-skill", ownerId);
    const res = await api("/api/app/skills/catalog");
    const names = ((await res.json()) as { skills: Array<{ name: string }> }).skills.map((item) => item.name);
    assert.ok(names.includes("own-skill"));
    assert.equal(names.includes("foreign-skill"), false);
  });

  it("never installs anything", async () => {
    const count = runtime.store.listAllCliSkillRows(tenantId).length;
    const res = await api("/api/app/skills/catalog");
    assert.equal(res.status, 200);
    await api("/api/app/skills/catalog");
    assert.equal(runtime.store.listAllCliSkillRows(tenantId).length, count);
    assert.equal(runtime.store.listAllCliSkillRows("tenant-other-catalog").length, 1);
  });
});
