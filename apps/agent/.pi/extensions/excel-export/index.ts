/**
 * excel-export — реальная выгрузка XLSX (формулы + оформление).
 *
 * Инварианты:
 * - формат xlsx: контракт формата запрещает подмену PDF и наоборот;
 * - данные расходов — только из БД (DocumentsRepository), не из ответа LLM;
 * - итоги/сводки — формулы Excel (SUM / COUNTIF / SUMIF), пересчёт при открытии;
 * - файл регистрируется как session-file → доставляется автоматически.
 */
import { Type, type Static } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { getDocumentsRepository } from "../../../src/services/documents/index.js";
import { getUsersService } from "../../../src/services/UsersService.js";
import { getChatSetupService } from "../chat-setup/ChatSetupService.js";
import { assertCanReadChat, type GroupAccessDeps } from "../../../src/services/documents/groupHistoryTools.js";
import { resolveGroupQuery } from "../../../src/services/documents/resolveGroupQuery.js";
import {
  buildExpensesExcelSpec,
  writeExcelFile,
  type ExcelColumn,
  type ExcelSheetSpec,
  type ExcelWorkbookSpec,
} from "../../../src/services/excel/index.js";
import { setSessionFile } from "../../../src/utils/telegram/session-files.js";
import { checkFileDelivery, formatGuardMessage } from "../../../src/utils/telegram/output-format.js";
import { emit } from "@griha/observability";

const MAX_SHEET_ROWS = 5000;

const CellTypeSchema = Type.Union([
  Type.Literal("text"),
  Type.Literal("number"),
  Type.Literal("money"),
  Type.Literal("date"),
  Type.Literal("percent"),
]);

const ColumnSchema = Type.Object({
  key: Type.String({ description: "Ключ поля в строках (латиницей, без пробелов)." }),
  header: Type.String({ description: "Заголовок колонки для пользователя." }),
  type: Type.Optional(CellTypeSchema),
  width: Type.Optional(Type.Number({ minimum: 6, maximum: 60 })),
});

const RowSchema = Type.Record(
  Type.String(),
  Type.Union([Type.String(), Type.Number(), Type.Null()]),
);

const SheetSchema = Type.Object({
  name: Type.String({ description: "Имя листа (≤ 31 символа)." }),
  title: Type.Optional(Type.String()),
  subtitle: Type.Optional(Type.String()),
  columns: Type.Array(ColumnSchema, { minItems: 1, maxItems: 40 }),
  rows: Type.Array(RowSchema, { maxItems: MAX_SHEET_ROWS }),
  totals: Type.Optional(Type.Boolean({ description: "Строка ИТОГО с формулами SUM." })),
});

const ExportExcelSchema = Type.Object({
  title: Type.String({ description: "Заголовок файла/первого листа." }),
  fileName: Type.Optional(Type.String()),
  subtitle: Type.Optional(Type.String()),
  sheets: Type.Array(SheetSchema, { minItems: 1, maxItems: 10 }),
});
type ExportExcelParams = Static<typeof ExportExcelSchema>;

const ExportExpensesSchema = Type.Object({
  chatId: Type.Optional(Type.String({ description: "Только в личке; в группе берётся из сессии." })),
  groupQuery: Type.Optional(Type.String({ description: "Название группы в личке (если нет chatId)." })),
  threadId: Type.Optional(Type.String()),
  fromDate: Type.Optional(Type.String({ description: "YYYY-MM-DD, только по явному периоду." })),
  toDate: Type.Optional(Type.String({ description: "YYYY-MM-DD, только по явному периоду." })),
  fileName: Type.Optional(Type.String()),
});
type ExportExpensesParams = Static<typeof ExportExpensesSchema>;

function isGroupLikeChatId(chatId?: string): boolean {
  if (!chatId) return false;
  const n = Number(chatId);
  return Number.isFinite(n) && n < 0;
}

function aclDeps(): GroupAccessDeps {
  const setup = getChatSetupService();
  const users = getUsersService();
  return {
    isConfiguredSync: (chatId) => setup.isConfiguredSync(chatId),
    canManage: (userId) => users.canManage(userId),
    isAllowed: (userId, chatId) => users.isAllowed(userId, chatId),
    listConfiguredChatIds: async () =>
      (await setup.list()).filter((c) => c.status === "active").map((c) => c.chatId),
  };
}

function guard(args: { sessionId: string }): AgentToolResult<{ error?: string }> | null {
  const check = checkFileDelivery(args.sessionId, "xlsx");
  if (check.allowed) return null;
  return {
    content: [{ type: "text", text: formatGuardMessage(check.reason, "Excel") }],
    details: { error: "FORMAT_GUARD" },
  };
}

function normalizeSheets(sheets: ExportExcelParams["sheets"]): ExcelSheetSpec[] {
  return sheets.map((sheet) => {
    const seen = new Set<string>();
    const columns: ExcelColumn[] = sheet.columns
      .filter((c) => c.key.trim() && c.header.trim())
      .filter((c) => {
        const key = c.key.trim();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((c) => ({
        key: c.key.trim(),
        header: c.header.trim(),
        type: (c.type ?? "text") as ExcelColumn["type"],
        width: c.width,
      }));
    if (!columns.length) {
      throw new Error(`Лист «${sheet.name}»: нужна хотя бы одна колонка.`);
    }
    const keys = columns.map((c) => c.key);
    const rows = sheet.rows.map((row) => {
      const out: Record<string, string | number | null> = {};
      for (const key of keys) {
        const v = row[key];
        out[key] = v === undefined ? null : v;
      }
      return out;
    });
    return {
      name: sheet.name,
      title: sheet.title ?? sheet.name,
      subtitle: sheet.subtitle,
      columns,
      rows,
      totals: sheet.totals ?? true,
    };
  });
}

async function deliver(
  ctx: ExtensionContext,
  spec: ExcelWorkbookSpec,
  caption: string,
): Promise<AgentToolResult<{ path?: string; error?: string }>> {
  const written = await writeExcelFile(spec);
  setSessionFile(ctx.sessionManager.getSessionId(), written.filePath, caption);
  emit({
    component: "excel",
    event: "excel.export",
    ok: true,
    data: { sheets: written.sheetCount, rows: written.rowCount },
  });
  return {
    content: [
      {
        type: "text",
        text:
          `Excel готов: ${written.filePath}\n` +
          `Листов: ${written.sheetCount}, строк данных: ${written.rowCount}.\n` +
          "Формулы (SUM/COUNTIF/SUMIF) пересчитаются при открытии в Excel.",
      },
    ],
    details: { path: written.filePath },
  };
}

export default function excelExport(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "export_excel",
    label: "Export table to Excel",
    description:
      "Создать настоящий XLSX (не PDF) из переданных колонок и строк. " +
      "Оформление и строка ИТОГО с формулами SUM добавляются автоматически. " +
      "Использовать, когда пользователь просит Excel/таблицу в Excel. Данные — только реальные, без выдумки.",
    parameters: ExportExcelSchema,
    async execute(
      _toolCallId: string,
      params: ExportExcelParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ path?: string; error?: string }>> {
      const blocked = guard({ sessionId: ctx.sessionManager.getSessionId() });
      if (blocked) return blocked;
      try {
        const sheets = normalizeSheets(params.sheets);
        if (!sheets.some((s) => s.rows.length > 0)) {
          return {
            content: [{ type: "text", text: "Нет строк для выгрузки в Excel." }],
            details: { error: "EMPTY_EXPORT" },
          };
        }
        const spec: ExcelWorkbookSpec = {
          title: params.title,
          subtitle: params.subtitle,
          fileName: params.fileName ?? `${params.title}.xlsx`,
          sheets,
        };
        return await deliver(ctx, spec, `Таблица Excel: ${params.title}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Excel не создан: ${message}` }],
          details: { error: message },
        };
      }
    },
  });

  pi.registerTool({
    name: "export_expenses_excel",
    label: "Export expenses to Excel (DB)",
    description:
      "Выгрузить расходы из БД в XLSX: лист «Расходы» + сводки по назначению и " +
      "поставщикам с формулами SUMIF/COUNTIF. Использовать на просьбы «Excel/таблица " +
      "с расходами», «выгрузи расходы». Суммы — только из БД, не выдумывать.",
    parameters: ExportExpensesSchema,
    async execute(
      _toolCallId: string,
      params: ExportExpensesParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ path?: string; error?: string }>> {
      const sessionId = ctx.sessionManager.getSessionId();
      const blocked = guard({ sessionId });
      if (blocked) return blocked;

      const tctx = getSessionContext(sessionId);
      const userId = tctx?.userId;
      if (!userId) {
        return { content: [{ type: "text", text: "Не определён пользователь сессии." }], details: { error: "NO_USER" } };
      }

      let chatId: string;
      let chatTitle: string | undefined;
      if (isGroupLikeChatId(tctx?.chatId)) {
        chatId = tctx!.chatId!;
      } else {
        const setup = getChatSetupService();
        if (params.chatId?.trim()) {
          chatId = params.chatId.trim();
        } else if (params.groupQuery?.trim()) {
          const records = (await setup.list()).map((c) => ({ chatId: c.chatId, chatTitle: c.chatTitle }));
          const resolved = resolveGroupQuery(params.groupQuery.trim(), records);
          if (!resolved.ok) {
            return {
              content: [{ type: "text", text: resolved.message }],
              details: { error: resolved.code },
            };
          }
          chatId = resolved.chatId;
          chatTitle = resolved.title ?? undefined;
        } else {
          return {
            content: [{ type: "text", text: "В личке укажите группу: chatId или название группы." }],
            details: { error: "CHAT_REQUIRED" },
          };
        }
      }

      if (!(await assertCanReadChat(userId, chatId, aclDeps()))) {
        return {
          content: [{ type: "text", text: "Чат не настроен или нет доступа." }],
          details: { error: "ACL_DENIED" },
        };
      }

      chatTitle ??= getChatSetupService().getChatTitleSync(chatId);
      const result = buildExpensesExcelSpec(
        getDocumentsRepository(),
        {
          chatId,
          threadId: params.threadId ?? (isGroupLikeChatId(tctx?.chatId) ? tctx?.threadId : undefined),
          fromDate: params.fromDate,
          toDate: params.toDate,
        },
        { chatTitle },
      );
      if (!result.ok) {
        return { content: [{ type: "text", text: result.message }], details: { error: "EMPTY_EXPORT" } };
      }

      result.spec.fileName = params.fileName ?? result.spec.fileName;
      const period = params.fromDate || params.toDate
        ? `${params.fromDate ?? "…"} — ${params.toDate ?? "…"}`
        : "весь период";
      return deliver(ctx, result.spec, `Расходы в Excel · ${period}`);
    },
  });
}
