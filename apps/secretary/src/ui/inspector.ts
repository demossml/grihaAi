/** W-P4 / v9: инспектор — три карточки .lbl + .card + .kv как в прототипе. */
import { esc } from "../lib/html.js";
import type { CalendarDayView } from "./calendar-view.js";
import { formatTime } from "./calendar-view.js";

export interface InspectorInput {
  day: CalendarDayView;
  today: string;
  actions: ReadonlyArray<{ text: string; at: string }>;
  context: { title: string; messages: number; mode: string; participants?: number };
  quickActions?: string;
  roomPanel?: string;
  /** 2027: источники календаря в правом инспекторе (прототип, строки 285–302). */
  sourcesHtml?: string;
}

function pluralEvents(count: number): string {
  if (count === 1) return "1 событие";
  if (count > 1 && count < 5) return `${count} события`;
  return `${count} событий`;
}

export function inspectorSummaryHtml(day: CalendarDayView): string {
  if (day.items.length === 0) return `<div class="insp-empty">Событий на сегодня нет</div>`;
  const summary = day.items
    .slice(0, 3)
    .map((item) => `${esc(item.title)}${item.startsAt ? ` в ${esc(formatTime(item.startsAt))}` : ""}`)
    .join(" · ");
  return `<b>${esc(pluralEvents(day.items.length))}</b><small>${summary}</small>`;
}

export function inspectorHtml(input: InspectorInput): string {
  const actions = input.actions.length === 0
    ? `<div class="insp-empty">Пока пусто</div>`
    : input.actions
      .slice(0, 3)
      .map((action) => `<div class="kv"><span>${esc(action.text)}</span><span>${esc(action.at)}</span></div>`)
      .join("");
  const ctx = input.context;
  const summaryCard = `<div class="card">${inspectorSummaryHtml(input.day)}</div>`;
  const actionsCard = `<div class="card">${actions}</div>`;
  const ctxCard = `<div class="card">
      <b>${esc(ctx.title || "Текущий диалог")}</b>
      <small>Сообщений: ${esc(ctx.messages)}${ctx.participants ? ` · Участников: ${esc(ctx.participants)}` : ""} · Режим: ${esc(ctx.mode)}</small>
    </div>`;
  return `<aside class="app-inspector insp" aria-label="Инспектор">
    <div><div class="lbl section-title">Сегодня</div>${summaryCard}</div>
    <div><div class="lbl section-title">Последние действия</div>${actionsCard}</div>
    <div><div class="lbl section-title">Контекст</div>${ctxCard}</div>
    ${input.sourcesHtml ? `<div>${input.sourcesHtml}</div>` : ""}
    ${input.quickActions ? `<div><div class="lbl section-title">Быстрые действия</div><div class="card btn-row">${input.quickActions}</div></div>` : ""}
    ${input.roomPanel ?? ""}
  </aside>`;
}
