import { esc, fmtDate } from "../lib/html.js";

export interface InboxRequestItem {
  id: string;
  kind: string;
  title: string;
  body?: Record<string, unknown>;
  status: string;
  priority?: string;
  created_at?: string;
  conversation_id?: string | null;
  response?: Record<string, unknown>;
}

export interface InboxApprovalItem {
  id: string;
  toolName: string;
  risk: string;
  status: string;
  conversationId?: string | null;
  createdAt?: string;
}

export interface InboxScreenModel {
  items: InboxRequestItem[];
  approvals: InboxApprovalItem[];
  counts?: { pendingRequests: number; pendingApprovals: number };
  filter?: "pending" | "history";
}

export function inboxScreenHtml(model: InboxScreenModel): string {
  const filter = model.filter ?? "pending";
  const requests = model.items.filter((item) => filter === "pending" ? item.status === "pending" : item.status !== "pending");
  const approvals = filter === "pending" ? model.approvals.filter((item) => item.status === "pending") : model.approvals.filter((item) => item.status !== "pending");
  const count = model.counts ?? { pendingRequests: requests.length, pendingApprovals: approvals.length };
  const requestRows = requests.map((item) => `<div class="provider-item">
    <div class="row between"><b>${esc(item.title)}</b><span class="chip warn">${esc(item.kind)}</span></div>
    <div class="tiny">${esc(item.created_at ? fmtDate(item.created_at) : "")}</div>
    ${filter === "pending" ? `<div class="row-actions">
      <button class="btn small" data-action="inbox-answer" data-id="${esc(item.id)}" data-status="answered">Ответить</button>
      <button class="btn small sec" data-action="inbox-answer" data-id="${esc(item.id)}" data-status="approved">Одобрить</button>
      <button class="btn small sec" data-action="inbox-answer" data-id="${esc(item.id)}" data-status="declined">Отклонить</button>
    </div>` : `<div class="tiny">Ответ: ${esc(JSON.stringify(item.response ?? {}))}</div>`}
  </div>`).join("");
  const approvalRows = approvals.map((item) => `<div class="provider-item">
    <div class="row between"><b>${esc(item.toolName)}</b><span class="chip warn">${esc(item.risk)}</span></div>
    <div class="tiny">${esc(item.createdAt ? fmtDate(item.createdAt) : "")}</div>
    ${filter === "pending" ? `<div class="row-actions">
      <button class="btn small" data-action="approval-approve" data-id="${esc(item.id)}">Разрешить</button>
      <button class="btn small sec" data-action="approval-reject" data-id="${esc(item.id)}">Отклонить</button>
    </div>` : `<div class="tiny">Статус: ${esc(item.status)}</div>`}
  </div>`).join("");
  const list = requestRows || approvalRows
    ? `${approvalRows}${requestRows}`
    : `<div class="empty"><div class="tiny">${filter === "pending" ? "Нет ожидающих запросов" : "История пуста"}</div></div>`;
  return `<div class="card flat">
    <div class="row between">
      <div><div class="card-title">Входящие</div><div class="muted">Запросы агентов и подтверждения в одной очереди.</div></div>
      <span class="chip warn">${count.pendingRequests + count.pendingApprovals} ждут</span>
    </div>
    <div class="row" style="gap:6px;margin:10px 0">
      <button class="btn small ${filter === "pending" ? "" : "sec"}" data-action="inbox-tab" data-tab="pending">Ожидают</button>
      <button class="btn small ${filter === "history" ? "" : "sec"}" data-action="inbox-tab" data-tab="history">История</button>
    </div>
  </div>
  <div class="card">${list}</div>`;
}
