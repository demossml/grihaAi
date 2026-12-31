/** Run detail: nodes, effects, pause/resume/cancel (PR-09). */
import { esc, fmtDate } from "../lib/html.js";
import type { RunDetail } from "../lib/run-stream.js";
import { isFlagEnabled } from "../lib/flags.js";
import { tabsHtml } from "../ui/tabs.js";

export interface RunUsageSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  cacheHitRate: number;
  totalCostUsd: number;
  avgLatencyMs: number;
}

export type RunDetailView = RunDetail & {
  usage?: RunUsageSummary;
  filesTouched?: Array<{ path: string; ops: string[] }>;
};

function chip(status: string): string {
  const cls = status === "succeeded" || status === "committed" || status === "consumed"
    ? "ok"
    : status === "failed" || status === "cancelled" || status === "dead_letter"
      ? "danger"
      : "warn";
  return `<span class="chip ${cls}">${esc(status)}</span>`;
}

export function runDetailScreenHtml(input: { detail: RunDetailView | null; loading: boolean }): string {
  if (input.loading && !input.detail) return `<div class="card"><div class="muted">Загружаю запуск…</div></div>`;
  const run = input.detail;
  if (!run) return `<div class="empty"><div class="tiny">Запуск не найден</div></div>`;
  const actions = [
    `<button class="btn small sec" data-action="action-center-open">← Центр действий</button>`,
    run.status === "paused" || run.status === "waiting" || run.status === "queued" || run.status === "dead_letter" ? `<button class="btn small" data-action="run-resume" data-id="${esc(run.runId)}">Продолжить</button>` : "",
    run.status === "running" || run.status === "waiting" || run.status === "queued" ? `<button class="btn small sec" data-action="run-pause" data-id="${esc(run.runId)}">Пауза</button><button class="btn small sec" data-action="run-cancel" data-id="${esc(run.runId)}">Отменить</button>` : "",
    `<button class="btn small sec" data-action="run-refresh" data-id="${esc(run.runId)}">Обновить</button>`,
  ].join("");
  const nodes = run.nodes.length ? run.nodes.map((node) => `<div class="provider-item">
    <div class="row between"><b>${esc(node.nodeId)}</b>${chip(node.status)}</div>
    <div class="tiny">попытка ${esc(node.attempt)} · ${esc(fmtDate(node.updatedAt))}</div>
    ${node.error ? `<div class="tiny">Ошибка: ${esc(node.error)}</div>` : ""}
    ${node.output !== undefined ? `<details><summary class="tiny">Результат</summary><pre class="tiny" style="white-space:pre-wrap">${esc(JSON.stringify(node.output, null, 2))}</pre></details>` : ""}
  </div>`).join("") : `<div class="empty"><div class="tiny">Узлов нет</div></div>`;
  const effects = run.effects.length ? run.effects.map((effect) => `<div class="provider-item">
    <div class="row between"><b>${esc(effect.toolName)}</b>${chip(effect.status)}</div>
    <div class="tiny">${esc(effect.nodeId)} · ${esc(effect.sideEffect)} · ${esc(fmtDate(effect.createdAt))}</div>
    ${effect.error ? `<div class="tiny">Ошибка: ${esc(effect.error)}</div>` : ""}
  </div>`).join("") : `<div class="empty"><div class="tiny">Побочных эффектов нет</div></div>`;
  const usage = run.usage;
  const usageHtml = usage
    ? `<div class="card"><table class="tiny" style="width:100%;border-collapse:collapse">
        <thead><tr><th align="left">Вызовы</th><th align="right">Вход</th><th align="right">Выход</th><th align="right">Кэш</th><th align="right">Стоимость</th><th align="right">Средняя задержка</th></tr></thead>
        <tbody><tr><td>${usage.calls}</td><td align="right">${usage.inputTokens}</td><td align="right">${usage.outputTokens}</td><td align="right">${(usage.cacheHitRate * 100).toFixed(1)}%</td><td align="right">$${usage.totalCostUsd.toFixed(4)}</td><td align="right">${Math.round(usage.avgLatencyMs)} мс</td></tr></tbody>
      </table></div>`
    : `<div class="empty"><div class="tiny">Нет данных об использовании</div></div>`;
  const files = run.filesTouched ?? [];
  const filesHtml = files.length
    ? `<div class="card">${files.map((file) => `<div class="provider-item"><code>${esc(file.path)}</code> <span class="chip">${esc(file.ops.join(", "))}</span></div>`).join("")}</div>`
    : `<div class="empty"><div class="tiny">Файлы не затронуты</div></div>`;
  return `
    <div class="card flat">
      <div class="row between"><div><div class="card-title">${esc(run.workflowName ?? `Запуск ${run.runId.slice(0, 12)}`)}</div><div class="tiny">${esc(run.runId)} · план ${esc(run.planId)}</div></div>${chip(run.status)}</div>
      <div class="tiny">Создан ${esc(fmtDate(run.createdAt))} · обновлён ${esc(fmtDate(run.updatedAt))} · попытка ${esc(run.attempt)}/${esc(run.maxAttempts)}</div>
      ${run.error ? `<div class="tiny">Ошибка: ${esc(run.error)}</div>` : ""}
      <div class="row-actions">${actions}</div>
    </div>
    ${isFlagEnabled("design2027")
      ? tabsHtml("run", [
          { id: "overview", label: "Обзор", html: `<div class="section-title">Узлы (${run.nodes.length})</div><div class="card">${nodes}</div><div class="section-title">Эффекты (${run.effects.length})</div><div class="card">${effects}</div>` },
          { id: "activity", label: "Активность", html: `<div class="section-title">Использование</div>${usageHtml}${run.output !== undefined ? `<div class="section-title">Результат</div><div class="card"><pre class="tiny" style="white-space:pre-wrap">${esc(JSON.stringify(run.output, null, 2))}</pre></div>` : ""}` },
          { id: "files", label: "Файлы", html: `<div class="section-title">Файлы (${files.length})</div>${filesHtml}` },
        ])
      : `<div class="section-title">Узлы (${run.nodes.length})</div>
    <div class="card">${nodes}</div>
    <div class="section-title">Эффекты (${run.effects.length})</div>
    <div class="card">${effects}</div>
    <div class="section-title">Использование</div>
    ${usageHtml}
    <div class="section-title">Файлы (${files.length})</div>
    ${filesHtml}
    ${run.output !== undefined ? `<div class="section-title">Результат</div><div class="card"><pre class="tiny" style="white-space:pre-wrap">${esc(JSON.stringify(run.output, null, 2))}</pre></div>` : ""}`}
  `;
}
