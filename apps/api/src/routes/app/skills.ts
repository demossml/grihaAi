import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { actionHash } from "@griha/secretary-core";
import { createHttpToolClientFromEnv, type HttpSecretResolver, type HttpToolClient } from "@griha/http-client";
import { AppSecretError, type AppSecretVault } from "@griha/secretary-data";
import {
  ApiSkillValidationError,
  buildOperationRequest,
  executeApiSkillOperation,
  generateApiSkillPackage,
  getWorkspaceSkillsRoot,
  parseToolManifest,
  readApiSkillPackageFromDir,
  sanitizeCapturedCall,
  suggestUpdateProposal,
  toolManifestYaml,
  validateApiSkillManifest,
  writeApiSkillPackage,
  type CapturedApiCall,
  type ApiSkillManifest,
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
import { createCliSkillRoutes } from "./cli-skills.js";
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
  workspaceSkillsRoot?: string;
  secretVault?: AppSecretVault;
  httpClient?: HttpToolClient;
  /** Self-authored CLI skills root (tests/isolated installs). */
  cliSkillsRoot?: string;
  cliSkillsArtifactsRoot?: string;
  cliSkillManager?: import("../../app/cli-skills/manager.js").CliSkillManager;
}

export function createSkillRoutes(store: SecretaryStore, options: SkillRoutesOptions = {}): Hono {
  const app = new Hono();

  app.get("/catalog", (c) => {
    try {
      const user = appUser(c);
      const skills = store.listCliSkills(user.tenantId).map((row) => ({
        name: String(row.skill_name ?? ""),
        version: String(row.version ?? ""),
        status: String(row.status ?? ""),
        source: String(row.source_type ?? "explicit"),
        ...(row.display_name ? { description: String(row.display_name) } : {}),
      }));
      return c.json({ ok: true, skills });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.route(
    "/cli-skills",
    createCliSkillRoutes(store, {
      ...(options.secretVault ? { secretVault: options.secretVault } : {}),
      ...(options.httpClient ? { httpClient: options.httpClient } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.cliSkillsRoot ? { root: options.cliSkillsRoot } : {}),
      ...(options.cliSkillsArtifactsRoot ? { artifactsRoot: options.cliSkillsArtifactsRoot } : {}),
      ...(options.cliSkillManager ? { manager: options.cliSkillManager } : {}),
    }),
  );
  const workspaceSkillsRoot = options.workspaceSkillsRoot ?? getWorkspaceSkillsRoot();
  const httpClient = options.httpClient ?? createHttpToolClientFromEnv();
  const nowDate = () => (options.now ? options.now() : new Date());
  const apiSkillCache = new Map<string, { expiresAt: number; result: { ok: boolean; status?: number; body?: unknown; error?: string; errorCode?: string; durationMs: number; cached?: boolean } }>();
  // apply/rollback меняет активную версию навыка — старые ответы из кэша недействительны.
  const invalidateApiSkillCache = (skillName: string): void => {
    const needle = `::${skillName}:`;
    for (const key of [...apiSkillCache.keys()]) {
      if (key.includes(needle)) apiSkillCache.delete(key);
    }
  };
  const capturedCalls = (input: Record<string, unknown>, user: { id: string; tenantId: string }): CapturedApiCall[] => {
    const turnId = typeof input.turnId === "string" ? input.turnId.trim() : "";
    if (turnId) {
      const rows = store.listApiSkillCaptures(turnId, user.tenantId, user.id, 50);
      const parsed: CapturedApiCall[] = [];
      for (const row of rows) {
        try {
          const call = JSON.parse(String(row.call_json ?? "{}")) as unknown;
          if (call && typeof call === "object" && !Array.isArray(call)) parsed.push(call as CapturedApiCall);
        } catch {
          // Ignore a corrupt capture row instead of failing the whole draft.
        }
      }
      return parsed;
    }
    return Array.isArray(input.calls) ? input.calls.filter((call): call is CapturedApiCall => Boolean(call) && typeof call === "object" && !Array.isArray(call)) : [];
  };

  const apiSkillError = (error: unknown) => {
    if (error instanceof ApiSkillValidationError) return appErrorResponse(new AppError(400, error.code, { message: error.message }));
    return appErrorResponse(error);
  };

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
          ...(() => {
            try {
              const apiPackage = readApiSkillPackageFromDir(path.dirname(skill.path));
              if (!apiPackage) return {};
              return {
                api: {
                  risk: apiPackage.manifest.risk,
                  schemaVersion: apiPackage.manifest.schema_version,
                  operations: apiPackage.manifest.operations.map((op) => ({ id: op.id, method: op.method, path: op.path, risk: op.risk ?? "read_only" })),
                },
              };
            } catch {
              return {};
            }
          })(),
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

  app.get("/api-skills", async (c) => {
    try {
      const user = appUser(c);
      const active = store.listApiSkillProposals(undefined, user.tenantId);
      return c.json({
        ok: true,
        proposals: active.map((row) => ({
          proposalId: row.proposal_id,
          skillName: row.skill_name,
          kind: row.kind,
          version: row.version,
          reason: row.reason,
          status: row.status,
          createdBy: row.created_by,
          createdAt: row.created_at,
        })),
      });
    } catch (error) {
      return apiSkillError(error);
    }
  });

  app.post("/api-skills/draft", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "api_skill_draft_forbidden");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const calls = capturedCalls(body, user);
      if (calls.length === 0) throw new AppError(400, "no_captured_calls");
      const version = typeof body.version === "string" && body.version.trim() ? body.version.trim() : "0.1.0";
      const pkg = generateApiSkillPackage({
        calls: calls.map(sanitizeCapturedCall),
        ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
        ...(typeof body.displayName === "string" && body.displayName.trim() ? { displayName: body.displayName.trim() } : {}),
        ...(typeof body.secretRef === "string" && body.secretRef.trim() ? { secretRef: body.secretRef.trim() } : {}),
        version,
        ...(options.now ? { now: options.now } : {}),
      });
      const existing = store.getActiveApiSkillVersion(pkg.manifest.name);
      const proposalId = `asp_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const draft = { version, manifest: pkg.manifest, files: pkg.files, tests: pkg.tests, warnings: pkg.warnings };
      store.createApiSkillProposal({
        proposalId,
        tenantId: user.tenantId,
        skillName: pkg.manifest.name,
        kind: existing ? "update" : "new",
        version,
        draft: draft as unknown as Record<string, unknown>,
        reason: "captured_api_calls",
        createdBy: user.id,
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "api_skill.draft.created",
        targetType: "api_skill",
        targetId: pkg.manifest.name,
        meta: { proposalId, version, risk: pkg.manifest.risk, operations: pkg.manifest.operations.length, warnings: pkg.warnings.length },
      });
      return c.json({
        ok: true,
        proposal: {
          proposalId,
          skillName: pkg.manifest.name,
          version,
          kind: existing ? "update" : "new",
          status: "pending",
          approvalRequired: pkg.manifest.risk !== "read_only",
          manifest: pkg.manifest,
          files: Object.keys(pkg.files),
          warnings: pkg.warnings,
          tests: pkg.tests.length,
        },
      }, 201);
    } catch (error) {
      return apiSkillError(error);
    }
  });

  app.post("/api-skills/approvals", async (c) => {
    try {
      const user = appUser(c);
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const action = typeof body.action === "string" ? body.action : "";
      let toolName = "";
      let payload: Record<string, unknown> = {};
      if (action === "apply") {
        const proposalId = typeof body.proposalId === "string" ? body.proposalId.trim() : "";
        const proposal = proposalId ? store.getApiSkillProposal(proposalId) : null;
        if (!proposal || (proposal.tenant_id && String(proposal.tenant_id) !== user.tenantId)) throw new AppError(404, "api_skill_proposal_not_found");
        toolName = "api_skill_apply";
        payload = { proposalId, skillName: String(proposal.skill_name), version: String(proposal.version) };
      } else if (action === "run") {
        const skillName = typeof body.skillName === "string" ? body.skillName.trim() : "";
        const operationId = typeof body.operationId === "string" ? body.operationId.trim() : "";
        const input = body.input && typeof body.input === "object" && !Array.isArray(body.input) ? body.input as Record<string, unknown> : {};
        const active = skillName ? store.getActiveApiSkillVersion(skillName) : null;
        if (!active) throw new AppError(404, "api_skill_not_found");
        if (!operationId) throw new AppError(400, "validation_error");
        toolName = "api_skill_run";
        payload = { skillName, version: String(active.version), operationId, input };
      } else {
        throw new AppError(400, "validation_error");
      }
      const expires = new Date(nowDate().getTime() + 10 * 60_000).toISOString();
      const approval = store.createApproval({
        tenantId: user.tenantId,
        userId: user.id,
        toolName,
        actionHash: skillRouteActionHash(toolName, payload),
        argsRedacted: payload,
        risk: "high",
        expiresAt: expires,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "api_skill.approval.request", targetType: "approval", targetId: approval.id, meta: { action, ...payload } });
      return c.json({ ok: true, approval }, 201);
    } catch (error) {
      return apiSkillError(error);
    }
  });

  app.get("/:name/api", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const active = store.getActiveApiSkillVersion(name);
      const versions = store.listApiSkillVersions(name);
      const proposals = store.listApiSkillProposals(name, user.tenantId);
      const runs = store.listApiSkillRuns(name, 50, user.tenantId);
      let manifest: ApiSkillManifest | null = null;
      if (active) manifest = parseToolManifest(String(active.tool_yaml ?? ""));
      return c.json({ ok: true, skill: name, active: active ? { version: active.version, contentHash: active.content_hash, manifest } : null, versions, proposals, runs });
    } catch (error) {
      return apiSkillError(error);
    }
  });

  app.post("/:name/proposals", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const active = store.getActiveApiSkillVersion(name);
      if (!active) throw new AppError(404, "api_skill_not_found");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const calls = capturedCalls(body, user);
      if (calls.length === 0) throw new AppError(400, "no_captured_calls");
      const manifest = parseToolManifest(String(active.tool_yaml ?? ""));
      const suggestion = suggestUpdateProposal(manifest, calls.map(sanitizeCapturedCall), {
        calls: calls.map(sanitizeCapturedCall),
        name,
        displayName: manifest.display_name,
        version: String(active.version ?? "0.1.0"),
        ...(manifest.auth?.secret_ref ? { secretRef: manifest.auth.secret_ref } : {}),
        ...(options.now ? { now: options.now } : {}),
      });
      if (!suggestion.changed) return c.json({ ok: true, changed: false, reason: suggestion.reason });
      const proposalId = `asp_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const draft = { version: suggestion.version, manifest: suggestion.manifest, files: suggestion.files, tests: suggestion.tests, warnings: [] };
      store.createApiSkillProposal({
        proposalId,
        tenantId: user.tenantId,
        skillName: name,
        kind: "update",
        version: suggestion.version,
        draft: draft as unknown as Record<string, unknown>,
        reason: suggestion.reason,
        createdBy: user.id,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "api_skill.update.proposed", targetType: "api_skill", targetId: name, meta: { proposalId, version: suggestion.version, reason: suggestion.reason } });
      return c.json({ ok: true, changed: true, proposal: { proposalId, skillName: name, version: suggestion.version, status: "pending", approvalRequired: suggestion.manifest.risk !== "read_only", manifest: suggestion.manifest } }, 201);
    } catch (error) {
      return apiSkillError(error);
    }
  });

  app.post("/:name/proposals/:proposalId/apply", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const proposalId = c.req.param("proposalId");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const proposal = store.getApiSkillProposal(proposalId);
      if (!proposal || String(proposal.skill_name) !== name || (proposal.tenant_id && String(proposal.tenant_id) !== user.tenantId)) throw new AppError(404, "api_skill_proposal_not_found");
      if (String(proposal.status) !== "pending") throw new AppError(409, "api_skill_proposal_not_pending");
      const draft = JSON.parse(String(proposal.draft_json ?? "{}")) as { version?: string; manifest?: ApiSkillManifest; files?: Record<string, string> };
      if (!draft.manifest || !draft.files) throw new AppError(400, "api_skill_draft_invalid");
      validateApiSkillManifest(draft.manifest);
      const version = String(proposal.version ?? draft.version ?? "0.1.0");
      const existingSkills = discoverSkillsSync();
      if (existingSkills.some((skill) => skill.name === name && skill.trustTier === "bundled")) {
        throw new AppError(400, "skill_name_conflict");
      }
      if (existingSkills.some((skill) => skill.name === name && skill.autoCreated !== true)) {
        throw new AppError(409, "skill_name_conflict");
      }
      if (draft.manifest.risk !== "read_only") {
        consumeSkillRouteApproval(store, user, body.approvalId, "api_skill_apply", { proposalId, skillName: name, version });
      } else if (user.role !== "owner" && user.role !== "admin") {
        // read-only API-скилл попадает в общий каталог и промпты всем пользователям тенанта,
        // поэтому активировать его может только owner/admin.
        throw new AppError(403, "api_skill_apply_forbidden");
      }
      writeApiSkillPackage(workspaceSkillsRoot, name, draft.files);
      const contentHash = createHash("sha256").update(Object.entries(draft.files).sort(([a], [b]) => a.localeCompare(b)).map(([file, content]) => `${file}\0${content}`).join("\n")).digest("hex");
      store.upsertApiSkillVersion({
        skillName: name,
        version,
        contentHash,
        toolYaml: draft.files["tool.yaml"] ?? toolManifestYaml(draft.manifest),
        skillMd: draft.files["SKILL.md"] ?? "",
        casesJson: draft.files["tests/cases.json"] ?? "{}",
        status: "active",
        createdBy: user.id,
      });
      store.activateApiSkillVersion(name, version);
      store.updateApiSkillProposalStatus(proposalId, "applied", typeof body.approvalId === "string" ? body.approvalId : undefined);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "api_skill.applied", targetType: "api_skill", targetId: name, meta: { proposalId, version, risk: draft.manifest.risk } });
      invalidateApiSkillCache(name);
      return c.json({ ok: true, skill: { name, version, risk: draft.manifest.risk, contentHash } });
    } catch (error) {
      return apiSkillError(error);
    }
  });

  app.post("/:name/rollback", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "api_skill_rollback_forbidden");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const version = typeof body.version === "string" ? body.version.trim() : "";
      const target = version ? store.getApiSkillVersion(name, version) : null;
      if (!target) throw new AppError(404, "api_skill_version_not_found");
      writeApiSkillPackage(workspaceSkillsRoot, name, {
        "SKILL.md": String(target.skill_md ?? ""),
        "tool.yaml": String(target.tool_yaml ?? ""),
        "tests/cases.json": String(target.cases_json ?? "{}"),
      });
      store.activateApiSkillVersion(name, version);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "api_skill.rollback", targetType: "api_skill", targetId: name, meta: { version } });
      invalidateApiSkillCache(name);
      return c.json({ ok: true, skill: { name, version, active: true } });
    } catch (error) {
      return apiSkillError(error);
    }
  });

  app.post("/:name/operations/:operationId/run", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const operationId = c.req.param("operationId");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const input = body.input && typeof body.input === "object" && !Array.isArray(body.input) ? body.input as Record<string, unknown> : {};
      const active = store.getActiveApiSkillVersion(name);
      if (!active) throw new AppError(404, "api_skill_not_found");
      const manifest = parseToolManifest(String(active.tool_yaml ?? ""));
      const operation = buildOperationRequest(manifest, operationId, input).operation;
      const version = String(active.version ?? "0.1.0");
      if (operation.risk === "write" || operation.method !== "GET" && operation.method !== "HEAD") {
        consumeSkillRouteApproval(store, user, body.approvalId, "api_skill_run", { skillName: name, version, operationId, input });
      }
      const conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
      const conversation = conversationId ? store.getConversation(conversationId) : null;
      if (conversation && conversation.tenantId !== user.tenantId) throw new AppError(404, "conversation_not_found");
      const secretResolver: HttpSecretResolver = (ref, context) => {
        if (conversation?.kind === "group") throw new Error("secret_not_allowed");
        if (!options.secretVault) throw new Error("secret_vault_unavailable");
        if (!ref.startsWith("secret:")) return null;
        try {
          const meta = options.secretVault.metadata({ tenantId: user.tenantId, userId: user.id, ref });
          if (meta?.usageMode === "single_use") {
            return options.secretVault.claimForRequest({ tenantId: user.tenantId, userId: user.id, ref, targetHost: context.targetHost }).value;
          }
          return options.secretVault.resolveRef({ tenantId: user.tenantId, userId: user.id, ref, targetHost: context.targetHost });
        } catch (error) {
          if (error instanceof AppSecretError) throw new Error(error.code);
          throw error;
        }
      };
      const startedAt = nowDate().getTime();
      const result = await executeApiSkillOperation(manifest, operationId, input, {
        request: async (request) => {
          const auth = request.auth
            ? {
                type: manifest.auth?.placement === "header" ? "header" as const : "bearer" as const,
                secretRef: request.auth.secret_ref,
                ...(manifest.auth?.header ? { header: manifest.auth.header } : {}),
              }
            : undefined;
          const response = await httpClient.request({
            url: request.url,
            method: request.method,
            ...(request.headers ? { headers: request.headers } : {}),
            ...(request.query ? { query: request.query } : {}),
            ...(request.json !== undefined ? { json: request.json } : {}),
            ...(auth ? { auth } : {}),
            ...(request.timeoutMs ? { timeoutMs: request.timeoutMs } : {}),
            ...(request.maxBytes ? { maxBytes: request.maxBytes } : {}),
            ...(request.responseFormat ? { responseFormat: request.responseFormat } : {}),
          }, { secretResolver });
          return { status: response.status, statusText: response.statusText, headers: response.headers, body: response.body, durationMs: response.durationMs };
        },
        cache: apiSkillCache,
        cacheScope: `${user.tenantId}:${user.id}`,
        now: () => nowDate().getTime(),
      });
      const runId = `asr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      store.recordApiSkillRun({
        runId,
        tenantId: user.tenantId,
        skillName: name,
        version,
        operationId,
        status: result.ok ? "ok" : "failed",
        ...(result.status !== undefined ? { httpStatus: result.status } : {}),
        latencyMs: result.durationMs || (nowDate().getTime() - startedAt),
        ...(result.errorCode ? { errorCode: result.errorCode } : {}),
        createdBy: user.id,
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "api_skill.run",
        targetType: "api_skill",
        targetId: name,
        meta: { operationId, version, ok: result.ok, status: result.status, errorCode: result.errorCode, cached: result.cached === true },
      });
      return c.json({ ok: result.ok, runId, skill: name, version, operationId, result });
    } catch (error) {
      return apiSkillError(error);
    }
  });

  return app;
}
