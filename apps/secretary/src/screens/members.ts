/** Team members and employee assignments screens (pure renderers). */
import { esc, fmtDate } from "../lib/html.js";

export interface MemberSummary {
  id: string;
  displayName?: string;
  telegramId?: string;
  role: string;
  chatAccess?: boolean;
  chatAccessEditable?: boolean;
  dailyTokenBudget?: number;
  usageToday?: { totalTokens: number; costUsd: number; calls: number };
  usageMonth?: { totalTokens: number; costUsd: number; calls: number };
}

export interface AssignmentSummary {
  id: string;
  title: string;
  instructions: string;
  status: string;
  allowedTools: string[];
  assigneeUserId: string;
  assigneeName?: string;
  eventsCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AssignmentEvent {
  id: number;
  type: string;
  actorUserId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

const MEMBER_ROLE_LABELS: Record<string, string> = {
  owner: "суперадмин",
  admin: "администратор",
  employee: "сотрудник",
  member: "пользователь",
  viewer: "только чтение",
};

export function membersScreenHtml(input: { members: MemberSummary[] }): string {
  const rows = input.members.map((m) => `<div class="card flat" style="margin-bottom:8px">
    <div class="row between"><b>${esc(m.displayName ?? m.id)}</b><span class="chip">${esc(MEMBER_ROLE_LABELS[m.role] ?? m.role)}</span></div>
    <div class="tiny">${m.telegramId ? `Telegram: ${esc(m.telegramId)}` : "вход по приглашению"}</div>
    ${m.usageToday ? `<div class="kv-line"><span>Сегодня</span><span>${m.usageToday.totalTokens} ток. · $${m.usageToday.costUsd.toFixed(4)}</span></div>` : ""}
    ${m.usageMonth ? `<div class="kv-line"><span>За месяц</span><span>${m.usageMonth.totalTokens} ток. · $${m.usageMonth.costUsd.toFixed(4)}</span></div>` : ""}
    <div class="kv-line"><span>Дневной лимит</span><span>${m.dailyTokenBudget && m.dailyTokenBudget > 0 ? `${m.dailyTokenBudget} ток.` : "без лимита"}</span></div>
    ${m.role !== "owner" ? `<div class="row" style="margin-top:8px;gap:8px">
      <select id="member-role-${esc(m.id)}" class="search" style="margin:0;flex:1">
        ${["admin", "employee", "member", "viewer"].map((role) => `<option value="${role}" ${m.role === role ? "selected" : ""}>${esc(MEMBER_ROLE_LABELS[role] ?? role)}</option>`).join("")}
      </select>
      <input id="member-budget-${esc(m.id)}" class="search" style="margin:0;flex:1" type="number" min="0" step="1000" placeholder="дневной лимит" value="${esc(m.dailyTokenBudget && m.dailyTokenBudget > 0 ? m.dailyTokenBudget : 0)}" />
      <button class="btn small" data-action="member-save" data-id="${esc(m.id)}">Сохранить</button>
    </div>
    ${m.chatAccessEditable ? `<label class="person-room-row" style="margin-top:8px">
      <input type="checkbox" data-change="member-chat-access" data-id="${esc(m.id)}" ${m.chatAccess ? "checked" : ""} />
      <span class="person-room-name">Личный чат с Гришей</span>
    </label>` : ""}` : ""}
  </div>`).join("");
  return `<div class="card"><div class="card-title">Участники</div><div class="tiny">Суперадмин (owner) — всё, включая коды приглашения. Администратор — всё, кроме создания кодов. Пользователь — только комнаты.</div></div>${rows || `<div class="empty">Участников пока нет</div>`}`;
}

export function assignmentsScreenHtml(input: {
  canManage: boolean;
  canInvite?: boolean;
  members: MemberSummary[];
  assignments: AssignmentSummary[];
  shareInviteUrl: string | null;
  shareTelegramUrl: string | null;
  assignmentEvents: AssignmentEvent[] | null;
  assignmentEventsTitle: string;
}): string {
  const canManage = input.canManage;
  const membersOptions = input.members.filter((m) => m.role === "employee" || m.role === "member" || m.role === "viewer").map((m) => `<option value="${esc(m.id)}">${esc(m.displayName ?? m.id)} (${esc(m.role)})</option>`).join("");
  const createForm = canManage ? `<div class="card">
    <div class="card-title">Новое поручение</div>
    <label class="field-label">Сотрудник</label>
    <select id="assignment-assignee" class="search">${membersOptions || `<option value="">Нет сотрудников - сначала пригласите</option>`}</select>
    <label class="field-label" style="margin-top:8px">Название</label>
    <input id="assignment-title" type="text" placeholder="Например: подготовить табель" />
    <label class="field-label" style="margin-top:8px">Инструкция</label>
    <textarea id="assignment-instructions" rows="3" placeholder="Что должен сделать сотрудник и в каких рамках"></textarea>
    <label class="field-label" style="margin-top:8px">Разрешённые инструменты (через запятую)</label>
    <input id="assignment-tools" type="text" placeholder="task_list, memory_search, calendar_list" />
    <button class="btn" style="margin-top:8px" data-action="assignment-create">Создать поручение</button>
  </div>` : "";
  const inviteButton = input.canInvite === true ? `<div class="card flat" style="margin-bottom:8px"><div class="row between"><div><b>Сотрудники</b><div class="tiny">Пригласите сотрудника отдельно от общих чатов - он получит личный чат с Гришей и только назначенные поручения.</div></div><button class="btn small" data-action="invite-employee">Пригласить</button></div>${input.shareInviteUrl ? `<div class="share-banner" style="margin:8px 0 0"><code>${esc(input.shareInviteUrl)}</code>${input.shareTelegramUrl ? `<a class="btn small sec" href="${esc(input.shareTelegramUrl)}" target="_blank" rel="noopener">Telegram</a>` : ""}<button class="btn small" data-action="copy-share">Копировать</button></div>` : ""}</div>` : "";
  const cards = input.assignments.map((a) => `<div class="card flat" style="margin-bottom:8px">
    <div class="row between"><b>${esc(a.title)}</b><span class="chip ${a.status === "done" ? "ok" : a.status === "paused" ? "warn" : ""}">${esc(a.status)}</span></div>
    <div class="tiny">Кому: ${esc(a.assigneeName ?? a.assigneeUserId)}</div>
    <div class="tiny" style="margin-top:6px">${esc(a.instructions)}</div>
    ${a.allowedTools.length ? `<div class="chips" style="margin-top:6px">${a.allowedTools.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}</div>` : `<div class="tiny" style="margin-top:6px">Инструменты не выданы</div>`}
    <div class="row-actions" style="margin-top:8px">
      <button class="btn small sec" data-action="assignment-events" data-id="${esc(a.id)}" data-title="${esc(a.title)}">Прогресс</button>
      ${canManage ? `<button class="btn small sec" data-action="assignment-status" data-id="${esc(a.id)}" data-status="${a.status === "active" ? "paused" : "active"}">${a.status === "active" ? "Пауза" : "Возобновить"}</button>
      <button class="btn small sec" data-action="assignment-status" data-id="${esc(a.id)}" data-status="done">Завершить</button>` : ""}
    </div>
  </div>`).join("");
  const events = input.assignmentEvents ? `<div class="card"><div class="card-title">Прогресс: ${esc(input.assignmentEventsTitle)}</div>${input.assignmentEvents.length ? input.assignmentEvents.map((e) => `<div class="kv-line"><span>${esc(e.type)}</span><span>${esc(fmtDate(e.createdAt))}</span></div>`).join("") : `<div class="tiny">Событий пока нет</div>`}</div>` : "";
  return `${canManage ? inviteButton + createForm : `<div class="card"><div class="card-title">Мои поручения</div><div class="tiny">Выполняйте назначенные задачи в личном чате с Гришей.</div></div>`}${events}${cards || `<div class="empty">Поручений пока нет</div>`}`;
}
