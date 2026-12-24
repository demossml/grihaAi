/** Global search and daily digest screens (pure renderers). */
import { esc, fmtDate } from "../lib/html.js";

export interface SearchResultsView {
  query: string;
  total: number;
  groups: {
    conversations: Array<{ id: string; title?: string; kind?: string; updatedAt: string }>;
    messages: Array<{ id: string; conversationId: string; conversationTitle?: string; content: string; createdAt: string }>;
    tasks: Array<{ id: string; title: string; details?: string; status: string }>;
    memory: Array<{ id: string; text: string; kind: string }>;
    widgets: Array<{ id: string; title: string; description?: string; kind: string }>;
  };
}

export function searchScreenHtml(input: { query: string; results: SearchResultsView | null }): string {
  const q = input.query.trim();
  const res = input.results;
  const item = (label: string, sub: string, action: string, attrs: string): string =>
    `<button class="btn sec" style="width:100%;text-align:left;margin-bottom:6px" data-action="${action}" ${attrs}><b>${esc(label)}</b>${sub ? `<div class="tiny">${esc(sub)}</div>` : ""}</button>`;
  let results = "";
  if (res) {
    const g = res.groups;
    const convs = g.conversations.length
      ? `<div class="section-title">Чаты</div>${g.conversations.map((c) => item(c.title || `Чат от ${fmtDate(c.updatedAt)}`, c.kind === "group" ? "общий чат" : "личный чат", "search-open", `data-kind="conversation" data-id="${esc(c.id)}"`)).join("")}`
      : "";
    const msgs = g.messages.length
      ? `<div class="section-title">Сообщения</div>${g.messages.map((m) => item(m.content.slice(0, 140), `${m.conversationTitle || "чат"} · ${fmtDate(m.createdAt)}`, "search-open", `data-kind="message" data-id="${esc(m.conversationId)}"`)).join("")}`
      : "";
    const tasks = g.tasks.length
      ? `<div class="section-title">Задачи</div>${g.tasks.map((t) => item(t.title, t.details || t.status, "search-open", `data-kind="task" data-id="${esc(t.id)}"`)).join("")}`
      : "";
    const memory = g.memory.length
      ? `<div class="section-title">Память</div>${g.memory.map((m) => item(m.text.slice(0, 160), m.kind, "search-open", `data-kind="memory" data-id="${esc(m.id)}"`)).join("")}`
      : "";
    const widgets = g.widgets.length
      ? `<div class="section-title">Виджеты</div>${g.widgets.map((w) => item(w.title, w.description || w.kind, "search-open", `data-kind="widget" data-id="${esc(w.id)}"`)).join("")}`
      : "";
    results = res.total === 0
      ? `<div class="card flat"><div class="muted">Ничего не найдено по запросу «${esc(res.query)}».</div></div>`
      : `<div class="card">${convs}${msgs}${tasks}${memory}${widgets}</div>`;
  } else if (q) {
    results = `<div class="card flat"><div class="muted">Поиск…</div></div>`;
  }
  return `<div class="card">
    <div class="card-title">Поиск по всему</div>
    <div class="row" style="gap:6px">
      <input id="search-input" type="text" placeholder="Чаты, задачи, память, виджеты" value="${esc(q)}" data-input="search-query" />
      <button class="btn small" type="button" data-action="search-run">Найти</button>
    </div>
  </div>${results}`;
}

export interface DigestView {
  generatedAt: string;
  tasks: {
    overdue: Array<{ id: string; title: string; status: string; dueAt?: string }>;
    dueSoon: Array<{ id: string; title: string; status: string; dueAt?: string }>;
    openCount: number;
  };
  reminders: Array<{ id: string; text: string; nextRunAt?: string }>;
  conversations: Array<{ id: string; title?: string; updatedAt: string }>;
  usage: { today: { totalTokens: number } };
}

export function digestScreenHtml(input: { digest: DigestView | null }): string {
  const d = input.digest;
  if (!d) {
    return `<div class="card"><div class="card-title">Сводка дня</div><div class="muted">Загрузка…</div><div class="btn-row" style="margin-top:8px"><button class="btn small sec" type="button" data-action="digest-refresh">Обновить</button></div></div>`;
  }
  const taskRow = (t: DigestView["tasks"]["overdue"][number]): string => `<div class="provider-item"><div class="row between"><b>${esc(t.title)}</b><span class="chip warn">${esc(t.status)}</span></div>${t.dueAt ? `<div class="tiny">${esc(fmtDate(t.dueAt))}</div>` : ""}</div>`;
  const overdue = d.tasks.overdue.length ? d.tasks.overdue.map(taskRow).join("") : `<div class="empty"><div class="tiny">Просроченных задач нет</div></div>`;
  const dueSoon = d.tasks.dueSoon.length ? d.tasks.dueSoon.map(taskRow).join("") : `<div class="empty"><div class="tiny">Задач на 24 часа нет</div></div>`;
  const reminders = d.reminders.length
    ? d.reminders.map((r) => `<div class="provider-item"><b>${esc(r.text)}</b><div class="tiny">${r.nextRunAt ? esc(fmtDate(r.nextRunAt)) : ""}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Напоминаний на 24 часа нет</div></div>`;
  const conversations = d.conversations.length
    ? d.conversations.map((c) => `<button class="btn sec" style="width:100%;text-align:left;margin-bottom:6px" type="button" data-action="search-open" data-kind="conversation" data-id="${esc(c.id)}"><b>${esc(c.title || `Чат от ${fmtDate(c.updatedAt)}`)}</b><div class="tiny">${esc(fmtDate(c.updatedAt))}</div></button>`).join("")
    : `<div class="empty"><div class="tiny">Чатов нет</div></div>`;
  return `<div class="card">
    <div class="row between"><div class="card-title">Сводка дня</div><button class="btn small sec" type="button" data-action="digest-refresh">Обновить</button></div>
    <div class="tiny">${esc(fmtDate(d.generatedAt))} · открытых задач: ${d.tasks.openCount} · токенов сегодня: ${d.usage.today.totalTokens}</div>
  </div>
  <div class="section-title">Просрочено</div><div class="card">${overdue}</div>
  <div class="section-title">На 24 часа</div><div class="card">${dueSoon}</div>
  <div class="section-title">Напоминания</div><div class="card">${reminders}</div>
  <div class="section-title">Последние чаты</div><div class="card">${conversations}</div>`;
}
