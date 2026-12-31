/**
 * W-P2: карточка «Источники календаря» 1-к-1 с концептом: рабочие кнопки
 * «Подключить» (Google OAuth-коннектор) и «Добавить» (.ics через API W13).
 */
import { esc } from "../lib/html.js";

export interface CalendarSourceIcs {
  id: string;
  name: string;
  status: string;
  lastSyncAt?: string | null;
  error?: string | null;
}

export interface CalendarSourcesView {
  ics: CalendarSourceIcs[];
  google: { configured: boolean; connected: boolean };
}

export const EMPTY_CALENDAR_SOURCES: CalendarSourcesView = { ics: [], google: { configured: false, connected: false } };

/** Разбирает ответ GET /calendar/sources: {ok, sources:[{id,connected,...}]}. */
export function parseCalendarSources(raw: unknown): CalendarSourcesView {
  const list = Array.isArray((raw as { sources?: unknown })?.sources) ? ((raw as { sources: unknown[] }).sources) : [];
  const out: CalendarSourcesView = { ics: [], google: { configured: false, connected: false } };
  for (const entry of list as Array<Record<string, unknown>>) {
    if (entry?.id === "ics" && Array.isArray(entry.connections)) {
      out.ics = (entry.connections as Array<Record<string, unknown>>).map((conn) => ({
        id: String(conn.id ?? ""),
        name: String(conn.name ?? "Календарь"),
        status: String(conn.status ?? "active"),
        lastSyncAt: conn.lastSyncAt ? String(conn.lastSyncAt) : null,
        error: conn.error ? String(conn.error) : null,
      }));
    }
    if (entry?.id === "google") {
      out.google = { configured: Boolean(entry.configured), connected: Boolean(entry.connected) };
    }
  }
  return out;
}

export interface CalendarSourcesForm {
  adding?: boolean;
  url?: string;
  name?: string;
  busy?: boolean;
  error?: string;
}

export function calendarSourcesHtml(sources: CalendarSourcesView, form: CalendarSourcesForm = {}): string {
  const googleAction = sources.google.connected
    ? `<button class="btn small sec" type="button" data-action="connector-disconnect" data-provider="google_calendar">Отключить</button>`
    : sources.google.configured
      ? `<button class="btn small pri" type="button" data-action="connector-connect" data-provider="google_calendar">Подключить</button>`
      : `<button class="btn small sec" type="button" disabled title="Не заданы GRIHA_GOOGLE_CLIENT_ID/SECRET">Не настроен</button>`;
  const googlePill = sources.google.connected ? `<span class="pill ok">подключён</span>` : `<span class="pill neu">не подключён</span>`;
  const icsRows = sources.ics
    .map((conn) => `<div class="kv ics-row"><span>${esc(conn.name)}${conn.error ? ` <span class="pill err">ошибка</span>` : ""}</span><span class="row-actions"><button class="btn small sec" type="button" data-action="calendar-ics-sync" data-id="${esc(conn.id)}">Синхронизировать</button><button class="btn small sec" type="button" data-action="calendar-ics-delete" data-id="${esc(conn.id)}" aria-label="Удалить ${esc(conn.name)}">✕</button></span></div>`)
    .join("");
  const formHtml = form.adding
    ? `<div class="ics-form">
        <input class="ics-url" type="url" inputmode="url" data-input="calendar-ics-url" value="${esc(form.url ?? "")}" placeholder="https://calendar.example.com/team.ics" aria-label="Ссылка на .ics" autocomplete="off">
        <input class="ics-name" type="text" data-input="calendar-ics-name" value="${esc(form.name ?? "")}" placeholder="Название (необязательно)" aria-label="Название подписки" autocomplete="off">
        ${form.error ? `<div class="ics-error" role="alert">${esc(form.error)}</div>` : ""}
        <div class="row-actions"><button class="btn small pri" type="button" data-action="calendar-ics-save"${form.busy ? " disabled" : ""}>${form.busy ? "Сохраняю…" : "Сохранить"}</button><button class="btn small sec" type="button" data-action="calendar-ics-cancel">Отмена</button></div>
      </div>`
    : "";
  const addButton = form.adding ? "" : `<button class="btn small sec" type="button" data-action="calendar-ics-add">Добавить</button>`;
  return `<div class="card calendar-sources"><div class="lbl">Источники календаря</div>
    <div class="kv"><span>Гриша · задачи и напоминания<br><small>Встроено · источник правды</small></span><span class="pill ok">вкл</span></div>
    <div class="kv"><span>Google Calendar<br><small>Двусторонняя синхронизация</small></span><span class="row-actions">${googlePill}${googleAction}</span></div>
    <div class="kv"><span>CalDAV / .ics<br><small>Любой календарь по ссылке</small></span>${addButton}</div>
    ${icsRows}${formHtml}
  </div>`;
}
