export type ToolChannel = "pwa" | "telegram" | "cli" | "cron";
export type ToolRisk = "low" | "medium" | "high";
export type ToolAvailabilityKey =
  | "always"
  | "http_skill"
  | "web_tools"
  | "coffee_secret"
  | "coffee_timesheet"
  | "connectors"
  | "evolution_owner";

export interface ToolCatalogEntry {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  domain: string;
  toolset: string;
  risk: ToolRisk;
  write: boolean;
  requiresApproval?: boolean;
  ownerOnly?: boolean;
  channels: ToolChannel[];
  availability?: ToolAvailabilityKey[];
  aliases?: string[];
}

export interface ToolCatalogDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

function tool(
  name: string,
  description: string,
  parameters: Record<string, unknown>,
  meta: Omit<ToolCatalogEntry, "name" | "description" | "parameters">,
): ToolCatalogEntry {
  return { name, description, parameters, ...meta };
}

const PWA = ["pwa", "telegram"] as const;
const READ = ["http_skill"] as const;

export const TOOL_CATALOG: readonly ToolCatalogEntry[] = [
  tool(
    "task_create",
    "Создать задачу пользователя.",
    {
      type: "object",
      properties: {
        title: { type: "string" },
        details: { type: "string" },
        dueAt: { type: "string", description: "ISO 8601 due date/time" },
        priority: { type: "string", enum: ["low", "normal", "high"] },
      },
      required: ["title"],
    },
    { domain: "task", toolset: "tasks", risk: "medium", write: true, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "task_list",
    "Показать задачи пользователя.",
    { type: "object", properties: { status: { type: "string" } } },
    { domain: "task", toolset: "tasks", risk: "low", write: false, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "reminder_create",
    "Создать напоминание на конкретное время (ISO 8601).",
    {
      type: "object",
      properties: { text: { type: "string" }, at: { type: "string", description: "ISO 8601 datetime" } },
      required: ["text", "at"],
    },
    { domain: "reminder", toolset: "reminder", risk: "medium", write: true, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "memory_save",
    "Сохранить долговременный факт/предпочтение пользователя.",
    {
      type: "object",
      properties: { text: { type: "string" }, kind: { type: "string", enum: ["preference", "fact", "decision", "task_context", "contact", "lesson"] } },
      required: ["text"],
    },
    { domain: "memory", toolset: "memory", risk: "medium", write: true, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "memory_search",
    "Найти факты в памяти пользователя.",
    { type: "object", properties: { query: { type: "string" } } },
    { domain: "memory", toolset: "memory", risk: "low", write: false, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "calendar_list",
    "Показать события подключённого календаря.",
    {
      type: "object",
      properties: { from: { type: "string", description: "ISO 8601 start" }, to: { type: "string", description: "ISO 8601 end" }, limit: { type: "number" } },
    },
    { domain: "calendar", toolset: "calendar", risk: "low", write: false, channels: [...PWA], availability: ["connectors"] },
  ),
  tool(
    "email_summary",
    "Показать сводку последних писем подключённой почты.",
    { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } } },
    { domain: "crm", toolset: "crm", risk: "low", write: false, channels: [...PWA], availability: ["connectors"] },
  ),
  tool(
    "http_request",
    "Выполнить внешний HTTP-запрос (GET/POST/PUT/PATCH/DELETE/HEAD) к API/сайту с SSRF-политикой, таймаутом, лимитом ответа и secretRef для токена (secret:NAME из сохранённых секретов, env:NAME или file:/path). Используй для health-check, API и внешних IP; не для внутренних адресов без allowlist.",
    {
      type: "object",
      properties: {
        url: { type: "string" },
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] },
        headers: { type: "object", additionalProperties: { type: "string" } },
        query: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } },
        json: {},
        body: { type: "string" },
        bodyEncoding: { type: "string", enum: ["text", "base64"] },
        auth: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["bearer", "header"] },
            secretRef: { type: "string", description: "env:NAME, file:/absolute/path или secret:NAME (сохранённый пользователем токен)" },
            header: { type: "string" },
          },
          required: ["type", "secretRef"],
        },
        timeoutMs: { type: "number" },
        maxBytes: { type: "number" },
        followRedirects: { type: "boolean" },
        responseFormat: { type: "string", enum: ["auto", "text", "json", "base64"] },
      },
      required: ["url"],
    },
    { domain: "web", toolset: "web", risk: "low", write: false, channels: [...PWA], availability: [...READ] },
  ),
  tool(
    "web_fetch",
    "Загрузить публичную http/https страницу и извлечь основной текст (markdown/text). Не для авторизованных API — для них используй http_request.",
    {
      type: "object",
      properties: {
        url: { type: "string", format: "uri" },
        extractMode: { type: "string", enum: ["markdown", "text"] },
        maxChars: { type: "number", minimum: 500, maximum: 30000 },
        offset: { type: "number", minimum: 0 },
      },
      required: ["url"],
    },
    { domain: "web", toolset: "web", risk: "low", write: false, channels: [...PWA], availability: ["http_skill", "web_tools"] },
  ),
  tool(
    "web_search",
    "Найти страницы в интернете по запросу; вернуть заголовок, URL и сниппет.",
    {
      type: "object",
      properties: {
        query: { type: "string" },
        count: { type: "number", minimum: 1, maximum: 10 },
        freshness: { type: "string", enum: ["day", "week", "month", "year", "any"] },
      },
      required: ["query"],
    },
    { domain: "web", toolset: "web", risk: "low", write: false, channels: [...PWA], availability: ["http_skill", "web_tools"] },
  ),
  tool(
    "coffee_sales_sellers",
    "Рейтинг продавцов 6.7 Coffee за месяц: общая продажа, количество продаж, средний чек, продажа десертов, продажа с картой лояльности, оплата банковской картой. Используй для запросов «рейтинг продавцов», «продажи по продавцам», «продажа десертов», «продажа с картой».",
    {
      type: "object",
      properties: {
        storeUuid: { type: "string", description: "UUID точки 6.7 Coffee (если известен)." },
        storeName: { type: "string", description: "Название точки, например «Арбат»." },
        month: { type: "string", description: "Месяц YYYY-MM; если не указан — текущий." },
      },
    },
    { domain: "finance", toolset: "finance", risk: "low", write: false, channels: [...PWA], availability: ["coffee_secret"] },
  ),
  tool(
    "coffee_timesheet_get",
    "Получить табель 6.7 Coffee по точке за день или месяц.",
    {
      type: "object",
      properties: {
        storeUuid: { type: "string" },
        storeName: { type: "string" },
        day: { type: "string", description: "YYYY-MM-DD" },
        month: { type: "string", description: "YYYY-MM" },
        staffId: { type: "number" },
      },
    },
    { domain: "documents", toolset: "documents", risk: "low", write: false, channels: [...PWA], availability: ["coffee_timesheet"] },
  ),
  tool(
    "coffee_timesheet_periods",
    "Получить доступные периоды табеля 6.7 Coffee.",
    {
      type: "object",
      properties: { storeUuid: { type: "string" }, storeName: { type: "string" }, year: { type: "number" } },
    },
    { domain: "documents", toolset: "documents", risk: "low", write: false, channels: [...PWA], availability: ["coffee_timesheet"] },
  ),
  tool(
    "coffee_timesheet_status",
    "Проверить статус табеля 6.7 Coffee по точке.",
    {
      type: "object",
      properties: { storeUuid: { type: "string" }, storeName: { type: "string" } },
    },
    { domain: "documents", toolset: "documents", risk: "low", write: false, channels: [...PWA], availability: ["coffee_timesheet"] },
  ),
  tool(
    "evolution_start_investigation",
    "Запустить расследование контура Evolution (только владелец). Для «подними контур исследования», «исследуй последние N сообщений», «проверь ошибки за час», «Гриша, ты ошибся».",
    {
      type: "object",
      properties: {
        question: { type: "string", description: "Что исследовать" },
        scope: { type: "object", description: "Scope: last_messages, last_window, turn, trace, error, all" },
        context: { type: "object", description: "turn_id, conversation_id, message_ids, correction" },
        budget: { type: "object", properties: { max_tokens: { type: "number" }, timeout_seconds: { type: "number" } } },
      },
    },
    { domain: "evolution", toolset: "evolution", risk: "medium", write: true, ownerOnly: true, channels: [...PWA], availability: ["evolution_owner"] },
  ),
  tool(
    "evolution_get_investigation",
    "Получить статус расследования Evolution по investigation_id.",
    { type: "object", properties: { investigation_id: { type: "string" } }, required: ["investigation_id"] },
    { domain: "evolution", toolset: "evolution", risk: "low", write: false, ownerOnly: true, channels: [...PWA], availability: ["evolution_owner"] },
  ),
  tool(
    "evolution_get_report",
    "Получить отчёт расследования Evolution по report_id.",
    { type: "object", properties: { report_id: { type: "string" } }, required: ["report_id"] },
    { domain: "evolution", toolset: "evolution", risk: "low", write: false, ownerOnly: true, channels: [...PWA], availability: ["evolution_owner"] },
  ),
  tool(
    "evolution_list_errors",
    "Показать сгруппированные ошибки Evolution.",
    { type: "object", properties: { status: { type: "string" }, limit: { type: "number" } } },
    { domain: "evolution", toolset: "evolution", risk: "low", write: false, ownerOnly: true, channels: [...PWA], availability: ["evolution_owner"] },
  ),
  tool(
    "evolution_logs_query",
    "Запросить логи Evolution по структурированным фильтрам.",
    {
      type: "object",
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        type: { type: "string" },
        severity: { type: "string" },
        module: { type: "string" },
        trace_id: { type: "string" },
        conversation_id: { type: "string" },
        turn_id: { type: "string" },
        q: { type: "string" },
        limit: { type: "number" },
      },
    },
    { domain: "evolution", toolset: "evolution", risk: "low", write: false, ownerOnly: true, channels: [...PWA], availability: ["evolution_owner"] },
  ),
  tool(
    "evolution_logs_sql",
    "Выполнить безопасный read-only SQL по логам Evolution (только владелец).",
    { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    { domain: "evolution", toolset: "evolution", risk: "low", write: false, ownerOnly: true, channels: [...PWA], availability: ["evolution_owner"] },
  ),
  tool(
    "expense_add",
    "Записать расход пользователя. Сумма положительная, валюта ISO (RUB/USD/EUR), дата ISO.",
    {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD" },
        vendor: { type: "string" },
        amount: { type: "number" },
        currency: { type: "string" },
        category: { type: "string" },
        paymentMethod: { type: "string" },
      },
      required: ["date", "vendor", "amount", "currency"],
    },
    { domain: "finance", toolset: "finance", risk: "medium", write: true, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "expense_list",
    "Показать расходы пользователя за период.",
    { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, category: { type: "string" } } },
    { domain: "finance", toolset: "finance", risk: "low", write: false, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "finance_summary",
    "Сводка расходов по валютам и категориям.",
    { type: "object", properties: { from: { type: "string" }, to: { type: "string" } } },
    { domain: "finance", toolset: "finance", risk: "low", write: false, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "invoice_add",
    "Создать счёт (invoice).",
    {
      type: "object",
      properties: { number: { type: "string" }, vendor: { type: "string" }, amount: { type: "number" }, currency: { type: "string" }, dueDate: { type: "string" } },
      required: ["number", "amount", "currency"],
    },
    { domain: "finance", toolset: "finance", risk: "medium", write: true, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "invoice_list",
    "Показать счета пользователя.",
    { type: "object", properties: { status: { type: "string" } } },
    { domain: "finance", toolset: "finance", risk: "low", write: false, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "invoice_set_status",
    "Изменить статус счёта. paid/cancelled требуют approval.",
    {
      type: "object",
      properties: { id: { type: "string" }, status: { type: "string", enum: ["draft", "sent", "due", "overdue", "paid", "cancelled"] } },
      required: ["id", "status"],
    },
    { domain: "finance", toolset: "finance", risk: "high", write: true, requiresApproval: true, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "cron_create",
    "Создать регулярное напоминание по RRULE (например FREQ=DAILY).",
    {
      type: "object",
      properties: {
        text: { type: "string" },
        rrule: { type: "string", description: "RRULE, например FREQ=DAILY" },
        dtstart: { type: "string", description: "ISO 8601 start time" },
      },
      required: ["text", "rrule", "dtstart"],
    },
    { domain: "reminder", toolset: "reminder", risk: "medium", write: true, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "cron_list",
    "Показать регулярные напоминания пользователя.",
    { type: "object", properties: {} },
    { domain: "reminder", toolset: "reminder", risk: "low", write: false, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "reminder_list",
    "Показать напоминания пользователя.",
    { type: "object", properties: {} },
    { domain: "reminder", toolset: "reminder", risk: "low", write: false, channels: [...PWA], availability: ["always"] },
  ),
  tool(
    "reminder_cancel",
    "Отменить напоминание по id.",
    { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    { domain: "reminder", toolset: "reminder", risk: "medium", write: true, channels: [...PWA], availability: ["always"] },
  ),
];

const byName = new Map(TOOL_CATALOG.map((entry) => [entry.name, entry]));

export function getToolCatalogEntry(name: string): ToolCatalogEntry | undefined {
  return byName.get(name);
}

export function toToolDefinition(entry: ToolCatalogEntry): ToolCatalogDefinition {
  return {
    type: "function",
    function: {
      name: entry.name,
      description: entry.description,
      parameters: entry.parameters,
    },
  };
}

export function catalogDefinitions(names?: readonly string[]): ToolCatalogDefinition[] {
  const selected = names ? new Set(names) : null;
  return TOOL_CATALOG.filter((entry) => !selected || selected.has(entry.name)).map(toToolDefinition);
}
