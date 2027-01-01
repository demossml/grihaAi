import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".sw.js": "text/javascript; charset=utf-8",
};

function contentDir(): string {
  if (process.env.GRIHA_SECRETARY_DIST) return process.env.GRIHA_SECRETARY_DIST;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../secretary/dist"),
    path.resolve(process.cwd(), "apps/secretary/dist"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0]!;
}

/** R-31: CSP for the PWA shell. Inline styles are used by the app's templates; no inline scripts. */
/** Platform 2027, волна 4: COOP/COEP за флагом GRIHA_COEP=1 (по умолчанию выключено). */
export function crossOriginIsolationHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (env.GRIHA_COEP !== "1") return {};
  return {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "credentialless",
  };
}

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "require-trusted-types-for 'script'",
  "trusted-types griha-secretary",
].join("; ");

/** Static PWA assets mounted at /app. */
export function appStaticRoutes(): Hono {
  const app = new Hono();

  app.get("/app", (c) => c.redirect("/app/", 302));
  app.get("/app/", () => serveFile("index.html"));
  app.get("/app/icons/:file", (c) => serveFile(`icons/${c.req.param("file")}`));
  app.get("/app/:file", (c) => serveFile(c.req.param("file")));
  app.get("/app/*", (c) => serveFile(c.req.path.replace(/^\/app\//, "")));
  // SPA deep links: роутер приложения использует корневые пути (/rooms, /calendar…).
  // Без фолбэка перезагрузка/прямая ссылка отдавала 404. Shell отдаётся с <base href="/app/">,
  // чтобы относительные ./styles.css и ./app.js резолвились в /app/.
  for (const spaPath of SPA_DEEP_LINK_PATHS) app.get(spaPath, () => serveSpaShell());

  return app;

  function serveSpaShell(): Response {
    const dir = contentDir();
    const file = path.resolve(dir, "index.html");
    if (!fs.existsSync(file)) return htmlResponse(notBuilt(), 200);
    const html = fs.readFileSync(file, "utf8").replace("<head>", '<head>\n  <base href="/app/">');
    return shellResponse(html);
  }

  function serveFile(requested: string): Response {
    const segments = requested.split("/");
    if (segments.some((seg) => !/^[A-Za-z0-9._-]+$/.test(seg) || seg === ".." || seg === ".")) {
      return htmlResponse("Not found", 404);
    }
    const dir = contentDir();
    const file = path.resolve(dir, ...segments);
    if (!file.startsWith(path.resolve(dir)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (requested === "index.html") return htmlResponse(notBuilt(), 200);
      // /app/<экран> без расширения — это SPA-маршрут, а не файл.
      if (!path.extname(requested)) return serveSpaShell();
      return htmlResponse("Not found", 404);
    }
    const ext = path.extname(requested).toLowerCase();
    const body = fs.readFileSync(file);
    const contentType = requested === "sw.js" ? "text/javascript; charset=utf-8" : (CONTENT_TYPES[ext] ?? "application/octet-stream");
    if (requested === "index.html") return shellResponse(new TextDecoder().decode(body));
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": requested === "sw.js" ? "no-cache" : "public, max-age=300",
        "Content-Security-Policy": CONTENT_SECURITY_POLICY,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        ...crossOriginIsolationHeaders(),
      },
    });
  }

  function shellResponse(html: string): Response {
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // AUTH-06/A9-03: shell must never be cached or leak its fragment token via Referer.
        "Cache-Control": "no-store",
        // R-31: strict CSP for the PWA shell (scripts come from external app.js only) + hardening headers.
        "Content-Security-Policy": CONTENT_SECURITY_POLICY,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        ...crossOriginIsolationHeaders(),
        "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
      },
    });
  }
}

/** Корневые пути SPA-экранов (см. роутер secretary). */
const SPA_DEEP_LINK_PATHS = ["/chat", "/rooms", "/calendar", "/more", "/tasks", "/memory", "/settings", "/people", "/design"];

function htmlResponse(body: string, status: number): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

function notBuilt(): string {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Гриша-Секретарь</title><body style="font-family:system-ui;padding:24px"><h1>Гриша-Секретарь</h1><p>PWA ещё не собрана. Выполните <code>npm run build -w @griha/secretary</code>.</p></body></html>`;
}
