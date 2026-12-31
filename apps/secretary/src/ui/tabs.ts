/** W-P5: табы «Обзор / Активность / Файлы» на чистом CSS (radio + :checked), без JS. */
import { esc } from "../lib/html.js";

export interface TabItem {
  id: string;
  label: string;
  html: string;
}

export function tabsHtml(name: string, items: readonly TabItem[], activeId?: string): string {
  const safeName = name.replace(/[^a-z0-9-]/gi, "");
  const active = activeId && items.some((item) => item.id === activeId) ? activeId : items[0]?.id;
  const blocks = items
    .map((item) => {
      const id = `tab-${safeName}-${item.id}`;
      return `<div class="tab-item"><input type="radio" name="tabs-${safeName}" id="${esc(id)}" data-tab="${esc(item.id)}"${item.id === active ? " checked" : ""}><label for="${esc(id)}">${esc(item.label)}</label><div class="tab-panel" role="tabpanel" data-tab="${esc(item.id)}">${item.html}</div></div>`;
    })
    .join("");
  return `<div class="tabs" data-tabs="${esc(safeName)}">${blocks}</div>`;
}
