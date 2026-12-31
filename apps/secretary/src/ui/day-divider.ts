/** Q1: разделитель дня в ленте («Сегодня» / «Вчера» / «31 декабря»). */
import { esc } from "../lib/html.js";

const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

/** Дата в формате YYYY-MM-DD в заданной таймзоне (по умолчанию — локальной). */
export function dayKey(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function dayDividerLabel(iso: string, todayIso: string): string {
  const key = dayKey(iso);
  if (!key) return "";
  const todayKey = dayKey(todayIso);
  const yesterday = dayKey(new Date(Date.parse(todayIso) - 86_400_000).toISOString());
  if (key === todayKey) return "Сегодня";
  if (key === yesterday) return "Вчера";
  const [, month, day] = key.split("-");
  const monthIndex = Number(month) - 1;
  if (monthIndex < 0 || monthIndex > 11) return key;
  return `${Number(day)} ${MONTHS[monthIndex]}`;
}

export function dayDividerHtml(label: string): string {
  return `<div class="daypill" role="separator">${esc(label)}</div>`;
}
