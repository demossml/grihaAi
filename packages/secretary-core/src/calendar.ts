/**
 * Календарь = проекция: tasks ∪ calendar_events ∪ reminders (без собственного хранилища).
 * Все функции чистые: принимают записи и таймзону, возвращают CalendarRange.
 */
import type { CalendarDay, CalendarItem, CalendarRange, CalendarEventRecord, ReminderRecord, TaskRecord } from "./index.js";

export interface CalendarInput {
  from: string; // YYYY-MM-DD
  to: string;   // YYYY-MM-DD
  tz: string;
  userId: string;
  tasks: TaskRecord[];
  events: CalendarEventRecord[];
  reminders: ReminderRecord[];
  now?: string;
  roomNames?: Record<string, string>;
}

/** YYYY-MM-DD для произвольного момента в заданной таймзоне. */
export function dateInTimeZone(iso: string, tz: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  let cur = from;
  let guard = 0;
  while (cur <= to && guard < 400) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard += 1;
  }
  return out;
}

export function isOverdue(task: Pick<TaskRecord, "status" | "dueAt" | "dueDate">, now: string, tz: string): boolean {
  if (task.status !== "open" && task.status !== "accepted" && task.status !== "in_progress") return false;
  if (task.dueAt) return task.dueAt < now;
  if (task.dueDate) return task.dueDate < dateInTimeZone(now, tz);
  return false;
}

export function taskToItem(task: TaskRecord, tz: string, now: string, roomNames: Record<string, string> = {}): CalendarItem | null {
  const date = task.dueDate ?? (task.dueAt ? dateInTimeZone(task.dueAt, tz) : null);
  if (!date) return null;
  const kind: CalendarItem["kind"] = task.kind === "order" ? "order" : "task";
  const status: CalendarItem["status"] = isOverdue(task, now, tz) ? "overdue" : (task.status as CalendarItem["status"]);
  const actions: CalendarItem["actions"] = [];
  if (kind === "order" && task.status === "open") actions.push("accept", "decline");
  if (status !== "done" && status !== "cancelled" && status !== "declined") actions.push("complete", "reschedule");
  actions.push("open");
  return {
    id: `task:${task.id}`,
    kind,
    title: task.title,
    date,
    startsAt: task.allDay ? null : task.dueAt ?? null,
    endsAt: task.allDay ? null : task.dueAt ?? null,
    allDay: Boolean(task.allDay || !task.dueAt),
    status,
    roomId: task.roomId ?? task.conversationId ?? null,
    roomName: task.roomId ? roomNames[task.roomId] ?? null : null,
    assigneeId: task.assigneeId ?? null,
    assignerId: task.assignerId ?? null,
    priority: task.priority ?? null,
    source: { type: "task", id: task.id },
    actions,
    ...(task.details ? { notes: task.details } : {}),
  };
}

export function eventToItem(ev: CalendarEventRecord, tz: string, roomNames: Record<string, string> = {}): CalendarItem[] {
  if (ev.status === "cancelled") return [];
  const startDate = ev.allDay ? dateInTimeZone(ev.startsAt, tz) : dateInTimeZone(ev.startsAt, tz);
  const endDate = dateInTimeZone(ev.endsAt, tz);
  const days = ev.allDay ? eachDay(startDate, endDate >= startDate ? endDate : startDate) : [startDate];
  return days.map((date) => ({
    id: `event:${ev.id}`,
    kind: "meeting" as const,
    title: ev.title,
    date,
    startsAt: ev.allDay ? null : ev.startsAt,
    endsAt: ev.allDay ? null : ev.endsAt,
    allDay: ev.allDay,
    status: ev.status === "tentative" ? "tentative" : "confirmed",
    roomId: ev.roomId ?? null,
    roomName: ev.roomId ? (roomNames[ev.roomId] ?? null) : null,
    assigneeId: null,
    assignerId: null,
    priority: null,
    source: { type: "event" as const, id: ev.id },
    actions: ["open", "reschedule"] as CalendarItem["actions"],
    ...(ev.notes ? { notes: ev.notes } : {}),
    ...(ev.location ? { location: ev.location } : {}),
    ...(ev.meetLink ? { meetLink: ev.meetLink } : {}),
  }));
}

export function reminderToItem(r: ReminderRecord, tz: string): CalendarItem | null {
  if (r.status !== "active" || r.taskId) return null; // напоминания задач не дублируем
  const at = r.nextRunAt;
  if (!at) return null;
  return {
    id: `reminder:${r.id}`,
    kind: "reminder",
    title: r.text,
    date: dateInTimeZone(at, tz),
    startsAt: at,
    endsAt: at,
    allDay: false,
    status: r.status,
    roomId: r.conversationId ?? null,
    roomName: null,
    assigneeId: null,
    assignerId: null,
    priority: null,
    source: { type: "reminder", id: r.id },
    actions: ["open"],
  };
}

export function buildCalendarRange(input: CalendarInput): CalendarRange {
  const now = input.now ?? new Date().toISOString();
  const days = eachDay(input.from, input.to);
  const byDate = new Map<string, CalendarItem[]>();
  for (const d of days) byDate.set(d, []);
  const push = (item: CalendarItem | null): void => {
    if (!item) return;
    const bucket = byDate.get(item.date);
    if (bucket) bucket.push(item);
  };
  for (const t of input.tasks) push(taskToItem(t, input.tz, now, input.roomNames));
  for (const e of input.events) for (const item of eventToItem(e, input.tz, input.roomNames ?? {})) push(item);
  for (const r of input.reminders) push(reminderToItem(r, input.tz));

  const kindOrder: Record<CalendarItem["kind"], number> = { meeting: 0, order: 1, task: 2, reminder: 3 };
  const outDays: CalendarDay[] = days.map((date) => {
    const items = (byDate.get(date) ?? []).sort((a, b) => {
      const ko = kindOrder[a.kind] - kindOrder[b.kind];
      if (ko !== 0) return ko;
      const at = a.startsAt ?? "";
      const bt = b.startsAt ?? "";
      if (at !== bt) return at < bt ? -1 : 1;
      return a.title.localeCompare(b.title, "ru");
    });
    return {
      date,
      items,
      counts: {
        meeting: items.filter((i) => i.kind === "meeting").length,
        task: items.filter((i) => i.kind === "task").length,
        order: items.filter((i) => i.kind === "order").length,
        reminder: items.filter((i) => i.kind === "reminder").length,
      },
    };
  });
  return { from: input.from, to: input.to, tz: input.tz, days: outDays };
}
