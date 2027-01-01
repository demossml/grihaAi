/** W-P4: инспектор 1-к-1 с концептом: «Сводка дня», «Последние действия», «Контекст». */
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

export function inspectorSummaryHtml(day: CalendarDayView): string {
  if (day.items.length === 0) return `<div class="insp-empty">Событий на сегодня нет</div>`;
  const rows = day.items
    .slice(0, 3)
    .map((item) => `<div class="insp-row"><time>${esc(formatTime(item.startsAt) || "—")}</time><span>${esc(item.title)}</span></div>`)
    .join("");
  const more = day.items.length > 3 ? `<div class="insp-more">+ ещё ${day.items.length - 3}</div>` : "";
  return `<div class="insp-count">Событий: ${day.items.length}</div>${rows}${more}`;
}

export function inspectorHtml(input: InspectorInput): string {
  const actions = input.actions.length === 0
    ? `<div class="insp-empty">Пока пусто</div>`
    : input.actions
      .slice(0, 3)
      .map((action) => `<div class="insp-row"><span>${esc(action.text)}</span><time>${esc(action.at)}</time></div>`)
      .join("");
  const ctx = input.context;
  const summaryCard = `<div class="card">${inspectorSummaryHtml(input.day)}</div>`;
  const actionsCard = `<div class="card">${actions}</div>`;
  const ctxCard = `<div class="card">
      <small>${esc(ctx.title || "Текущий диалог")}</small>
      <small>Сообщений: ${esc(ctx.messages)}${ctx.participants ? ` · Участников: ${esc(ctx.participants)}` : ""}</small>
      <small>Режим: ${esc(ctx.mode)}</small>
    </div>`;
  return `<aside class="app-inspector insp" aria-label="Инспектор">
    <div><div class="lbl section-title">Сводка дня</div>${summaryCard}</div>
    <div><div class="lbl section-title">Последние действия</div>${actionsCard}</div>
    <div><div class="lbl section-title">Контекст</div>${ctxCard}</div>
    ${input.sourcesHtml ? `<div>${input.sourcesHtml}</div>` : ""}
    ${input.quickActions ? `<div><div class="lbl section-title">Быстрые действия</div><div class="card btn-row">${input.quickActions}</div></div>` : ""}
    ${input.roomPanel ?? ""}
  </aside>`;
}
