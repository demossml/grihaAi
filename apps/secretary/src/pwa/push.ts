export interface PushNotificationPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  actions?: Array<{ action: string; title: string }>;
  renotify?: boolean;
  data?: Record<string, unknown>;
}

export function normalizePushPayload(raw: unknown): PushNotificationPayload {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    title: typeof record.title === "string" && record.title.trim() ? record.title.slice(0, 120) : "Гриша",
    body: typeof record.body === "string" ? record.body.slice(0, 500) : "Новое уведомление",
    ...(typeof record.url === "string" ? { url: record.url } : {}),
    ...(typeof record.tag === "string" ? { tag: record.tag.slice(0, 120) } : {}),
    ...(record.renotify === true ? { renotify: true } : {}),
    ...(record.data && typeof record.data === "object" && !Array.isArray(record.data) ? { data: record.data as Record<string, unknown> } : {}),
    ...(Array.isArray(record.actions) ? {
      actions: record.actions
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
        .filter((item) => typeof item.action === "string" && typeof item.title === "string")
        .slice(0, 2)
        .map((item) => ({ action: String(item.action), title: String(item.title).slice(0, 60) })),
    } : {}),
  };
}

export interface BadgeSyncResult {
  ok: boolean;
  reason?: "navigator_unavailable" | "badging_unsupported" | "badging_failed";
}

export async function setAppBadge(count: number): Promise<BadgeSyncResult> {
  if (typeof navigator === "undefined") return { ok: false, reason: "navigator_unavailable" };
  const navigatorWithBadge = navigator as Navigator & { setAppBadge?: (value?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  const hasSet = typeof navigatorWithBadge.setAppBadge === "function";
  const hasClear = typeof navigatorWithBadge.clearAppBadge === "function";
  try {
    if (count > 0) {
      if (!hasSet) return { ok: false, reason: "badging_unsupported" };
      await navigatorWithBadge.setAppBadge?.(count);
    } else if (hasClear) {
      await navigatorWithBadge.clearAppBadge?.();
    } else if (hasSet) {
      await navigatorWithBadge.setAppBadge?.(0);
    } else {
      return { ok: false, reason: "badging_unsupported" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "badging_failed" };
  }
}

export type PushTelemetryEvent = "notification_click" | "badge_error" | "subscription_change";

export interface PushTelemetryInput {
  event: PushTelemetryEvent;
  notificationId?: string;
  action?: string;
  reason?: string;
  badgeCount?: number;
  roomId?: string;
  ok?: boolean;
  baseUrl?: string;
}

/** Best-effort client telemetry for push/badge diagnostics (server writes to audit). */
export function reportPushTelemetry(input: PushTelemetryInput): void {
  if (typeof fetch !== "function") return;
  const base = (input.baseUrl ?? "/api/app").replace(/\/+$/, "");
  const payload = {
    event: input.event,
    ...(input.notificationId ? { notificationId: input.notificationId.slice(0, 120) } : {}),
    ...(input.action ? { action: input.action.slice(0, 40) } : {}),
    ...(input.reason ? { reason: input.reason.slice(0, 120) } : {}),
    ...(input.badgeCount !== undefined ? { badgeCount: Math.max(0, Math.floor(input.badgeCount)) } : {}),
    ...(input.roomId ? { roomId: input.roomId.slice(0, 120) } : {}),
    ...(input.ok !== undefined ? { ok: input.ok } : {}),
  };
  try {
    void fetch(`${base}/push/events`, {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => undefined);
  } catch {
    // telemetry must never break the UI
  }
}
