import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import type { User } from "@griha/secretary-core";
import { getSessionContext } from "../user-rules/context.js";

function toolResult(result: unknown): AgentToolResult<{ result: string }> {
  const text = JSON.stringify(result);
  return { content: [{ type: "text", text }], details: { result: text } };
}

function toolFailure(error: unknown): AgentToolResult<{ result: string }> {
  return toolResult({
    ok: false,
    error: "ops_error",
    message: error instanceof Error ? error.message : String(error),
  });
}

function privateContext(ctx: ExtensionContext): { userId: string; chatId: string } | null {
  const tctx = getSessionContext(ctx.sessionManager.getSessionId());
  if (!tctx?.userId || !tctx?.chatId || Number(tctx.chatId) <= 0) return null;
  return { userId: tctx.userId, chatId: tctx.chatId };
}

async function withUser(
  ctx: ExtensionContext,
  fn: (store: SecretaryStore, user: User) => Promise<unknown>,
): Promise<unknown> {
  const tctx = privateContext(ctx);
  if (!tctx) return { ok: false, error: "private_chat_only", message: "Инструмент доступен только в личном чате." };
  const store = openSecretaryStore();
  try {
    const user = store.getUserByTelegramId(tctx.userId);
    if (!user) return { ok: false, error: "user_not_found" };
    return await fn(store, user);
  } finally {
    store.close();
  }
}

function resolveHostPath(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) throw new Error("path_required");
  if (raw === "~" || raw.startsWith("~/")) return path.join(process.env.HOME ?? "/root", raw.slice(2));
  return path.resolve(raw);
}

export default function ops(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "knowledge_list",
    label: "List knowledge documents",
    description: "Показать сохранённые инструкции и документы знаний Гриши.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(await withUser(ctx, async (store, user) => ({ ok: true, documents: store.listKnowledge(user.tenantId, user.id) })));
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_search",
    label: "Search knowledge documents",
    description: "Найти сохранённые инструкции/документы знаний по запросу.",
    parameters: Type.Object({
      query: Type.String({ description: "Поисковый запрос." }),
      limit: Type.Optional(Type.Number({ description: "Лимит результатов." })),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const query = params.query.trim();
            if (!query) return { ok: false, error: "query_required" };
            const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.min(50, Math.max(1, Math.floor(params.limit))) : 10;
            return { ok: true, documents: store.searchKnowledge(user.tenantId, user.id, query, limit) };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_read",
    label: "Read knowledge document",
    description: "Прочитать документ знаний по id.",
    parameters: Type.Object({ id: Type.String({ description: "id документа." }) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const document = store.getKnowledge(params.id, user.tenantId, user.id);
            return document ? { ok: true, document } : { ok: false, error: "knowledge_not_found" };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_save",
    label: "Save knowledge document",
    description: "Сохранить/обновить документ-инструкцию в базе знаний Гриши.",
    parameters: Type.Object({
      name: Type.String({ description: "Короткое уникальное имя." }),
      content: Type.String({ description: "Полный текст инструкции." }),
      description: Type.Optional(Type.String({ description: "Описание." })),
      tags: Type.Optional(Type.Array(Type.String(), { description: "Теги." })),
      source: Type.Optional(Type.String({ description: "Источник/файл." })),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const name = params.name.trim();
            const content = params.content;
            if (!name || !content) return { ok: false, error: "knowledge_name_and_content_required" };
            const document = store.saveKnowledge({
              tenantId: user.tenantId,
              userId: user.id,
              name,
              ...(params.description ? { description: params.description } : {}),
              ...(params.tags ? { tags: params.tags } : {}),
              content,
              ...(params.source ? { source: params.source } : {}),
            });
            return { ok: true, document };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_delete",
    label: "Delete knowledge document",
    description: "Удалить документ знаний по id.",
    parameters: Type.Object({ id: Type.String() }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const deleted = store.deleteKnowledge(params.id, user.tenantId, user.id);
            return deleted ? { ok: true, deleted: true } : { ok: false, error: "knowledge_not_found" };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "workflow_list",
    label: "List workflows",
    description: "Показать последние workflow-запуски Гриши.",
    parameters: Type.Object({ limit: Type.Optional(Type.Number()) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.min(100, Math.max(1, Math.floor(params.limit))) : 20;
            return { ok: true, workflows: store.listWorkflowRuns(user.tenantId, user.id, limit) };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "workflow_status",
    label: "Workflow status",
    description: "Показать статус и шаги workflow по runId.",
    parameters: Type.Object({ runId: Type.String() }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const run = store.getWorkflowRun(params.runId, user.tenantId, user.id);
            if (!run) return { ok: false, error: "workflow_not_found" };
            return { ok: true, workflow: run, steps: store.listWorkflowSteps(params.runId) };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "workflow_cancel",
    label: "Cancel workflow",
    description: "Отменить незавершённый workflow.",
    parameters: Type.Object({ runId: Type.String() }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const run = store.getWorkflowRun(params.runId, user.tenantId, user.id);
            if (!run) return { ok: false, error: "workflow_not_found" };
            const status = String(run.status);
            if (["completed", "failed", "cancelled"].includes(status)) return { ok: false, error: "workflow_already_finished", status };
            store.updateWorkflowRun(params.runId, { status: "cancelled", completedAt: new Date().toISOString() });
            return { ok: true, runId: params.runId, status: "cancelled" };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "host_list_dir",
    label: "Host list directory",
    description: "Показать файлы/папки на машине Гриши (owner-only).",
    parameters: Type.Object({ path: Type.String() }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (_store, user) => {
            if (user.role !== "owner") return { ok: false, error: "owner_only" };
            const dir = resolveHostPath(params.path);
            const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500).map((entry) => ({
              name: entry.name,
              path: path.join(dir, entry.name),
              kind: entry.isDirectory() ? "dir" : entry.isFile() ? "file" : "other",
            }));
            return { ok: true, path: dir, entries, truncated: entries.length >= 500 };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "host_read_file",
    label: "Host read file",
    description: "Прочитать файл на машине Гриши (owner-only).",
    parameters: Type.Object({ path: Type.String(), maxChars: Type.Optional(Type.Number()) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (_store, user) => {
            if (user.role !== "owner") return { ok: false, error: "owner_only" };
            const file = resolveHostPath(params.path);
            const maxChars = typeof params.maxChars === "number" && Number.isFinite(params.maxChars) ? Math.min(1_000_000, Math.max(1, Math.floor(params.maxChars))) : 50_000;
            const content = fs.readFileSync(file, "utf8");
            return { ok: true, path: file, content: content.slice(0, maxChars), truncated: content.length > maxChars, sizeBytes: Buffer.byteLength(content) };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "host_operations_list",
    label: "Host operations list",
    description: "Показать последние host-операции Гриши (owner-only).",
    parameters: Type.Object({ limit: Type.Optional(Type.Number()) }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            if (user.role !== "owner") return { ok: false, error: "owner_only" };
            const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.min(200, Math.max(1, Math.floor(params.limit))) : 50;
            return { ok: true, operations: store.listHostOperations(user.tenantId, user.id, limit) };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });
}
