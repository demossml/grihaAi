import { Hono } from "hono";
import path from "node:path";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { hasCapability } from "@griha/secretary-core";
import { normalizeSandboxPolicy, resolveBackend, SandboxPolicyError, type SandboxPolicy } from "@griha/runtime";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const PolicySchema = z.object({
  version: z.literal(1).optional(),
  mode: z.enum(["read_only", "workspace_write", "host"]),
  workspaceRoots: z.array(z.string().min(1)).min(1),
  readOnlyPaths: z.array(z.string()).optional(),
  writablePaths: z.array(z.string()).optional(),
  network: z.object({ mode: z.enum(["deny", "allowlist"]), allowHosts: z.array(z.string()).optional() }),
  envAllowlist: z.array(z.string()).optional(),
  credentialDenyPaths: z.array(z.string()).optional(),
  limits: z.object({
    wallMs: z.number().int().positive(),
    cpuMs: z.number().int().positive().optional(),
    memoryMb: z.number().int().positive(),
    pids: z.number().int().positive(),
    maxOutputBytes: z.number().int().positive(),
  }),
});

const ProfileSchema = z.object({
  name: z.string().trim().min(1).max(120),
  policy: PolicySchema,
  enabled: z.boolean().optional(),
});

const InstanceSchema = z.object({
  profileId: z.string().min(1).max(120),
  workspaceId: z.string().max(120).optional(),
  conversationId: z.string().max(120).optional(),
  workDir: z.string().min(1).max(1000),
  backend: z.enum(["host", "bwrap", "seatbelt", "container"]).optional(),
});

function requireRuntimeManager(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "runtime.manage")) throw new AppError(403, "capability_denied", { capability: "runtime.manage" });
}

function parsePolicy(raw: z.infer<typeof PolicySchema>): SandboxPolicy {
  try {
    return normalizeSandboxPolicy({ ...raw, version: 1 });
  } catch (error) {
    if (error instanceof SandboxPolicyError) throw new AppError(400, "sandbox_policy_invalid", { code: error.code, message: error.message });
    throw error;
  }
}

export function createRuntimeRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/profiles", (c) => {
    try {
      const user = appUser(c);
      requireRuntimeManager(user);
      return c.json({ ok: true, profiles: store.listRuntimeProfiles(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/profiles", async (c) => {
    try {
      const user = appUser(c);
      requireRuntimeManager(user);
      const parsed = ProfileSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const policy = parsePolicy(parsed.data.policy);
      const profile = store.upsertRuntimeProfile({
        tenantId: user.tenantId,
        userId: user.id,
        name: parsed.data.name,
        policy: policy as unknown as Record<string, unknown>,
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "runtime.profile.upsert", targetType: "runtime_profile", targetId: profile.id, meta: { name: profile.name, mode: policy.mode, enabled: profile.enabled } });
      return c.json({ ok: true, profile }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/profiles/:id", (c) => {
    try {
      const user = appUser(c);
      requireRuntimeManager(user);
      const removed = store.deleteRuntimeProfile(c.req.param("id"), user.tenantId);
      if (!removed) throw new AppError(404, "runtime_profile_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "runtime.profile.delete", targetType: "runtime_profile", targetId: c.req.param("id") });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/instances", async (c) => {
    try {
      const user = appUser(c);
      requireRuntimeManager(user);
      const parsed = InstanceSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const profile = store.getRuntimeProfile(parsed.data.profileId, user.tenantId);
      if (!profile || !profile.enabled) throw new AppError(404, "runtime_profile_not_found");
      const policy = parsePolicy({ ...profile.policy, version: 1 } as z.infer<typeof PolicySchema>);
      if (!path.isAbsolute(parsed.data.workDir)) throw new AppError(400, "sandbox_policy_invalid", { field: "workDir" });
      const workDir = path.resolve(parsed.data.workDir);
      const insideRoots = policy.workspaceRoots.some((root) => workDir === path.resolve(root) || workDir.startsWith(`${path.resolve(root)}${path.sep}`));
      if (!insideRoots) throw new AppError(400, "sandbox_policy_invalid", { field: "workDir", reason: "workdir_outside_workspace_roots" });
      let backend;
      try {
        backend = resolveBackend({
          policy,
          ...(parsed.data.backend ? { backend: parsed.data.backend } : {}),
          binaryPath: "true",
          argv: [],
          cwd: parsed.data.workDir,
          env: process.env,
          allowHostFallback: policy.mode === "host",
        });
      } catch (error) {
        throw new AppError(400, "sandbox_unavailable", { message: error instanceof Error ? error.message : "sandbox_unavailable" });
      }
      const instance = store.createRuntimeInstance({
        tenantId: user.tenantId,
        userId: user.id,
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
        ...(parsed.data.workspaceId ? { workspaceId: parsed.data.workspaceId } : {}),
        profileId: profile.id,
        backend,
        workDir: parsed.data.workDir,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "runtime.instance.create", targetType: "runtime_instance", targetId: instance.id, meta: { backend, profileId: profile.id } });
      return c.json({ ok: true, instance }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/instances/:id", (c) => {
    try {
      const user = appUser(c);
      requireRuntimeManager(user);
      const instance = store.getRuntimeInstance(c.req.param("id"), user.tenantId);
      if (!instance) throw new AppError(404, "runtime_instance_not_found");
      return c.json({ ok: true, instance });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/instances/:id/release", (c) => {
    try {
      const user = appUser(c);
      requireRuntimeManager(user);
      const released = store.releaseRuntimeInstance(c.req.param("id"), user.tenantId);
      if (!released) throw new AppError(404, "runtime_instance_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "runtime.instance.release", targetType: "runtime_instance", targetId: c.req.param("id") });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/violations", (c) => {
    try {
      const user = appUser(c);
      requireRuntimeManager(user);
      const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? "100") || 100));
      return c.json({ ok: true, violations: store.listSandboxViolations(user.tenantId, limit) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
