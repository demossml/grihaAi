/** Providers and widgets screens (pure renderers). */
import { esc, fmtDate } from "../lib/html.js";

export interface ProviderPublic {
  id: string;
  kind: string;
  label?: string;
  baseUrl?: string;
  models: { main: string; fast?: string; reasoning?: string; vision?: string };
  enabled: boolean;
  hasApiKey: boolean;
  keyHint?: string;
  legacyModels?: string[];
}

export interface WidgetSummary {
  id: string;
  title: string;
  description?: string;
  kind: string;
  status: string;
  version: number;
  updatedAt: string;
}

export interface WidgetBlock {
  type: string;
  id?: string;
  title?: string;
  text?: string;
  tone?: string;
  items?: Array<Record<string, unknown>>;
  columns?: Array<{ key: string; label: string; type?: string }>;
  rows?: Array<Record<string, unknown>>;
  events?: Array<{ date: string; title: string; subtitle?: string; hours?: number; status?: string }>;
  tabs?: Array<{ label: string; blocks: WidgetBlock[] }>;
}

export interface WidgetDetail extends WidgetSummary {
  document: { blocks: WidgetBlock[]; title: string; description?: string };
}

export function providersScreenHtml(input: { providers: ProviderPublic[] }): string {
  const list = input.providers.length
    ? input.providers
        .map(
          (p) => `<div class="provider-item">
            <div class="row between"><b>${esc(p.label || p.kind)}</b><span class="chip ${p.enabled ? "ok" : ""}">${p.enabled ? "активен" : "выкл"}</span></div>
            <div class="kv-line"><span>Тип</span><span>${esc(p.kind)}</span></div>
            <div class="kv-line"><span>Модель</span><span>${esc(p.models?.main ?? "")}${p.models?.main && p.legacyModels?.includes(p.models.main) ? " (устарела — выберите deepseek-flash / deepseek-v4-pro)" : ""}</span></div>
            <div class="kv-line"><span>Ключ</span><span>${p.hasApiKey ? esc(p.keyHint || "сохранён") : "не задан"}</span></div>
            <div class="row-actions">
              <button class="btn small sec" data-action="provider-test" data-id="${esc(p.id)}">Проверить</button>
              ${!p.enabled ? `<button class="btn small sec" data-action="provider-activate" data-id="${esc(p.id)}">Сделать активным</button>` : ""}
              <button class="btn small sec" data-action="provider-delete" data-id="${esc(p.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Провайдеры не добавлены</div></div>`;
  return `
    <div class="card flat"><div class="muted">BYOK: подключите DeepSeek или OpenAI-compatible провайдера. Ключ хранится зашифрованным на сервере и не возвращается в браузер.</div></div>
    <div class="section-title">Добавить провайдера</div>
    <div class="card">
      <label class="field-label">Тип</label>
      <select id="prov-kind">
        <option value="deepseek">DeepSeek</option>
        <option value="openai_compatible">OpenAI-compatible</option>
        <option value="openai">OpenAI</option>
        <option value="mock">Mock (dev)</option>
      </select>
      <label class="field-label" style="margin-top:8px">Название</label>
      <input id="prov-label" type="text" placeholder="DeepSeek основной" />
      <label class="field-label" style="margin-top:8px">Base URL (опционально)</label>
      <input id="prov-baseurl" type="url" placeholder="https://api.deepseek.com" />
      <label class="field-label" style="margin-top:8px">Модель main</label>
      <input id="prov-main" type="text" placeholder="deepseek-v4-pro" />
      <label class="field-label" style="margin-top:8px">Модель fast</label>
      <input id="prov-fast" type="text" placeholder="deepseek-flash" />
      <label class="field-label" style="margin-top:8px">API-ключ</label>
      <input id="prov-key" type="password" placeholder="sk-..." autocomplete="off" />
      <div class="btn-row" style="margin-top:10px"><button class="btn small" data-action="provider-create">Добавить</button></div>
    </div>
    <div class="section-title">Подключённые (${input.providers.length})</div>
    <div class="card">${list}</div>
  `;
}

/** R-33/R-40: month grid for "calendar" widget blocks (parity with the Mini App calendar). */
function calendarGridHtml(events: Array<{ date?: string; title?: string; hours?: number; status?: string }>): string {
  const byDate = new Map<string, Array<{ date?: string; title?: string; hours?: number; status?: string }>>();
  for (const ev of events) {
    const key = (ev.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const list = byDate.get(key) ?? [];
    list.push(ev);
    byDate.set(key, list);
  }
  const firstDate = [...byDate.keys()].sort()[0];
  const now = new Date();
  const anchor = firstDate ? new Date(`${firstDate}T00:00:00Z`) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth();
  const monthLabel = anchor.toLocaleDateString("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });
  const firstWeekday = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const todayKey = new Date().toISOString().slice(0, 10);
  const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const cells: string[] = [];
  const total = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  for (let i = 0; i < total; i++) {
    const dayNum = i - firstWeekday + 1;
    const inMonth = dayNum >= 1 && dayNum <= daysInMonth;
    const date = inMonth ? `${year}-${String(month + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}` : "";
    const dayEvents = date ? byDate.get(date) ?? [] : [];
    const classes = ["calendar-cell", inMonth ? "" : "outside", date === todayKey ? "today" : ""].filter(Boolean).join(" ");
    cells.push(
      `<div class="${classes}"><span class="calendar-daynum">${inMonth ? dayNum : ""}</span>` +
        dayEvents
          .slice(0, 3)
          .map((ev) => `<span class="calendar-event"><b class="calendar-event-name">${esc(ev.title ?? "")}</b>${ev.hours !== undefined ? `<span class="calendar-event-hours">${esc(String(ev.hours))}ч</span>` : ev.status ? `<span class="calendar-event-sub">${esc(ev.status)}</span>` : ""}</span>`)
          .join("") +
        (dayEvents.length > 3 ? `<span class="calendar-more">+${dayEvents.length - 3}</span>` : "") +
        "</div>",
    );
  }
  const unscheduled = events.filter((ev) => !/^\d{4}-\d{2}-\d{2}/.test(ev.date ?? ""));
  return `<div class="calendar-card">
    <div class="calendar-head"><div class="calendar-title">${esc(monthLabel)}</div></div>
    <div class="calendar-grid">
      ${weekdays.map((day) => `<div class="calendar-weekday">${esc(day)}</div>`).join("")}
      ${cells.join("")}
    </div>
    ${unscheduled.length ? `<div>${unscheduled.map((ev) => `<div class="kv-line"><span>${esc(ev.date ?? "")} ${esc(ev.title ?? "")}</span><span>${esc(ev.status ?? "")}</span></div>`).join("")}</div>` : ""}
  </div>`;
}

export function widgetBlocksHtml(blocks: WidgetBlock[]): string {
  return blocks
    .map((b) => {
      if (b.type === "heading") return `<h3>${esc(b.text ?? "")}</h3>`;
      if (b.type === "text") return `<p>${esc(b.text ?? "")}</p>`;
      if (b.type === "callout") return `<div class="banner">${esc(b.text ?? "")}</div>`;
      if (b.type === "divider") return `<hr />`;
      if (b.type === "metrics") {
        return `<div class="stat-grid">${(b.items ?? [])
          .map((item) => `<div class="stat"><div class="n">${esc(item.value)}</div><div class="l">${esc(item.label)}</div></div>`)
          .join("")}</div>`;
      }
      if (b.type === "table") {
        const cols = b.columns ?? [];
        const rows = b.rows ?? [];
        return `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((row) => `<tr>${cols.map((c) => `<td>${esc(row[c.key] ?? "")}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`;
      }
      if (b.type === "calendar") {
        const events = b.events ?? [];
        if (events.length === 0) return `<div class="empty"><div class="tiny">Событий нет</div></div>`;
        return calendarGridHtml(events);
      }
      if (b.type === "tabs") {
        return (b.tabs ?? []).map((tab) => `<div><div class="tiny">${esc(tab.label)}</div>${widgetBlocksHtml(tab.blocks ?? [])}</div>`).join("");
      }
      return "";
    })
    .join("");
}

export function widgetsScreenHtml(input: { widgets: WidgetSummary[]; widgetDoc: WidgetDetail | null }): string {
  const list = input.widgets.length
    ? input.widgets
        .map(
          (w) => `<div class="provider-item">
            <div class="row between"><b>${esc(w.title)}</b><span class="chip">${esc(w.kind)}</span></div>
            ${w.description ? `<div class="tiny">${esc(w.description)}</div>` : ""}
            <div class="tiny">v${w.version} · ${esc(fmtDate(w.updatedAt))}</div>
            <div class="row-actions">
              <button class="btn small sec" data-action="widget-open" data-id="${esc(w.id)}">Открыть</button>
              <button class="btn small sec" data-action="widget-delete" data-id="${esc(w.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Виджетов пока нет. Попросите агента создать виджет.</div></div>`;
  const doc = input.widgetDoc
    ? `<div class="section-title">${esc(input.widgetDoc.title)}</div><div class="widget-doc">${widgetBlocksHtml(input.widgetDoc.document.blocks ?? [])}</div>
       <div class="btn-row" style="margin-top:8px"><button class="btn small sec" data-action="widget-close">Закрыть</button></div>`
    : "";
  return `
    <div class="card">
      <div class="card-title">Новый виджет</div>
      <input id="widget-title" type="text" placeholder="Название виджета" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="widget-create">Создать</button></div>
    </div>
    <div class="section-title">Виджеты (${input.widgets.length})</div>
    <div class="card">${list}</div>
    ${doc}
  `;
}
