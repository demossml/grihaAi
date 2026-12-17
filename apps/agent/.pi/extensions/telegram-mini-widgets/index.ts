/**
 * Инструменты мини-виджетов: создание/отправка/обновление страниц Mini App.
 *
 * Нативный sendWidget в production заблокирован Telegram; виджет — это
 * страница Mini App + сообщение с кнопкой (web_app в личке, URL в группе).
 */
import { Type, type Static } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { loadConfig } from "@griha/config";
import {
  buildWidgetFromTemplate,
  buildWidgetRoute,
  createWidgetRepository,
  escapeHtml,
  formatWidgetAnnouncement,
  isRecord,
  isValidTemplateId,
  validateWidgetDocument,
  type WidgetDocument,
  type WidgetRepository,
  type WidgetTemplateId,
} from "@griha/widgets";
import { getSessionContext } from "../user-rules/context.js";
import { getTelegramMiniAppSender } from "../telegram-bot/mini-app-bridge.js";
import { getChatRegistryService } from "../../../src/services/telegram/ChatRegistryService.js";
import {
  buildMiniAppDirectUrl,
  resolveTelegramMiniAppConfig,
} from "../../../src/services/telegram/TelegramMiniAppService.js";

const CreateSchema = Type.Object({
  title: Type.Optional(Type.String({ maxLength: 120 })),
  description: Type.Optional(Type.String({ maxLength: 500 })),
  kind: Type.Optional(Type.String()),
  template: Type.Optional(Type.String()),
  data: Type.Optional(Type.Unknown()),
  document: Type.Optional(Type.Unknown()),
  access: Type.Optional(Type.Unknown()),
  chatId: Type.Optional(Type.String()),
  workspaceId: Type.Optional(Type.String()),
  expiresInHours: Type.Optional(Type.Number()),
});
type CreateParams = Static<typeof CreateSchema>;

const SendSchema = Type.Object({
  widgetId: Type.String(),
  chatId: Type.Optional(Type.String()),
  caption: Type.Optional(Type.String({ maxLength: 1024 })),
  buttonText: Type.Optional(Type.String({ maxLength: 64 })),
  threadId: Type.Optional(Type.String()),
});
const UpdateSchema = Type.Object({
  widgetId: Type.String(),
  title: Type.Optional(Type.String({ maxLength: 120 })),
  description: Type.Optional(Type.String({ maxLength: 500 })),
  template: Type.Optional(Type.String()),
  data: Type.Optional(Type.Unknown()),
  document: Type.Optional(Type.Unknown()),
  access: Type.Optional(Type.Unknown()),
  chatId: Type.Optional(Type.String()),
  expiresInHours: Type.Optional(Type.Number()),
  status: Type.Optional(Type.String()),
});

const WidgetIdSchema = Type.Object({ widgetId: Type.String() });

const ListSchema = Type.Object({});

type ToolFailure = { error: string };
type ToolJson = Record<string, unknown>;

function fail(text: string): AgentToolResult<ToolFailure> {
  return { content: [{ type: "text", text }], details: { error: text } };
}

function ok(text: string, details: ToolJson): AgentToolResult<ToolJson> {
  return { content: [{ type: "text", text }], details };
}

function ownerIds(): Set<string> {
  const cfg = loadConfig();
  const ids = new Set<string>();
  if (cfg?.ownerUserId) ids.add(cfg.ownerUserId);
  for (const raw of (process.env.GRIHA_MINI_OWNER_IDS ?? "").split(",")) {
    const id = raw.trim();
    if (id) ids.add(id);
  }
  return ids;
}

function requireOwner(userId: string): string | null {
  const ids = ownerIds();
  if (ids.size === 0) return "Владелец не настроен (ownerUserId / GRIHA_MINI_OWNER_IDS) — создавать виджеты может только владелец.";
  if (!ids.has(userId)) return "Создавать и отправлять виджеты может только владелец бота.";
  return null;
}

function withRepo<T>(fn: (repo: WidgetRepository) => T): T {
  const repo = createWidgetRepository();
  try {
    return fn(repo);
  } finally {
    repo.close();
  }
}

async function withRepoAsync<T>(fn: (repo: WidgetRepository) => Promise<T>): Promise<T> {
  const repo = createWidgetRepository();
  try {
    return await fn(repo);
  } finally {
    repo.close();
  }
}

interface BuildDocumentParams {
  title?: string;
  description?: string;
  document?: unknown;
  template?: string;
  data?: unknown;
  access?: unknown;
  chatId?: string;
  expiresInHours?: number;
}

function applyAccessAndExpiry(
  document: WidgetDocument,
  params: { access?: unknown; chatId?: string; expiresInHours?: number },
): { ok: true; document: WidgetDocument } | { ok: false; error: string } {
  if (params.access !== undefined && !isRecord(params.access)) {
    return { ok: false, error: "access должен быть объектом { mode: 'owner'|'chat'|'users', ... }" };
  }
  const access: unknown =
    params.access !== undefined
      ? params.access
      : params.chatId && (!document.access || document.access.mode === "owner")
        ? { mode: "chat", chatId: params.chatId }
        : document.access;
  const expiresAt =
    typeof params.expiresInHours === "number" && Number.isFinite(params.expiresInHours) && params.expiresInHours > 0
      ? new Date(Date.now() + params.expiresInHours * 3600_000).toISOString()
      : document.meta?.expiresAt;
  const next: Record<string, unknown> = {
    ...document,
    ...(access !== undefined ? { access } : {}),
    ...(expiresAt ? { meta: { ...document.meta, expiresAt } } : {}),
  };
  const validated = validateWidgetDocument(next);
  if (!validated.ok || !validated.document) {
    return { ok: false, error: `Виджет не прошёл проверку: ${validated.errors.join("; ")}` };
  }
  return { ok: true, document: validated.document };
}

function buildDocument(params: BuildDocumentParams): { ok: true; document: WidgetDocument } | { ok: false; error: string } {
  let rawDocument: unknown;
  if ("document" in params && params.document !== undefined) {
    rawDocument = params.document;
  } else if (params.template !== undefined) {
    if (!isValidTemplateId(params.template)) {
      return { ok: false, error: "template должен быть одним из: timesheet, finance, approvals, tasks, report" };
    }
    const data = "data" in params ? params.data : undefined;
    const input = isRecord(data) ? { ...data } : {};
    if ("chatId" in params && params.chatId) input.chatId = params.chatId;
    if ("title" in params && params.title) input.title = params.title;
    if ("description" in params && params.description) input.description = params.description;
    const built = buildWidgetFromTemplate(params.template as WidgetTemplateId, input);
    if (!built.ok || !built.document) {
      return { ok: false, error: `Шаблон не прошёл проверку: ${built.errors.join("; ")}` };
    }
    rawDocument = built.document;
  } else if ("title" in params || "description" in params) {
    const title = "title" in params && params.title ? params.title.trim() : "Виджет";
    const description = "description" in params && params.description ? params.description.trim() : "";
    rawDocument = {
      schemaVersion: 1,
      kind: "custom",
      title,
      ...(description ? { description } : {}),
      blocks: [{ type: "callout", tone: "default", text: description || title }],
    };
  } else {
    return { ok: false, error: "Укажите document, template+data или title/description." };
  }
  const validated = validateWidgetDocument(rawDocument);
  if (!validated.ok || !validated.document) {
    return { ok: false, error: `Виджет не прошёл проверку: ${validated.errors.join("; ")}` };
  }
  const adjusted = applyAccessAndExpiry(validated.document, {
    ...(params.access !== undefined ? { access: params.access } : {}),
    ...(params.chatId ? { chatId: params.chatId } : {}),
    ...(params.expiresInHours !== undefined ? { expiresInHours: params.expiresInHours } : {}),
  });
  return adjusted;
}

function previewFor(widgetId: string): string | null {
  const config = resolveTelegramMiniAppConfig();
  return config ? `${buildMiniAppDirectUrl(config, widgetId)}` : null;
}

export default function telegramMiniWidgets(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "mini_widget_create",
    label: "Создать интерактивный виджет Mini App",
    description:
      "Создать страницу-виджет Mini App ТОЛЬКО по явному запросу пользователя («виджет», «интерактивный», «Mini App», «веб-страница»). " +
      "Для обычного «табель»/«отчёт» по умолчанию используй PDF (coffee_timesheet_pdf / generate_report timesheet-report). " +
      "Используй template='timesheet' + data.rows для виджета-табеля или document с блоками. " +
      "Не отправляет сообщение: после создания вызови mini_widget_send. Не используй send_widget/sendWidget.",
    parameters: CreateSchema,
    async execute(_id, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<ToolJson>> {
      const session = getSessionContext(ctx.sessionManager.getSessionId());
      if (!session?.chatId) return fail("mini_widget_create доступен только в Telegram-чате.");
      const ownerError = requireOwner(session.userId);
      if (ownerError) return fail(ownerError);
      const built = buildDocument({ ...params, ...(params.chatId ? { chatId: params.chatId } : {}) });
      if (!built.ok) return fail(built.error);
      try {
        const widget = withRepo((repo) =>
          repo.create({
            ownerUserId: session.userId,
            ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
            document: built.document,
            ...(built.document.meta?.expiresAt ? { expiresAt: built.document.meta.expiresAt } : {}),
          }),
        );
        const route = buildWidgetRoute(widget.id);
        const details: ToolJson = {
          widgetId: widget.id,
          route,
          previewUrl: previewFor(widget.id),
          version: widget.version,
          title: widget.title,
          kind: widget.kind,
        };
        return ok(
          `Виджет создан: ${widget.title} (${widget.id}). Теперь вызови mini_widget_send с widgetId=${widget.id}.`,
          details,
        );
      } catch (error) {
        return fail(`Не удалось создать виджет: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  pi.registerTool({
    name: "mini_widget_send",
    label: "Отправить виджет Mini App в чат",
    description:
      "Отправить созданный виджет в текущий или указанный чат, где бот является участником. " +
      "В личке будет web_app-кнопка, в группе — URL-кнопка t.me/<bot>/<app>?startapp=w_<id>_<token>. " +
      "Для группы виджет должен иметь access={mode:'chat', chatId} (можно указать chatId при создании).",
    parameters: SendSchema,
    async execute(_id, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<ToolJson>> {
      const session = getSessionContext(ctx.sessionManager.getSessionId());
      if (!session?.chatId) return fail("mini_widget_send доступен только в Telegram-чате.");
      const ownerError = requireOwner(session.userId);
      if (ownerError) return fail(ownerError);
      const targetChatId = (params.chatId ?? session.chatId).trim();
      const targetType = targetChatId.startsWith("-") ? "group" : "private";
      if (targetType === "private" && targetChatId !== session.chatId && targetChatId !== session.userId) {
        return fail("Нельзя отправить виджет другому пользователю в личку: отправка доступна только в текущий чат.");
      }
      if (targetType === "group" && targetChatId !== session.chatId) {
        try {
          const rec = getChatRegistryService().get(targetChatId);
          if (!rec || rec.status !== "active") {
            return fail(`Бот не состоит в активном чате ${targetChatId}. Сначала добавьте бота в группу.`);
          }
        } catch (error) {
          return fail(`Не удалось проверить чат ${targetChatId}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const sender = getTelegramMiniAppSender();
      if (!sender) return fail("Telegram-бот сейчас не запущен — виджет отправить некуда.");
      try {
        return await withRepoAsync(async (repo) => {
          let widget = repo.get(params.widgetId);
          if (!widget) return fail(`Виджет ${params.widgetId} не найден.`);
          if (widget.ownerUserId !== session.userId) return fail("Этот виджет принадлежит другому владельцу.");
          let route: string;
          if (targetType === "group") {
            if (widget.access.mode === "owner") {
              const validated = validateWidgetDocument({
                ...widget.document,
                access: { mode: "chat", chatId: targetChatId },
              });
              if (!validated.ok || !validated.document) {
                return fail(`Не удалось привязать виджет к чату: ${validated.errors.join("; ")}`);
              }
              const updated = repo.update(widget.id, session.userId, { document: validated.document });
              if (!updated) return fail("Не удалось обновить доступ виджета.");
              widget = updated;
            }
            if (widget.access.mode !== "chat" || widget.access.chatId !== targetChatId) {
              return fail(
                "Виджет уже привязан к другому чату. Создай новый виджет с chatId этого чата.",
              );
            }
            const issued = repo.issueAccessToken(widget.id, targetChatId);
            route = buildWidgetRoute(widget.id, issued.token);
          } else {
            route = buildWidgetRoute(widget.id);
          }
          const caption = params.caption?.trim()
            ? escapeHtml(params.caption.trim()).slice(0, 1024)
            : formatWidgetAnnouncement(widget.document, { updatedAt: widget.updatedAt });
          const buttonText = params.buttonText?.trim() || "Открыть виджет";
          const result = await sender({
            chatId: Number(targetChatId),
            chatType: targetType,
            route,
            caption,
            buttonText,
            ...(params.threadId ? { threadId: params.threadId } : {}),
          });
          if (!result.ok) return fail(`Не удалось отправить виджет: ${result.error ?? "неизвестная ошибка"}`);
          repo.addMessage({
            widgetId: widget.id,
            chatId: targetChatId,
            chatType: targetType,
            ...(result.messageId !== undefined ? { messageId: result.messageId } : {}),
            buttonKind: result.buttonKind ?? (targetType === "private" ? "web_app" : "url"),
          });
          repo.recordEvent(widget.id, session.userId, "sent", {
            chatId: targetChatId,
            chatType: targetType,
            buttonKind: result.buttonKind,
          });
          return ok(
            `Виджет отправлен в чат ${targetChatId}. ${result.url ?? ""}`.trim(),
            {
              widgetId: widget.id,
              chatId: targetChatId,
              url: result.url,
              ...(result.messageId !== undefined ? { messageId: result.messageId } : {}),
              buttonKind: result.buttonKind ?? (targetType === "private" ? "web_app" : "url"),
            },
          );
        });
      } catch (error) {
        return fail(`Не удалось отправить виджет: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  pi.registerTool({
    name: "mini_widget_update",
    label: "Обновить виджет Mini App",
    description: "Обновить документ/данные/заголовок/срок виджета. Версия увеличивается; открытые страницы увидят новые данные после обновления.",
    parameters: UpdateSchema,
    async execute(_id, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<ToolJson>> {
      const session = getSessionContext(ctx.sessionManager.getSessionId());
      if (!session?.chatId) return fail("mini_widget_update доступен только в Telegram-чате.");
      const ownerError = requireOwner(session.userId);
      if (ownerError) return fail(ownerError);
      try {
        return await withRepo((repo) => {
          const existing = repo.get(params.widgetId);
          if (!existing) return fail(`Виджет ${params.widgetId} не найден.`);
          if (existing.ownerUserId !== session.userId) return fail("Этот виджет принадлежит другому владельцу.");
          let nextDoc = existing.document;
          if (params.document !== undefined || params.template !== undefined) {
            const built = buildDocument({
              ...(params.document !== undefined ? { document: params.document } : {}),
              ...(params.template !== undefined ? { template: params.template } : {}),
              ...(params.data !== undefined ? { data: params.data } : {}),
              ...(params.chatId ? { chatId: params.chatId } : {}),
              ...(params.access !== undefined ? { access: params.access } : {}),
              ...(params.title !== undefined ? { title: params.title } : {}),
              ...(params.description !== undefined ? { description: params.description } : {}),
            });
            if (!built.ok) return fail(built.error);
            nextDoc = built.document;
          } else if (params.title !== undefined || params.description !== undefined || params.access !== undefined || params.chatId !== undefined) {
            const adjusted = applyAccessAndExpiry(
              {
                ...existing.document,
                ...(params.title !== undefined ? { title: params.title } : {}),
                ...(params.description !== undefined ? { description: params.description } : {}),
              },
              {
                ...(params.access !== undefined ? { access: params.access } : {}),
                ...(params.chatId ? { chatId: params.chatId } : {}),
              },
            );
            if (!adjusted.ok) return fail(adjusted.error);
            nextDoc = adjusted.document;
          }
          const updated = repo.update(params.widgetId, session.userId, {
            ...(nextDoc !== existing.document ? { document: nextDoc } : {}),
            ...(params.expiresInHours !== undefined
              ? { expiresAt: new Date(Date.now() + params.expiresInHours * 3600_000).toISOString() }
              : {}),
            ...(params.status === "active" || params.status === "revoked" || params.status === "expired"
              ? { status: params.status }
              : {}),
          });
          if (!updated) return fail(`Виджет ${params.widgetId} не найден.`);
          return ok(`Виджет обновлён: ${updated.title} (версия ${updated.version}).`, {
            widgetId: updated.id,
            version: updated.version,
            title: updated.title,
            status: updated.status,
          });
        });
      } catch (error) {
        return fail(`Не удалось обновить виджет: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  pi.registerTool({
    name: "mini_widget_list",
    label: "Список виджетов Mini App",
    description: "Показать виджеты владельца: id, название, тип, статус, версия, привязка к чату.",
    parameters: ListSchema,
    async execute(_id, _params, _signal, _onUpdate, ctx): Promise<AgentToolResult<ToolJson>> {
      const session = getSessionContext(ctx.sessionManager.getSessionId());
      if (!session?.chatId) return fail("mini_widget_list доступен только в Telegram-чате.");
      const ownerError = requireOwner(session.userId);
      if (ownerError) return fail(ownerError);
      try {
        const list = withRepo((repo) => repo.list(session.userId).map((w) => ({
          widgetId: w.id,
          title: w.title,
          kind: w.kind,
          status: w.status,
          version: w.version,
          ...(w.access.chatId ? { chatId: w.access.chatId } : {}),
          updatedAt: w.updatedAt,
        })));
        return ok(list.length ? `Виджетов: ${list.length}` : "Виджетов пока нет.", { widgets: list });
      } catch (error) {
        return fail(`Не удалось получить список виджетов: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  pi.registerTool({
    name: "mini_widget_revoke",
    label: "Отозвать виджет Mini App",
    description: "Отозвать виджет: все launch-токены и просмотр становятся недоступны (кроме владельца).",
    parameters: WidgetIdSchema,
    async execute(_id, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<ToolJson>> {
      const session = getSessionContext(ctx.sessionManager.getSessionId());
      if (!session?.chatId) return fail("mini_widget_revoke доступен только в Telegram-чате.");
      const ownerError = requireOwner(session.userId);
      if (ownerError) return fail(ownerError);
      try {
        return withRepo((repo) => {
          const updated = repo.revoke(params.widgetId, session.userId);
          if (!updated) return fail(`Виджет ${params.widgetId} не найден.`);
          return ok(`Виджет ${params.widgetId} отозван.`, { widgetId: updated.id, status: updated.status });
        });
      } catch (error) {
        return fail(`Не удалось отозвать виджет: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });

  pi.registerTool({
    name: "mini_widget_delete",
    label: "Удалить виджет Mini App",
    description: "Удалить виджет и его токены доступа.",
    parameters: WidgetIdSchema,
    async execute(_id, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<ToolJson>> {
      const session = getSessionContext(ctx.sessionManager.getSessionId());
      if (!session?.chatId) return fail("mini_widget_delete доступен только в Telegram-чате.");
      const ownerError = requireOwner(session.userId);
      if (ownerError) return fail(ownerError);
      try {
        return withRepo((repo) => {
          const deleted = repo.delete(params.widgetId, session.userId);
          if (!deleted) return fail(`Виджет ${params.widgetId} не найден.`);
          return ok(`Виджет ${params.widgetId} удалён.`, { widgetId: params.widgetId, deleted: true });
        });
      } catch (error) {
        return fail(`Не удалось удалить виджет: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });
}
