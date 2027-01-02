import * as webPush from "web-push";
import { loadConfig } from "@griha/config";
import type { NotificationRecord, PushSubscriptionRecord } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { resolveVapidConfig } from "../push/vapid.js";
import { isPushNotificationAllowed } from "./preferences.js";
import { APPROVAL_ACTION_TTL_MS, signApprovalAction } from "./approval-action.js";
import { signTaskAction, TASK_ACTION_TTL_MS } from "./task-action.js";

export interface TelegramInlineKeyboard {
  inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
}

export interface TelegramNotificationSender {
  send(input: { telegramId: string; text: string; replyMarkup?: TelegramInlineKeyboard }): Promise<{
    ok: boolean;
    error?: string;
    retryable?: boolean;
    status?: number;
  }>;
}

export interface WebPushNotificationSender {
  send(input: { subscription: PushSubscriptionRecord; payload: NotificationRecord["payload"] }): Promise<{
    ok: boolean;
    error?: string;
    retryable?: boolean;
    gone?: boolean;
    status?: number;
  }>;
}

export interface NotificationDispatcherOptions {
  telegram?: TelegramNotificationSender;
  webpush?: WebPushNotificationSender;
  maxAttempts?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
  approvalActionSecret?: Buffer;
  taskActionSecret?: Buffer;
}

export interface NotificationDispatchResult {
  processed: number;
  delivered: number;
  partial: number;
  failed: number;
  retried: number;
  skipped?: number;
}

interface ChannelResult {
  channel: NotificationRecord["channels"][number];
  ok: boolean;
  error?: string;
  retryable: boolean;
  skipped?: boolean;
}

function resolveTelegramToken(): string | undefined {
  const env = process.env.TELEGRAM_BOT_TOKEN ?? process.env.GRIHA_BOT_TOKEN;
  if (env?.trim()) return env.trim();
  return loadConfig()?.telegram?.botToken?.trim() || undefined;
}

function createDefaultTelegramSender(fetchImpl: typeof fetch = fetch): TelegramNotificationSender | undefined {
  const token = resolveTelegramToken();
  if (!token) return undefined;
  const base = (process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/+$/, "");
  return {
    async send(input) {
      try {
        const response = await fetchImpl(`${base}/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: input.telegramId,
            text: input.text,
            disable_web_page_preview: true,
            ...(input.replyMarkup ? { reply_markup: input.replyMarkup } : {}),
          }),
          // R-28: never let a hung Telegram request block the dispatcher.
          signal: AbortSignal.timeout(Number(process.env.GRIHA_TELEGRAM_NOTIFY_TIMEOUT_MS ?? 10_000)),
        });
        const body = await response.text().catch(() => "");
        if (response.ok) {
          let ok = true;
          try {
            const parsed = JSON.parse(body) as { ok?: boolean };
            ok = parsed.ok !== false;
          } catch {
            ok = true;
          }
          return ok ? { ok: true } : { ok: false, error: "telegram_api_not_ok", retryable: false, status: response.status };
        }
        return {
          ok: false,
          error: `telegram_http_${response.status}`,
          retryable: response.status === 429 || response.status >= 500,
          status: response.status,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? `telegram_network_error:${error.message}` : "telegram_network_error",
          retryable: true,
        };
      }
    },
  };
}

function createDefaultWebPushSender(store?: SecretaryStore): WebPushNotificationSender | undefined {
  const vapid = resolveVapidConfig(store);
  if (!vapid.configured) return undefined;
  try {
    webPush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    return undefined;
  }
  return {
    async send({ subscription, payload }) {
      try {
        const body = JSON.stringify(trimPushPayload(payload));
        await webPush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          body,
          { TTL: 3600, urgency: "normal", timeout: Number(process.env.GRIHA_WEBPUSH_TIMEOUT_MS ?? 10_000) },
        );
        return { ok: true };
      } catch (error) {
        const status =
          error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "number"
            ? error.statusCode
            : undefined;
        return {
          ok: false,
          ...(status !== undefined ? { status, gone: status === 404 || status === 410 } : {}),
          retryable: status === undefined || status === 429 || status >= 500,
          error: status !== undefined ? `webpush_http_${status}` : "webpush_network_error",
        };
      }
    },
  };
}

/** Keep Web Push payload under the 4KB protocol limit; large data stays in the app. */
export function trimPushPayload(payload: NotificationRecord["payload"]): NotificationRecord["payload"] {
  const text = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
  const rawData = payload.data ?? {};
  const fullData = JSON.stringify(rawData);
  const data = fullData.length <= 1800
    ? rawData
    : Object.fromEntries(
        ["badgeCount", "notificationId", "roomId", "messageId", "spaceId", "reminder", "approvalId", "actionToken", "taskId", "reminderId", "conversationId"]
          .filter((key) => key in rawData)
          .map((key) => [key, rawData[key]]),
      );
  return {
    title: text(String(payload.title ?? "Гриша"), 120),
    body: text(String(payload.body ?? ""), 500),
    ...(payload.url ? { url: text(String(payload.url), 500) } : {}),
    ...(payload.tag ? { tag: text(String(payload.tag), 120) } : {}),
    ...(payload.renotify ? { renotify: true } : {}),
    ...(payload.requireInteraction ? { requireInteraction: true } : {}),
    ...(payload.actions?.length ? { actions: payload.actions.slice(0, 2).map((item) => ({ action: item.action, title: item.title.slice(0, 60) })) } : {}),
    ...(Object.keys(data).length > 0 ? { data } : {}),
  };
}

function buildTelegramReplyMarkup(payload: NotificationRecord["payload"]): TelegramInlineKeyboard | undefined {
  const data = payload.data ?? {};
  const taskId = typeof data.taskId === "string" ? data.taskId : "";
  const reminderId = typeof data.reminderId === "string" ? data.reminderId : "";
  const buttons: Array<{ text: string; callback_data: string }> = [];
  for (const action of payload.actions ?? []) {
    if (action.action === "done") {
      const id = taskId || reminderId;
      if (id) buttons.push({ text: action.title.slice(0, 40), callback_data: `tt:done:${id.slice(0, 40)}` });
    } else if (action.action === "snooze") {
      const id = reminderId || taskId;
      if (id) buttons.push({ text: action.title.slice(0, 40), callback_data: `tt:snooze:${id.slice(0, 40)}` });
    }
  }
  if (buttons.length === 0) return undefined;
  return { inline_keyboard: [buttons.slice(0, 3)] };
}

export class NotificationDispatcher {
  private readonly telegram?: TelegramNotificationSender;
  private readonly webpush?: WebPushNotificationSender;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: number;
  private readonly approvalActionSecret?: Buffer;
  private readonly taskActionSecret?: Buffer;

  constructor(
    private readonly store: SecretaryStore,
    options: NotificationDispatcherOptions = {},
    private readonly now: () => Date = () => new Date(),
  ) {
    this.telegram = options.telegram ?? createDefaultTelegramSender(options.fetchImpl);
    this.webpush = options.webpush ?? createDefaultWebPushSender(store);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    this.retryDelayMs = Math.max(1000, options.retryDelayMs ?? 60_000);
    this.approvalActionSecret = options.approvalActionSecret;
    this.taskActionSecret = options.taskActionSecret;
  }

  async dispatchDue(limit = 20): Promise<NotificationDispatchResult> {
    const nowIso = this.now().toISOString();
    this.store.requeueStaleNotifications(nowIso);
    const due = this.store.claimDueNotifications(nowIso, limit);
    const summary: NotificationDispatchResult = {
      processed: due.length,
      delivered: 0,
      partial: 0,
      failed: 0,
      retried: 0,
    };

    for (const notification of due) {
      try {
        // R-28: per-channel state — channels already delivered on a previous attempt are skipped.
        const alreadyDelivered = this.store.getNotificationDeliveredChannels(notification.id);
        const alreadySet = new Set(alreadyDelivered);
        const results = await this.deliver(notification, alreadySet);
        const skippedChannels = new Set(results.filter((result) => result.skipped).map((result) => result.channel));
        if (notification.channels.length > 0 && skippedChannels.size === notification.channels.length && alreadyDelivered.length === 0) {
          this.store.finishNotification(notification.id, "cancelled", "filtered_by_preferences");
          summary.skipped = (summary.skipped ?? 0) + 1;
          this.store.appendAudit({
            tenantId: notification.tenantId,
            userId: notification.userId,
            action: "notification.skipped",
            targetType: "notification",
            targetId: notification.id,
            meta: { kind: notification.kind, reason: "filtered_by_preferences" },
          });
          continue;
        }
        const requiredChannels = notification.channels.filter((channel) => !skippedChannels.has(channel));
        const newlyOk = results.filter((result) => result.ok && !result.skipped).map((result) => result.channel);
        const okChannels = [...new Set([...alreadyDelivered, ...newlyOk])];
        const okCount = okChannels.length;
        const errors = results
          .filter((result) => !result.ok && !result.skipped)
          .map((result) => `${result.channel}:${result.error ?? "failed"}`)
          .join(",");
        if (alreadyDelivered.length > 0 || newlyOk.length > 0) {
          this.store.setNotificationDeliveredChannels(notification.id, okChannels);
        }
        if (notification.channels.length > 0 && okCount >= requiredChannels.length && (requiredChannels.length > 0 || alreadyDelivered.length > 0)) {
          this.store.finishNotification(notification.id, "delivered");
          summary.delivered += 1;
          this.scheduleReminderIfNeeded(notification);
        } else if (okCount > 0) {
          const retryablePartial = results.some((result) => !result.ok && result.retryable);
          if (retryablePartial && notification.attempts < this.maxAttempts) {
            const nextAttemptAt = new Date(
              this.now().getTime() + this.retryDelayMs * Math.max(1, notification.attempts),
            ).toISOString();
            this.store.finishNotification(notification.id, "pending", errors, nextAttemptAt);
            summary.retried += 1;
          } else {
            this.store.finishNotification(notification.id, "partial", errors);
            summary.partial += 1;
          }
        } else {
          const retryable = results.some((result) => result.retryable);
          if (retryable && notification.attempts < this.maxAttempts) {
            const nextAttemptAt = new Date(
              this.now().getTime() + this.retryDelayMs * Math.max(1, notification.attempts),
            ).toISOString();
            this.store.finishNotification(notification.id, "pending", errors, nextAttemptAt);
            summary.retried += 1;
          } else {
            this.store.finishNotification(notification.id, "failed", errors);
            summary.failed += 1;
          }
        }
        this.store.appendAudit({
          tenantId: notification.tenantId,
          userId: notification.userId,
          action: "notification.dispatched",
          targetType: "notification",
          targetId: notification.id,
          meta: { kind: notification.kind, channels: notification.channels, okCount, errors: errors.slice(0, 500) },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "dispatch_error";
        this.store.finishNotification(notification.id, "failed", message);
        summary.failed += 1;
        this.store.appendAudit({
          tenantId: notification.tenantId,
          userId: notification.userId,
          action: "notification.failed",
          targetType: "notification",
          targetId: notification.id,
          meta: { error: message.slice(0, 500) },
        });
      }
    }
    return summary;
  }

  private async deliver(notification: NotificationRecord, skip: ReadonlySet<string> = new Set()): Promise<ChannelResult[]> {
    const results: ChannelResult[] = [];
    const user = this.store.getUser(notification.userId);
    if (!user) {
      return notification.channels.map((channel) => ({
        channel,
        ok: false,
        error: "user_not_found",
        retryable: false,
      }));
    }
    const approvalId = notification.kind === "approval" && typeof notification.payload.data?.approvalId === "string" ? notification.payload.data.approvalId : "";
    const nowMs = this.now().getTime();
    for (const channel of notification.channels) {
      if (skip.has(channel)) continue;
      if (channel === "telegram") {
        const chatTarget = typeof notification.payload.data?.chatId === "string" ? notification.payload.data.chatId.trim() : "";
        const telegramId = chatTarget || user.telegramId?.trim();
        if (!telegramId) {
          results.push({ channel, ok: false, error: "telegram_target_missing", retryable: false });
          continue;
        }
        if (!this.telegram) {
          results.push({ channel, ok: false, error: "telegram_not_configured", retryable: false });
          continue;
        }
        const baseUrl = (process.env.GRIHA_APP_URL ?? "").trim().replace(/\/+$/, "");
        const rawUrl = notification.payload.url ?? "";
        const absoluteUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : baseUrl && rawUrl ? `${baseUrl}${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}` : "";
        const text = `${notification.payload.title}\n${notification.payload.body}${absoluteUrl ? `\n${absoluteUrl}` : ""}`;
        const replyMarkup = buildTelegramReplyMarkup(notification.payload);
        const result = await this.telegram.send({ telegramId, text, ...(replyMarkup ? { replyMarkup } : {}) });
        results.push({
          channel,
          ok: result.ok,
          ...(result.error ? { error: result.error } : {}),
          retryable: result.retryable === true,
        });
        continue;
      }
      if (!isPushNotificationAllowed(this.store, user.id, notification)) {
        results.push({ channel, ok: false, error: "filtered_by_preferences", retryable: false, skipped: true });
        continue;
      }
      const subscriptions = this.store.listPushSubscriptions(user.id);
      if (subscriptions.length === 0) {
        results.push({ channel, ok: false, error: "no_push_subscriptions", retryable: false });
        continue;
      }
      if (!this.webpush) {
        results.push({ channel, ok: false, error: "webpush_not_configured", retryable: false });
        continue;
      }
      let sent = 0;
      let anyRetryable = false;
      let lastError = "webpush_failed";
      const summary = this.store.getNotificationSummary(notification.tenantId, user.id);
      const roomId = notification.roomId ?? (typeof notification.payload.data?.roomId === "string" ? notification.payload.data.roomId : null);
      const roomUnreadCount = roomId ? summary.rooms.find((room) => room.roomId === roomId)?.unreadCount ?? 0 : 0;
      const pushTaskId = typeof notification.payload.data?.taskId === "string" ? notification.payload.data.taskId : undefined;
      const pushReminderId = typeof notification.payload.data?.reminderId === "string" ? notification.payload.data.reminderId : undefined;
      const taskActionToken = (pushTaskId || pushReminderId) && this.taskActionSecret && notification.kind !== "approval"
        ? signTaskAction({
            ...(pushTaskId ? { taskId: pushTaskId } : {}),
            ...(pushReminderId ? { reminderId: pushReminderId } : {}),
            userId: user.id,
            tenantId: notification.tenantId,
            expiresAtMs: nowMs + TASK_ACTION_TTL_MS,
            secret: this.taskActionSecret,
          })
        : undefined;
      for (const subscription of subscriptions) {
        const result = await this.webpush.send({
        subscription,
        payload: {
          ...notification.payload,
          ...(notification.kind === "chat" && roomId ? {
            tag: `room:${roomId}`,
            ...(roomUnreadCount > 1 ? { body: `${roomUnreadCount} новых сообщений` } : {}),
          } : {}),
          ...(notification.reminderCount && notification.reminderCount > 0 ? { renotify: true, requireInteraction: true } : {}),
          data: {
            ...(notification.payload.data ?? {}),
            notificationId: notification.id,
            badgeCount: summary.badgeCount,
            ...(roomId ? { roomId, roomUnreadCount } : {}),
            ...(notification.reminderCount && notification.reminderCount > 0 ? { reminder: true } : {}),
            ...(approvalId && this.approvalActionSecret ? { actionToken: signApprovalAction({ approvalId, userId: user.id, tenantId: notification.tenantId, expiresAtMs: nowMs + APPROVAL_ACTION_TTL_MS, secret: this.approvalActionSecret }) } : {}),
            ...(taskActionToken ? { actionToken: taskActionToken } : {}),
          },
        },
      });
        if (result.ok) {
          sent += 1;
          continue;
        }
        if (result.gone) {
          this.store.deletePushSubscription(subscription.id, user.id);
        }
        anyRetryable = anyRetryable || result.retryable === true;
        lastError = result.error ?? lastError;
      }
      results.push({
        channel,
        ok: sent > 0,
        ...(sent > 0 ? {} : { error: lastError }),
        retryable: sent === 0 && anyRetryable,
      });
    }
    return results;
  }

  private scheduleReminderIfNeeded(notification: NotificationRecord): void {
    if (notification.payload.tag === "griha-push-test") return;
    if (notification.kind === "digest") return;
    const prefs = this.store.getNotificationPreferences(notification.userId);
    if (prefs.repeatImportant === false) return;
    const roomId = notification.roomId ?? (typeof notification.payload.data?.roomId === "string" ? notification.payload.data.roomId : null);
    if (notification.kind === "chat" && roomId) {
      this.store.clearNotificationRemindersForRoom(notification.tenantId, notification.userId, roomId, notification.id);
    }
    const intervalRaw = Number(process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS ?? "");
    const intervalMs = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : 10 * 60_000;
    const maxRaw = Number(process.env.GRIHA_PUSH_REMINDER_MAX ?? "");
    const maxReminders = Number.isFinite(maxRaw) && maxRaw >= 0 ? Math.floor(maxRaw) : 12;
    const current = this.store.getNotification(notification.id);
    if (!current || current.readAt) return;
    if ((current.reminderCount ?? 0) >= maxReminders) {
      this.store.scheduleNotificationReminder(notification.id, null);
      return;
    }
    this.store.scheduleNotificationReminder(
      notification.id,
      new Date(this.now().getTime() + intervalMs).toISOString(),
    );
  }
}
