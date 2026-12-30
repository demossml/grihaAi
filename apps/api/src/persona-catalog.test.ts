import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500039";
const MASTER = Buffer.alloc(32, 89);

describe("G5-28 persona catalog", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";
  let spaceId = "";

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

  function makeRoom(title: string, targetTenant = tenantId, creator = ownerId, targetSpace = spaceId): string {
    const space = targetSpace || runtime.store.listSpacesForUser(targetTenant, creator)[0]!.id;
    return String(runtime.store.createRoom({ tenantId: targetTenant, spaceId: space, creatorId: creator, title, aiMode: "mention_only" }).id);
  }

  async function putProfile(roomId: string, body: Record<string, unknown>): Promise<Response> {
    return api(`/api/app/rooms/${encodeURIComponent(roomId)}/agent-profile`, {
      method: "PUT",
      body: JSON.stringify({ instructions: "", examples: [], ...body }),
    });
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-persona-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    spaceId = store.listSpacesForUser(tenantId, ownerId)[0]!.id;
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

  it("stores persona fields in agent profile", async () => {
    const room = makeRoom("Persona room");
    const res = await putProfile(room, {
      personaName: "Бариста",
      personaAvatar: "https://example.com/barista.png",
      personaColor: "#ff8800",
      personaIcon: "☕",
      personaPublic: true,
    });
    assert.equal(res.status, 200);
    const profile = ((await res.json()) as { profile: Record<string, unknown> }).profile;
    assert.equal(profile.personaName, "Бариста");
    assert.equal(profile.personaAvatar, "https://example.com/barista.png");
    assert.equal(profile.personaColor, "#ff8800");
    assert.equal(profile.personaIcon, "☕");
    assert.equal(profile.personaPublic, true);
    const fetched = await api(`/api/app/rooms/${encodeURIComponent(room)}/agent-profile`);
    assert.equal(fetched.status, 200);
    assert.equal(((await fetched.json()) as { profile: { personaName: string } }).profile.personaName, "Бариста");
  });

  it("validates color and avatar url", async () => {
    const room = makeRoom("Persona validation");
    const validEmoji = await putProfile(room, { personaName: "Эмодзи", personaAvatar: "☕", personaColor: "#00aaFF" });
    assert.equal(validEmoji.status, 200);
    const invalidAvatar = await putProfile(room, { personaAvatar: "ftp://not-allowed-host.example/very-long-path.png" });
    assert.equal(invalidAvatar.status, 400);
    const invalidColor = await putProfile(room, { personaColor: "#fff" });
    assert.equal(invalidColor.status, 400);
    assert.equal(((await invalidColor.json()) as { error?: string }).error, "validation_error");
  });

  it("lists tenant personas only", async () => {
    const roomA = makeRoom("Persona A");
    await putProfile(roomA, { personaName: "Персона А", personaColor: "#112233" });
    const roomB = makeRoom("Persona B");
    await putProfile(roomB, { personaName: "Персона Б", personaColor: "#445566" });
    const other = runtime.store.createUser({ tenantId: "tenant-other-persona", telegramId: "777500075", displayName: "Other", role: "owner" });
    const otherSpace = runtime.store.createSpace({ tenantId: "tenant-other-persona", ownerUserId: other.id, name: "Other space", kind: "business" });
    const foreignRoom = makeRoom("Foreign persona", "tenant-other-persona", other.id, otherSpace.id);
    runtime.store.upsertRoomAgentProfile({ roomId: foreignRoom, tenantId: "tenant-other-persona", instructions: "", examples: [], updatedBy: other.id, personaName: "Чужая персона" });
    const res = await api("/api/app/personas");
    assert.equal(res.status, 200);
    const names = ((await res.json()) as { personas: Array<{ name?: string }> }).personas.map((persona) => persona.name);
    assert.ok(names.includes("Персона А"));
    assert.ok(names.includes("Персона Б"));
    assert.equal(names.includes("Чужая персона"), false);
  });

  it("forbids invalid color", async () => {
    const room = makeRoom("Persona color");
    const res = await putProfile(room, { personaColor: "red" });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error?: string }).error, "validation_error");
  });
});
