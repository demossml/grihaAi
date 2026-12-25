import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { MockTtsProvider, type TtsProvider, type TtsRequest, type TtsResult } from "@griha/tts";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000999";
const MASTER = Buffer.alloc(32, 13);
const SHA = "b".repeat(40);

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(512);
  header.write(name.slice(0, 100), 0, "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write("0", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

function tarGz(files: Record<string, string>): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    chunks.push(tarHeader(name, data.length), data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

class RecordingTts implements TtsProvider {
  readonly id = "recording";
  readonly defaultVoice = "alloy";
  readonly requests: TtsRequest[] = [];
  healthCheck() {
    return { ok: true };
  }
  availableVoices(): string[] {
    return ["alloy", "nova"];
  }
  async synthesize(req: TtsRequest): Promise<TtsResult> {
    this.requests.push(req);
    return new MockTtsProvider().synthesize(req);
  }
}

describe("OpenJarvis adoption features", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let tts: RecordingTts;
  const oldSkillsRoot = process.env.GRIHA_SKILLS_USER_ROOT;

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-oj-features-"));
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_SKILLS_USER_ROOT = path.join(home, "skills");
    const tarball = tarGz({
      [`repo-${SHA}/skills/demo/SKILL.md`]: "---\nname: demo\ndescription: Demo skill\nrequired_capabilities: [tools:read]\n---\n# Demo\n",
      [`repo-${SHA}/skills/demo/scripts/run.sh`]: "#!/bin/sh\necho hi\n",
    });
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/commits/")) return new Response(JSON.stringify({ sha: SHA }), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("codeload.github.com")) return new Response(new Uint8Array(tarball), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    tts = new RecordingTts();
    runtime = createSecretaryRuntime({
      store,
      fetchImpl,
      tts,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    fs.rmSync(home, { recursive: true, force: true });
    if (oldSkillsRoot === undefined) delete process.env.GRIHA_SKILLS_USER_ROOT;
    else process.env.GRIHA_SKILLS_USER_ROOT = oldSkillsRoot;
  });

  async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, { ...init, headers: { Cookie: cookie, ...(init.headers ?? {}) } });
  }

  it("imports a GitHub skill through approval and gates scripts", async () => {
    const preview = await authed("/api/app/skills/import/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "github", repo: "owner/repo", path: "skills/demo", ref: "main" }),
    });
    assert.equal(preview.status, 201);
    const previewBody = (await preview.json()) as { plan: { planId: string; planHash: string; name: string; trustTier: string; scripts: string[] } };
    assert.equal(previewBody.plan.name, "demo");
    assert.equal(previewBody.plan.trustTier, "unreviewed");
    assert.deepEqual(previewBody.plan.scripts, ["scripts/run.sh"]);

    const approvalRes = await authed("/api/app/skills/import/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planId: previewBody.plan.planId, planHash: previewBody.plan.planHash, allowScripts: false }),
    });
    assert.equal(approvalRes.status, 201);
    const approval = ((await approvalRes.json()) as { approval: { id: string } }).approval;
    const decide = await authed(`/api/app/approvals/${approval.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(decide.status, 200);

    const apply = await authed("/api/app/skills/import/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planId: previewBody.plan.planId, planHash: previewBody.plan.planHash, allowScripts: false, approvalId: approval.id }),
    });
    assert.equal(apply.status, 200);
    assert.equal(fs.existsSync(path.join(home, "skills", "imported", "owner__repo", "demo", "scripts")), false);
    const list = (await (await authed("/api/app/skills")).json()) as { skills: Array<{ name: string; enabled: boolean; trustTier?: string }> };
    const demo = list.skills.find((skill) => skill.name === "demo");
    assert.equal(demo?.trustTier, "unreviewed");
    assert.equal(demo?.enabled, false);

    const del = await authed("/api/app/skills/demo", { method: "DELETE" });
    assert.equal(del.status, 200);
    const afterList = (await (await authed("/api/app/skills")).json()) as { skills: Array<{ name: string }> };
    assert.equal(afterList.skills.some((skill) => skill.name === "demo"), false);
  });

  it("serves TTS health and persists per-user voice preference", async () => {
    const health = await authed("/api/app/voice/tts/health");
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as { available: boolean; voices: string[]; defaultVoice: string };
    assert.equal(healthBody.available, true);
    assert.deepEqual(healthBody.voices, ["alloy", "nova"]);
    assert.equal(healthBody.defaultVoice, "alloy");

    const bad = await authed("/api/app/voice/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voice: "unknown" }) });
    assert.equal(bad.status, 400);
    const saved = await authed("/api/app/voice/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voice: "nova", speed: 1.2 }) });
    assert.equal(saved.status, 200);
    const ttsRes = await authed("/api/app/voice/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Привет", format: "mp3" }) });
    assert.equal(ttsRes.status, 200);
    assert.equal(tts.requests.at(-1)?.voice, "nova");
    assert.equal(tts.requests.at(-1)?.speed, 1.2);
  });

  it("stores turn feedback and exposes observability summary", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "personal" });
    const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "feature-feedback" }).turn;
    const feedback = await authed(`/api/app/chat/turns/${turn.id}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 1, note: "good" }),
    });
    assert.equal(feedback.status, 200);
    const summary = await authed("/api/app/observability/summary");
    assert.equal(summary.status, 200);
    const body = (await summary.json()) as { summary: { feedback: { count: number; positive: number } } };
    assert.equal(body.summary.feedback.count, 1);
    assert.equal(body.summary.feedback.positive, 1);
  });

  it("exposes token efficiency cache metrics for the current user", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    store.recordUsage({
      tenantId: owner.tenantId,
      userId: owner.id,
      model: "deepseek-v4-pro",
      inputTokens: 10_000,
      cacheHitTokens: 8_000,
      cacheMissTokens: 2_000,
      outputTokens: 500,
      costUsd: 0.01,
      mode: "agent",
      toolCalls: 1,
      toolResultBytes: 1200,
    });
    const res = await authed("/api/app/usage/efficiency");
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      efficiency: { inputTokens: number; cacheHitTokens: number; uncachedInputTokens: number; cacheHitRate: number; toolCalls: number };
    };
    assert.ok(body.efficiency.inputTokens >= 10_000);
    assert.ok(body.efficiency.cacheHitTokens >= 8_000);
    assert.ok(body.efficiency.uncachedInputTokens >= 2_000);
    assert.ok(body.efficiency.cacheHitRate > 0);
    assert.ok(body.efficiency.toolCalls >= 1);
  });

  it("scopes skill enablement to a space", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
    const before = await authed(`/api/app/skills?spaceId=${encodeURIComponent(space.id)}`);
    assert.equal(before.status, 200);
    const beforeBody = (await before.json()) as { skills: Array<{ name: string; spaceEnabled?: boolean }> };
    const httpSkill = beforeBody.skills.find((skill) => skill.name === "http-client");
    assert.ok(httpSkill);
    assert.equal(httpSkill.spaceEnabled, undefined);

    const toggle = await authed("/api/app/skills/http-client/space", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId: space.id, enabled: false }),
    });
    assert.equal(toggle.status, 200);
    assert.equal(store.listSpaceSkillSettings(space.id)["http-client"], false);

    const after = await authed(`/api/app/skills?spaceId=${encodeURIComponent(space.id)}`);
    const afterBody = (await after.json()) as { skills: Array<{ name: string; spaceEnabled?: boolean }> };
    assert.equal(afterBody.skills.find((skill) => skill.name === "http-client")?.spaceEnabled, false);
    const audit = store.listAudit({ tenantId: owner.tenantId, action: "skill.space.toggle", limit: 10 });
    assert.ok(audit.some((entry) => entry.targetId === "http-client" && entry.meta?.spaceId === space.id));
  });

  it("lists curated skill packs and applies them to a space", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;

    const packsRes = await authed(`/api/app/skills/packs?spaceId=${encodeURIComponent(space.id)}`);
    assert.equal(packsRes.status, 200);
    const packsBody = (await packsRes.json()) as {
      spaceId: string;
      spaceSettings: Record<string, boolean>;
      packs: Array<{ id: string; name: string; skills: string[]; missing?: string[] }>;
    };
    assert.equal(packsBody.spaceId, space.id);
    const finance = packsBody.packs.find((pack) => pack.id === "finance");
    assert.ok(finance);
    assert.ok(finance.skills.includes("financial-report"));
    assert.equal(finance.missing, undefined);

    const unknown = await authed("/api/app/skills/packs/nope/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId: space.id, enabled: false }),
    });
    assert.equal(unknown.status, 404);
    assert.equal(((await unknown.json()) as { error: string }).error, "skill_pack_not_found");

    const invalid = await authed("/api/app/skills/packs/finance/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(invalid.status, 400);

    const disable = await authed("/api/app/skills/packs/finance/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId: space.id, enabled: false }),
    });
    assert.equal(disable.status, 200);
    const disableBody = (await disable.json()) as { pack: { skills: string[] }; enabled: boolean };
    assert.equal(disableBody.enabled, false);
    assert.ok(disableBody.pack.skills.includes("financial-report"));
    const disabledSettings = store.listSpaceSkillSettings(space.id);
    assert.equal(disabledSettings["expenses"], false);
    assert.equal(disabledSettings["financial-report"], false);

    const enable = await authed("/api/app/skills/packs/finance/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId: space.id, enabled: true }),
    });
    assert.equal(enable.status, 200);
    assert.equal(store.listSpaceSkillSettings(space.id)["financial-report"], true);

    const member = store.createUser({ tenantId: owner.tenantId, displayName: "Pack member", role: "employee" });
    store.addSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, userId: member.id, role: "member", addedBy: owner.id });
    const session = store.createSession(member.id);
    const forbidden = await app.request("/api/app/skills/packs/finance/apply", {
      method: "POST",
      headers: { Cookie: `griha_app_session=${session.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId: space.id, enabled: false }),
    });
    assert.equal(forbidden.status, 403);
    assert.equal(((await forbidden.json()) as { error: string }).error, "space_manage_forbidden");

    const audit = store.listAudit({ tenantId: owner.tenantId, action: "skill.pack.apply", limit: 10 });
    assert.ok(audit.some((entry) => entry.targetId === "finance" && entry.meta?.spaceId === space.id && entry.meta?.enabled === true));
  });

  it("rejects room/space mismatch in the skills query", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
    const otherSpace = store.createSpace({ tenantId: owner.tenantId, ownerUserId: owner.id, name: "Other space", kind: "other" });
    const otherRoom = store.createRoom({ tenantId: owner.tenantId, spaceId: otherSpace.id, creatorId: owner.id, title: "Other room", visibility: "members" });
    const res = await authed(`/api/app/skills?spaceId=${encodeURIComponent(space.id)}&roomId=${encodeURIComponent(otherRoom.id)}`);
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: string }).error, "room_space_mismatch");
  });

  it("scopes skill enablement to a room and records the room policy", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
    const room = store.createRoom({
      tenantId: owner.tenantId,
      spaceId: space.id,
      creatorId: owner.id,
      title: "Room skill policy",
      visibility: "space",
    });
    const query = `spaceId=${encodeURIComponent(space.id)}&roomId=${encodeURIComponent(room.id)}`;
    const before = await authed(`/api/app/skills?${query}`);
    assert.equal(before.status, 200);
    const beforeBody = (await before.json()) as { skills: Array<{ name: string; roomEnabled?: boolean }> };
    assert.equal(beforeBody.skills.find((skill) => skill.name === "http-client")?.roomEnabled, undefined);

    const toggle = await authed("/api/app/skills/http-client/room", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomId: room.id, enabled: false }),
    });
    assert.equal(toggle.status, 200);
    assert.equal(store.listRoomSkillSettings(room.id)["http-client"], false);

    const after = await authed(`/api/app/skills?${query}`);
    const afterBody = (await after.json()) as { skills: Array<{ name: string; roomEnabled?: boolean }> };
    assert.equal(afterBody.skills.find((skill) => skill.name === "http-client")?.roomEnabled, false);
    const audit = store.listAudit({ tenantId: owner.tenantId, action: "skill.room.toggle", limit: 10 });
    assert.ok(audit.some((entry) => entry.targetId === "http-client" && entry.meta?.roomId === room.id));
  });

  it("verifies audit chain and produces data-boundary report", async () => {
    const verify = await authed("/api/app/security/audit/verify");
    assert.equal(verify.status, 200);
    const verifyBody = (await verify.json()) as { ok: boolean; checked: number };
    assert.equal(verifyBody.ok, true);
    assert.ok(verifyBody.checked > 0);
    const report = await authed("/api/app/security/data-boundary");
    assert.equal(report.status, 200);
    const body = (await report.json()) as { report: { schemaVersion: number; findings: unknown[] } };
    assert.equal(body.report.schemaVersion, 1);
    assert.ok(Array.isArray(body.report.findings));
  });
});
