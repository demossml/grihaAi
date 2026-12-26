const CACHE = "griha-secretary-v33";
const SHELL = [
  "./",
  "./index.html",
  "./app.js",
  "./live-pcm-worklet.js",
  "./lib/html.js",
  "./lib/helpers.js",
  "./lib/qr.js",
  "./voice/frames.js",
  "./voice/playback.js",
  "./pwa/lifecycle.js",
  "./pwa/install.js",
  "./pwa/update.js",
  "./pwa/share-target.js",
  "./pwa/launch.js",
  "./pwa/push.js",
  "./pwa/sync.js",
  "./pwa/perf.js",
  "./pwa/outbox.js",
  "./pwa/drafts.js",
  "./ui/classes.js",
  "./ui/a11y.js",
  "./ui/overlay.js",
  "./ui/view-transition.js",
  "./ui/theme.js",
  "./ui/motion.js",
  "./ui/command-palette.js",
  "./ui/builtin-ai.js",
  "./ui/webmcp.js",
  "./state.js",
  "./types.js",
  "./events/admin.js",
  "./events/input.js",
  "./events/rooms.js",
  "./events/people.js",
  "./events/workspace.js",
  "./events/control.js",
  "./screens/traces.js",
  "./screens/skills.js",
  "./screens/tasks.js",
  "./screens/finance.js",
  "./screens/host.js",
  "./screens/more.js",
  "./screens/memory.js",
  "./screens/ops.js",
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
];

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
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-192.png",
      tag: data.tag,
      ...(actions?.length ? { actions } : {}),
      data: { url: data.url || "./", actions },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const action = event.action || "";
  const base = event.notification.data?.url || "./";
  const target = action === "approve" ? `${base}${base.includes("?") ? "&" : "?"}approval=approve` : action === "reject" ? `${base}${base.includes("?") ? "&" : "?"}approval=reject` : base;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
