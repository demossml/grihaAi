import { Hono } from "hono";
import { z } from "zod";
import { actionHash } from "@griha/secretary-core";
import {
  SkillImportError,
  applySkillImportPlan,
  discoverSkills,
  discoverSkillsSync,
  getImportedSkillsRoot,
  getSkillPack,
  listSkillPacks,
  previewGitHubSkill,
  removeImportedSkillDir,
  type SkillImportPlan,
} from "@griha/skills";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { assertRoomAccess, assertSpaceAccess } from "../../app/room-access.js";

const PreviewSchema = z.object({
  source: z.literal("github").default("github"),
  repo: z.string().min(3),
  path: z.string().min(1),
  ref: z.string().min(1).optional(),
});

const PackApplySchema = z.object({
  spaceId: z.string().trim().min(1),
  enabled: z.boolean(),
});

function requireOwner(user: { role: string }): void {
  if (user.role !== "owner") throw new AppError(403, "owner_only");
}

function importAllowed(): boolean {
  return process.env.GRIHA_SKILLS_IMPORT !== "0";
}

export function skillRouteActionHash(tool: string, payload: Record<string, unknown>): string {
  return actionHash({ scope: "skill_route", tool, payload });
}

function publicPlan(plan: SkillImportPlan): Record<string, unknown> {
  return {
    planId: plan.planId,
    source: plan.source,
    repo: plan.repo,
    ...(plan.ref ? { ref: plan.ref } : {}),
    commit: plan.commit,
    path: plan.path,
    name: plan.name,
    ...(plan.version ? { version: plan.version } : {}),
    description: plan.description,
    ...(plan.license ? { license: plan.license } : {}),
    ...(plan.compatibility ? { compatibility: plan.compatibility } : {}),
    manifestHash: plan.manifestHash,
    planHash: plan.planHash,
    trustTier: plan.trustTier,
    files: plan.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    scripts: plan.scripts,
    requiredCapabilities: plan.requiredCapabilities,
    allowedTools: plan.allowedTools,
    warnings: plan.warnings,
    expiresAt: plan.expiresAt,
  };
}

function consumeSkillRouteApproval(
  store: SecretaryStore,
  user: { id: string; tenantId: string },
  approvalId: unknown,
  requiredTool: string,
  payload: Record<string, unknown>,
): void {
  const id = typeof approvalId === "string" ? approvalId.trim() : "";
  if (!id) throw new AppError(403, "approval_required");
  const approval = store.getApproval(id);
  if (!approval || approval.userId !== user.id || approval.tenantId !== user.tenantId) throw new AppError(403, "approval_invalid");
  if (approval.toolName !== requiredTool) throw new AppError(403, "approval_tool_mismatch");
  if (approval.status !== "approved") throw new AppError(403, "approval_required");
  const expected = skillRouteActionHash(requiredTool, payload);
  if (approval.actionHash !== expected) throw new AppError(403, "approval_payload_mismatch");
  if (!store.consumeApproval(id, expected)) throw new AppError(403, "approval_required");
}

export interface SkillRoutesOptions {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** Override imported skills root (tests/isolated installs). */
  skillsRoot?: string;
}

export function createSkillRoutes(store: SecretaryStore, options: SkillRoutesOptions = {}): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.query("spaceId")?.trim() || undefined;
      const roomId = c.req.query("roomId")?.trim() || undefined;
      if (spaceId) assertSpaceAccess(store, user, spaceId, "read");
      if (roomId) assertRoomAccess(store, user, roomId, "read");
      if (spaceId && roomId) {
        const room = store.getRoom(roomId, user.tenantId);
        if (!room || room.spaceId !== spaceId) throw new AppError(400, "room_space_mismatch");
      }
      const skills = await discoverSkills();
      const settings = store.listSkillSettings(user.id);
      const spaceSettings = spaceId ? store.listSpaceSkillSettings(spaceId) : {};
      const roomSettings = roomId ? store.listRoomSkillSettings(roomId) : {};
      return c.json({
        ok: true,
        ...(spaceId ? { spaceId, spaceSettings } : {}),
        ...(roomId ? { roomId, roomSettings } : {}),
        skills: skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
          enabled: settings[skill.name] ?? (skill.trustTier === "unreviewed" ? false : true),
          ...(spaceId ? { spaceEnabled: spaceSettings[skill.name] } : {}),
          ...(roomId ? { roomEnabled: roomSettings[skill.name] } : {}),
          ...(skill.version ? { version: skill.version } : {}),
          ...(skill.tags?.length ? { tags: skill.tags } : {}),
          ...(skill.commands?.length ? { commands: skill.commands } : {}),
          ...(skill.autoCreated ? { autoCreated: true } : {}),
          ...(skill.trustTier ? { trustTier: skill.trustTier } : {}),
          ...(skill.license ? { license: skill.license } : {}),
          ...(skill.compatibility ? { compatibility: skill.compatibility } : {}),
          ...(skill.requiredCapabilities?.length ? { requiredCapabilities: skill.requiredCapabilities } : {}),
          ...(skill.allowedTools?.length ? { allowedTools: skill.allowedTools } : {}),
          ...(skill.scripts?.length ? { scripts: skill.scripts } : {}),
          ...(skill.provenance ? { provenance: skill.provenance } : {}),
        })),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/packs", async (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.query("spaceId")?.trim() || undefined;
      let spaceSettings: Record<string, boolean> | undefined;
      if (spaceId) {
        assertSpaceAccess(store, user, spaceId, "read");
        spaceSettings = store.listSpaceSkillSettings(spaceId);
      }
      const available = new Set((await discoverSkills()).map((skill) => skill.name));
      return c.json({
        ok: true,
        ...(spaceId ? { spaceId, spaceSettings } : {}),
        packs: listSkillPacks().map((pack) => {
          const skills = pack.skills.filter((name) => available.has(name));
          const missing = pack.skills.filter((name) => !available.has(name));
          return { ...pack, skills, ...(missing.length ? { missing } : {}) };
        }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/packs/:packId/apply", async (c) => {
    try {
      const user = appUser(c);
      const pack = getSkillPack(c.req.param("packId"));
      if (!pack) throw new AppError(404, "skill_pack_not_found");
      const parsed = PackApplySchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      assertSpaceAccess(store, user, parsed.data.spaceId, "manage");
      const available = new Set((await discoverSkills()).map((skill) => skill.name));
      const skills = pack.skills.filter((name) => available.has(name));
      const missing = pack.skills.filter((name) => !available.has(name));
      if (skills.length === 0) throw new AppError(409, "skill_pack_unavailable");
      store.setSpaceSkillsEnabled(
        parsed.data.spaceId,
        skills.map((name) => ({ name, enabled: parsed.data.enabled })),
        user.id,
      );
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.pack.apply",
        targetType: "skill_pack",
        targetId: pack.id,
        meta: { spaceId: parsed.data.spaceId, enabled: parsed.data.enabled, skills, ...(missing.length ? { missing } : {}) },
      });
      return c.json({
        ok: true,
        pack: { id: pack.id, skills, ...(missing.length ? { missing } : {}) },
        spaceId: parsed.data.spaceId,
        enabled: parsed.data.enabled,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/import/preview", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      if (!importAllowed()) throw new AppError(403, "skill_import_disabled");
      const parsed = PreviewSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const plan = await previewGitHubSkill({
        source: parsed.data.source,
        repo: parsed.data.repo,
        path: parsed.data.path,
        ...(parsed.data.ref ? { ref: parsed.data.ref } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.now ? { now: options.now } : {}),
      });
      if (discoverSkillsSync().some((skill) => skill.name === plan.name && skill.trustTier === "bundled")) {
        throw new AppError(400, "skill_name_conflict");
      }
      store.expireSkillImportPlans();
      store.createSkillImportPlan({
        id: plan.planId,
        tenantId: user.tenantId,
        userId: user.id,
        source: plan.source,
        repo: plan.repo,
        ...(plan.ref ? { ref: plan.ref } : {}),
        commitSha: plan.commit,
        path: plan.path,
        name: plan.name,
        manifestHash: plan.manifestHash,
        planHash: plan.planHash,
        planJson: plan as unknown as Record<string, unknown>,
        expiresAt: plan.expiresAt,
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.import.preview",
        targetType: "skill",
        targetId: plan.name,
        meta: { planId: plan.planId, repo: plan.repo, commit: plan.commit, scripts: plan.scripts.length },
      });
      return c.json({ ok: true, plan: publicPlan(plan) }, 201);
    } catch (error) {
      if (error instanceof SkillImportError) {
        return appErrorResponse(new AppError(error.status ?? 400, error.code, { message: error.message }));
      }
      return appErrorResponse(error);
    }
  });

  app.post("/import/approvals", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      if (!importAllowed()) throw new AppError(403, "skill_import_disabled");
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const planId = typeof body?.planId === "string" ? body.planId.trim() : "";
      const planHash = typeof body?.planHash === "string" ? body.planHash.trim() : "";
      const allowScripts = body?.allowScripts === true;
      if (!planId || !planHash) throw new AppError(400, "validation_error");
      const record = store.getSkillImportPlan(planId, user.tenantId, user.id);
      if (!record || record.status !== "prepared") throw new AppError(404, "skill_plan_not_found");
      if (record.expiresAt && Date.parse(record.expiresAt) <= (options.now ? options.now() : new Date()).getTime()) throw new AppError(410, "skill_plan_expired");
      if (record.planHash !== planHash) throw new AppError(409, "skill_plan_mismatch");
      const payload = { planId, planHash, allowScripts };
      const now = options.now ? options.now() : new Date();
      const approval = store.createApproval({
        tenantId: user.tenantId,
        userId: user.id,
        toolName: "skill_import_apply",
        actionHash: skillRouteActionHash("skill_import_apply", payload),
        argsRedacted: payload,
        risk: "high",
        expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.import.approval.request",
        targetType: "approval",
        targetId: approval.id,
        meta: { planId, allowScripts },
      });
      return c.json({ ok: true, approval }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/import/apply", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      if (!importAllowed()) throw new AppError(403, "skill_import_disabled");
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const planId = typeof body?.planId === "string" ? body.planId.trim() : "";
      const planHash = typeof body?.planHash === "string" ? body.planHash.trim() : "";
      const allowScripts = body?.allowScripts === true;
      if (!planId || !planHash) throw new AppError(400, "validation_error");
      const record = store.getSkillImportPlan(planId, user.tenantId, user.id);
      if (!record || record.status !== "prepared") throw new AppError(404, "skill_plan_not_found");
      if (record.expiresAt && Date.parse(record.expiresAt) <= (options.now ? options.now() : new Date()).getTime()) throw new AppError(410, "skill_plan_expired");
      if (record.planHash !== planHash) throw new AppError(409, "skill_plan_mismatch");
      const payload = { planId, planHash, allowScripts };
      consumeSkillRouteApproval(store, user, body?.approvalId, "skill_import_apply", payload);
      const plan = record.planJson as unknown as SkillImportPlan;
      const bundled = discoverSkillsSync().some((skill) => skill.name === plan.name && skill.trustTier === "bundled");
      if (bundled) throw new AppError(400, "skill_name_conflict");
      const applied = applySkillImportPlan({
        plan,
        allowScripts,
        root: options.skillsRoot ?? getImportedSkillsRoot(),
        importedBy: user.id,
        ...(options.now ? { now: options.now } : {}),
      });
      store.upsertSkillRegistry({
        name: plan.name,
        source: "github",
        repo: plan.repo,
        ...(plan.commit ? { commitSha: plan.commit } : {}),
        path: plan.path,
        trustTier: plan.trustTier,
        manifestHash: plan.manifestHash,
        ...(plan.license ? { license: plan.license } : {}),
        requiredCapabilities: plan.requiredCapabilities,
        allowedTools: plan.allowedTools,
        scripts: allowScripts ? plan.scripts : [],
        installedBy: user.id,
      });
      store.markSkillImportPlan(planId, "applied");
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.import.apply",
        targetType: "skill",
        targetId: plan.name,
        meta: { planId, repo: plan.repo, commit: plan.commit, allowScripts, path: applied.targetPath },
      });
      return c.json({ ok: true, skill: { name: plan.name, trustTier: plan.trustTier, scripts: allowScripts ? plan.scripts : [] } });
    } catch (error) {
      if (error instanceof SkillImportError) {
        return appErrorResponse(new AppError(error.status ?? 400, error.code, { message: error.message }));
      }
      return appErrorResponse(error);
    }
  });

  app.patch("/:name/room", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const roomId = typeof body?.roomId === "string" ? body.roomId.trim() : "";
      const enabled = body?.enabled;
      if (!roomId || typeof enabled !== "boolean") throw new AppError(400, "validation_error");
      assertRoomAccess(store, user, roomId, "manage_room");
      const skills = await discoverSkills();
      if (!skills.some((skill) => skill.name === name)) throw new AppError(404, "skill_not_found");
      store.setRoomSkillEnabled(roomId, name, enabled, user.id);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.room.toggle",
        targetType: "skill",
        targetId: name,
        meta: { roomId, enabled },
      });
      return c.json({ ok: true, skill: { name, roomId, enabled } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:name/space", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const spaceId = typeof body?.spaceId === "string" ? body.spaceId.trim() : "";
      const enabled = body?.enabled;
      if (!spaceId || typeof enabled !== "boolean") throw new AppError(400, "validation_error");
      assertSpaceAccess(store, user, spaceId, "manage");
      const skills = await discoverSkills();
      if (!skills.some((skill) => skill.name === name)) throw new AppError(404, "skill_not_found");
      store.setSpaceSkillEnabled(spaceId, name, enabled, user.id);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.space.toggle",
        targetType: "skill",
        targetId: name,
        meta: { spaceId, enabled },
      });
      return c.json({ ok: true, skill: { name, spaceId, enabled } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:name", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const skills = await discoverSkills();
      if (!skills.some((skill) => skill.name === name)) throw new AppError(404, "skill_not_found");
      const body: unknown = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean") {
        throw new AppError(400, "enabled_boolean_required");
      }
      store.setSkillEnabled(user.id, name, body.enabled);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.toggle",
        targetType: "skill",
        targetId: name,
        meta: { enabled: body.enabled },
      });
      return c.json({ ok: true, skill: { name, enabled: body.enabled } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:name", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const name = c.req.param("name");
      const skills = await discoverSkills();
      const skill = skills.find((item) => item.name === name);
      if (!skill) throw new AppError(404, "skill_not_found");
      if (skill.trustTier === "bundled") throw new AppError(403, "skill_bundled_readonly");
      removeImportedSkillDir(name, options.skillsRoot ?? getImportedSkillsRoot());
      store.deleteSkillRegistry(name);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.remove",
        targetType: "skill",
        targetId: name,
        meta: { trustTier: skill.trustTier ?? "unknown" },
      });
      return c.json({ ok: true, removed: name });
    } catch (error) {
      if (error instanceof SkillImportError) {
        return appErrorResponse(new AppError(error.status ?? 400, error.code, { message: error.message }));
      }
      return appErrorResponse(error);
    }
  });

  return app;
}
