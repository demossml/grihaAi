import type { Domain } from "./index.js";

export interface ParityFixture {
  text: string;
  domain: Domain;
  action: string;
  tools: string[];
  approval: boolean;
}

export const PARITY_FIXTURES: ParityFixture[] = [
  { text: "Привет, как дела?", domain: "chat", action: "chat.reply", tools: [], approval: false },
  { text: "Запомни, что я люблю кофе по утрам", domain: "memory", action: "memory.write", tools: ["memory_save"], approval: false },
  { text: "Что ты обо мне помнишь?", domain: "memory", action: "memory.read", tools: ["memory_search"], approval: false },
  { text: "Забудь, что я люблю кофе", domain: "memory", action: "memory.delete", tools: ["memory_delete"], approval: true },
  { text: "Запиши расход 450 рублей на кофе", domain: "finance", action: "expense.record", tools: ["expense_add"], approval: false },
  { text: "Сколько я потратил за месяц?", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Покажи расходы за неделю", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Создай счёт INV-2 на 12000 рублей", domain: "finance", action: "invoice.create", tools: ["invoice_set_status", "invoice_add"], approval: false },
  { text: "Оплати счёт invoice-1", domain: "finance", action: "invoice.pay", tools: ["invoice_set_status", "invoice_list"], approval: true },
  { text: "Напомни завтра позвонить маме", domain: "reminder", action: "reminder.create", tools: ["reminder_create"], approval: false },
  { text: "Покажи мои напоминания", domain: "reminder", action: "reminder.list", tools: ["reminder_list"], approval: false },
  { text: "Напоминай каждое утро в 9 делать зарядку", domain: "reminder", action: "reminder.schedule", tools: ["cron_create"], approval: false },
  { text: "Отмени напоминание", domain: "reminder", action: "reminder.cancel", tools: ["reminder_cancel"], approval: false },
  { text: "Покажи события календаря на завтра", domain: "calendar", action: "calendar.list", tools: ["calendar_list"], approval: false },
  { text: "Добавь встречу завтра в 15:00", domain: "calendar", action: "calendar.add", tools: ["event_add"], approval: false },
  { text: "Покажи список задач", domain: "task", action: "task.list", tools: ["task_list"], approval: false },
  { text: "Создай задачу купить молоко", domain: "task", action: "task.create", tools: ["task_create"], approval: false },
  { text: "Покажи контакты клиентов", domain: "crm", action: "crm.list", tools: ["contact_list"], approval: false },
  { text: "Добавь контакт Иван, телефон 123", domain: "crm", action: "crm.upsert", tools: ["contact_upsert"], approval: false },
  { text: "Собери сводку по кофейне", domain: "web", action: "http.request", tools: ["http_request"], approval: false },
  { text: "Сделай HTTP запрос к app.67coffee.ru/health", domain: "web", action: "http.request", tools: ["http_request"], approval: false },
  { text: "Что решили в чате?", domain: "group", action: "group.summary", tools: ["group_catchup"], approval: false },
  { text: "Покажи follow-up по чату", domain: "group", action: "group.summary", tools: ["group_catchup"], approval: false },
  { text: "Сделай сводку расходов за месяц", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Найди документ по аренде", domain: "documents", action: "documents.default", tools: ["generate_expense_report"], approval: false },
  { text: "Сформируй отчёт по расходам", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Создай напоминание на пятницу", domain: "reminder", action: "reminder.create", tools: ["reminder_create"], approval: false },
  { text: "Покажи бюджет на месяц", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Сделай отчёт по продажам", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Настрой политику approval для платежей", domain: "admin", action: "policy.set", tools: [], approval: true },
  { text: "Запомни решение команды: релиз в пятницу", domain: "memory", action: "memory.write", tools: ["memory_save"], approval: false },
  { text: "Покажи последние письма", domain: "crm", action: "crm.email", tools: ["email_summary"], approval: false },
  { text: "Что в моём календаре?", domain: "calendar", action: "calendar.list", tools: ["calendar_list"], approval: false },
  { text: "Сделай сводку дня", domain: "chat", action: "chat.reply", tools: [], approval: false },
  { text: "Проверь память о клиенте Иване", domain: "crm", action: "crm.default", tools: [], approval: false },
  { text: "Добавь задачу позвонить поставщику", domain: "task", action: "task.create", tools: ["task_create"], approval: false },
];
