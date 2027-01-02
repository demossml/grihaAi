const CACHE = "griha-secretary-v41";
const SHELL = [
  "./",
  "./index.html",
  "./app.js",
  "./griha-runtime.js",
  "./griha-widgets.js",
  "./live-pcm-worklet.js",
  "./lib/deep-link.js",
  "./lib/automation-deeplink.js",
  "./lib/helpers.js",
  "./lib/html.js",
  "./lib/login-link.js",
  "./lib/qr.js",
  "./lib/i18n.js",
  "./lib/room-stream.js",
  "./lib/run-stream.js",
  "./lib/thread-scroll.js",
  "./media/note-recorder.js",
  "./voice/frames.js",
  "./voice/live-diagnostics.js",
  "./voice/playback.js",
  "./pwa/deep-link.js",
  "./pwa/lifecycle.js",
  "./pwa/install.js",
  "./pwa/update.js",
  "./pwa/viewport-lock.js",
  "./pwa/share-target.js",
  "./pwa/launch.js",
  "./pwa/push.js",
  "./pwa/share.js",
  "./pwa/sync.js",
  "./pwa/perf.js",
  "./pwa/outbox.js",
  "./pwa/drafts.js",
  "./ui/a11y.js",
  "./ui/builtin-ai.js",
  "./ui/classes.js",
  "./ui/command-palette.js",
  "./ui/composer-parts.js",
  "./ui/hold.js",
  "./ui/motion.js",
  "./ui/overlay.js",
  "./ui/registry.js",
  "./ui/theme.js",
  "./ui/transcript-parts.js",
  "./ui/view-transition.js",
  "./ui/popover.js",
  "./ui/highlights.js",
  "./ui/virtual-transcript.js",
  "./ui/code-highlight.js",
  "./lib/flags.js",
  "./lib/scheduler.js",
  "./lib/trusted-types.js",
  "./lib/router.js",
  "./pwa/background-sync.js",
  "./ui/webmcp.js",
  "./ui/states.js",
  "./ui/table.js",
  "./state.js",
  "./types.js",
  "./events/admin.js",
  "./events/input.js",
  "./events/rooms.js",
  "./events/people.js",
  "./events/workspace.js",
  "./events/control.js",
  "./screens/action-center.js",
  "./screens/artifacts.js",
  "./screens/cli-skills.js",
  "./screens/traces.js",
  "./screens/skills.js",
  "./screens/tasks.js",
  "./screens/calendar.js",
  "./screens/finance.js",
  "./screens/host.js",
  "./screens/inbox.js",
  "./screens/more.js",
  "./screens/memory.js",
  "./screens/panels.js",
  "./screens/ops.js",
  "./screens/run-detail.js",
  "./screens/search.js",
  "./screens/providers.js",
  "./screens/connectors.js",
  "./screens/members.js",
  "./screens/settings.js",
  "./screens/thread.js",
  "./screens/rooms.js",
  "./screens/people.js",
  "./screens/control.js",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

function applyBadgeCount(count) {
  const value = Math.max(0, Math.floor(Number(count) || 0));
  try {
    if (value > 0) self.navigator?.setAppBadge?.(value);
    else if (self.navigator?.clearAppBadge) self.navigator.clearAppBadge();
    else self.navigator?.setAppBadge?.(0);
  } catch {
    /* Badging API is optional */
  }
}

function scopeBasePath() {
  return new URL(self.registration.scope).pathname.replace(/\/app\/?$/, "");
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

async function postPushTelemetry(base, payload) {
  try {
    await fetch(`${base}/api/app/push/events`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    /* telemetry is best-effort */
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
  if (event.data?.type === "griha-close-notification" && typeof event.data.tag === "string") {
    const tag = event.data.tag;
    event.waitUntil(self.registration.getNotifications({ tag }).then((items) => items.forEach((item) => item.close())).catch(() => undefined));
  }
  if (event.data?.type === "griha-badge-update" && typeof event.data.badgeCount === "number") {
    applyBadgeCount(event.data.badgeCount);
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.includes("/api/")) return;
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() => caches.match("./index.html").then((res) => res || new Response("Offline", { status: 503 }))),
    );
    return;
  }
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok && (url.pathname.endsWith(".js") || url.pathname.endsWith(".css") || url.pathname.endsWith(".png") || url.pathname.endsWith(".webmanifest"))) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req).then((cached) => cached || new Response("Offline", { status: 503 }))),
    );
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === "griha-outbox") event.waitUntil(self.clients.matchAll({ type: "window" }).then((clients) => {
    for (const client of clients) client.postMessage({ type: "griha-outbox-sync" });
  }));
});

self.addEventListener("push", (event) => {
  let data = { title: "Гриша", body: "Новое уведомление", url: "./" };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    /* plain text push */
  }
  const actions = Array.isArray(data.actions)
    ? data.actions.filter((item) => item && typeof item.action === "string" && typeof item.title === "string").slice(0, 2)
    : undefined;
  const notificationId = typeof data.notificationId === "string"
    ? data.notificationId
    : data.data && typeof data.data.notificationId === "string"
      ? data.data.notificationId
      : "";
  const badgeCount = typeof data.badgeCount === "number"
    ? data.badgeCount
    : data.data && typeof data.data.badgeCount === "number"
      ? data.data.badgeCount
      : undefined;
  const tagValue = typeof data.tag === "string" && data.tag ? data.tag : notificationId || "griha";
  const renotify = (data.renotify === true || data.reminder === true || data.data?.reminder === true) && Boolean(tagValue);
  if (typeof badgeCount === "number") applyBadgeCount(badgeCount);
  event.waitUntil(Promise.all([
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-192.png",
      tag: tagValue,
      ...(renotify ? { renotify: true } : {}),
      ...((data.requireInteraction === true || data.reminder === true || data.data?.reminder === true) ? { requireInteraction: true } : {}),
      ...(actions?.length ? { actions } : {}),
      data: {
        url: data.url || "./",
        actions,
        notificationId,
        badgeCount,
        roomId: typeof data.roomId === "string" ? data.roomId : data.data?.roomId,
        messageId: typeof data.messageId === "string" ? data.messageId : data.data?.messageId,
        spaceId: typeof data.spaceId === "string" ? data.spaceId : data.data?.spaceId,
        threadRootId: typeof data.threadRootId === "string" ? data.threadRootId : data.data?.threadRootId,
        approvalId: typeof data.approvalId === "string" ? data.approvalId : data.data?.approvalId,
        actionToken: typeof data.actionToken === "string" ? data.actionToken : data.data?.actionToken,
      },
    }),
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: "griha-push", badgeCount, notificationId });
      }
    }),
  ]));
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const base = scopeBasePath();
    let ok = false;
    try {
      const keyRes = await fetch(`${base}/api/app/push/vapid-public-key`, { credentials: "include" });
      const keyData = await keyRes.json();
      if (!keyData?.ok || typeof keyData.publicKey !== "string") throw new Error("vapid_unavailable");
      const subscription = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
      });
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) throw new Error("invalid_subscription");
      const save = await fetch(`${base}/api/app/push/subscriptions`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
          ...(self.navigator?.userAgent ? { userAgent: String(self.navigator.userAgent).slice(0, 300) } : {}),
        }),
      });
      ok = Boolean(save && save.ok);
    } catch {
      ok = false;
    }
    await postPushTelemetry(base, { event: "subscription_change", ok });
  })());
});

self.addEventListener("notificationclick", (event) => {
  const notification = event.notification;
  const action = event.action || "";
  const base = event.notification.data?.url || "./";
  const notificationId = typeof event.notification.data?.notificationId === "string" ? event.notification.data.notificationId : "";
  const approvalId = typeof event.notification.data?.approvalId === "string" ? event.notification.data.approvalId : "";
  const actionToken = typeof event.notification.data?.actionToken === "string" ? event.notification.data.actionToken : "";
  const taskId = typeof event.notification.data?.taskId === "string" ? event.notification.data.taskId : "";
  const reminderId = typeof event.notification.data?.reminderId === "string" ? event.notification.data.reminderId : "";
  const target = notificationId ? `${base}${base.includes("?") ? "&" : "?"}notificationId=${encodeURIComponent(notificationId)}` : base;
  const clickedBadge = typeof event.notification.data?.badgeCount === "number" ? Math.max(0, event.notification.data.badgeCount - 1) : undefined;
  const scopePath = scopeBasePath();
  const clickedRoomId = typeof event.notification.data?.roomId === "string" ? event.notification.data.roomId : undefined;
  const telemetry = postPushTelemetry(scopePath, {
    event: "notification_click",
    ...(notificationId ? { notificationId } : {}),
    ...(action ? { action } : {}),
    ...(clickedRoomId ? { roomId: clickedRoomId } : {}),
    ...(typeof event.notification.data?.badgeCount === "number" ? { badgeCount: event.notification.data.badgeCount } : {}),
  });
  const markRead = notificationId
    ? fetch(`${scopePath}/api/app/push/notifications/${encodeURIComponent(notificationId)}/read`, { method: "POST", credentials: "include" })
        .then(async (res) => {
          try {
            if (typeof res?.json === "function") {
              const data = await res.json();
              if (typeof data?.badgeCount === "number") return data.badgeCount;
              if (data?.summary && typeof data.summary.badgeCount === "number") return data.summary.badgeCount;
            }
          } catch {
            /* ignore malformed/empty response */
          }
          return undefined;
        })
        .catch(() => undefined)
    : Promise.resolve(undefined);
  const decide = approvalId && actionToken && (action === "approve" || action === "reject")
    ? fetch(`${scopePath}/api/app/approvals/${encodeURIComponent(approvalId)}/decide`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-griha-push-action": "1",
          "x-griha-approval-token": actionToken,
        },
        body: JSON.stringify({ decision: action }),
      }).then((res) => ({ ok: res.ok, status: res.status })).catch(() => ({ ok: false, status: 0 }))
    : Promise.resolve({ ok: true, status: 0 });
  const isTaskAction = Boolean((taskId || reminderId) && actionToken && (action === "done" || action === "snooze"));
  const taskDecide = isTaskAction
    ? (async () => {
        try {
          let url = "";
          let body;
          if (action === "done") {
            url = taskId
              ? `${scopePath}/api/app/tasks/${encodeURIComponent(taskId)}/complete`
              : `${scopePath}/api/app/reminders/${encodeURIComponent(reminderId)}/done`;
          } else if (reminderId) {
            url = `${scopePath}/api/app/reminders/${encodeURIComponent(reminderId)}/snooze`;
            body = JSON.stringify({ minutes: 15 });
          } else {
            url = `${scopePath}/api/app/tasks/${encodeURIComponent(taskId)}/snooze`;
            body = JSON.stringify({ minutes: 15 });
          }
          const res = await fetch(url, {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              "x-griha-action-token": actionToken,
            },
            ...(body ? { body } : {}),
          });
          return { ok: res.ok, status: res.status };
        } catch {
          return { ok: false, status: 0 };
        }
      })()
    : Promise.resolve({ ok: true, status: 0 });
  event.waitUntil((async () => {
    const [result, taskResult] = await Promise.all([decide, taskDecide]);
    try {
      notification.close();
    } catch {
      /* already closed */
    }
    const [summaryBadge] = await Promise.all([markRead, telemetry]);
    if (typeof summaryBadge === "number") applyBadgeCount(summaryBadge);
    else if (typeof clickedBadge === "number") applyBadgeCount(clickedBadge);
    if (!result.ok && typeof self.registration?.showNotification === "function") {
      await self.registration.showNotification("Не удалось отправить решение", {
        body: "Откройте приложение, чтобы одобрить или отклонить запрос.",
        tag: `griha-approval-failed-${approvalId || notificationId || "unknown"}`,
        data: { url: target },
      }).catch(() => undefined);
    }
    if (!taskResult.ok && typeof self.registration?.showNotification === "function") {
      await self.registration.showNotification("Не удалось выполнить действие", {
        body: "Откройте приложение, чтобы завершить дело вручную.",
        tag: `griha-task-action-failed-${taskId || reminderId || notificationId || "unknown"}`,
        data: { url: target },
      }).catch(() => undefined);
    }
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      if (notificationId) client.postMessage({ type: "griha-notification-click", notificationId });
      if ("focus" in client) {
        client.navigate(target);
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});
