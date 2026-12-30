/** Artifacts list screen (PR-09). */
import { esc, fmtDate } from "../lib/html.js";
import type { ActionCenterArtifact } from "../lib/run-stream.js";

export function artifactsScreenHtml(input: { artifacts: ActionCenterArtifact[]; apiBase?: string }): string {
  const apiBase = input.apiBase ?? "/api/app";
  const list = input.artifacts.length
    ? input.artifacts.map((artifact) => `<div class="provider-item">
        <div class="row between"><b>${esc(artifact.kind)}</b><span class="chip">${esc(artifact.mime)}</span></div>
        <div class="tiny">${esc(artifact.id)} · ${esc(artifact.sizeBytes)} Б · ${esc(fmtDate(artifact.createdAt))}</div>
        ${artifact.summary ? `<div class="tiny">${esc(artifact.summary)}</div>` : ""}
        <div class="row-actions">
          <button class="btn small sec" data-action="artifact-open" data-id="${esc(artifact.id)}">Просмотр</button>
          <button class="btn small sec" data-action="artifact-share" data-id="${esc(artifact.id)}">Поделиться</button>
          <a class="btn small" href="${apiBase}/artifacts/${encodeURIComponent(artifact.id)}?raw=1" target="_blank" rel="noopener">Скачать</a>
          <button class="btn small sec" data-action="artifact-delete" data-id="${esc(artifact.id)}">Удалить</button>
        </div>
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Артефактов пока нет</div></div>`;
  return `<div class="card flat"><div class="row between"><div><div class="card-title">Артефакты</div><div class="muted">Большие результаты инструментов и планов хранятся отдельно от prompt.</div></div><button class="btn small sec" data-action="action-center-open">Центр действий</button></div></div>
    <div class="section-title">Список (${input.artifacts.length})</div><div class="card">${list}</div>`;
}
