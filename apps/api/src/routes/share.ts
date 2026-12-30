import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function createShareRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/:token", (c) => {
    const token = c.req.param("token") ?? "";
    if (!/^[0-9a-f]{32}$/.test(token)) return c.text("Not found", 404);
    const snapshot = store.getChatSnapshotByToken(token);
    if (!snapshot || snapshot.revoked_at) return c.text("Not found", 404);
    if (String(snapshot.expires_at) <= new Date().toISOString()) return c.text("Not found", 404);
    let ids: string[] = [];
    try {
      const parsed: unknown = JSON.parse(String(snapshot.message_ids_json ?? "[]"));
      if (Array.isArray(parsed)) ids = parsed.map(String);
    } catch {
      ids = [];
    }
    const rows = ids
      .map((id) => store.getMessage(id))
      .filter((message): message is NonNullable<typeof message> => Boolean(message && message.conversationId === snapshot.conversation_id && (message.role === "user" || message.role === "assistant") && !message.deletedAt));
    const items = rows
      .map((message) => `<article class="msg ${message.role}"><div class="role">${message.role === "assistant" ? "Гриша" : "Пользователь"}</div><div class="text">${esc(message.content)}</div><time>${esc(message.createdAt)}</time></article>`)
      .join("\n");
    const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Снимок чата</title><style>body{font-family:system-ui,sans-serif;margin:24px;line-height:1.5}.msg{border:1px solid #ddd;border-radius:8px;padding:12px;margin:12px 0}.assistant{background:#f7f7f7}.role{font-weight:600;font-size:12px;color:#555}.text{white-space:pre-wrap}time{font-size:11px;color:#777}</style></head><body><h1>Снимок чата</h1>${items || "<p>Нет сообщений</p>"}</body></html>`;
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      },
    });
  });
  return app;
}
