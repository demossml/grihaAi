import { createHash } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { hasCapability } from "@griha/secretary-core";
import { policyChecksum, ExecPolicyValidationError, type ExecPolicyDocument } from "@griha/policy";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { evaluateStrictPolicy, parseStrictPolicyDocument, type StrictExecPolicyDocument } from "../../app/exec-policy/strict.js";

const PolicySetSchema = z.object({
  name: z.string().trim().min(1).max(120),
  document: z.unknown(),
  scopeType: z.enum(["tenant", "user", "room", "workspace"]).optional(),
  scopeId: z.string().max(120).optional(),
  enabled: z.boolean().optional(),
});

const CheckSchema = z.object({
  command: z.string().max(8000).optional(),
  argv: z.array(z.string().max(4000)).max(400).optional(),
  includeAnalyzer: z.boolean().optional(),
}).refine((value) => value.command !== undefined || value.argv !== undefined, { message: "command_or_argv_required" });

const CachePolicySchema = z.object({
  providerKind: z.string().trim().min(1).max(80),
  modelPattern: z.string().trim().max(200).optional(),
  policy: z.object({
    mode: z.enum(["none", "breakpoints", "auto"]),
    breakpoints: z.array(z.enum(["system", "tools", "history"])).optional(),
    keepaliveMs: z.number().int().min(0).max(60_000).optional(),
    cacheControl: z.boolean().optional(),
  }),
  enabled: z.boolean().optional(),
});

function requirePolicyManage(user: { role: string; tenantId: string; id: string; }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "policy.manage")) throw new AppError(403, "capability_denied", { capability: "policy.manage" });
}

function parseStoredDocument(rulesJson: string): StrictExecPolicyDocument {
  try {
    const parsed = JSON.parse(rulesJson) as unknown;
    return parseStrictPolicyDocument(parsed).document;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof ExecPolicyValidationError) {
      throw new AppError(400, "exec_policy_invalid", { message: error.message });
    }
    throw error;
  }
}

export function createPolicyRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/exec-policy/sets", (c) => {
    try {
      const user = appUser(c);
      requirePolicyManage(user);
      return c.json({ ok: true, sets: store.listExecPolicySets(user.tenantId, { includeDisabled: true }) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/exec-policy/sets", async (c) => {
    try {
      const user = appUser(c);
      requirePolicyManage(user);
      const parsed = PolicySetSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      let normalized;
      try {
        normalized = parseStrictPolicyDocument(parsed.data.document);
      } catch (error) {
        if (error instanceof ExecPolicyValidationError || (error instanceof Error && (error.message.startsWith("exec_policy_") || error.message === "policy document must be an object"))) {
          throw new AppError(400, "exec_policy_invalid", { message: error.message });
        }
        throw error;
      }
      const set = store.upsertExecPolicySet({
        tenantId: user.tenantId,
        userId: user.id,
        name: parsed.data.name,
        ...(parsed.data.scopeType ? { scopeType: parsed.data.scopeType } : {}),
        ...(parsed.data.scopeId ? { scopeId: parsed.data.scopeId } : {}),
        rulesJson: JSON.stringify(normalized.document),
        checksum: normalized.checksum,
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "policy.set.upsert", targetType: "exec_policy", targetId: set.id, meta: { name: set.name, version: set.version, checksum: set.checksum } });
      return c.json({ ok: true, set }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/exec-policy/sets/:id", (c) => {
    try {
      const user = appUser(c);
      requirePolicyManage(user);
      const removed = store.deleteExecPolicySet(c.req.param("id"), user.tenantId);
      if (!removed) throw new AppError(404, "exec_policy_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "policy.set.delete", targetType: "exec_policy", targetId: c.req.param("id") });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/exec-policy/evaluations", (c) => {
    try {
      const user = appUser(c);
      requirePolicyManage(user);
      const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? "100") || 100));
      return c.json({ ok: true, evaluations: store.listExecPolicyEvaluations(user.tenantId, limit) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/exec-policy/check", async (c) => {
    try {
      const user = appUser(c);
      requirePolicyManage(user);
      const parsed = CheckSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const sets = store.listExecPolicySets(user.tenantId).map((set) => ({
        id: set.id,
        name: String(set.name ?? ""),
        ...(set.scopeType ? { scopeType: String(set.scopeType) } : {}),
        ...(set.scopeId ? { scopeId: String(set.scopeId) } : {}),
        document: parseStoredDocument(set.rulesJson),
      }));
      const strict = evaluateStrictPolicy({
        ...(parsed.data.command !== undefined ? { command: parsed.data.command } : {}),
        ...(parsed.data.argv !== undefined ? { argv: parsed.data.argv } : {}),
        policySets: sets,
        ...(parsed.data.includeAnalyzer !== undefined ? { includeAnalyzer: parsed.data.includeAnalyzer } : {}),
      });
      const evaluation = {
        ...strict.base,
        decision: strict.decision,
        reasons: [...new Set([...strict.base.reasons, ...strict.reasons.map((item) => `${item.rule}: ${item.effect}`)])],
      };
      return c.json({ ok: true, evaluation });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/explain", (c) => {
    try {
      const user = appUser(c);
      const sessionId = (c.req.query("sessionId") ?? "").trim();
      if (!sessionId) throw new AppError(400, "validation_error");
      const command = c.req.query("command");
      if (!command || !command.trim()) throw new AppError(400, "validation_error");
      const sets = store.listExecPolicySets(user.tenantId).map((set) => ({
        id: set.id,
        name: String(set.name ?? ""),
        ...(set.scopeType ? { scopeType: String(set.scopeType) } : {}),
        ...(set.scopeId ? { scopeId: String(set.scopeId) } : {}),
        document: parseStoredDocument(set.rulesJson),
      }));
      const strict = evaluateStrictPolicy({ command, policySets: sets });
      return c.json({ ok: true, decision: strict.httpDecision, reasons: strict.reasons, hints: [] });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/cache-policies", (c) => {
    try {
      const user = appUser(c);
      requirePolicyManage(user);
      return c.json({ ok: true, policies: store.listProviderCachePolicies(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/cache-policies", async (c) => {
    try {
      const user = appUser(c);
      requirePolicyManage(user);
      const parsed = CachePolicySchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const result = store.upsertProviderCachePolicy({
        tenantId: user.tenantId,
        providerKind: parsed.data.providerKind,
        ...(parsed.data.modelPattern ? { modelPattern: parsed.data.modelPattern } : {}),
        policy: parsed.data.policy,
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "cache_policy.upsert", targetType: "provider_cache_policy", targetId: result.id, meta: { providerKind: parsed.data.providerKind, version: result.version } });
      return c.json({ ok: true, policy: result }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}

export function execPolicyCommandHash(command: string | string[]): string {
  return createHash("sha256").update(Array.isArray(command) ? command.join(" ") : command).digest("hex");
}

export function policyChecksumForDisplay(document: ExecPolicyDocument): string {
  return policyChecksum(document);
}
