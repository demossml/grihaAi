/** Approvals, background jobs and devices screens (pure renderers). */
import { esc, fmtDate } from "../lib/html.js";

export interface ApprovalRow {
  id: string;
  toolName: string;
  risk: string;
  status: string;
  reason?: string;
  argsRedacted?: Record<string, unknown>;
  conversationId?: string;
  createdAt: string;
}

export interface JobRow {
  id: string;
  kind: string;
  status: string;
  attempts: number;
  error?: string;
  result?: unknown;
  createdAt: string;
}

export interface DeviceRow {
  id: string;
  name: string;
  platform?: string;
  scopes: string[];
  createdAt: string;
  revokedAt?: string;
}

export function approvalsScreenHtml(input: { approvals: ApprovalRow[] }): string {
  const list = input.approvals.length
    ? input.approvals
        .map(
          (a) => `<div class="provider-item">
            <div class="row between"><b>${esc(a.toolName)}</b><span class="chip ${a.status === "approved" ? "ok" : a.status === "rejected" ? "danger" : "warn"}">${esc(a.status)}</span></div>
            <div class="tiny">риск: ${esc(a.risk)} · ${esc(fmtDate(a.createdAt))}</div>
            ${a.argsRedacted ? `<div class="tiny">${esc(JSON.stringify(a.argsRedacted))}</div>` : ""}
            ${a.reason ? `<div class="tiny">Причина: ${esc(a.reason)}</div>` : ""}
            ${a.status === "pending" ? `<div class="row-actions">
              <button class="btn small" data-action="approval-approve" data-id="${esc(a.id)}">Разрешить</button>
              ${a.conversationId ? `<button class="btn small sec" data-action="approval-approve-chat" data-id="${esc(a.id)}">Разрешить в чате</button>` : ""}
              <button class="btn small sec" data-action="approval-reject" data-id="${esc(a.id)}">Отклонить</button>
            </div>` : ""}
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Ожидающих подтверждений нет</div></div>`;
  return `<div class="card flat"><div class="muted">Действия агента, которым нужно ваше подтверждение. Решение привязано к конкретному вызову инструмента.</div></div>
    <div class="section-title">Запросы (${input.approvals.length})</div><div class="card">${list}</div>`;
}

export function jobsScreenHtml(input: { jobs: JobRow[] }): string {
  const list = input.jobs.length
    ? input.jobs.map((job) => `<div class="provider-item">
        <div class="row between"><b>${esc(job.kind)}</b><span class="chip ${job.status === "completed" ? "ok" : job.status === "failed" ? "danger" : job.status === "cancelled" ? "" : "warn"}">${esc(job.status)}</span></div>
        <div class="tiny">${esc(fmtDate(job.createdAt))} · попыток: ${job.attempts}</div>
        ${job.error ? `<div class="tiny">Ошибка: ${esc(job.error)}</div>` : ""}
        ${job.result !== undefined ? `<details><summary>Результат</summary><pre class="tiny" style="white-space:pre-wrap">${esc(JSON.stringify(job.result, null, 2))}</pre></details>` : ""}
        ${job.status === "queued" || job.status === "running" ? `<div class="row-actions"><button class="btn small sec" data-action="job-cancel" data-id="${esc(job.id)}">Отменить</button></div>` : ""}
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Фоновых задач нет</div></div>`;
  return `
    <div class="card">
      <div class="card-title">Запустить фоновую задачу</div>
      <label class="field-label">Тип</label>
      <select id="job-kind">
        <option value="digest">Дайджест задач и напоминаний</option>
        <option value="reminder_dispatch">Отправить напоминания</option>
        <option value="subagent">Subagent (поручение)</option>
        <option value="noop">Проверка очереди</option>
      </select>
      <label class="field-label" style="margin-top:8px">Поручение (для subagent)</label>
      <input id="job-prompt" type="text" placeholder="Например: собери краткий план" />
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="job-create">Запустить</button>
        <button class="btn small sec" data-action="job-refresh">Обновить</button>
      </div>
    </div>
    <div class="section-title">Задачи (${input.jobs.length})</div>
    <div class="card">${list}</div>
  `;
}

export function devicesScreenHtml(input: {
  devices: DeviceRow[];
  pairCode: string | null;
  pairExpiresAt?: string | null;
  pending?: Array<{ id: string; deviceId?: string; expiresAt: string; createdAt: string }>;
}): string {
  const rows = input.devices.length
    ? input.devices.map((device) => `<div class="provider-item"><div class="row between"><b>${esc(device.name)}</b><span class="chip ${device.revokedAt ? "warn" : "ok"}">${device.revokedAt ? "revoked" : "active"}</span></div><div class="tiny">${esc(device.platform ?? "device")} · ${esc(device.scopes.join(", "))} · ${esc(fmtDate(device.createdAt))}</div>${device.revokedAt ? "" : `<div class="row-actions"><button class="btn small sec" data-action="device-revoke" data-id="${esc(device.id)}">Отозвать</button></div>`}</div>`).join("")
    : `<div class="empty"><div class="tiny">Устройств пока нет</div></div>`;
  const now = Date.now();
  const pending = input.pending ?? [];
  const pendingRows = pending.length
    ? pending.map((item) => {
        const expired = Date.parse(item.expiresAt) <= now;
        const disabled = expired ? "disabled" : "";
        return `<div class="provider-item" data-pair-pending="${esc(item.id)}" data-expires-at="${esc(item.expiresAt)}">
          <div class="row between"><b>Ожидает подтверждения</b><span class="chip ${expired ? "warn" : "warn"}">${expired ? "истёк" : "pending"}</span></div>
          <div class="tiny">Действует до ${esc(fmtDate(item.expiresAt))} · создан ${esc(fmtDate(item.createdAt))}${item.deviceId ? ` · устройство ${esc(item.deviceId)}` : ""}</div>
          <div class="row-actions">
            <button class="btn small" type="button" data-action="device-pair-confirm" data-decision="approve" data-id="${esc(item.id)}" ${disabled}>Подтвердить</button>
            <button class="btn small sec" type="button" data-action="device-pair-confirm" data-decision="deny" data-id="${esc(item.id)}" ${disabled}>Отклонить</button>
          </div>
        </div>`;
      }).join("")
    : `<div class="empty"><div class="tiny">Ожидающих pairing-кодов нет</div></div>`;
  return `<div class="section-title">Устройства</div>
    <div class="card">
      <div class="card-title">Подключить устройство</div>
      <button class="btn" type="button" data-action="device-pair-start">Подключить устройство</button>
      ${input.pairCode ? `<div class="tiny" style="margin-top:10px">Код подтверждения:</div><div style="font-size:20px;font-weight:600;letter-spacing:2px">${esc(input.pairCode)}</div>${input.pairExpiresAt ? `<div class="tiny">Действует до ${esc(fmtDate(input.pairExpiresAt))}</div>` : ""}` : ""}
    </div>
    <div class="section-title">Ожидающие подключения</div>
    <div class="card">${pendingRows}</div>
    <div class="section-title">Мои устройства</div>
    <div class="card">${rows}</div>`;
}
