/** Finance ledger screen (pure renderer). */
import { esc } from "../lib/html.js";

export interface FinanceCurrencySummary {
  currency: string;
  total: number;
  totalMinor: number;
  count: number;
  byCategory: Record<string, number>;
}

export interface FinanceExpenseItem {
  id: string;
  date: string;
  vendor: string;
  amount: number;
  currency: string;
  category?: string;
}

export interface FinanceInvoiceItem {
  id: string;
  number: string;
  vendor?: string;
  amount: number;
  currency: string;
  dueDate?: string;
  status: string;
}

export function financeScreenHtml(input: {
  summary: FinanceCurrencySummary[];
  mixed: boolean;
  expenses: FinanceExpenseItem[];
  invoices: FinanceInvoiceItem[];
}): string {
  const summary = input.summary.length
    ? input.summary.map((bucket) => `<div class="kv-line"><span>${esc(bucket.currency)} · ${bucket.count} операций</span><span><b>${esc(bucket.total)}</b></span></div>`).join("")
    : `<div class="muted">Расходов пока нет.</div>`;
  const expenses = input.expenses.length
    ? input.expenses.slice(0, 20).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.vendor)}</b><span>${esc(item.amount)} ${esc(item.currency)}</span></div><div class="tiny">${esc(item.date)}${item.category ? ` · ${esc(item.category)}` : ""}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Записей нет</div></div>`;
  const invoices = input.invoices.length
    ? input.invoices.slice(0, 20).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.number)}</b><span class="chip">${esc(item.status)}</span></div><div class="tiny">${esc(item.vendor ?? "")} ${esc(item.amount)} ${esc(item.currency)}${item.dueDate ? ` · до ${esc(item.dueDate.slice(0, 10))}` : ""}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Счетов нет</div></div>`;
  return `<div class="card">
    <div class="row between"><div class="card-title">Финансы</div><button class="btn small sec" type="button" data-action="finance-refresh">Обновить</button></div>
    ${input.mixed ? `<div class="tiny warn">Валюты показываются раздельно</div>` : ""}
    ${summary}
  </div>
  <div class="card">
    <div class="card-title">Новый расход</div>
    <div class="row" style="gap:6px;flex-wrap:wrap">
      <input id="fin-date" type="date" value="${new Date().toISOString().slice(0, 10)}" />
      <input id="fin-vendor" type="text" placeholder="Поставщик" />
      <input id="fin-amount" type="number" min="0.01" step="0.01" placeholder="Сумма" />
      <input id="fin-currency" type="text" value="RUB" maxlength="3" style="width:70px" />
      <input id="fin-category" type="text" placeholder="Категория" />
      <button class="btn small" type="button" data-action="finance-add-expense">Записать</button>
    </div>
  </div>
  <div class="section-title">Расходы</div><div class="card">${expenses}</div>
  <div class="section-title">Счета</div><div class="card">${invoices}</div>`;
}
