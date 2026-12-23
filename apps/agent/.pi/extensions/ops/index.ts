import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getConfigDir } from "@griha/config";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import type { User } from "@griha/secretary-core";
import { resolveHostPath as resolvePolicyHostPath, sanitizeHostEnv } from "@griha/core";
import { getWorkflowDefinition, WORKFLOW_DEFINITIONS } from "@griha/workflows";
import { ApprovalService } from "../approval-gate/ApprovalService.js";
import { getSessionContext } from "../user-rules/context.js";

const execFileAsync = promisify(execFile);
const APPROVALS_DB = path.join(getConfigDir(), "approvals.sqlite");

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

function consumeApproval(
  approvalId: string | undefined,
  action: string,
  args: Record<string, unknown>,
  target: string,
): AgentToolResult<{ result: string }> | null {
  if (!approvalId) {
    return toolResult({
      ok: false,
      code: "APPROVAL_REQUIRED",
      message:
        `Сначала вызови approval_required(action='${action}', arguments=${JSON.stringify(args)}, target='${target}'), ` +
        "дождись одобрения пользователя и повтори с approvalId.",
    });
  }
  const approvals = new ApprovalService(APPROVALS_DB);
  approvals.init();
  try {
    const check = approvals.consumeAction(approvalId, { action, args, target });
    if (!check.ok) {
      return toolResult({
        ok: false,
        error: "host_approval_invalid",
        message: `Approval не подтверждён: ${check.code ?? "UNKNOWN"}`,
      });
    }
  } finally {
    approvals.close();
  }
  return null;
}

function resolveHostPath(value: unknown): string {
  return resolvePolicyHostPath(value);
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
    name: "render_ui",
    label: "Telegram rich UI fallback",
    description:
      "В Telegram интерактивные графики/таблицы не рендерятся. Верни краткий текстовый вывод и ссылку на PWA-виджет, если URL настроен.",
    parameters: Type.Object({
      summary: Type.String({ description: "Краткий текстовый вывод по данным." }),
      spec: Type.Optional(Type.Any({ description: "Опциональная json-render спека для PWA." })),
    }),
    async execute(_id, params): Promise<AgentToolResult<{ result: string }>> {
      const baseUrl = (process.env.GRIHA_APP_BASE_URL ?? process.env.GRIHA_PUBLIC_URL ?? "").replace(/\/+$/, "");
      return toolResult({
        ok: true,
        channel: "telegram",
        fallback: "text",
        summary: params.summary,
        note: "Интерактивный виджет доступен в PWA; в Telegram используй краткий текст и ссылку.",
        ...(baseUrl ? { webAppUrl: baseUrl } : {}),
      });
    },
  });

  pi.registerTool({
    name: "knowledge_import",
    label: "Import attachment as knowledge",
    description: "Импортировать полный текст вложения в базу знаний Гриши.",
    parameters: Type.Object({
      attachmentId: Type.String(),
      name: Type.String(),
      description: Type.Optional(Type.String()),
      tags: Type.Optional(Type.Array(Type.String())),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const name = params.name.trim();
            if (!name) return { ok: false, error: "knowledge_name_required" };
            const record = store.getAttachment(params.attachmentId);
            if (!record || record.tenantId !== user.tenantId || record.userId !== user.id) {
              return { ok: false, error: "attachment_not_found" };
            }
            if (!record.textContent) return { ok: false, error: "attachment_has_no_text" };
            const document = store.saveKnowledge({
              tenantId: user.tenantId,
              userId: user.id,
              name,
              ...(params.description ? { description: params.description } : {}),
              ...(params.tags ? { tags: params.tags } : {}),
              content: record.textContent,
              source: record.name,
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
    name: "workflow_start",
    label: "Start workflow",
    description: `Запустить встроенный workflow: ${WORKFLOW_DEFINITIONS.map((item) => item.name).join(", ")}.`,
    parameters: Type.Object({
      name: Type.String({ description: "Имя workflow." }),
      input: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Параметры workflow." })),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            const definition = getWorkflowDefinition(params.name);
            if (!definition) return { ok: false, error: "workflow_unknown", available: WORKFLOW_DEFINITIONS.map((item) => item.name) };
            const run = store.createWorkflowRun({
              tenantId: user.tenantId,
              userId: user.id,
              name: definition.name,
              input: params.input ?? {},
            });
            return { ok: true, runId: run.id, status: run.status, workflow: definition.name };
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
    name: "host_write_file",
    label: "Host write file",
    description:
      "Создать или изменить файл на машине Гриши. Требует approval_required(action='host_write_file', arguments={path,content,mode}, target=path) и approvalId.",
    parameters: Type.Object({
      path: Type.String(),
      content: Type.String(),
      mode: Type.Optional(Type.Union([Type.Literal("overwrite"), Type.Literal("append"), Type.Literal("create_only")])),
      approvalId: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const mode = params.mode ?? "overwrite";
        const args = { path: params.path, content: params.content, mode };
        const denied = consumeApproval(params.approvalId, "host_write_file", args, params.path);
        if (denied) return denied;
        return toolResult(
          await withUser(ctx, async (store, user) => {
            if (user.role !== "owner") return { ok: false, error: "owner_only" };
            const target = resolveHostPath(params.path);
            const operation = store.createHostOperation({
              tenantId: user.tenantId,
              userId: user.id,
              kind: "write_file",
              command: { path: target, mode, bytes: Buffer.byteLength(params.content) },
              cwd: path.dirname(target),
              riskLevel: "high",
            });
            try {
              fs.mkdirSync(path.dirname(target), { recursive: true });
              if (mode === "create_only" && fs.existsSync(target)) {
                store.finishHostOperation(operation.id, { status: "failed", errorMessage: "file_exists" });
                return { ok: false, error: "file_exists" };
              }
              if (mode === "append") fs.appendFileSync(target, params.content, "utf8");
              else fs.writeFileSync(target, params.content, "utf8");
              store.finishHostOperation(operation.id, { status: "done", exitCode: 0 });
              store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "host.write_file", targetType: "host", targetId: target });
              return { ok: true, path: target, mode, bytes: Buffer.byteLength(params.content), operationId: operation.id };
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              store.finishHostOperation(operation.id, { status: "failed", errorMessage: message });
              return { ok: false, error: "host_write_failed", message };
            }
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "host_exec",
    label: "Host exec",
    description:
      "Выполнить команду на машине Гриши без shell (argv). Требует approval_required(action='host_exec', arguments={argv,cwd}, target=cwd) и approvalId.",
    parameters: Type.Object({
      argv: Type.Array(Type.String(), { minItems: 1 }),
      cwd: Type.Optional(Type.String()),
      timeoutMs: Type.Optional(Type.Number()),
      approvalId: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const cwd = params.cwd ?? process.cwd();
        const args = { argv: params.argv, cwd };
        const denied = consumeApproval(params.approvalId, "host_exec", args, cwd);
        if (denied) return denied;
        return toolResult(
          await withUser(ctx, async (store, user) => {
            if (user.role !== "owner") return { ok: false, error: "owner_only" };
            const timeoutMs = typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs) ? Math.min(600_000, Math.max(1_000, Math.floor(params.timeoutMs))) : 120_000;
            const resolvedCwd = resolveHostPath(cwd);
            const operation = store.createHostOperation({
              tenantId: user.tenantId,
              userId: user.id,
              kind: "exec",
              command: { argv: params.argv },
              cwd: resolvedCwd,
              riskLevel: "high",
            });
            try {
              const result = await execFileAsync(params.argv[0]!, params.argv.slice(1), {
                cwd: resolvedCwd,
                timeout: timeoutMs,
                maxBuffer: 1_048_576,
                shell: false,
                env: sanitizeHostEnv(),
              });
              store.finishHostOperation(operation.id, { status: "done", exitCode: 0 });
              store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "host.exec", targetType: "host", targetId: resolvedCwd });
              return { ok: true, operationId: operation.id, exitCode: 0, stdout: String(result.stdout).slice(0, 100_000), stderr: String(result.stderr).slice(0, 20_000) };
            } catch (error) {
              const record = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
              const message = record.message ?? String(error);
              const exitCode = typeof record.code === "number" ? record.code : undefined;
              store.finishHostOperation(operation.id, { status: "failed", ...(exitCode !== undefined ? { exitCode } : {}), errorMessage: message });
              return { ok: false, error: "host_exec_failed", message, ...(exitCode !== undefined ? { exitCode } : {}), ...(record.stdout ? { stdout: String(record.stdout).slice(0, 100_000) } : {}), ...(record.stderr ? { stderr: String(record.stderr).slice(0, 20_000) } : {}) };
            }
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "host_install_package",
    label: "Host install package",
    description:
      "Установить npm/pnpm-пакет в workspace. Требует approval_required(action='host_install_package', arguments={manager,packageName,dev,cwd}, target=cwd) и approvalId.",
    parameters: Type.Object({
      manager: Type.Union([Type.Literal("npm"), Type.Literal("pnpm")]),
      packageName: Type.String(),
      dev: Type.Optional(Type.Boolean()),
      cwd: Type.String(),
      approvalId: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        const args = { manager: params.manager, packageName: params.packageName, dev: params.dev ?? false, cwd: params.cwd };
        const denied = consumeApproval(params.approvalId, "host_install_package", args, params.cwd);
        if (denied) return denied;
        return toolResult(
          await withUser(ctx, async (store, user) => {
            if (user.role !== "owner") return { ok: false, error: "owner_only" };
            if (!/^[@a-zA-Z0-9._/-]+$/.test(params.packageName.trim())) return { ok: false, error: "package_name_invalid" };
            const resolvedCwd = resolveHostPath(params.cwd);
            const argv = params.manager === "pnpm"
              ? ["pnpm", "add", ...(params.dev ? ["-D"] : []), params.packageName.trim()]
              : ["npm", "install", ...(params.dev ? ["--save-dev"] : []), params.packageName.trim()];
            const operation = store.createHostOperation({
              tenantId: user.tenantId,
              userId: user.id,
              kind: "install_package",
              command: { argv },
              cwd: resolvedCwd,
              riskLevel: "high",
            });
            try {
              const result = await execFileAsync(argv[0]!, argv.slice(1), { cwd: resolvedCwd, timeout: 300_000, maxBuffer: 1_048_576, shell: false, env: sanitizeHostEnv() });
              store.finishHostOperation(operation.id, { status: "done", exitCode: 0 });
              store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "host.install_package", targetType: "host", targetId: params.packageName.trim() });
              return { ok: true, operationId: operation.id, stdout: String(result.stdout).slice(0, 100_000), stderr: String(result.stderr).slice(0, 20_000) };
            } catch (error) {
              const record = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
              const message = record.message ?? String(error);
              store.finishHostOperation(operation.id, { status: "failed", errorMessage: message });
              return { ok: false, error: "host_install_failed", message, ...(record.stdout ? { stdout: String(record.stdout).slice(0, 100_000) } : {}), ...(record.stderr ? { stderr: String(record.stderr).slice(0, 20_000) } : {}) };
            }
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  pi.registerTool({
    name: "host_self_propose",
    label: "Propose self change",
    description: "Создать self-change proposal без применения (owner-only).",
    parameters: Type.Object({
      title: Type.String(),
      goal: Type.String(),
      baseSha: Type.String(),
      branch: Type.String(),
      diffHash: Type.String(),
      diffPath: Type.String(),
      worktreePath: Type.Optional(Type.String()),
      evolutionInvestigationId: Type.Optional(Type.String()),
      tests: Type.Optional(Type.Array(Type.Unknown())),
      riskLevel: Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")]),
    }),
    async execute(_id, params, _signal, _update, ctx): Promise<AgentToolResult<{ result: string }>> {
      try {
        return toolResult(
          await withUser(ctx, async (store, user) => {
            if (user.role !== "owner") return { ok: false, error: "owner_only" };
            if (!/^[a-f0-9]{64}$/i.test(params.diffHash)) return { ok: false, error: "diff_hash_invalid", message: "diffHash must be a SHA-256 hex digest" };
            const proposal = store.createSelfChangeProposal({
              tenantId: user.tenantId,
              userId: user.id,
              title: params.title,
              goal: params.goal,
              baseSha: params.baseSha,
              branch: params.branch,
              diffHash: params.diffHash,
              diffPath: params.diffPath,
              ...(params.worktreePath ? { worktreePath: params.worktreePath } : {}),
              ...(params.evolutionInvestigationId ? { evolutionInvestigationId: params.evolutionInvestigationId } : {}),
              ...(params.tests ? { tests: params.tests } : {}),
              riskLevel: params.riskLevel,
            });
            return { ok: true, proposal };
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  });

  const selfChangeAction = (apply: boolean) => async (
    _id: string,
    params: { proposalId: string; approvalId?: string },
    _signal: unknown,
    _update: unknown,
    ctx: ExtensionContext,
  ): Promise<AgentToolResult<{ result: string }>> => {
    try {
      const action = apply ? "host_self_apply" : "host_self_rollback";
      const args = { proposalId: params.proposalId };
      const denied = consumeApproval(params.approvalId, action, args, params.proposalId);
      if (denied) return denied;
      return toolResult(
        await withUser(ctx, async (store, user) => {
          if (user.role !== "owner") return { ok: false, error: "owner_only" };
          const proposal = store.getSelfChangeProposal(params.proposalId, user.tenantId, user.id);
          if (!proposal) return { ok: false, error: "proposal_not_found" };
          const worktreePath = typeof proposal.worktree_path === "string" ? proposal.worktree_path : "";
          const diffPathRaw = typeof proposal.diff_path === "string" ? proposal.diff_path : "";
          if (!worktreePath || !diffPathRaw) return { ok: false, error: "proposal_paths_missing" };
          const status = String(proposal.status);
          if (apply && status !== "proposed") return { ok: false, error: "proposal_not_pending", status };
          if (!apply && status !== "applied") return { ok: false, error: "proposal_not_applied", status };
          const resolvedWorktreePath = resolveHostPath(worktreePath);
          const diffPath = resolveHostPath(diffPathRaw);
          try {
            const head = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: resolvedWorktreePath, timeout: 30_000, maxBuffer: 1_048_576, shell: false, env: sanitizeHostEnv() });
            const actualBase = String(head.stdout ?? "").trim();
            if (typeof proposal.base_sha === "string" && proposal.base_sha && actualBase !== proposal.base_sha) {
              return { ok: false, error: "base_sha_mismatch", expected: proposal.base_sha, actual: actualBase };
            }
          } catch (error) {
            return { ok: false, error: "git_base_check_failed", message: error instanceof Error ? error.message : String(error) };
          }
          const diffText = fs.readFileSync(diffPath, "utf8");
          const actualHash = createHash("sha256").update(diffText).digest("hex");
          if (typeof proposal.diff_hash !== "string" || proposal.diff_hash !== actualHash) {
            return { ok: false, error: "diff_hash_mismatch", expected: proposal.diff_hash ?? null, actual: actualHash };
          }
          const operation = store.createHostOperation({
            tenantId: user.tenantId,
            userId: user.id,
            kind: apply ? "self_apply" : "self_rollback",
            command: { proposalId: params.proposalId, worktreePath: resolvedWorktreePath, diffPath },
            cwd: resolvedWorktreePath,
            riskLevel: "high",
          });
          try {
            await execFileAsync("git", ["apply", ...(apply ? [] : ["-R"]), "--whitespace=nowarn", diffPath], {
              cwd: worktreePath,
              timeout: 120_000,
              maxBuffer: 1_048_576,
              shell: false,
              env: sanitizeHostEnv(),
            });
            store.updateSelfChangeProposal(params.proposalId, user.tenantId, user.id, {
              status: apply ? "applied" : "rolled_back",
              completedAt: new Date().toISOString(),
            });
            store.finishHostOperation(operation.id, { status: "done", exitCode: 0 });
            store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: apply ? "host.self_change.apply" : "host.self_change.rollback", targetType: "self_change", targetId: params.proposalId });
            return { ok: true, proposalId: params.proposalId, status: apply ? "applied" : "rolled_back", operationId: operation.id };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            store.finishHostOperation(operation.id, { status: "failed", errorMessage: message });
            return { ok: false, error: apply ? "self_apply_failed" : "self_rollback_failed", message };
          }
        }),
      );
    } catch (error) {
      return toolFailure(error);
    }
  };

  pi.registerTool({
    name: "host_self_apply",
    label: "Apply self change",
    description: "Применить self-change proposal через git apply. Требует approval_required(action='host_self_apply', arguments={proposalId}, target=proposalId) и approvalId.",
    parameters: Type.Object({ proposalId: Type.String(), approvalId: Type.Optional(Type.String()) }),
    execute: selfChangeAction(true) as never,
  });

  pi.registerTool({
    name: "host_self_rollback",
    label: "Rollback self change",
    description: "Откатить self-change proposal через git apply -R. Требует approval_required(action='host_self_rollback', arguments={proposalId}, target=proposalId) и approvalId.",
    parameters: Type.Object({ proposalId: Type.String(), approvalId: Type.Optional(Type.String()) }),
    execute: selfChangeAction(false) as never,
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
