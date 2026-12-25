import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const RuleSchema = z.object({
  workspaceId: z.string().min(1).max(120),
  pathGlob: z.string().max(300).default("**/*"),
  marker: z.string().min(1).max(40).default("AI!"),
  debounceMs: z.number().int().min(100).max(60_000).optional(),
  conversationId: z.string().max(120).optional(),
});
const ScanSchema = z.object({ workspaceId: z.string().min(1).max(120) });

const IGNORED_DIRS = new Set([".git", "node_modules", "dist", ".griha", ".griha-worktrees", ".turbo"]);

function globToRegExp(glob: string): RegExp {
  const prefix = glob.startsWith("**/") ? "(?:.*/)?" : "";
  const rest = glob.startsWith("**/") ? glob.slice(3) : glob;
  const escaped = rest.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*").replace(/\?/g, ".");
  return new RegExp(`^${prefix}${escaped}$`);
}

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "watch.manage")) throw new AppError(403, "capability_denied");
}

export function createWatchRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/rules", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const workspaceId = c.req.query("workspaceId");
      return c.json({ ok: true, rules: store.listWatchRules(user.tenantId, workspaceId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/rules", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = RuleSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const workspace = store.getHostWorkspace(parsed.data.workspaceId, user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const rule = store.createWatchRule({ tenantId: user.tenantId, userId: user.id, workspaceId: workspace.id, pathGlob: parsed.data.pathGlob, marker: parsed.data.marker, ...(parsed.data.debounceMs !== undefined ? { debounceMs: parsed.data.debounceMs } : {}), ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}) });
      return c.json({ ok: true, rule }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/rules/:id", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      if (!store.deleteWatchRule(c.req.param("id"), user.tenantId)) throw new AppError(404, "watch_rule_not_found");
      return c.json({ ok: true, deleted: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/scan", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = ScanSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const workspace = store.getHostWorkspace(parsed.data.workspaceId, user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const rules = store.listWatchRules(user.tenantId, workspace.id);
      const triggered: Array<Record<string, unknown>> = [];
      if (rules.length === 0) return c.json({ ok: true, triggered });
      const stack = [""];
      let visited = 0;
      while (stack.length > 0 && visited < 2_000 && triggered.length < 20) {
        const relDir = stack.pop() ?? "";
        const entries = fs.readdirSync(path.join(workspace.path, relDir), { withFileTypes: true });
        for (const entry of entries) {
          if (visited >= 2_000 || triggered.length >= 20) break;
          if (entry.isDirectory()) {
            if (!IGNORED_DIRS.has(entry.name)) stack.push(path.join(relDir, entry.name));
            continue;
          }
          if (!entry.isFile()) continue;
          const rel = path.join(relDir, entry.name).replaceAll(path.sep, "/");
          const rule = rules.find((candidate) => globToRegExp(String(candidate.path_glob ?? "**/*")).test(rel));
          if (!rule) continue;
          visited += 1;
          let text = "";
          try {
            const stat = fs.statSync(path.join(workspace.path, rel));
            if (stat.size > 200_000) continue;
            text = fs.readFileSync(path.join(workspace.path, rel), "utf8");
          } catch {
            continue;
          }
          const marker = String(rule.marker ?? "AI!");
          const line = text.split(/\r?\n/).find((item) => item.includes(marker));
          if (!line) continue;
          const conversationId = typeof rule.conversation_id === "string" ? rule.conversation_id : "";
          const prompt = `Файл ${rel} содержит маркер ${marker}: ${line.trim().slice(0, 500)}`;
          let turnId: string | undefined;
          if (conversationId && store.canAccessConversation(conversationId, user.tenantId, user.id)) {
            const idempotencyKey = `watch:${String(rule.id)}:${rel}:${createHash("sha256").update(line).digest("hex").slice(0, 12)}`;
            const turn = store.createTurn({ conversationId, userId: user.id, tenantId: user.tenantId, channel: "pwa", idempotencyKey, operationMode: "act" }).turn;
            if (turn.status === "queued") {
              store.appendMessage({ conversationId, role: "user", content: prompt, authorId: user.id });
              store.appendEvent(turn.id, "turn.queued", { source: "watch", ruleId: rule.id, file: rel });
            }
            turnId = turn.id;
          }
          triggered.push({ ruleId: rule.id, path: rel, marker, line: line.trim().slice(0, 300), ...(turnId ? { turnId } : {}) });
        }
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "watch.scan", targetType: "workspace", targetId: workspace.id, meta: { triggered: triggered.length } });
      return c.json({ ok: true, triggered });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
