/**
 * W-P2: карточка «Источники календаря» 1-к-1 с концептом: рабочие кнопки
 * «Подключить» (Google OAuth-коннектор) и «Добавить» (.ics через API W13).
 */
import { esc } from "../lib/html.js";
import { isFlagEnabled } from "../lib/flags.js";

export interface CalendarSourceIcs {
  id: string;
  name: string;
  status: string;
  lastSyncAt?: string | null;
  error?: string | null;
}

export interface CalendarSourcesView {
  ics: CalendarSourceIcs[];
  caldav?: CalendarSourceIcs[];
  google: { configured: boolean; connected: boolean };
}

export const EMPTY_CALENDAR_SOURCES: CalendarSourcesView = { ics: [], google: { configured: false, connected: false } };

/** Разбирает ответ GET /calendar/sources: {ok, sources:[{id,connected,...}]}. */
export function parseCalendarSources(raw: unknown): CalendarSourcesView {
  const list = Array.isArray((raw as { sources?: unknown })?.sources) ? ((raw as { sources: unknown[] }).sources) : [];
  const out: CalendarSourcesView = { ics: [], google: { configured: false, connected: false } };
  for (const entry of list as Array<Record<string, unknown>>) {
    if (entry?.id === "caldav" && Array.isArray(entry.connections)) {
      out.caldav = (entry.connections as Array<Record<string, unknown>>).map((conn) => ({
        id: String(conn.id ?? ""),
        name: String(conn.name ?? "CalDAV"),
        status: String(conn.status ?? "active"),
        lastSyncAt: conn.lastSyncAt ? String(conn.lastSyncAt) : null,
        error: conn.error ? String(conn.error) : null,
      }));
    }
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
  provider?: "ics" | "caldav";
  url?: string;
  name?: string;
  username?: string;
  password?: string;
  busy?: boolean;
  error?: string;
}

export function calendarSourcesHtml(sources: CalendarSourcesView, form: CalendarSourcesForm = {}): string {
  const googleAction = sources.google.connected
    ? `<button class="btn sec act" type="button" data-action="connector-disconnect" data-provider="google_calendar">Отключить</button>`
    : sources.google.configured
      ? `<button class="btn sec pri act" type="button" data-action="connector-connect" data-provider="google_calendar">Подключить</button>`
      : `<button class="btn sec act" type="button" disabled title="Не заданы GRIHA_GOOGLE_CLIENT_ID/SECRET">Не настроен</button>`;
  const googlePill = sources.google.connected ? `<span class="pill ok">подключён</span>` : `<span class="pill neu">не подключён</span>`;
  const icsRows = sources.ics
    .map((conn) => `<div class="src"><span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg></span><div><b>${esc(conn.name)}${conn.error ? ` <span class="pill err">ошибка</span>` : ""}</b><small>${esc(conn.status === "active" ? "Синхронизируется" : conn.status)}${conn.lastSyncAt ? ` · ${esc(conn.lastSyncAt.slice(0, 16).replace("T", " "))}` : ""}</small></div><span class="row-actions"><button class="btn sec act" type="button" data-action="calendar-ics-sync" data-id="${esc(conn.id)}">Синхронизировать</button><button class="btn ghost" type="button" data-action="calendar-ics-delete" data-id="${esc(conn.id)}" aria-label="Удалить ${esc(conn.name)}">✕</button></span></div>`)
    .join("");
  const caldavRows = (sources.caldav ?? [])
    .map((conn) => `<div class="src"><span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg></span><div><b>${esc(conn.name)}${conn.error ? ` <span class="pill err">ошибка</span>` : ""}</b><small>${esc(conn.status === "active" ? "Синхронизируется" : conn.status)}</small></div><span class="row-actions"><button class="btn sec act" type="button" data-action="calendar-ics-sync" data-id="${esc(conn.id)}">Синхронизировать</button><button class="btn ghost" type="button" data-action="calendar-ics-delete" data-id="${esc(conn.id)}" aria-label="Удалить ${esc(conn.name)}">✕</button></span></div>`)
    .join("");
  const isCaldav = form.provider === "caldav";
  const providerSwitch = isFlagEnabled("design2027")
    ? `<div class="ics-provider-switch row-actions"><button class="btn small ${isCaldav ? "sec" : "pri"}" type="button" data-action="calendar-ics-add">.ics по ссылке</button><button class="btn small ${isCaldav ? "pri" : "sec"}" type="button" data-action="calendar-caldav-add">CalDAV (логин+пароль)</button></div>`
    : "";
  const formHtml = form.adding
    ? `<div class="ics-form">
        ${providerSwitch}
        <input class="ics-url" type="url" inputmode="url" data-input="calendar-ics-url" value="${esc(form.url ?? "")}" placeholder="${isCaldav ? "https://dav.example.com/" : "https://calendar.example.com/team.ics"}" aria-label="${isCaldav ? "Адрес CalDAV-сервера" : "Ссылка на .ics"}" autocomplete="off">
        ${isCaldav ? `<input class="ics-username" type="text" data-input="calendar-caldav-username" value="${esc(form.username ?? "")}" placeholder="Логин CalDAV" aria-label="Логин CalDAV" autocomplete="username"><input class="ics-password" type="password" data-input="calendar-caldav-password" value="${esc(form.password ?? "")}" placeholder="Пароль CalDAV" aria-label="Пароль CalDAV" autocomplete="current-password">` : ""}
        <input class="ics-name" type="text" data-input="calendar-ics-name" value="${esc(form.name ?? "")}" placeholder="Название (необязательно)" aria-label="Название подписки" autocomplete="off">
        ${form.error ? `<div class="ics-error" role="alert">${esc(form.error)}</div>` : ""}
        <div class="row-actions"><button class="btn small pri" type="button" data-action="calendar-ics-save"${form.busy ? " disabled" : ""}>${form.busy ? "Сохраняю…" : "Сохранить"}</button><button class="btn small sec" type="button" data-action="calendar-ics-cancel">Отмена</button></div>
      </div>`
    : "";
  const addButton = form.adding ? "" : `<button class="btn sec act" type="button" data-action="calendar-ics-add">Добавить</button>`;
  return `<div class="calendar-sources"><div class="lbl">Источники календаря</div>
    <div class="card">
      <div class="src"><span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg></span><div><b>Гриша · задачи и напоминания</b><small>Встроено · источник правды</small></div><span class="pill ok">вкл</span></div>
      <div class="src"><span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/></svg></span><div><b>Google Calendar</b><small>Двусторонняя синхронизация</small></div><span class="row-actions">${googlePill}${googleAction}</span></div>
      <div class="src"><span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg></span><div><b>CalDAV / .ics</b><small>Любой календарь по ссылке</small></div>${addButton}</div>
      ${caldavRows}${icsRows}${formHtml}
    </div>
  </div>`;
}
