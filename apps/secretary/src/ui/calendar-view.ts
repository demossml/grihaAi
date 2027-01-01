/**
 * Дизайн 2027 · Комнаты, Календарь, нижний бар, галочки, карточки задач.
 * Чистые рендер-функции (строка HTML) — покрыты unit-тестами, вставляются через setInnerHtml.
 */
import { esc, safeUrl } from "../lib/html.js";
import { isFlagEnabled } from "../lib/flags.js";

export type CalendarItemKind = "meeting" | "task" | "order" | "reminder";

export interface CalendarItemView {
  id: string;
  kind: CalendarItemKind;
  title: string;
  date: string;
  startsAt: string | null;
  allDay: boolean;
  status: string;
  roomId?: string | null;
  roomName?: string | null;
  endsAt?: string | null;
  assigneeId?: string | null;
  source?: { type: string; id: string };
  notes?: string;
  location?: string;
  meetLink?: string;
}

export interface CalendarDayView {
  date: string;
  items: CalendarItemView[];
  counts: { meeting: number; task: number; order: number; reminder: number };
}

export interface ChatListEntry {
  id: string;
  kind: "grisha" | "room";
  title: string;
  preview: string;
  time: string;
  unread: number;
  color?: "v" | "a" | "b" | "t" | "o";
}

const KIND_CLASS: Record<CalendarItemKind, string> = { meeting: "meeting", task: "task", order: "task", reminder: "remind" };
const KIND_LABEL: Record<CalendarItemKind, string> = { meeting: "встреча", task: "задача", order: "поручение", reminder: "напоминание" };

const WEEKDAYS = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

export function formatTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function weekdayRu(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return WEEKDAYS[d.getUTCDay()] ?? "";
}

export type CalendarViewMode = "week" | "day" | "month";

const VIEW_LABELS: Array<{ mode: CalendarViewMode; label: string }> = [
  { mode: "week", label: "Неделя" },
  { mode: "day", label: "День" },
  { mode: "month", label: "Месяц" },
];

/** W-P2: сегмент «Неделя / День / Месяц». */
export function calendarViewToggleHtml(view: CalendarViewMode): string {
  const buttons = VIEW_LABELS
    .map((item) => `<button class="seg-btn${item.mode === view ? " on" : ""}" type="button" role="tab" aria-selected="${item.mode === view}" data-action="calendar-view" data-view="${item.mode}">${item.label}</button>`)
    .join("");
  return `<div class="seg cal-seg" role="tablist" aria-label="Вид календаря">${buttons}</div>`;
}

/** Прибавление дней к YYYY-MM-DD (UTC-арифметика без DST-сюрпризов). */
export function shiftDate(date: string, days: number): string {
  const base = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(base)) return date;
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10);
}

/** W-P2: сетка месяца (6 недель с понедельника), точки на днях с событиями. */
export function monthGridHtml(days: readonly CalendarDayView[], selected: string, today: string, anchor: string): string {
  const safeAnchor = /^\d{4}-\d{2}-\d{2}$/.test(anchor) ? anchor : selected;
  const [year, month] = safeAnchor.split("-").map(Number) as [number, number];
  const first = `${safeAnchor.slice(0, 7)}-01`;
  const firstWeekday = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Пн = 0
  const start = shiftDate(first, -firstWeekday);
  const byDate = new Map(days.map((day) => [day.date, day]));
  const cells: string[] = [];
  for (let i = 0; i < 42; i += 1) {
    const date = shiftDate(start, i);
    const day = byDate.get(date);
    const count = day?.items.length ?? 0;
    const dotKinds = (day?.items ?? []).slice(0, 3).map((item) => `<i class="k-${esc(item.kind)}"></i>`).join("");
    const dots = count > 0 ? `<span class="dots">${isFlagEnabled("design2027") ? dotKinds : "<i></i>".repeat(Math.min(count, 3))}</span>` : "";
    const cls = ["md", date === selected ? "on" : "", date === today ? "today" : "", Number(date.slice(5, 7)) !== month ? "other" : "", count > 0 ? "has" : ""].filter(Boolean).join(" ");
    cells.push(`<button class="${cls}" type="button" data-action="calendar-day" data-date="${esc(date)}" aria-label="${esc(date)}"${date === selected ? ' aria-pressed="true"' : ""}><span>${Number(date.slice(8, 10))}</span>${dots}</button>`);
  }
  const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((d) => `<div class="md-head" aria-hidden="true">${d}</div>`).join("");
  const legend = isFlagEnabled("design2027") ? `<div class="month-legend"><span><i class="k-meeting"></i>встреча</span><span><i class="k-task"></i>задача</span><span><i class="k-reminder"></i>напоминание</span></div>` : "";
  return `<div class="month-grid" role="grid" aria-label="${esc(`${year}-${String(month).padStart(2, "0")}`)}">${weekdays}${cells.join("")}</div>${legend}`;
}

/** Десктопный календарь-док над композером. */
export function calendarDockHtml(day: CalendarDayView, days: CalendarDayView[], today: string): string {
  const total = day.items.length;
  const next = day.items.find((i) => !i.allDay && i.startsAt);
  const strip = days
    .map((d) => {
      const on = d.date === day.date ? " on" : "";
      const has = d.items.length > 0 ? " has" : "";
      const num = Number(d.date.slice(8, 10));
      return `<button class="dc${on}${has}" type="button" data-action="calendar-day" data-date="${esc(d.date)}"><small>${esc(weekdayRu(d.date))}</small><b>${esc(num)}</b><span class="dot"></span></button>`;
    })
    .join("");
  const nextLine = next ? `<b>${esc(formatTime(next.startsAt))}</b> — ${esc(next.title)}` : total ? "Есть задачи на день" : "На сегодня пусто";
  return `<div class="caldock" role="group" aria-label="Календарь"><div class="caldock-inner">
    <button class="today-btn" type="button" data-action="calendar-today">Сегодня<span class="n">${esc(total)}</span></button>
    ${strip}
    <button class="more" type="button" data-action="calendar-open" data-date="${esc(today)}">Календарь →</button>
  </div><div class="caldock-next" aria-live="polite">${nextLine}</div></div>`;
}

/** Q-1:1: десктопная лента дней прототипа — .daystrip > .day (не путать с мобильной .ph-days). */
export function desktopDayStripHtml(days: CalendarDayView[], selected: string): string {
  const cells = days
    .map((d) => {
      const on = d.date === selected ? " today" : "";
      const dots = d.items.slice(0, 3).map((item) => {
        const cls = item.kind === "meeting" ? "" : item.kind === "reminder" ? ' class="t"' : ' class="w"';
        return `<i${cls}></i>`;
      }).join("");
      return `<button class="day${on}" type="button" data-action="calendar-day" data-date="${esc(d.date)}" aria-pressed="${d.date === selected}"><small>${esc(weekdayRu(d.date))}</small><b>${esc(Number(d.date.slice(8, 10)))}</b><div class="dots">${dots}</div></button>`;
    })
    .join("");
  return `<div class="daystrip" role="group" aria-label="Дни">${cells}</div>`;
}

/** Мобильная лента дней. */
export function dayStripHtml(days: CalendarDayView[], selected: string): string {
  const cells = days
    .map((d) => {
      const on = d.date === selected ? " on" : "";
      const has = d.items.length > 0 ? " has" : "";
      return `<button class="d${on}${has}" type="button" data-action="calendar-day" data-date="${esc(d.date)}" aria-pressed="${d.date === selected}"><small>${esc(weekdayRu(d.date))}</small><b>${esc(Number(d.date.slice(8, 10)))}</b><i></i></button>`;
    })
    .join("");
  return `<div class="ph-days" role="group" aria-label="Дни">${cells}</div>`;
}

/** Мобильная агенда прототипа: только .tm + .info (b + small), без тегов и кнопок. */
export function mobileAgendaHtml(day: CalendarDayView): string {
  if (day.items.length === 0) return `<div class="agenda"><div class="emptybox"><b>Пусто</b><small>На этот день задач и встреч нет.</small></div></div>`;
  const items = day.items
    .map((item) => {
      const tm = item.allDay && !item.startsAt ? "весь день" : formatTime(item.startsAt);
      const detail = item.notes || item.location || KIND_LABEL[item.kind];
      return `<div class="ev ${KIND_CLASS[item.kind]}${item.status === "done" ? " is-done" : ""}" data-action="calendar-item-open" data-id="${esc(item.id)}" data-kind="${esc(item.kind)}"><div class="tm">${esc(tm)}</div><div class="info"><b>${esc(item.title)}</b><small>${esc(detail)}</small></div></div>`;
    })
    .join("");
  return `<div class="agenda">${items}</div>`;
}

/** Агенда дня (десктоп и мобайл). */
export function agendaHtml(day: CalendarDayView): string {
  if (day.items.length === 0) return `<div class="agenda"><div class="emptybox"><b>Пусто</b><small>На этот день задач и встреч нет.</small></div></div>`;
  const items = day.items
    .map((item) => {
      const tm = item.allDay && !item.startsAt ? "весь день" : formatTime(item.startsAt);
      const sourceId = item.source?.id ?? item.id.replace(/^[a-z]+:/, "");
      const detail = item.notes || item.location || (item.kind === "meeting"
        ? (item.status === "tentative" ? "Предварительно" : "Подтверждено")
        : item.kind === "task" || item.kind === "order"
          ? (item.status === "done" ? "Выполнено" : item.status === "overdue" ? "Просрочено" : "Ждёт вашего решения")
          : (item.status === "active" ? "Напоминание Гриши" : "Напоминание"));
      const kindPill = item.kind === "meeting" ? "acc" : item.kind === "reminder" ? "ok" : "warn";
      const statusPill = item.kind === "meeting"
        ? `<span class="pill ${item.status === "tentative" ? "warn" : "ok"}">${item.status === "tentative" ? "предварительно" : "подтверждено"}</span>`
        : item.kind === "reminder"
          ? `<span class="pill neu">личный чат</span>`
          : item.status === "done"
            ? `<span class="pill ok">готово</span>`
            : item.status === "overdue"
              ? `<span class="pill err">просрочено</span>`
              : `<span class="pill neu">${item.kind === "order" ? "поручение" : "в работе"}</span>`;
      const roomName = (item as { roomName?: string | null }).roomName;
      const roomPill = roomName ? `<span class="pill neu">комната «${esc(roomName)}»</span>` : "";
      const badge = item.kind === "order" && item.status === "open"
        ? `<span class="pill acc">принять</span><span class="pill neu">отклонить</span>`
        : item.kind === "task" && item.status !== "done"
          ? `<button class="btn pri" type="button" data-action="task-complete" data-task-id="${esc(sourceId)}">Готово</button>`
          : item.kind === "reminder"
            ? `<button class="btn sec" type="button" data-action="reminder-done" data-id="${esc(sourceId)}">Готово</button>`
            : "";
      const open = isFlagEnabled("design2027") && item.kind === "meeting"
        ? `<button class="btn sec" type="button" data-action="calendar-item-open" data-id="${esc(item.id)}">Открыть</button>`
        : "";
      return `<div class="ev ${KIND_CLASS[item.kind]}${item.status === "done" ? " is-done" : ""}" data-action="calendar-item-open" data-id="${esc(item.id)}" data-kind="${esc(item.kind)}"><div class="tm">${esc(tm)}</div><div class="info"><b>${esc(item.title)}</b><small>${esc(detail)}</small><div class="tags"><span class="pill ${kindPill}">${esc(KIND_LABEL[item.kind])}</span>${roomPill}${statusPill}</div></div>${badge}${open}</div>`;
    })
    .join("");
  return `<div class="agenda">${items}</div>`;
}

/** Колонка «Чаты» (вариант full — экран «Комнаты» на мобайле). */
/** W-P1: одна строка списка чатов (вынесено, чтобы фильтр поиска перерисовывал только список). */
export function chatItemHtml(e: ChatListEntry, activeId?: string): string {
  const active = e.id === activeId ? " on" : "";
  const colorVariant = e.color ?? "v";
  const iconSvg = colorVariant === "a" || colorVariant === "o"
    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6l4 6-4 6M13 6l4 6-4 6"/></svg>`
    : colorVariant === "v" || colorVariant === "t"
      ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>`
      : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z"/></svg>`;
  const icon = e.kind === "grisha"
    ? `<span class="ci orbwrap"><span class="orb"></span></span>`
    : `<span class="ci ${esc(colorVariant)}">${iconSvg}</span>`;
  const unread = e.unread > 0 ? `<span class="unread">${esc(e.unread)}</span>` : "";
  return `<a class="chat-item${active}" href="${safeUrl(e.kind === "grisha" ? "/chat" : `/rooms/${e.id}`)}" data-chat-id="${esc(e.id)}" data-action="chat-open" data-kind="${e.kind}">${icon}<span class="txt"><b>${esc(e.title)}</b><small>${esc(e.preview)}</small></span><span class="side-meta"><time>${esc(e.time)}</time>${unread}</span></a>`;
}

export function chatListHtml(entries: ChatListEntry[], activeId?: string, variant: "compact" | "full" = "compact"): string {
  const rows = entries.map((e) => chatItemHtml(e, activeId)).join("");
  const cls = variant === "full" ? "chats full" : "chats";
  return `<div class="${cls}" data-variant="${variant}"><div class="chats-head"><b>${variant === "full" ? "Комнаты" : "Чаты"}</b></div><div class="chats-list">${rows}</div></div>`;
}

/** Нижний бар мобайла: Чат · Календарь · Задачи · Память (как сайдбар 2027); «Ещё» и «Комнаты» — из шапки экрана. */
export function mobileNavHtml(active: "chat" | "calendar" | "tasks" | "memory" | ""): string {
  const items: Array<{ key: "chat" | "calendar" | "tasks" | "memory"; label: string; href: string; d: string }> = [
    { key: "chat", label: "Чат", href: "/chat", d: "M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" },
    { key: "calendar", label: "Календарь", href: "/calendar", d: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" },
    { key: "tasks", label: "Задачи", href: "/tasks", d: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" },
    { key: "memory", label: "Память", href: "/memory", d: "M12 3a6 6 0 0 0-6 6c0 2 1 3 2 4v4h8v-4c1-1 2-2 2-4a6 6 0 0 0-6-6zM9 21h6" },
  ];
  return `<nav class="ph-nav" aria-label="Основная навигация">${items
    .map((i) => `<a href="${safeUrl(i.href)}"${i.key === active ? ' class="on" aria-current="page"' : ""} data-action="nav" data-screen="${i.key}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${i.d}"/></svg>${esc(i.label)}</a>`)
    .join("")}</nav>`;
}

/** Галочки сообщения: одна — доставлено, две — прочитано всеми (read). */
export function ticksHtml(state: "sent" | "delivered" | "read" | "partial", time?: string): string {
  if (state === "sent") return `<span class="ticks" aria-label="Отправлено"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>${time ? `<time>${esc(time)}</time>` : ""}</span>`;
  const cls = state === "read" ? "ticks read" : state === "partial" ? "ticks partial" : "ticks";
  const label = state === "read" ? "Прочитано" : "Доставлено";
  return `<span class="${cls}" aria-label="${label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12l5 5L17 7"/></svg><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 12l5 5L22 7"/></svg>${time ? `<time>${esc(time)}</time>` : ""}</span>`;
}

export interface TaskCardView {
  id: string;
  kind: "task" | "order";
  title: string;
  status: string;
  dueLabel?: string;
  assigneeName?: string;
  assignerName?: string;
  canAccept?: boolean;
  canComplete?: boolean;
}

/** Карточка задачи/поручения в треде и в комнате (прототип .gcard). */
export function taskCardHtml(task: TaskCardView): string {
  const statusLabel: Record<string, string> = {
    open: task.kind === "order" ? "ждёт исполнителя" : "открыта",
    accepted: "принята",
    in_progress: "в работе",
    done: "выполнено",
    declined: "отклонено",
    cancelled: "отменено",
  };
  const pillCls = task.status === "done" ? "ok" : task.status === "declined" || task.status === "cancelled" ? "err" : task.status === "open" ? "warn" : "acc";
  const actions: string[] = [];
  if (task.canAccept) {
    actions.push(`<button class="btn pri" type="button" data-action="task-accept" data-task-id="${esc(task.id)}">Принять</button>`);
    actions.push(`<button class="btn sec" type="button" data-action="task-decline" data-task-id="${esc(task.id)}">Отклонить</button>`);
  }
  if (task.canComplete) actions.push(`<button class="btn sec" type="button" data-action="task-complete" data-task-id="${esc(task.id)}">Готово</button>`);
  const who = task.kind === "order" && task.assigneeName ? `<small>${esc(task.assignerName ?? "Кто-то")} → ${esc(task.assigneeName)}${task.dueLabel ? ` · ${esc(task.dueLabel)}` : ""}</small>` : task.dueLabel ? `<small>${esc(task.dueLabel)}</small>` : "";
  return `<div class="gcard task-card" data-task-id="${esc(task.id)}" data-kind="${esc(task.kind)}"><div class="ghead"><span class="orb" aria-hidden="true"></span><span>Гриша · задача</span></div><b>${esc(task.title)}</b>${who}<div class="grow-row"><span class="pill ${pillCls}">${esc(statusLabel[task.status] ?? task.status)}</span>${actions.join("")}</div></div>`;
}

/** Плашка «Новые сообщения ↓» при отмотанной вверх ленте. */
export function newMessagesPillHtml(count: number): string {
  if (count <= 0) return "";
  return `<button class="new-pill" type="button" data-action="scroll-bottom">Новые сообщения ↓ <span class="n">${esc(count)}</span></button>`;
}

const MONTHS_NOM = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];

/** Q4: человекочитаемый период «Декабрь 2026 – январь 2027». */
export function formatCalendarPeriod(from: string, to: string): string {
  const a = /^(\d{4})-(\d{2})/.exec(from);
  const b = /^(\d{4})-(\d{2})/.exec(to);
  if (!a || !b) return `${from} — ${to}`;
  const left = `${MONTHS_NOM[Number(a[2]) - 1] ?? a[2]} ${a[1]}`;
  const rightRaw = `${MONTHS_NOM[Number(b[2]) - 1] ?? b[2]} ${b[1]}`;
  return left === rightRaw ? left : `${left} – ${rightRaw.toLowerCase()}`;
}

/** Q-1:1: заголовок дня как в прототипе — «Сегодня, 31 декабря». */
export function calendarDayTitle(date: string, today: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const [, , monthStr, dayStr] = m;
  const months = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const label = `${Number(dayStr)} ${months[Number(monthStr) - 1] ?? monthStr}`;
  return date === today ? `Сегодня, ${label}` : label;
}
