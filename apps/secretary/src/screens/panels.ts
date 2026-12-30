/** Chat intents, bulk chat management and standing-order program panels (pure renderers). */
import { esc, fmtDate, icon } from "../lib/html.js";
import type { Conversation, EventIntentItem, StandingOrderItem } from "../types.js";

export interface IntentsModalModel {
  open: boolean;
  loading: boolean;
  intents: EventIntentItem[];
}

export function intentsModalHtml(input: IntentsModalModel): string {
  if (!input.open) return "";
  const rows = input.intents.length
    ? input.intents
        .map((intent) => `<div class="provider-item">
            <div class="row between"><b>«${esc(intent.triggerKeyword)}»</b><span class="chip ${intent.status === "active" ? "ok" : intent.status === "fired" ? "warn" : ""}">${esc(intent.status)}</span></div>
            <div class="tiny">${esc(intent.actionText)}</div>
            <div class="tiny">${intent.expiresAt ? `до ${esc(fmtDate(intent.expiresAt))}` : ""}${intent.firedAt ? ` · сработало ${esc(fmtDate(intent.firedAt))}` : ""}</div>
            ${intent.status === "active" ? `<div class="row-actions"><button class="btn small sec" type="button" data-action="intent-cancel" data-id="${esc(intent.id)}">Отменить</button></div>` : ""}
          </div>`)
        .join("")
    : `<div class="empty"><div class="tiny">Активных напоминаний по событию нет</div></div>`;
  return `<dialog class="ui-sheet modal-card" data-native-dialog data-backdrop="intents" data-modal="intents" aria-label="Напоминание по событию">
    <div class="row between"><b>Напоминание по событию</b><button class="icon-btn" type="button" data-action="close-intents" aria-label="Закрыть">${icon("close")}</button></div>
    <div class="tiny">Когда в сообщении появится ключевое слово — Гриша получит напоминание один раз.</div>
    <label class="field-label" for="intent-trigger">Ключевое слово</label>
    <input id="intent-trigger" type="text" maxlength="200" placeholder="Например: договор" />
    <label class="field-label" for="intent-action">Напоминание</label>
    <textarea id="intent-action" rows="3" maxlength="2000" placeholder="Например: напомнить проверить сроки по договору"></textarea>
    <label class="field-label" for="intent-ttl">Срок действия (часов, необязательно)</label>
    <input id="intent-ttl" type="number" min="1" max="720" placeholder="168" />
    <div class="btn-row" style="margin-top:10px">
      <button class="btn" type="button" data-action="intent-create">Создать</button>
      <button class="btn small sec" type="button" data-action="close-intents">Закрыть</button>
    </div>
    <div class="section-title">Активные</div>
    ${input.loading ? `<div class="skeleton short"></div>` : rows}
  </dialog>`;
}

export interface ChatBulkModalModel {
  open: boolean;
  conversations: Conversation[];
  selection: string[];
  hasUndo: boolean;
}

export function chatBulkModalHtml(input: ChatBulkModalModel): string {
  if (!input.open) return "";
  const selected = new Set(input.selection);
  const rows = input.conversations.length
    ? input.conversations
        .map((conv) => {
          const active = selected.has(conv.id);
          return `<div class="row between" style="gap:8px;padding:6px 0">
            <span class="row" style="gap:8px;min-width:0"><input type="checkbox" data-change="bulk-chat-toggle" data-id="${esc(conv.id)}" ${active ? "checked" : ""} aria-label="Выбрать чат" /><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(conv.title || `Чат от ${fmtDate(conv.updatedAt)}`)}</span></span>
            <span class="tiny">${esc(fmtDate(conv.updatedAt))}</span>
          </div>`;
        })
        .join("")
    : `<div class="empty"><div class="tiny">Чатов нет</div></div>`;
  return `<dialog class="ui-sheet modal-card" data-native-dialog data-backdrop="chat-bulk" data-modal="chat-bulk" aria-label="Массовое управление чатами">
    <div class="row between"><b>Массовое управление чатами</b><button class="icon-btn" type="button" data-action="close-chat-bulk" aria-label="Закрыть">${icon("close")}</button></div>
    <div class="tiny">Выберите несколько чатов, чтобы архивировать или удалить их. Действие можно отменить в течение 8 секунд.</div>
    <div class="row-actions" style="margin:8px 0">
      <button class="btn small sec" type="button" data-action="bulk-select-stale">Выбрать неактивные 7д</button>
      <button class="btn small sec" type="button" data-action="bulk-clear">Снять выбор</button>
      <span class="tiny">Выбрано: ${input.selection.length}</span>
    </div>
    <div style="max-height:240px;overflow:auto">${rows}</div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn small" type="button" data-action="bulk-apply" data-mode="archive" ${input.selection.length ? "" : "disabled"}>В архив</button>
      <button class="btn small danger" type="button" data-action="bulk-apply" data-mode="delete" ${input.selection.length ? "" : "disabled"}>Удалить</button>
      ${input.hasUndo ? `<button class="btn small sec" type="button" data-action="bulk-undo">Отменить</button>` : ""}
      <button class="btn small sec" type="button" data-action="close-chat-bulk">Закрыть</button>
    </div>
  </dialog>`;
}

export function programsSectionHtml(input: { orders: StandingOrderItem[]; loading: boolean }): string {
  const rows = input.orders.length
    ? input.orders
        .map((order) => `<div class="provider-item">
          <div class="row between"><b>${esc(order.name)}</b><span class="chip ${order.enabled ? "ok" : ""}">${order.enabled ? "вкл" : "выкл"}</span></div>
          <div class="tiny">${esc(order.scope)}</div>
          <div class="tiny">Триггеры: ${esc(JSON.stringify(order.triggers ?? []))} · Подтверждения: ${esc(JSON.stringify(order.approvalGates ?? []))}${order.escalationRules ? ` · Эскалация: ${esc(order.escalationRules)}` : ""}</div>
          <div class="row-actions">
            <button class="btn small sec" type="button" data-action="program-toggle" data-id="${esc(order.id)}" data-enabled="${order.enabled ? "0" : "1"}">${order.enabled ? "Выключить" : "Включить"}</button>
            <button class="btn small sec" type="button" data-action="program-delete" data-id="${esc(order.id)}">Удалить</button>
          </div>
        </div>`)
        .join("")
    : `<div class="empty"><div class="tiny">Программ пока нет</div></div>`;
  return `<div class="section-title">Программы (постоянные полномочия)</div>
    <div class="card">
      <div class="tiny">Агент действует в рамках правил; изменения требуют подтверждения по approval gates. Максимум 5 программ и 8000 символов суммарно.</div>
      <label class="field-label" for="program-name">Название</label>
      <input id="program-name" type="text" maxlength="200" placeholder="Например: Контроль договоров" />
      <label class="field-label" for="program-scope">Область полномочий</label>
      <textarea id="program-scope" rows="2" maxlength="2000" placeholder="Что можно делать в рамках программы"></textarea>
      <label class="field-label" for="program-triggers">Триггеры (через запятую)</label>
      <input id="program-triggers" type="text" maxlength="500" placeholder="договор, счёт, оплата" />
      <label class="field-label" for="program-gates">Подтверждения (через запятую)</label>
      <input id="program-gates" type="text" maxlength="500" placeholder="отправка письма, удаление файла" />
      <label class="field-label" for="program-escalation">Эскалация</label>
      <input id="program-escalation" type="text" maxlength="2000" placeholder="Кому и когда сообщать" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" type="button" data-action="program-create">Добавить программу</button></div>
    </div>
    <div class="card">${input.loading ? `<div class="skeleton short"></div>` : rows}</div>`;
}
