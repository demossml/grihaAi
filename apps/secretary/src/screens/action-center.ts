/** Action Center: active/waiting/failed/completed runs, approvals and artifacts (PR-09). */
import { esc, fmtDate } from "../lib/html.js";
import type { ActionCenterArtifact, ActionCenterItem, ActionCenterSnapshot } from "../lib/run-stream.js";

export interface ActionCenterScreenInput {
  snapshot: ActionCenterSnapshot | null;
  loading: boolean;
  tab: "all" | "runs" | "approvals" | "artifacts";
}

function statusChip(status: string): string {
  const cls = status === "succeeded" || status === "approved" || status === "consumed" || status === "ready"
    ? "ok"
    : status === "failed" || status === "dead_letter" || status === "rejected" || status === "cancelled"
      ? "danger"
      : "warn";
  return `<span class="chip ${cls}">${esc(status)}</span>`;
}

function itemRow(item: ActionCenterItem): string {
  const actions = item.type === "run"
    ? `<div class="row-actions">
        <button class="btn small" data-action="run-open" data-id="${esc(item.id)}">Открыть</button>
        ${item.status === "paused" || item.status === "waiting" || item.status === "queued" || item.status === "dead_letter" ? `<button class="btn small sec" data-action="run-resume" data-id="${esc(item.id)}">Продолжить</button>` : ""}
        ${item.status === "running" || item.status === "waiting" || item.status === "queued" ? `<button class="btn small sec" data-action="run-pause" data-id="${esc(item.id)}">Пауза</button><button class="btn small sec" data-action="run-cancel" data-id="${esc(item.id)}">Отменить</button>` : ""}
      </div>`
    : item.type === "approval" && item.status === "pending"
      ? `<div class="row-actions">
          <button class="btn small" data-action="approval-approve" data-id="${esc(item.id)}">Разрешить</button>
          <button class="btn small sec" data-action="approval-reject" data-id="${esc(item.id)}">Отклонить</button>
        </div>`
      : item.type === "artifact"
        ? `<div class="row-actions">
            <button class="btn small sec" data-action="artifact-open" data-id="${esc(item.id)}">Просмотр</button>
            <button class="btn small sec" data-action="artifact-delete" data-id="${esc(item.id)}">Удалить</button>
          </div>`
        : "";
  return `<div class="provider-item">
    <div class="row between"><b>${esc(item.title)}</b>${statusChip(item.status)}</div>
    ${item.subtitle ? `<div class="tiny">${esc(item.subtitle)}</div>` : ""}
    <div class="tiny">${esc(fmtDate(item.updatedAt || item.createdAt))}${item.error ? ` · ${esc(item.error)}` : ""}</div>
    ${actions}
  </div>`;
}

export function actionCenterScreenHtml(input: ActionCenterScreenInput): string {
  const snapshot = input.snapshot;
  if (input.loading && !snapshot) return `<div class="card"><div class="muted">Загружаю Центр действий…</div></div>`;
  if (!snapshot) return `<div class="empty"><div class="tiny">Центр действий недоступен</div></div>`;
  const counts = snapshot.counts;
  const cards = [
    ["Активные", counts.active, "active"],
    ["Ждут решения", counts.waiting + counts.pendingApprovals, "waiting"],
    ["Ошибки", counts.failed, "failed"],
    ["Завершены", counts.completed, "completed"],
    ["Артефакты", counts.artifacts, "artifact"],
  ]
    .map(([label, value]) => `<div class="card flat" style="min-width:110px"><div class="tiny">${esc(label)}</div><div style="font-size:22px;font-weight:700">${esc(value)}</div></div>`)
    .join("");
  const tab = input.tab;
  const items = snapshot.items.filter((item) => {
    if (tab === "runs") return item.type === "run";
    if (tab === "approvals") return item.type === "approval";
    if (tab === "artifacts") return item.type === "artifact";
    return true;
  });
  const tabs = [
    ["all", "Всё"],
    ["runs", "Запуски"],
    ["approvals", "Подтверждения"],
    ["artifacts", "Артефакты"],
  ]
    .map(([id, label]) => `<button class="btn small ${tab === id ? "" : "sec"}" data-action="action-center-tab" data-tab="${id}">${label}</button>`)
    .join("");
  const list = items.length > 0 ? items.map(itemRow).join("") : `<div class="empty"><div class="tiny">Записей нет</div></div>`;
  return `
    <div class="card flat">
      <div class="row between">
        <div><div class="card-title">Центр действий</div><div class="muted">Контрольные точки запусков, подтверждений и артефактов. Чат остаётся самым быстрым входом.</div></div>
        <button class="btn small sec" data-action="action-center-refresh">Обновить</button>
      </div>
    </div>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin:10px 0">${cards}</div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">${tabs}</div>
    <div class="section-title">Лента (${items.length})</div>
    <div class="card">${list}</div>
    <details class="card flat"><summary class="tiny">Создать тестовый запуск (tool graph)</summary>
      <div class="tiny" style="margin:8px 0">Запуск выполняется durable executor с EffectLedger; tool должен быть разрешён политикой.</div>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <input id="run-create-tool" type="text" placeholder="task_list" value="task_list" />
        <button class="btn small" data-action="run-create">Запустить</button>
      </div>
    </details>
  `;
}

export function artifactPreviewHtml(input: { artifact: ActionCenterArtifact | null; text?: string; contentBase64?: string; onList?: boolean; apiBase?: string }): string {
  if (input.onList) {
    const apiBase = input.apiBase ?? "/api/app";
    const artifact = input.artifact;
    if (!artifact) return `<div class="empty"><div class="tiny">Артефакт не найден</div></div>`;
    return `<div class="card">
      <div class="row between"><b>${esc(artifact.kind)}</b><span class="chip">${esc(artifact.mime)}</span></div>
      <div class="tiny">${esc(artifact.id)} · ${esc(artifact.sizeBytes)} Б · ${esc(fmtDate(artifact.createdAt))}</div>
      ${artifact.summary ? `<div class="tiny">${esc(artifact.summary)}</div>` : ""}
      <div class="row-actions">
        <a class="btn small" href="${apiBase}/artifacts/${encodeURIComponent(artifact.id)}?raw=1" target="_blank" rel="noopener">Скачать</a>
        <button class="btn small sec" data-action="artifact-delete" data-id="${esc(artifact.id)}">Удалить</button>
        <button class="btn small sec" data-action="action-center-refresh">К списку</button>
      </div>
    </div>${input.text !== undefined ? `<div class="card"><pre class="tiny" style="white-space:pre-wrap">${esc(input.text)}</pre></div>` : ""}`;
  }
  return "";
}
