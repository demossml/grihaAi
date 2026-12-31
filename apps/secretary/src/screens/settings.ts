/** Settings screen: plain-language profile, style, voice, notifications and app info (pure renderer). */
import { esc } from "../lib/html.js";

export interface UsageSummary {
  today: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
  month: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
  breakdown: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
  breakdownMonth?: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
}

export interface AssistantStyle {
  tone: string;
  length: string;
  language: string;
  emoji: string;
  address: string;
}

export interface NotificationPreferences {
  roomMessages: "all" | "mentions" | "muted";
  personalMessages: boolean;
  reminders: boolean;
  approvals: boolean;
  tasks: boolean;
  digests: boolean;
  invites: boolean;
  system: boolean;
  repeatImportant?: boolean;
}

export interface SettingsModel {
  user: { displayName?: string; telegramId?: string; role: string; timezone?: string } | undefined;
  permissionMode: string;
  canManagePolicy: boolean;
  usage: UsageSummary | null;
  dailyTokenBudget: number;
  meta: { version?: string; appBaseUrl?: string; features: { serverTts?: boolean; push?: boolean } } | null;
  voiceSettings: { voice?: string; speed?: number; voices: string[]; defaultVoice?: string };
  pushSubscribed: boolean;
  notificationPreferences?: NotificationPreferences | null;
  pushStatus?: { configured: boolean; source?: string; subject?: string; subscriptions?: number } | null;
  pushClient?: {
    ios: boolean;
    standalone: boolean;
    permission: "default" | "granted" | "denied" | "unsupported";
    supported: boolean;
    secureContext: boolean;
  };
  notifications: Array<{ id: string; payload: { title: string }; status: string; error?: string | null; readAt?: string | null }>;
  unreadNotificationCount?: number;
  secretaryCrossRoomAccess?: boolean;
  canManageSecretaryAccess?: boolean;
  origin: string;
  builtinAi?: { prompt: boolean; summarizer: boolean; translator: boolean; languageDetector: boolean };
  assistantStyle?: AssistantStyle | null;
  canEditAssistantStyle?: boolean;
  design2027?: boolean;
  installAvailable?: boolean;
  themePreference?: "light" | "dark" | "system";
}

const TIMEZONES: Array<[string, string]> = [
  ["Europe/Kaliningrad", "Калининград"],
  ["Europe/Moscow", "Москва"],
  ["Europe/Samara", "Самара"],
  ["Asia/Yekaterinburg", "Екатеринбург"],
  ["Asia/Omsk", "Омск"],
  ["Asia/Novosibirsk", "Новосибирск"],
  ["Asia/Krasnoyarsk", "Красноярск"],
  ["Asia/Irkutsk", "Иркутск"],
  ["Asia/Yakutsk", "Якутск"],
  ["Asia/Vladivostok", "Владивосток"],
  ["Europe/Berlin", "Берлин"],
  ["Europe/London", "Лондон"],
  ["Europe/Istanbul", "Стамбул"],
  ["Asia/Almaty", "Алматы"],
  ["Asia/Tbilisi", "Тбилиси"],
  ["Asia/Dubai", "Дубай"],
  ["America/New_York", "Нью-Йорк"],
  ["America/Los_Angeles", "Лос-Анджелес"],
  ["UTC", "UTC"],
];

const SPEEDS: Array<[string, string]> = [
  ["0.75", "Медленно"],
  ["1", "Обычно"],
  ["1.25", "Быстро"],
  ["1.5", "Очень быстро"],
];

const THEME_OPTIONS: Array<["light" | "dark" | "system", string]> = [
  ["light", "Светлая"],
  ["dark", "Тёмная"],
  ["system", "Как в системе"],
];

const ROLE_LABELS: Record<string, string> = {
  owner: "Владелец",
  admin: "Администратор",
  employee: "Сотрудник",
  member: "Участник",
  viewer: "Только чтение",
};

function options(entries: Array<[string, string]>, current: string): string {
  const list = entries.some(([value]) => value === current) ? entries : [...entries, [current, current] as [string, string]];
  return list
    .map(([value, label]) => `<option value="${esc(value)}"${value === current ? " selected" : ""}>${esc(label)}</option>`)
    .join("");
}

function stylePreview(style: AssistantStyle): string {
  const address = style.address === "formal" ? "Конечно, я подготовлю." : "Сделаю.";
  const tone =
    style.tone === "business"
      ? "Принято. Отчёт будет подготовлен к 18:00."
      : style.tone === "friendly"
        ? "Ок! Подготовлю отчёт к 18:00."
        : "Хорошо, отчёт подготовлю к 18:00.";
  const length =
    style.length === "short"
      ? ""
      : style.length === "detailed"
        ? " Проверю статьи расходов и приложу таблицу с пояснениями."
        : " Добавлю краткое пояснение.";
  const emoji = style.emoji === "none" ? "" : style.emoji === "low" ? " 🙂" : " 🙂✨";
  return `${address} ${tone}${length}${emoji}`;
}

function profileCard(input: SettingsModel): string {
  const tz = input.user?.timezone || "Europe/Moscow";
  return `
    <div class="card">
      <div class="card-title">Обо мне</div>
      <label class="field-label" for="profile-name">Как вас зовут</label>
      <input id="profile-name" type="text" value="${esc(input.user?.displayName || "")}" placeholder="Ваше имя" />
      <label class="field-label" for="profile-tz" style="margin-top:8px">Часовой пояс</label>
      <select id="profile-tz">${options(TIMEZONES, tz)}</select>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="profile-save">Сохранить</button>
        <button class="btn small sec" type="button" data-action="detect-timezone">Определить автоматически</button>
      </div>
      <div class="tiny" style="margin-top:6px">Нужен, чтобы напоминания и сводка дня приходили в правильное время. Роль: ${esc(ROLE_LABELS[input.user?.role || ""] || input.user?.role || "—")}${input.user?.telegramId ? ` · Telegram: ${esc(input.user.telegramId)}` : ""}.</div>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn small sec" type="button" data-action="logout">Выйти</button>
      </div>
    </div>`;
}

function styleCard(style: AssistantStyle): string {
  return `
    <div class="card">
      <div class="card-title">Как Гриша общается</div>
      <label class="field-label" for="style-tone">Тон</label>
      <select id="style-tone">${options([["friendly", "Дружелюбный"], ["neutral", "Нейтральный"], ["business", "Деловой"]], style.tone)}</select>
      <label class="field-label" for="style-length" style="margin-top:8px">Длина ответа</label>
      <select id="style-length">${options([["short", "Кратко"], ["balanced", "Средне"], ["detailed", "Подробно"]], style.length)}</select>
      <label class="field-label" for="style-language" style="margin-top:8px">Язык ответа</label>
      <select id="style-language">${options([["auto", "Автоматически"], ["ru", "Русский"], ["en", "English"]], style.language)}</select>
      <label class="field-label" for="style-emoji" style="margin-top:8px">Эмодзи</label>
      <select id="style-emoji">${options([["none", "Без эмодзи"], ["low", "Немного"], ["normal", "Обычно"]], style.emoji)}</select>
      <label class="field-label" for="style-address" style="margin-top:8px">Обращение</label>
      <select id="style-address">${options([["you", "На «ты»"], ["formal", "На «вы»"]], style.address)}</select>
      <div class="tiny" style="margin-top:8px"><b>Пример ответа:</b> ${esc(stylePreview(style))}</div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="save-assistant-style">Сохранить стиль</button>
      </div>
      <div class="tiny" style="margin-top:6px">Один и тот же стиль для приложения и Telegram.</div>
    </div>`;
}

function voiceCard(input: SettingsModel): string {
  const speed = String(input.voiceSettings.speed ?? 1);
  const voiceSelect =
    input.voiceSettings.voices.length > 0
      ? `<label class="field-label" for="tts-voice">Голос</label>
        <select id="tts-voice">
          <option value="">По умолчанию${input.voiceSettings.defaultVoice ? ` (${esc(input.voiceSettings.defaultVoice)})` : ""}</option>
          ${input.voiceSettings.voices.map((voice) => `<option value="${esc(voice)}" ${input.voiceSettings.voice === voice ? "selected" : ""}>${esc(voice)}</option>`).join("")}
        </select>`
      : `<div class="tiny">Голоса появятся, когда администратор настроит озвучивание на сервере.</div>`;
  return `
    <div class="card">
      <div class="card-title">Голос</div>
      ${voiceSelect}
      <label class="field-label" for="tts-speed" style="margin-top:8px">Темп речи</label>
      <select id="tts-speed">${options(SPEEDS, speed)}</select>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="save-voice-settings">Сохранить голос</button>
      </div>
      <div class="tiny" style="margin-top:6px">Гриша так озвучивает ответы. Обычный темп — «Обычно».</div>
    </div>`;
}

function notificationsCard(input: SettingsModel): string {
  const pushAvailable = Boolean(input.meta?.features?.push);
  const client = input.pushClient;
  const iosHint = client?.ios && !client.standalone
    ? `<div class="tiny" style="margin-top:6px;color:var(--warn,#b45309)">На iPhone уведомления работают только у приложения, добавленного на экран «Домой»: откройте меню Safari → «Поделиться» → «На экран «Домой»», затем запустите Гришу оттуда.</div>`
    : "";
  let body: string;
  if (!pushAvailable) {
    body = `<div class="tiny">Уведомления пока не настроены на сервере${input.pushStatus?.source === "invalid" ? " (ошибка VAPID-ключей)" : ""}. Это делает администратор — проверьте GRIHA_VAPID_* или повторно примените миграцию.</div>`;
  } else if (client?.permission === "denied") {
    body = `<div class="kv-line"><span>Присылать уведомления</span><span>Запрещены</span></div>
      <div class="tiny" style="margin-top:6px">Разрешите уведомления для этого сайта в настройках браузера/телефона, затем нажмите «Переподключить».</div>
      <div class="btn-row" style="margin-top:8px"><button class="btn small sec" data-action="push-enable">Переподключить</button></div>`;
  } else if (input.pushSubscribed) {
    body = `<div class="kv-line"><span>Присылать уведомления</span><span>Включены</span></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="push-test">Проверить уведомление</button>
        <button class="btn small sec" data-action="push-disable">Выключить</button>
        <button class="btn small sec" data-action="push-enable">Переподключить</button>
      </div>`;
  } else {
    const disabled = client && (!client.supported || !client.secureContext || (client.ios && !client.standalone));
    body = `<div class="kv-line"><span>Присылать уведомления</span><span>Выключены</span></div>
      ${client && !client.secureContext ? `<div class="tiny" style="margin-top:6px">Нужен HTTPS-адрес.</div>` : ""}
      ${client && !client.supported && !(client.ios && !client.standalone) ? `<div class="tiny" style="margin-top:6px">Этот браузер не поддерживает Web Push.</div>` : ""}
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="push-enable"${disabled ? " disabled" : ""}>Включить уведомления</button>
      </div>`;
  }
  const prefs = input.notificationPreferences;
  const roomMode = prefs?.roomMessages ?? "all";
  const prefItems: Array<[string, string, boolean | undefined]> = [
    ["notify-repeat-important", "Повторять важные уведомления, пока не прочитаю", prefs?.repeatImportant],
    ["notify-personal-messages", "Личные чаты и ответы Гриши", prefs?.personalMessages],
    ["notify-reminders", "Напоминания", prefs?.reminders],
    ["notify-approvals", "Подтверждения действий", prefs?.approvals],
    ["notify-tasks", "Задачи", prefs?.tasks],
    ["notify-digests", "Ежедневная сводка", prefs?.digests],
    ["notify-invites", "Приглашения", prefs?.invites],
    ["notify-system", "Системные уведомления", prefs?.system],
  ];
  const prefsHtml = pushAvailable
    ? `<div style="margin-top:12px;border-top:1px solid var(--border);padding-top:10px">
        <label class="field-label" for="notify-room-mode">Сообщения в комнатах</label>
        <select id="notify-room-mode">
          <option value="all"${roomMode === "all" ? " selected" : ""}>Все сообщения в моих комнатах</option>
          <option value="mentions"${roomMode === "mentions" ? " selected" : ""}>Только упоминания и ответы в тредах</option>
          <option value="muted"${roomMode === "muted" ? " selected" : ""}>Не присылать</option>
        </select>
        <div class="tiny" style="margin-top:4px">«Все сообщения» — push о каждом новом сообщении в комнатах, где вы состоите. Отдельное правило конкретной комнаты важнее.</div>
        ${prefItems.map(([id, label, checked]) => `<label style="display:flex;align-items:center;gap:8px;margin-top:6px"><input type="checkbox" id="${id}"${checked === false ? "" : " checked"}> <span>${label}</span></label>`).join("")}
        <div class="btn-row" style="margin-top:8px"><button class="btn small" type="button" data-action="push-save-prefs">Сохранить уведомления</button>${(input.unreadNotificationCount ?? 0) > 0 ? `<button class="btn small sec" type="button" data-action="push-read-all">Отметить прочитанными (${input.unreadNotificationCount})</button>` : ""}</div>
      </div>`
    : "";
  const history = input.notifications.length
    ? `<details style="margin-top:10px"><summary class="tiny">Последние уведомления</summary>${input.notifications
        .slice(0, 5)
        .map((n) => `<div class="kv-line"><span>${esc(n.payload.title)}</span><span>${esc(n.status)}${n.error ? ` · ${esc(n.error)}` : ""}</span></div>`)
        .join("")}</details>`
    : "";
  return `
    <div class="card">
      <div class="card-title">Уведомления</div>
      ${body}
      ${iosHint}
      ${prefsHtml}
      <div class="tiny" style="margin-top:6px">Напомним о задаче и сообщим о важном в комнатах.</div>
      ${history}
    </div>`;
}

function usageCard(input: SettingsModel): string {
  const usage = input.usage;
  const usageLine = usage
    ? `<div class="kv-line"><span>Сегодня</span><span>${usage.today.totalTokens} ток.${input.dailyTokenBudget > 0 ? ` из ${input.dailyTokenBudget}` : ""}</span></div>
      <div class="kv-line"><span>За месяц</span><span>${usage.month.totalTokens} ток. · $${usage.month.costUsd.toFixed(4)}</span></div>
      <details style="margin-top:6px"><summary class="tiny">Подробнее</summary>
        <div class="tiny">Вызовов сегодня: ${usage.today.calls} · контекст/сводка/память/инструменты/кэш: ${usage.breakdown.contextTokens}/${usage.breakdown.summaryTokens}/${usage.breakdown.memoryTokens}/${usage.breakdown.toolSchemaTokens}/${usage.breakdown.cacheHitTokens}</div>
        ${usage.breakdownMonth ? `<div class="tiny">За месяц: ${usage.breakdownMonth.contextTokens}/${usage.breakdownMonth.summaryTokens}/${usage.breakdownMonth.memoryTokens}/${usage.breakdownMonth.toolSchemaTokens}/${usage.breakdownMonth.cacheHitTokens}</div>` : ""}
      </details>`
    : `<div class="tiny">Нет данных расхода</div>`;
  const budgetControl = input.canManagePolicy
    ? `<label class="field-label" for="daily-budget" style="margin-top:8px">Лимит расходов в день (0 — без лимита)</label>
      <input id="daily-budget" type="number" min="0" step="1000" value="${esc(input.dailyTokenBudget || 0)}" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="save-budget">Сохранить лимит</button></div>`
    : `<div class="tiny" style="margin-top:8px">Дневной лимит задаёт администратор: ${esc(input.dailyTokenBudget || 0)} ток.</div>`;
  return `
    <div class="card">
      <div class="card-title">Расход токенов</div>
      ${usageLine}
      ${budgetControl}
    </div>`;
}

function securityCard(input: SettingsModel): string {
  const labels: Record<string, string> = {
    default: "Обычный — спрашивать перед опасными действиями",
    auto_safe: "Авто — спрашивать только совсем опасное",
    strict: "Строгий — спрашивать почти всё",
    readonly: "Только чтение — ничего не менять",
  };
  if (!input.canManagePolicy) {
    return `<div class="card"><div class="card-title">Безопасность</div><div class="tiny">${esc(labels[input.permissionMode] || labels.default)}. Режим меняет владелец.</div></div>`;
  }
  return `
    <div class="card">
      <div class="card-title">Безопасность</div>
      <label class="field-label" for="perm-mode">Когда спрашивать разрешение</label>
      <select id="perm-mode">
        <option value="default" ${input.permissionMode === "default" ? "selected" : ""}>${labels.default}</option>
        <option value="auto_safe" ${input.permissionMode === "auto_safe" ? "selected" : ""}>${labels.auto_safe}</option>
        <option value="strict" ${input.permissionMode === "strict" ? "selected" : ""}>${labels.strict}</option>
        <option value="readonly" ${input.permissionMode === "readonly" ? "selected" : ""}>${labels.readonly}</option>
      </select>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="save-permission-mode">Сохранить режим</button>
      </div>
      <div class="tiny" style="margin-top:6px">Гриша спросит подтверждение, прежде чем сделать что-то важное.</div>
    </div>`;
}

function appearanceCard(input: SettingsModel): string {
  const themePreference = input.themePreference ?? "system";
  const themeButtons = THEME_OPTIONS.map(
    ([value, label]) =>
      `<button class="btn small ${themePreference === value ? "" : "sec"}" type="button" data-action="set-theme" data-theme="${value}">${label}</button>`,
  ).join("");
  return `
    <div class="card">
      <div class="card-title">Внешний вид и приложение</div>
      <label class="field-label">Тема</label>
      <div class="btn-row">${themeButtons}</div>
      <div class="kv-line" style="margin-top:10px"><span>Дизайн 2027 (бета)</span><button class="btn small ${input.design2027 ? "" : "sec"}" type="button" data-action="design-toggle" aria-pressed="${input.design2027 ? "true" : "false"}">${input.design2027 ? "Включён" : "Выключен"}</button></div>
      <div class="kv-line" style="margin-top:10px"><span>Версия</span><span>${esc(input.meta?.version ?? "")}</span></div>
      ${
        input.installAvailable
          ? `<div class="btn-row" style="margin-top:8px"><button class="btn small" type="button" data-action="install-pwa">Установить приложение</button></div>`
          : `<div class="tiny" style="margin-top:8px">Установить на телефон: меню браузера → «Добавить на экран Домой».</div>`
      }
    </div>`;
}

function secretaryRoomsCard(input: SettingsModel): string {
  if (!input.canManageSecretaryAccess) return "";
  return `<div class="card" data-card="secretary-rooms">
    <div class="card-title">Доступ Гриши к комнатам</div>
    <div class="tiny">Разрешить Грише по запросу читать историю и вложения всех комнат тенанта во всех пространствах (только чтение, в личном чате с Гришей). Запись в комнаты и публикация сообщений не разрешаются.</div>
    <label style="display:flex;align-items:center;gap:8px;margin-top:8px"><input type="checkbox" id="secretary-cross-room-access"${input.secretaryCrossRoomAccess ? " checked" : ""}> <span>Разрешить чтение контекста комнат (read-only)</span></label>
    <div class="btn-row" style="margin-top:8px"><button class="btn small" type="button" data-action="save-secretary-cross-room-access">Сохранить доступ</button></div>
  </div>`;
}

function diagnosticsCard(input: SettingsModel): string {
  const ai = input.builtinAi;
  const aiSummary = ai?.summarizer
    ? `<div class="kv-line"><span>Локальная сводка (AI в браузере)</span><span>доступна</span></div>
       <div class="btn-row" style="margin-top:6px"><button class="btn small sec" data-action="summarize-chat">Сократить последние сообщения</button></div>`
    : `<div class="kv-line"><span>Локальная сводка (AI в браузере)</span><span>недоступна</span></div>`;
  return `
    <details class="card flat">
      <summary class="card-title" style="cursor:pointer">Диагностика</summary>
      <div class="kv-line"><span>Озвучивание на сервере</span><span>${input.meta?.features?.serverTts ? "доступно" : "не настроено"}</span></div>
      ${aiSummary}
      <div class="tiny" style="margin-top:6px">Данные: ${esc(input.meta?.appBaseUrl || input.origin)} · сессия PWA. Здесь только сведения для администратора.</div>
    </details>`;
}

export function settingsScreenHtml(input: SettingsModel): string {
  const style = input.assistantStyle;
  const styleHtml = input.canEditAssistantStyle && style ? styleCard(style) : "";
  return `
    ${profileCard(input)}
    ${styleHtml}
    ${voiceCard(input)}
    ${notificationsCard(input)}
    ${usageCard(input)}
    ${securityCard(input)}
    ${secretaryRoomsCard(input)}
    ${appearanceCard(input)}
    ${diagnosticsCard(input)}
  `;
}
