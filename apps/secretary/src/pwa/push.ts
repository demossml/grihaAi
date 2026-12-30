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

export async function setAppBadge(count: number): Promise<void> {
  const navigatorWithBadge = navigator as Navigator & { setAppBadge?: (value?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try {
    if (count > 0) await navigatorWithBadge.setAppBadge?.(count);
    else if (navigatorWithBadge.clearAppBadge) await navigatorWithBadge.clearAppBadge();
    else await navigatorWithBadge.setAppBadge?.(0);
  } catch {
    // Badging is optional and browser-gated.
  }
}
