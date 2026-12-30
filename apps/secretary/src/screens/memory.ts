/** Memory screen (pure renderer). */
import { esc, fmtDate } from "../lib/html.js";

export interface MemoryItem {
  id: string;
  kind: string;
  text: string;
  status: string;
  importance: number;
  confidence?: number;
  updatedAt: string;
  sourceConversationId?: string;
  sourceMessageId?: string;
  trust?: string;
  key?: string;
  supersededBy?: string;
  citations?: Array<Record<string, unknown>>;
}

export function memoryScreenHtml(input: { items: MemoryItem[]; query: string }): string {
  const trustLabel = (trust: string): string => trust === "verified" ? "проверено" : trust === "unverified" ? "не проверено" : "доверено";
  const items = input.items.length
    ? input.items
        .map((m) => {
          const trust = m.trust ?? "trusted";
          const canPromote = trust === "unverified" || m.status === "candidate";
          return `<div class="provider-item">
            <div class="row between"><b>${esc(m.text)}</b><span class="row" style="gap:6px"><span class="chip" data-trust="${esc(trust)}">${esc(trustLabel(trust))}</span><span class="chip">${esc(m.kind)}</span></span></div>
            <div class="tiny">${esc(m.status)} · важность ${(m.importance * 100).toFixed(0)}%${m.confidence !== undefined ? ` · уверенность ${(m.confidence * 100).toFixed(0)}%` : ""}${m.key ? ` · ключ: ${esc(m.key)}` : ""} · ${esc(fmtDate(m.updatedAt))}</div>
            ${m.supersededBy ? `<div class="tiny">Заменено записью: ${esc(m.supersededBy)}</div>` : ""}
            <details class="detail"><summary>Почему это здесь?</summary><div class="tiny">Тип: ${esc(m.kind)}${m.sourceConversationId ? ` · чат: ${esc(m.sourceConversationId)}` : ""}${m.sourceMessageId ? ` · сообщение: ${esc(m.sourceMessageId)}` : ""}${m.citations?.length ? ` · источников: ${m.citations.length}` : ""}</div></details>
            <div class="row-actions">
              ${canPromote ? `<button class="btn small" data-action="memory-promote" data-id="${esc(m.id)}">Доверять</button>` : ""}
              <button class="btn small sec" data-action="memory-history" data-id="${esc(m.id)}">История</button>
              ${m.sourceMessageId || m.sourceConversationId ? `<button class="btn small sec" data-action="memory-source" data-id="${esc(m.id)}">Источник</button>` : ""}
              <button class="btn small sec" data-action="memory-delete" data-id="${esc(m.id)}">Удалить</button>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="empty"><div class="tiny">Память пуста</div></div>`;
  return `
    <div class="card">
      <div class="card-title">Добавить факт</div>
      <input id="memory-text" type="text" placeholder="Например: предпочитаю краткие ответы" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="memory-add">Запомнить</button></div>
    </div>
    <div class="card">
      <div class="row" style="gap:6px">
        <input id="memory-query" type="text" placeholder="Поиск по памяти" value="${esc(input.query)}" data-input="memory-query" />
        <button class="btn small sec" data-action="memory-search">Найти</button>
      </div>
    </div>
    <div class="section-title">Записи (${input.items.length})</div>
    <div class="card">${items}</div>
  `;
}
