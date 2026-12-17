import { isRecord } from "./guards.js";
import { validateWidgetDocument } from "./schema.js";
import type {
  WidgetAccessSpec,
  WidgetAction,
  WidgetBlock,
  WidgetDocument,
  WidgetKind,
  WidgetTableColumn,
  WidgetTableCell,
  WidgetTemplateId,
  WidgetValidationResult,
} from "./types.js";

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asAccess(input: Record<string, unknown>): WidgetAccessSpec | undefined {
  if (input.access !== undefined) return input.access as WidgetAccessSpec;
  const chatId = typeof input.chatId === "string" ? input.chatId.trim() : "";
  return chatId ? { mode: "chat", chatId } : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function baseDoc(
  kind: WidgetKind,
  defaultTitle: string,
  input: Record<string, unknown>,
  blocks: WidgetBlock[],
  actions?: WidgetAction[],
): Record<string, unknown> {
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : defaultTitle;
  const description = typeof input.description === "string" && input.description.trim() ? input.description.trim() : undefined;
  const access = asAccess(input);
  const expiresAt = typeof input.expiresAt === "string" && input.expiresAt ? input.expiresAt : undefined;
  const sourceTool = typeof input.sourceTool === "string" ? input.sourceTool : undefined;
  return {
    schemaVersion: 1,
    kind,
    title,
    ...(description ? { description } : {}),
    ...(access ? { access } : {}),
    blocks,
    ...(actions?.length ? { actions } : {}),
    meta: {
      template: kind === "report" ? "report" : kind,
      ...(sourceTool ? { sourceTool } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    },
  };
}

function buildTimesheet(input: Record<string, unknown>): Record<string, unknown> {
  const rawRows = asArray(input.rows);
  const rows: Array<Record<string, WidgetTableCell>> = [];
  let totalHours = 0;
  let overtime = 0;
  let pending = 0;
  for (const raw of rawRows) {
    if (!isRecord(raw)) continue;
    const hours = asNumber(raw.hours, 0);
    totalHours += hours;
    overtime += asNumber(raw.overtime, 0);
    const status = asString(raw.status, "");
    if (/ожид|pending/i.test(status)) pending += 1;
    rows.push({
      date: asString(raw.date, ""),
      employee: asString(raw.employee, ""),
      shift: asString(raw.shift, ""),
      hours,
      status,
    });
  }
  const metrics = Array.isArray(input.metrics)
    ? input.metrics
    : [
        { label: "Смен", value: String(rows.length) },
        { label: "Часов", value: String(totalHours) },
        { label: "Переработка", value: `${overtime} ч`, ...(overtime > 0 ? { tone: "warning" } : {}) },
        ...(pending > 0 ? [{ label: "Ожидают", value: String(pending), tone: "warning" }] : []),
      ];
  const tableBlock: WidgetBlock = {
    type: "table",
    id: "shifts",
    title: "Смены",
    filterBy: ["date", "employee", "status"],
    columns: [
      { key: "date", label: "Дата", type: "date" },
      { key: "employee", label: "Сотрудник", type: "text" },
      { key: "shift", label: "Смена", type: "text" },
      { key: "hours", label: "Часы", type: "number" },
      { key: "status", label: "Статус", type: "badge" },
    ],
    rows,
  };
    const palette = ["#2f6bff", "#1b8f5a", "#a855f7", "#e68a00", "#0f8b8d", "#c2417a", "#7c5cff", "#bd4b4b"];
    const employeeColors = new Map<string, string>();
    const calendarEvents = rows
      .filter((row) => typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date))
      .map((row) => {
        const status = typeof row.status === "string" ? row.status : "";
        const pending = /ожид|pending/i.test(status);
        const employee = String(row.employee || "Смена");
        if (!employeeColors.has(employee)) employeeColors.set(employee, palette[employeeColors.size % palette.length]!);
        return {
          date: String(row.date),
          title: employee,
          color: employeeColors.get(employee),
          ...(row.shift ? { subtitle: String(row.shift) } : {}),
          ...(typeof row.hours === "number" ? { hours: row.hours } : {}),
          ...(status ? { status } : {}),
          ...(pending ? { tone: "warning" as const } : status ? { tone: "success" as const } : {}),
        };
      });
  const calendarBlock: WidgetBlock = {
    type: "calendar",
    id: "shifts-calendar",
    title: "Календарь смен",
    events: calendarEvents,
  };
  const blocks: WidgetBlock[] = [
    { type: "metrics", items: metrics as never },
    {
      type: "tabs",
      tabs: [
        { label: "Календарь", blocks: [calendarBlock] },
        { label: "Таблица", blocks: [tableBlock] },
      ],
    },
    {
      type: "callout",
      tone: "default",
      text: typeof input.updatedAt === "string" ? `Данные обновлены ${input.updatedAt}` : "Данные актуальны на момент открытия.",
    },
  ];
  const actions: WidgetAction[] | undefined =
    input.allowApprove === false
      ? undefined
      : [
          {
            id: "timesheet.approve",
            label: "Утвердить табель",
            permission: "owner",
            confirm: "Утвердить табель?",
          },
        ];
  return baseDoc("timesheet", "Табель сотрудников", input, blocks, actions);
}

function buildFinance(input: Record<string, unknown>): Record<string, unknown> {
  const currency = asString(input.currency, "₽");
  const total = asNumber(input.total, 0);
  const budget = asNumber(input.budget, 0);
  const rawCats = asArray(input.categories);
  const categories = rawCats
    .filter(isRecord)
    .map((c) => ({ label: asString(c.name, "—"), value: asNumber(c.amount, 0) }));
  const metrics: Array<Record<string, unknown>> = [
    { label: "Расходы", value: `${total.toFixed(0)} ${currency}` },
  ];
  if (budget > 0) {
    metrics.push({ label: "Бюджет", value: `${budget.toFixed(0)} ${currency}` });
    metrics.push({ label: "Остаток", value: `${(budget - total).toFixed(0)} ${currency}`, tone: budget - total < 0 ? "danger" : "success" });
  }
  const blocks: WidgetBlock[] = [
    { type: "metrics", items: metrics as never },
    ...(categories.length
      ? [{ type: "bars", title: "По категориям", items: categories } satisfies WidgetBlock]
      : []),
    {
      type: "callout",
      tone: "default",
      text: typeof input.updatedAt === "string" ? `Данные обновлены ${input.updatedAt}` : "Данные актуальны на момент открытия.",
    },
  ];
  return baseDoc("finance", "Расходы", input, blocks);
}

function buildApprovals(input: Record<string, unknown>): Record<string, unknown> {
  const items = asArray(input.items).filter(isRecord);
  const pending = items.filter((i) => asString(i.status, "pending") === "pending").length;
  const rows = items.map((i) => ({
    title: asString(i.title, "—"),
    status: asString(i.status, "pending"),
    id: asString(i.id, ""),
  }));
  const blocks: WidgetBlock[] = [
    {
      type: "metrics",
      items: [
        { label: "Ожидают", value: String(pending), ...(pending > 0 ? { tone: "warning" as const } : {}) },
        { label: "Всего", value: String(items.length) },
      ],
    },
    {
      type: "table",
      id: "approvals",
      columns: [
        { key: "title", label: "Согласование", type: "text" },
        { key: "status", label: "Статус", type: "badge" },
      ],
      rows,
    },
  ];
  const actions: WidgetAction[] | undefined =
    input.allowActions === false
      ? undefined
      : [
          { id: "approve", label: "Одобрить", permission: "owner" },
          { id: "deny", label: "Отклонить", permission: "owner", variant: "destructive" },
        ];
  return baseDoc("approvals", "Согласования", input, blocks, actions);
}

function buildTasks(input: Record<string, unknown>): Record<string, unknown> {
  const items = asArray(input.items ?? input.rows).filter(isRecord);
  const rows = items.map((i) => ({
    title: asString(i.title, "—"),
    status: asString(i.status, "open"),
    due: asString(i.due, ""),
  }));
  const open = rows.filter((r) => !/done|готово|закрыт/i.test(r.status)).length;
  const blocks: WidgetBlock[] = [
    {
      type: "metrics",
      items: [
        { label: "Всего", value: String(rows.length) },
        { label: "Открытых", value: String(open), ...(open > 0 ? { tone: "warning" as const } : {}) },
      ],
    },
    {
      type: "table",
      id: "tasks",
      filterBy: ["status"],
      columns: [
        { key: "title", label: "Задача", type: "text" },
        { key: "status", label: "Статус", type: "badge" },
        { key: "due", label: "Срок", type: "date" },
      ],
      rows,
    },
  ];
  return baseDoc("tasks", "Задачи", input, blocks);
}

function buildReport(input: Record<string, unknown>): Record<string, unknown> {
  const columns = asArray(input.columns) as WidgetTableColumn[];
  const rows = asArray(input.rows).filter(isRecord) as Array<Record<string, WidgetTableCell>>;
  const blocks: WidgetBlock[] = [];
  if (Array.isArray(input.metrics) && input.metrics.length) {
    blocks.push({ type: "metrics", items: input.metrics as never });
  }
  blocks.push({ type: "table", id: "report", columns, rows });
  return baseDoc("report", "Отчёт", input, blocks);
}

export function buildWidgetFromTemplate(
  template: WidgetTemplateId,
  input: unknown,
): WidgetValidationResult {
  if (!isRecord(input)) return { ok: false, errors: ["template input: must be an object"] };
  let doc: Record<string, unknown>;
  switch (template) {
    case "timesheet":
      doc = buildTimesheet(input);
      break;
    case "finance":
      doc = buildFinance(input);
      break;
    case "approvals":
      doc = buildApprovals(input);
      break;
    case "tasks":
      doc = buildTasks(input);
      break;
    case "report":
      doc = buildReport(input);
      break;
  }
  const validated = validateWidgetDocument(doc);
  return validated;
}

export function templateDocument(template: WidgetTemplateId, document: WidgetDocument): WidgetDocument {
  return { ...document, meta: { ...document.meta, template } };
}
