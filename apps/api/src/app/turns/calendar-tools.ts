import type { ReminderRecord } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";

function tzParts(utcMs: number, tz: string): { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: string } {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date(utcMs));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const weekdayMap: Record<string, string> = { Mon: "MO", Tue: "TU", Wed: "WE", Thu: "TH", Fri: "FR", Sat: "SA", Sun: "SU" };
    return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")), hour: Number(get("hour")) % 24, minute: Number(get("minute")), second: Number(get("second")), weekday: weekdayMap[get("weekday")] ?? "MO" };
  } catch {
    const d = new Date(utcMs);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), weekday: "MO" };
  }
}

export function buildAgendaSnapshot(store: SecretaryStore, user: { tenantId: string; id: string; timezone?: string | null }, from: string, to: string, scopeRaw?: string): Record<string, unknown> {
  const tz = user.timezone ?? "Europe/Moscow";
  const localDate = (iso: string) => {
    const p = tzParts(Date.parse(iso), tz);
    return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  };
  const scope = scopeRaw === "mine" || scopeRaw === "rooms" ? scopeRaw : "all";
  const startDay = Date.parse(`${localDate(from)}T00:00:00Z`);
  const endDay = Date.parse(`${localDate(to)}T00:00:00Z`);
  const days: string[] = [];
  for (let d = startDay; d <= endDay && days.length <= 62; d += 86_400_000) days.push(new Date(d).toISOString().slice(0, 10));
  const buckets = new Map<string, Array<Record<string, unknown>>>(days.map((d) => [d, []]));
  const push = (day: string, item: Record<string, unknown>) => { const b = buckets.get(day); if (b) b.push(item); };
  const now = new Date().toISOString();
  for (const ev of store.listCalendarEvents(user.tenantId, user.id, { from, to, scope })) {
    const sd = localDate(ev.startsAt); const ed = localDate(ev.endsAt);
    for (const day of days) if (day >= sd && day <= ed) push(day, { kind: "meeting", id: ev.id, title: ev.title, at: ev.startsAt, endAt: ev.endsAt, status: ev.status, eventId: ev.id, roomId: ev.roomId ?? null });
  }
  for (const task of store.queryTasks(user.tenantId, user.id, { scope, statuses: ["open", "in_progress", "done"], from, to })) {
    if (!task.dueAt) continue;
    push(localDate(task.dueAt), { kind: "task", id: task.id, title: task.title, at: task.dueAt, endAt: null, status: task.status, overdue: Boolean(task.dueAt < now && (task.status === "open" || task.status === "in_progress")), taskId: task.id, roomId: task.roomId ?? null, assigneeUserId: task.assigneeUserId ?? null });
  }
  for (const rem of store.listReminders(user.tenantId, user.id)) {
    if (rem.status === "cancelled" || rem.status === "done" || !rem.nextRunAt || rem.nextRunAt < from || rem.nextRunAt > to) continue;
    if (scope === "mine" && rem.conversationId) continue;
    if (scope === "rooms" && !rem.conversationId) continue;
    push(localDate(rem.nextRunAt), { kind: "reminder", id: rem.id, title: rem.text, at: rem.nextRunAt, endAt: null, status: rem.status, reminderId: rem.id, taskId: rem.taskId ?? null, roomId: rem.conversationId ?? null });
  }
  return {
    ok: true, from, to, timezone: tz,
    days: days.map((date) => ({ date, items: (buckets.get(date) ?? []).sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? ""))) })),
  };
}

export interface CalendarToolContext {
  tenantId: string;
  userId: string;
  conversationId: string;
}

/** Shared validating layer for Grisha task/event/reminder tools and pending proposals. */
export function executeCalendarTaskTool(
  store: SecretaryStore,
  now: () => Date,
  ctx: CalendarToolContext,
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> | undefined {
    if (name === "task_create") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (!title) return { ok: false, error: "title_required" };
      const roomIdArg = typeof args.roomId === "string" ? args.roomId.trim() : "";
      let roomId: string | undefined;
      if (roomIdArg) {
        const conv = store.getConversation(roomIdArg);
        if (!conv || conv.tenantId !== ctx.tenantId || conv.kind !== "group") return { ok: false, error: "room_not_found" };
        const role = store.getConversationRole(conv.id, ctx.userId);
        if (!role) return { ok: false, error: "room_not_found" };
        if (role === "viewer") return { ok: false, error: "conversation_read_only" };
        roomId = conv.id;
      } else if (ctx.conversationId) {
        const conv = store.getConversation(ctx.conversationId);
        if (conv && conv.tenantId === ctx.tenantId && conv.kind === "group") {
          const role = store.getConversationRole(conv.id, ctx.userId);
          if (!role) return { ok: false, error: "room_not_found" };
          if (role === "viewer") return { ok: false, error: "conversation_read_only" };
          roomId = conv.id;
        }
      }
      const assigneeUserId = typeof args.assigneeUserId === "string" ? args.assigneeUserId.trim() : "";
      if (assigneeUserId) {
        if (!roomId) return { ok: false, error: "assignee_requires_room" };
        const role = store.getConversationRole(roomId, assigneeUserId);
        if (!role) return { ok: false, error: "assignee_not_room_member" };
        if (role === "viewer") return { ok: false, error: "assignee_is_viewer" };
      }
      const idempotencyKey = typeof args.idempotencyKey === "string" ? args.idempotencyKey.trim().slice(0, 120) : undefined;
      if (idempotencyKey) {
        const existing = store.listTasks(ctx.tenantId, ctx.userId).find((t) => t.idempotencyKey === idempotencyKey);
        if (existing) return { ok: true, task: existing, deduplicated: true };
      }
      const dueAt = typeof args.dueAt === "string" && Number.isFinite(Date.parse(args.dueAt)) ? new Date(args.dueAt).toISOString() : undefined;
      if (dueAt && Date.parse(dueAt) < now().getTime() && args.allowPast !== true && !/вчера|прошл/i.test(String(args.title ?? ""))) {
        return { ok: false, error: "past_date_clarify" };
      }
      const task = store.createTask({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        title,
        ...(typeof args.details === "string" ? { details: args.details } : {}),
        ...(dueAt ? { dueAt } : {}),
        ...(typeof args.timezone === "string" ? { timezone: args.timezone } : {}),
        ...(args.priority === "low" || args.priority === "normal" || args.priority === "high" ? { priority: args.priority } : {}),
        source: "chat",
        ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
        ...(roomId ? { roomId } : {}),
        ...(assigneeUserId ? { assigneeUserId, assignedByUserId: ctx.userId } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return { ok: true, task };
    }
    if (name === "task_list") {
      const statusRaw = typeof args.status === "string" ? args.status : undefined;
      const statuses = statusRaw ? statusRaw.split(",").map((v: string) => v.trim()).filter(Boolean) : undefined;
      const scopeRaw = typeof args.scope === "string" ? args.scope : undefined;
      const scope = scopeRaw === "mine" || scopeRaw === "rooms" ? scopeRaw : "all";
      const tasks = store.queryTasks(ctx.tenantId, ctx.userId, {
        ...(statuses ? { statuses } : {}), scope,
        ...(typeof args.from === "string" ? { from: args.from } : {}),
        ...(typeof args.to === "string" ? { to: args.to } : {}),
        ...(typeof args.dueOn === "string" ? { dueOn: args.dueOn } : {}),
      });
      return { ok: true, tasks };
    }
    if (name === "task_update") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const task = store.getTask(id);
      if (!task || task.tenantId !== ctx.tenantId || !store.canEditTask(task, ctx.tenantId, ctx.userId)) return { ok: false, error: "task_not_found" };
      const version = typeof args.version === "number" ? args.version : undefined;
      if (version !== undefined && version !== task.version) return { ok: false, error: "version_conflict", currentVersion: task.version };
      if (typeof args.assigneeUserId === "string" && args.assigneeUserId.trim()) {
        const roomId = task.roomId ?? task.conversationId;
        if (!roomId) return { ok: false, error: "assignee_requires_room" };
        const role = store.getConversationRole(roomId, args.assigneeUserId.trim());
        if (!role) return { ok: false, error: "assignee_not_room_member" };
        if (role === "viewer") return { ok: false, error: "assignee_is_viewer" };
      }
      const patch: Parameters<typeof store.updateTask>[3] = {};
      if (typeof args.title === "string" && args.title.trim()) patch.title = args.title.trim();
      if (typeof args.details === "string") patch.details = args.details;
      if (args.priority === "low" || args.priority === "normal" || args.priority === "high") patch.priority = args.priority;
      if (args.status === "open" || args.status === "in_progress" || args.status === "done" || args.status === "cancelled") patch.status = args.status;
      if (typeof args.dueAt === "string" && Number.isFinite(Date.parse(args.dueAt))) patch.dueAt = new Date(args.dueAt).toISOString();
      if (typeof args.assigneeUserId === "string" && args.assigneeUserId.trim()) patch.assigneeUserId = args.assigneeUserId.trim();
      if (version !== undefined) patch.version = version;
      const updated = store.updateTask(task.id, ctx.tenantId, ctx.userId, patch);
      return updated ? { ok: true, task: updated } : { ok: false, error: "version_conflict" };
    }
    if (name === "task_complete") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const result = store.completeTask(id, ctx.tenantId, ctx.userId);
      if (result.error) return { ok: false, error: result.error === "not_found" ? "task_not_found" : result.error };
      return { ok: true, task: result.task };
    }
    if (name === "task_accept" || name === "task_decline") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const result = name === "task_accept"
        ? store.acceptTask(id, ctx.tenantId, ctx.userId)
        : store.declineTask(id, ctx.tenantId, ctx.userId, typeof args.reason === "string" ? args.reason : undefined);
      if (result.error) return { ok: false, error: result.error === "not_found" ? "task_not_found" : result.error };
      return { ok: true, task: result.task };
    }
    if (name === "event_create") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      const startsAt = typeof args.startsAt === "string" && Number.isFinite(Date.parse(args.startsAt)) ? new Date(args.startsAt).toISOString() : "";
      const endsAt = typeof args.endsAt === "string" && Number.isFinite(Date.parse(args.endsAt)) ? new Date(args.endsAt).toISOString() : "";
      if (!title || !startsAt || !endsAt) return { ok: false, error: "validation_error" };
      if (Date.parse(endsAt) < Date.parse(startsAt)) return { ok: false, error: "validation_error" };
      const roomIdArg = typeof args.roomId === "string" ? args.roomId.trim() : "";
      let roomId: string | undefined;
      if (roomIdArg) {
        const conv = store.getConversation(roomIdArg);
        if (!conv || conv.tenantId !== ctx.tenantId || conv.kind !== "group") return { ok: false, error: "room_not_found" };
        const role = store.getConversationRole(conv.id, ctx.userId);
        if (!role) return { ok: false, error: "room_not_found" };
        if (role === "viewer") return { ok: false, error: "conversation_read_only" };
        roomId = conv.id;
      } else if (ctx.conversationId) {
        const conv = store.getConversation(ctx.conversationId);
        if (conv && conv.kind === "group") {
          const role = store.getConversationRole(conv.id, ctx.userId);
          if (role === "viewer") return { ok: false, error: "conversation_read_only" };
          if (role) roomId = conv.id;
        }
      }
      const event = store.createCalendarEvent({
        tenantId: ctx.tenantId, userId: ctx.userId, title, startsAt, endsAt,
        allDay: args.allDay === true || args.allDay === "true",
        ...(typeof args.timezone === "string" ? { timezone: args.timezone } : {}),
        ...(typeof args.location === "string" ? { location: args.location } : {}),
        ...(typeof args.details === "string" ? { details: args.details } : {}),
        ...(roomId ? { roomId } : {}),
        ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
        source: "grisha",
        ...(typeof args.idempotencyKey === "string" ? { idempotencyKey: args.idempotencyKey } : {}),
      });
      return { ok: true, event };
    }
    if (name === "event_update") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const ev = store.getCalendarEvent(id);
      if (!ev || ev.tenantId !== ctx.tenantId || !store.canEditEvent(ev, ctx.tenantId, ctx.userId)) return { ok: false, error: "event_not_found" };
      const version = typeof args.version === "number" ? args.version : undefined;
      if (version !== undefined && version !== ev.version) return { ok: false, error: "version_conflict", currentVersion: ev.version };
      const startsAt = typeof args.startsAt === "string" && Number.isFinite(Date.parse(args.startsAt)) ? new Date(args.startsAt).toISOString() : ev.startsAt;
      const endsAt = typeof args.endsAt === "string" && Number.isFinite(Date.parse(args.endsAt)) ? new Date(args.endsAt).toISOString() : ev.endsAt;
      if (Date.parse(endsAt) < Date.parse(startsAt)) return { ok: false, error: "validation_error" };
      const updated = store.updateCalendarEvent(ev.id, ctx.tenantId, ctx.userId, {
        ...(typeof args.title === "string" && args.title.trim() ? { title: args.title.trim() } : {}),
        ...(typeof args.details === "string" ? { details: args.details } : {}),
        ...(typeof args.startsAt === "string" ? { startsAt } : {}),
        ...(typeof args.endsAt === "string" ? { endsAt } : {}),
        ...(typeof args.allDay === "boolean" ? { allDay: args.allDay } : {}),
        ...(typeof args.location === "string" ? { location: args.location } : {}),
        ...(args.status === "scheduled" || args.status === "cancelled" ? { status: args.status } : {}),
        ...(version !== undefined ? { version } : {}),
      });
      return updated ? { ok: true, event: updated } : { ok: false, error: "version_conflict" };
    }
    if (name === "agenda_list") {
      const from = typeof args.from === "string" ? args.from : "";
      const to = typeof args.to === "string" ? args.to : "";
      if (!from || !to || !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to))) return { ok: false, error: "validation_error" };
      const user = store.getUser(ctx.userId);
      if (!user) return { ok: false, error: "user_not_found" };
      return buildAgendaSnapshot(store, user, from, to, typeof args.scope === "string" ? args.scope : undefined);
    }
    if (name === "reminder_create") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (!text) return { ok: false, error: "text_required" };
      const at = typeof args.at === "string" ? args.at.trim() : "";
      const scheduleArg = args.schedule && typeof args.schedule === "object" ? args.schedule as Record<string, unknown> : null;
      const kind = args.kind === "relative" || (!at && !scheduleArg && args.before) ? "relative" : "absolute";
      const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
      const conversation = store.getConversation(ctx.conversationId);
      const isChatRequest = conversation?.kind === "group" && /в этом чате|в чате|сюда/i.test(text);
      if (isChatRequest && conversation?.proactiveReminders === false) return { ok: false, error: "chat_reminders_disabled" };
      let task: ReturnType<typeof store.getTask> = null;
      if (taskId) {
        task = store.getTask(taskId);
        if (!task || task.tenantId !== ctx.tenantId || !store.canEditTask(task, ctx.tenantId, ctx.userId)) return { ok: false, error: "task_not_found" };
      }
      const before = args.before && typeof args.before === "object" ? args.before as { days?: number; hours?: number; minutes?: number } : undefined;
      if (kind === "relative" && (!task || !before)) return { ok: false, error: "validation_error" };
      if (kind === "relative" && !task?.dueAt) return { ok: false, error: "task_due_required" };
      let schedule: ReminderRecord["schedule"] | undefined;
      if (at) {
        if (!Number.isFinite(Date.parse(at))) return { ok: false, error: "text_and_iso_at_required" };
        schedule = { kind: "once", at };
      } else if (scheduleArg) {
        if (scheduleArg.kind === "once" && typeof scheduleArg.at === "string" && Number.isFinite(Date.parse(scheduleArg.at))) schedule = { kind: "once", at: scheduleArg.at };
        else if (scheduleArg.kind === "rrule" && typeof scheduleArg.rrule === "string" && typeof scheduleArg.dtstart === "string") schedule = { kind: "rrule", rrule: scheduleArg.rrule, dtstart: scheduleArg.dtstart };
        else return { ok: false, error: "validation_error" };
      }
      const prefs = store.getSchedulePrefs(ctx.userId);
      const reminder = store.createReminder({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        createdBy: ctx.userId,
        ...(isChatRequest ? { conversationId: ctx.conversationId, scope: "chat" as const } : { scope: "personal" as const }),
        text,
        ...(schedule ? { schedule } : {}),
        kind,
        ...(before ? { before } : {}),
        ...(typeof args.timezone === "string" ? { timezone: args.timezone } : {}),
        ...(args.channel === "telegram" || args.channel === "webpush" || args.channel === "both" ? { channel: args.channel } : { channel: prefs.defaultChannel }),
        ...(task ? { taskId: task.id } : {}),
      });
      return { ok: true, reminder };
    }
    if (name === "reminder_update") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const cur = store.getReminder(id);
      if (!cur || cur.tenantId !== ctx.tenantId || cur.userId !== ctx.userId) return { ok: false, error: "reminder_not_found" };
      if (args.schedule && typeof args.schedule === "object") {
        const sch = args.schedule as Record<string, unknown>;
        if (!((sch.kind === "once" && typeof sch.at === "string") || (sch.kind === "rrule" && typeof sch.rrule === "string" && typeof sch.dtstart === "string"))) return { ok: false, error: "validation_error" };
      }
      if (args.status !== undefined && !["active", "paused", "done", "cancelled"].includes(String(args.status))) return { ok: false, error: "validation_error" };
      const updated = store.updateReminder(id, ctx.tenantId, ctx.userId, {
        ...(typeof args.text === "string" && args.text.trim() ? { text: args.text.trim() } : {}),
        ...(args.schedule && typeof args.schedule === "object" ? { schedule: args.schedule as ReminderRecord["schedule"] } : {}),
        ...(args.before && typeof args.before === "object" ? { before: args.before as { days?: number; hours?: number; minutes?: number }, kind: "relative" as const } : {}),
        ...(args.channel === "telegram" || args.channel === "webpush" || args.channel === "both" ? { channel: args.channel } : {}),
        ...(args.status === "active" || args.status === "paused" || args.status === "done" || args.status === "cancelled" ? { status: args.status } : {}),
        ...(args.status === "cancelled" || args.status === "paused" ? { clearFollowup: true } : {}),
      });
      return updated ? { ok: true, reminder: updated } : { ok: false, error: "reminder_not_found" };
    }
  return undefined;
}
