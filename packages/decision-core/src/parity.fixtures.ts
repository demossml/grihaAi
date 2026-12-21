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
  { text: "Запиши расход 450 рублей на кофе", domain: "finance", action: "expense.record", tools: ["expense_add"], approval: false },
  { text: "Сколько я потратил за месяц?", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Оплати счёт invoice-1", domain: "finance", action: "invoice.pay", tools: ["invoice_set_status", "invoice_list"], approval: true },
  { text: "Напомни завтра позвонить маме", domain: "reminder", action: "reminder.create", tools: ["reminder_create"], approval: false },
  { text: "Напоминай каждое утро в 9 делать зарядку", domain: "reminder", action: "reminder.schedule", tools: ["cron_create"], approval: false },
  { text: "Покажи события календаря", domain: "calendar", action: "calendar.list", tools: ["calendar_list"], approval: false },
  { text: "Покажи список задач", domain: "task", action: "task.list", tools: ["task_list"], approval: false },
  { text: "Сделай сводку расходов за месяц", domain: "finance", action: "expense.summary", tools: ["finance_summary", "expense_list"], approval: false },
  { text: "Покажи контакты клиентов", domain: "crm", action: "crm.list", tools: ["contact_list"], approval: false },
  { text: "Собери сводку по кофейне", domain: "web", action: "http.request", tools: ["http_request"], approval: false },
  { text: "Что решили в чате?", domain: "group", action: "group.summary", tools: ["group_catchup"], approval: false },
];
