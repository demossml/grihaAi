/** Working chats & agent traces screen (pure renderer). */
import { esc, fmtDate } from "../lib/html.js";

export interface WorkingChatSummary {
  key: string;
  chatId?: string;
  sessionId: string;
  title?: string;
  conversationId?: string;
  channel: string;
  traceCount: number;
  lastTraceId: string;
  lastStartedAt: string;
  lastStatus: string;
  lastErrorCode?: string;
}

export interface TraceStepRecord {
  stepId: string;
  sequence: number;
  type: string;
  status: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}

export interface WorkingTrace {
  traceId: string;
  sessionId: string;
  chatId?: string;
  agentVersion: string;
  status: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  stepCount: number;
  retryCount: number;
  errorCode?: string;
  taskOutcome?: string;
  steps: TraceStepRecord[];
}

export function tracesScreenHtml(input: { chats: WorkingChatSummary[]; trace: WorkingTrace | null }): string {
  const rows = input.chats
    .map((chat) => {
      const title = chat.title || chat.chatId || chat.sessionId;
      const openChat = chat.conversationId
        ? `<button class="btn small sec" type="button" data-action="open-working-chat" data-id="${esc(chat.conversationId)}">Открыть чат</button>`
        : "";
      return `<div class="card flat" style="margin-bottom:8px">
        <div class="row between"><b>${esc(title)}</b><span class="chip ${chat.lastStatus === "failed" ? "warn" : "ok"}">${esc(chat.lastStatus)}</span></div>
        <div class="tiny">${esc(chat.channel)} · ${esc(chat.chatId || chat.sessionId)} · трейсов: ${chat.traceCount}</div>
        <div class="tiny">${esc(fmtDate(chat.lastStartedAt))}${chat.lastErrorCode ? ` · ${esc(chat.lastErrorCode)}` : ""}</div>
        <div class="row-actions" style="margin-top:8px">${openChat}<button class="btn small sec" type="button" data-action="open-trace" data-id="${esc(chat.lastTraceId)}">Открыть трейс</button></div>
      </div>`;
    })
    .join("");
  const trace = input.trace;
  const detail = trace
    ? `<div class="card"><div class="card-title">Трейс ${esc(trace.traceId)}</div>
        <div class="kv-line"><span>Чат / сессия</span><span>${esc(trace.chatId || trace.sessionId)}</span></div>
        <div class="kv-line"><span>Статус</span><span>${esc(trace.status)}</span></div>
        <div class="kv-line"><span>Повторов</span><span>${trace.retryCount}${trace.agentVersion ? ` · ${esc(trace.agentVersion)}` : ""}</span></div>
        <div class="kv-line"><span>Шагов</span><span>${trace.stepCount}${trace.durationMs !== undefined ? ` · ${trace.durationMs} ms` : ""}</span></div>
        ${trace.errorCode ? `<div class="kv-line"><span>Ошибка</span><span>${esc(trace.errorCode)}</span></div>` : ""}
        ${trace.taskOutcome ? `<div class="kv-line"><span>Итог</span><span>${esc(trace.taskOutcome)}</span></div>` : ""}
        <div class="section-title" style="margin-top:10px">Шаги</div>
        ${trace.steps.map((step) => {
          const metadata = step.metadata && Object.keys(step.metadata).length > 0
            ? `<details class="trace-step-meta"><summary>metadata</summary><pre>${esc(JSON.stringify(step.metadata, null, 2))}</pre></details>`
            : "";
          return `<div class="trace-step"><div class="kv-line"><span>${esc(step.type)} · ${esc(step.status)}</span><span>${step.durationMs !== undefined ? `${step.durationMs} ms` : esc(fmtDate(step.startedAt))}</span></div>${metadata}</div>`;
        }).join("") || `<div class="tiny">Шаги не записаны</div>`}
      </div>`
    : "";
  return `<div class="card flat"><div class="tiny">Трейсы рабочих чатов: каждый AI-ход из Telegram и PWA. Нажмите «Открыть трейс», чтобы увидеть шаги хода.</div></div>${detail}<div class="section-title">Рабочие чаты</div>${rows || `<div class="empty"><div class="tiny">Трейсов пока нет — напишите Грише в Telegram или PWA.</div></div>`}`;
}
