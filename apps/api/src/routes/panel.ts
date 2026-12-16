import { Hono } from "hono";

/**
 * Minimal owner control panel. Served as static HTML; the browser prompts for
 * an API key/scoped token and stores it only in memory (sessionStorage), then
 * calls the scoped `/api` endpoints with `Authorization: Bearer`.
 */
export function panelRoutes(): Hono {
  const app = new Hono();
  app.get("/", (c) =>
    c.html(`<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Griha Control Panel</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; max-width: 980px; }
  input, button { padding: 6px 10px; margin: 4px 0; }
  section { border: 1px solid #ddd; border-radius: 8px; padding: 12px; margin: 14px 0; }
  pre { background: #f6f6f6; padding: 10px; overflow: auto; max-height: 320px; }
</style>
</head>
<body>
<h1>Griha Control Panel</h1>
<p>Введите API key или scoped token (хранится только в памяти вкладки).</p>
<input id="token" type="password" placeholder="API key / bearer token" size="60" />
<button id="connect">Подключиться</button>
<button id="reload">Обновить</button>
<p id="error" style="color:#b00"></p>
<div id="app"></div>
<script>
const state = { token: "" };
const $ = (id) => document.getElementById(id);
async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + state.token, ...(options.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(path + " -> " + res.status + " " + text);
  return text ? JSON.parse(text) : {};
}
function render(data) {
  $("app").innerHTML = "";
  for (const [title, value] of Object.entries(data)) {
    const section = document.createElement("section");
    const h = document.createElement("h2");
    h.textContent = title;
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(value, null, 2);
    section.append(h, pre);
    $("app").append(section);
  }
}
async function load() {
  $("error").textContent = "";
  try {
    const [status, turns, proposals, usage, approvals, backups] = await Promise.all([
      api("/api/status"),
      api("/api/turns"),
      api("/api/learning/proposals"),
      api("/api/usage"),
      api("/api/approvals"),
      api("/api/backups"),
    ]);
    render({ status, turns, proposals, usage, approvals, backups });
    const proposalsEl = document.createElement("section");
    proposalsEl.innerHTML = "<h2>Действия</h2>";
    for (const p of proposals.proposals || []) {
      if (p.status !== "pending" && p.status !== "approved") continue;
      const row = document.createElement("div");
      row.textContent = p.title + " [" + p.status + "] ";
      for (const action of ["approve", "reject"]) {
        const b = document.createElement("button");
        b.textContent = action;
        b.onclick = async () => {
          try { await api("/api/learning/proposals/" + encodeURIComponent(p.id) + "/" + action, { method: "POST" }); await load(); }
          catch (e) { $("error").textContent = String(e); }
        };
        row.append(b);
      }
      proposalsEl.append(row);
    }
    $("app").prepend(proposalsEl);
  } catch (e) {
    $("error").textContent = String(e);
  }
}
$("connect").onclick = () => { state.token = $("token").value.trim(); if (state.token) load(); };
$("reload").onclick = () => { if (state.token) load(); };
</script>
</body>
</html>`),
  );
  return app;
}
