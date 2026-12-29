import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { getConfigDir } from "@griha/config";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { buildRepoMap, createShadowCheckpoint, diffShadowCheckpoints, restoreShadowCheckpoint } from "@griha/workspace";
import { runEditVerification } from "../../app/workspace/verify.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const WorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  path: z.string().trim().min(1).max(1000),
  repoUrl: z.string().trim().max(500).optional(),
  baseSha: z.string().trim().max(80).optional(),
});

const CheckpointSchema = z.object({
  conversationId: z.string().max(120).optional(),
  turnId: z.string().max(120).optional(),
  label: z.string().max(200).optional(),
});

const RestoreSchema = z.object({
  mode: z.enum(["files", "task", "both"]),
  confirm: z.literal(true),
});

const PinSchema = z.object({
  path: z.string().min(1).max(1000),
  mode: z.enum(["read_only", "editable"]).default("read_only"),
  label: z.string().max(200).optional(),
});

const VerifyConfigSchema = z.object({
  lint: z.array(z.string().min(1).max(500)).max(20).default([]),
  test: z.array(z.string().min(1).max(500)).max(20).default([]),
  timeoutMs: z.number().int().min(1000).max(300_000).optional(),
  enabled: z.boolean().optional(),
});

function requireWorkspaceCapability(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "workspace.checkpoint") && !hasCapability(user.role as Parameters<typeof hasCapability>[0], "workspace.manage")) {
    throw new AppError(403, "capability_denied", { capability: "workspace.checkpoint" });
  }
}

function shadowPaths(tenantId: string, workspaceId: string): { shadowDir: string; scratchDir: string } {
  const root = path.join(getConfigDir(), "workspaces", tenantId, workspaceId);
  return { shadowDir: path.join(root, "checkpoint.git"), scratchDir: path.join(root, "checkpoint-scratch") };
}

export function createWorkspaceRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      return c.json({ ok: true, workspaces: store.listHostWorkspaces(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const parsed = WorkspaceSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (!path.isAbsolute(parsed.data.path)) throw new AppError(400, "workspace_path_invalid");
      if (!fs.existsSync(parsed.data.path) || !fs.statSync(parsed.data.path).isDirectory()) throw new AppError(400, "workspace_path_missing");
      const realWorkspacePath = fs.realpathSync(parsed.data.path);
      const allowedRoots = (process.env.GRIHA_WORKSPACE_ROOTS ?? "").split(",").map((item) => item.trim()).filter(Boolean);
      if (allowedRoots.length > 0) {
        const insideAllowed = allowedRoots.some((root) => {
          const realRoot = fs.realpathSync(root);
          return realWorkspacePath === realRoot || realWorkspacePath.startsWith(`${realRoot}${path.sep}`);
        });
        if (!insideAllowed) throw new AppError(403, "workspace_path_not_allowed");
      } else if (user.role !== "owner") {
        throw new AppError(403, "workspace_root_not_configured");
      }
      parsed.data.path = realWorkspacePath;
      const workspace = store.createHostWorkspace({
        tenantId: user.tenantId,
        userId: user.id,
        name: parsed.data.name,
        path: parsed.data.path,
        ...(parsed.data.repoUrl ? { repoUrl: parsed.data.repoUrl } : {}),
        ...(parsed.data.baseSha ? { baseSha: parsed.data.baseSha } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "workspace.create", targetType: "workspace", targetId: workspace.id, meta: { name: workspace.name } });
      return c.json({ ok: true, workspace }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:workspaceId/repo-map", (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      return c.json({ ok: true, repoMap: store.getWorkspaceRepoMap(workspace.id, user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:workspaceId/repo-map", (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const rawBudget = Number(process.env.GRIHA_REPO_MAP_TOKENS ?? "800");
      const budgetTokens = Number.isFinite(rawBudget) ? Math.min(4000, Math.max(128, Math.trunc(rawBudget))) : 800;
      const map = buildRepoMap({ root: workspace.path, budgetTokens });
      store.saveWorkspaceRepoMap({ workspaceId: workspace.id, tenantId: user.tenantId, rootHash: map.rootHash, budgetTokens, mapText: map.mapText, files: map.files.map((file) => file.path), expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString() });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "workspace.repo_map.refresh", targetType: "workspace", targetId: workspace.id, meta: { files: map.files.length, tokens: map.tokens, truncated: map.truncated } });
      return c.json({ ok: true, repoMap: store.getWorkspaceRepoMap(workspace.id, user.tenantId), truncated: map.truncated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:workspaceId/pins", (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      return c.json({ ok: true, pins: store.listWorkspaceContextPins(user.tenantId, workspace.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:workspaceId/pins", async (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const parsed = PinSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const resolved = path.resolve(workspace.path, parsed.data.path);
      // CON-09: canonicalize existing paths so a symlink inside the workspace cannot point outside it.
      const real = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
      if (real !== workspace.path && !real.startsWith(`${workspace.path}${path.sep}`)) throw new AppError(400, "path_outside_workspace");
      const pin = store.upsertWorkspaceContextPin({ tenantId: user.tenantId, workspaceId: workspace.id, path: path.relative(workspace.path, real) || ".", mode: parsed.data.mode, ...(parsed.data.label ? { label: parsed.data.label } : {}), userId: user.id });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "workspace.pin.add", targetType: "workspace", targetId: workspace.id, meta: { path: parsed.data.path, mode: parsed.data.mode } });
      return c.json({ ok: true, pin }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:workspaceId/pins/:pinId", (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const belongs = store.listWorkspaceContextPins(user.tenantId, workspace.id).some((pin) => String(pin.id) === c.req.param("pinId"));
      if (!belongs) throw new AppError(404, "pin_not_found");
      const deleted = store.deleteWorkspaceContextPin(c.req.param("pinId"), user.tenantId);
      if (!deleted) throw new AppError(404, "pin_not_found");
      return c.json({ ok: true, deleted: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:workspaceId/verify-config", (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      return c.json({ ok: true, config: store.getWorkspaceVerifyConfig(workspace.id, user.tenantId) ?? { lint: [], test: [], timeoutMs: 60_000, enabled: false } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.put("/:workspaceId/verify-config", async (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const parsed = VerifyConfigSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      store.upsertWorkspaceVerifyConfig({ workspaceId: workspace.id, tenantId: user.tenantId, lint: parsed.data.lint, test: parsed.data.test, ...(parsed.data.timeoutMs !== undefined ? { timeoutMs: parsed.data.timeoutMs } : {}), ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}) });
      const config = store.getWorkspaceVerifyConfig(workspace.id, user.tenantId);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "workspace.verify_config.update", targetType: "workspace", targetId: workspace.id, meta: { lint: parsed.data.lint.length, test: parsed.data.test.length } });
      return c.json({ ok: true, config });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:workspaceId/verify", async (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const config = store.getWorkspaceVerifyConfig(workspace.id, user.tenantId);
      if (!config || !config.enabled) throw new AppError(400, "verify_config_missing");
      const result = await runEditVerification({ workspaceRoot: workspace.path, lint: config.lint, test: config.test, timeoutMs: config.timeoutMs });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "workspace.verify", targetType: "workspace", targetId: workspace.id, meta: { ok: result.ok, issues: result.issues.length } });
      return c.json({ ok: true, verification: result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:workspaceId/checkpoints", (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const conversationId = c.req.query("conversationId")?.trim() || undefined;
      const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "50") || 50));
      return c.json({
        ok: true,
        checkpoints: store.listWorkspaceCheckpoints(user.tenantId, {
          workspaceId: workspace.id,
          ...(conversationId ? { conversationId } : {}),
          limit,
        }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:workspaceId/checkpoints", async (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const parsed = CheckpointSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.conversationId) {
        const conv = store.getConversation(parsed.data.conversationId);
        if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "conversation_not_found");
      }
      const sessionId = parsed.data.conversationId || `ws_${workspace.id}`;
      const paths = shadowPaths(user.tenantId, workspace.id);
      const checkpoint = await createShadowCheckpoint({
        workspaceRoot: workspace.path,
        shadowDir: paths.shadowDir,
        scratchDir: paths.scratchDir,
        sessionId,
        label: parsed.data.label ?? `checkpoint ${new Date().toISOString()}`,
      });
      let taskSnapshot: Record<string, unknown> | undefined;
      if (parsed.data.conversationId) {
        const messages = store.listMessages(parsed.data.conversationId, { limit: 200 });
        const last = messages[messages.length - 1];
        const dialogue = store.getDialogueState(parsed.data.conversationId);
        taskSnapshot = {
          ...(last ? { lastMessageId: last.id, lastMessageCreatedAt: last.createdAt } : {}),
          ...(dialogue ? { summary: dialogue.summary, summaryTokens: dialogue.summaryTokens, lastSummarizedMessageId: dialogue.lastSummarizedMessageId } : {}),
        };
      }
      const retentionDaysRaw = Number(process.env.GRIHA_CHECKPOINT_RETENTION_DAYS ?? "14");
      const retentionDays = Number.isFinite(retentionDaysRaw) && retentionDaysRaw > 0 ? Math.min(365, Math.floor(retentionDaysRaw)) : 14;
      let checkpointBytes = 0;
      for (const file of checkpoint.files) {
        try {
          checkpointBytes += fs.statSync(path.join(workspace.path, file)).size;
        } catch {
          // file disappeared between snapshot and stat
        }
      }
      const record = store.createWorkspaceCheckpoint({
        tenantId: user.tenantId,
        userId: user.id,
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
        ...(parsed.data.turnId ? { turnId: parsed.data.turnId } : {}),
        workspaceId: workspace.id,
        kind: taskSnapshot ? "both" : "files",
        gitRef: checkpoint.ref,
        indexScratch: paths.scratchDir,
        manifest: checkpoint.files,
        ...(taskSnapshot ? { taskSnapshot } : {}),
        sizeBytes: checkpointBytes,
        expiresAt: new Date(Date.now() + retentionDays * 24 * 60 * 60_000).toISOString(),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "checkpoint.created", targetType: "checkpoint", targetId: record.id, meta: { workspaceId: workspace.id, files: checkpoint.files.length, conversationId: parsed.data.conversationId ?? null } });
      return c.json({ ok: true, checkpoint: { id: record.id, gitRef: checkpoint.ref, files: checkpoint.files.length, createdAt: record.createdAt } }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:workspaceId/checkpoints/:checkpointId/diff", async (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const target = store.getWorkspaceCheckpoint(c.req.param("checkpointId"), user.tenantId);
      if (!target || String(target.workspace_id) !== workspace.id) throw new AppError(404, "checkpoint_not_found");
      const againstId = c.req.query("against")?.trim();
      let fromRef = String(target.git_ref);
      let toRef = String(target.git_ref);
      if (againstId) {
        const other = store.getWorkspaceCheckpoint(againstId, user.tenantId);
        if (!other || String(other.workspace_id) !== workspace.id) throw new AppError(404, "checkpoint_not_found");
        fromRef = String(other.git_ref);
      }
      const paths = shadowPaths(user.tenantId, workspace.id);
      const entries = againstId
        ? await diffShadowCheckpoints({ workspaceRoot: workspace.path, shadowDir: paths.shadowDir, scratchDir: paths.scratchDir, sessionId: String(target.conversation_id ?? `ws_${workspace.id}`), fromRef, toRef })
        : [];
      return c.json({ ok: true, diff: entries });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:workspaceId/checkpoints/:checkpointId/restore", async (c) => {
    try {
      const user = appUser(c);
      requireWorkspaceCapability(user);
      const workspace = store.getHostWorkspace(c.req.param("workspaceId"), user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const checkpoint = store.getWorkspaceCheckpoint(c.req.param("checkpointId"), user.tenantId);
      if (!checkpoint || String(checkpoint.workspace_id) !== workspace.id) throw new AppError(404, "checkpoint_not_found");
      const parsed = RestoreSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const paths = shadowPaths(user.tenantId, workspace.id);
      const sessionId = String(checkpoint.conversation_id ?? `ws_${workspace.id}`);
      // Safety snapshot before any destructive restore.
      const safety = await createShadowCheckpoint({ workspaceRoot: workspace.path, shadowDir: paths.shadowDir, scratchDir: paths.scratchDir, sessionId, label: `pre-restore ${String(checkpoint.id)}` });
      const safetyRecord = store.createWorkspaceCheckpoint({ tenantId: user.tenantId, userId: user.id, workspaceId: workspace.id, kind: "files", gitRef: safety.ref, manifest: safety.files, ...(checkpoint.conversation_id ? { conversationId: String(checkpoint.conversation_id) } : {}) });
      const shouldRestoreFiles = parsed.data.mode !== "task";
      const result = shouldRestoreFiles
        ? await restoreShadowCheckpoint({ workspaceRoot: workspace.path, shadowDir: paths.shadowDir, scratchDir: paths.scratchDir, sessionId, ref: String(checkpoint.git_ref) })
        : { ref: String(checkpoint.git_ref), tree: "", files: [] as string[] };
      let taskRestored = false;
      if (parsed.data.mode !== "files" && checkpoint.conversation_id && checkpoint.task_snapshot_json) {
        try {
          const snapshot = JSON.parse(String(checkpoint.task_snapshot_json)) as Record<string, unknown>;
          let restoredRowId: number | null = null;
          if (typeof snapshot.lastMessageId === "string") {
            const row = store.db.prepare(`SELECT rowid AS rid FROM messages WHERE conversation_id = ? AND id = ?`).get(String(checkpoint.conversation_id), snapshot.lastMessageId) as { rid?: number } | undefined;
            if (typeof row?.rid === "number") restoredRowId = row.rid;
          }
          if (restoredRowId !== null) {
            store.db.prepare(`UPDATE messages SET deleted_at = ?, restored_from_checkpoint_id = ? WHERE conversation_id = ? AND rowid > ? AND deleted_at IS NULL`).run(new Date().toISOString(), String(checkpoint.id), String(checkpoint.conversation_id), restoredRowId);
          } else if (typeof snapshot.lastMessageCreatedAt === "string") {
            store.db.prepare(`UPDATE messages SET deleted_at = ?, restored_from_checkpoint_id = ? WHERE conversation_id = ? AND created_at > ? AND deleted_at IS NULL`).run(new Date().toISOString(), String(checkpoint.id), String(checkpoint.conversation_id), snapshot.lastMessageCreatedAt);
          }
          if (typeof snapshot.summary === "string") {
            store.upsertDialogueState({
              conversationId: String(checkpoint.conversation_id),
              summary: snapshot.summary,
              summaryTokens: Number(snapshot.summaryTokens ?? 0),
              ...(typeof snapshot.lastSummarizedMessageId === "string" ? { lastSummarizedMessageId: snapshot.lastSummarizedMessageId } : {}),
            });
          }
          taskRestored = true;
        } catch {
          taskRestored = false;
        }
      }
      const restoreRecord = store.recordWorkspaceRestore({ tenantId: user.tenantId, userId: user.id, checkpointId: String(checkpoint.id), mode: parsed.data.mode, status: "done", filesRestored: result.files.length });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "checkpoint.restored", targetType: "checkpoint", targetId: String(checkpoint.id), meta: { mode: parsed.data.mode, files: result.files.length, taskRestored, safetyCheckpointId: safetyRecord.id, restoreId: restoreRecord.id } });
      return c.json({ ok: true, restore: { id: restoreRecord.id, files: result.files.length, taskRestored }, safetyCheckpointId: safetyRecord.id });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
