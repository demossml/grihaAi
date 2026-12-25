/** Settings screen: profile, budget, voice, push and app info (pure renderer). */
import { esc } from "../lib/html.js";

export interface UsageSummary {
  today: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
  month: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
  breakdown: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
  breakdownMonth?: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
}

export interface SettingsModel {
  user: { displayName?: string; telegramId?: string; role: string; timezone?: string } | undefined;
  permissionMode: string;
  usage: UsageSummary | null;
  dailyTokenBudget: number;
  meta: { version?: string; appBaseUrl?: string; features: { serverTts?: boolean; push?: boolean } } | null;
  voiceSettings: { voice?: string; speed?: number; voices: string[]; defaultVoice?: string };
  pushSubscribed: boolean;
  notifications: Array<{ id: string; payload: { title: string }; status: string }>;
  origin: string;
  builtinAi?: { prompt: boolean; summarizer: boolean; translator: boolean; languageDetector: boolean };
}

export function settingsScreenHtml(input: SettingsModel): string {
  const user = input.user;
  const features = input.meta?.features;
  return `
    <div class="card">
      <div class="card-title">Профиль</div>
      <div class="kv-line"><span>Имя</span><span>${esc(user?.displayName || "—")}</span></div>
      <div class="kv-line"><span>Telegram ID</span><span>${esc(user?.telegramId || "—")}</span></div>
      <div class="kv-line"><span>Роль</span><span>${esc(user?.role || "—")}</span></div>
      <div class="kv-line"><span>Часовой пояс</span><span>${esc(user?.timezone || "Europe/Moscow")}</span></div>
      <div style="margin-top:8px"><label class="field-label">Имя</label><input id="profile-name" type="text" value="${esc(user?.displayName || "")}" /></div>
      <div style="margin-top:8px"><label class="field-label">Часовой пояс</label><input id="profile-tz" type="text" value="${esc(user?.timezone || "Europe/Moscow")}" /></div>
      <div style="margin-top:8px"><label class="field-label">Режим разрешений</label>
        <select id="perm-mode">
          <option value="default" ${input.permissionMode === "default" ? "selected" : ""}>Обычный — опасные действия спрашивать</option>
          <option value="auto_safe" ${input.permissionMode === "auto_safe" ? "selected" : ""}>Авто-безопасный — спрашивать только высокий риск</option>
          <option value="strict" ${input.permissionMode === "strict" ? "selected" : ""}>Строгий — спрашивать всё рискованное</option>
          <option value="readonly" ${input.permissionMode === "readonly" ? "selected" : ""}>Только чтение</option>
        </select>
      </div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="profile-save">Сохранить профиль</button>
        <button class="btn small sec" data-action="save-permission-mode">Сохранить режим</button>
      </div>
    </div>
    <div class="card">
      <div class="card-title">Расход токенов (экономный диалог)</div>
      ${input.usage ? `<div class="kv-line"><span>Сегодня</span><span>${input.usage.today.totalTokens} ток. (${input.usage.today.calls} вызовов)${input.dailyTokenBudget > 0 ? ` · остаток ${Math.max(0, input.dailyTokenBudget - input.usage.today.totalTokens)} из ${input.dailyTokenBudget}` : ""}</span></div>
      <div class="kv-line"><span>За месяц</span><span>${input.usage.month.totalTokens} ток. · $${input.usage.month.costUsd.toFixed(4)} <span class="tiny">(оценка по прайсу peak)</span></span></div>
      <div class="kv-line"><span>Сегодня: контекст/сводка/память/инструменты/кэш</span><span>${input.usage.breakdown.contextTokens}/${input.usage.breakdown.summaryTokens}/${input.usage.breakdown.memoryTokens}/${input.usage.breakdown.toolSchemaTokens}/${input.usage.breakdown.cacheHitTokens}</span></div>${input.usage.breakdownMonth ? `<div class="kv-line"><span>За месяц: контекст/сводка/память/инструменты/кэш</span><span>${input.usage.breakdownMonth.contextTokens}/${input.usage.breakdownMonth.summaryTokens}/${input.usage.breakdownMonth.memoryTokens}/${input.usage.breakdownMonth.toolSchemaTokens}/${input.usage.breakdownMonth.cacheHitTokens}</span></div>` : ""}` : `<div class="tiny">Нет данных расхода</div>`}
      ${user?.role === "owner" || user?.role === "admin" ? `<label class="field-label" style="margin-top:8px">Дневной лимит токенов (0 — без лимита)</label>
      <input id="daily-budget" type="number" min="0" step="1000" value="${esc(input.dailyTokenBudget || 0)}" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="save-budget">Сохранить лимит</button></div>` : `<div class="tiny" style="margin-top:8px">Дневной лимит задаётся администратором: ${esc(input.dailyTokenBudget || 0)} ток.</div>`}
    </div>
    <div class="card">
      <div class="card-title">Голос</div>
      <div class="kv-line"><span>Серверный TTS</span><span>${features?.serverTts ? "доступен" : "не настроен"}</span></div>
      ${input.voiceSettings.voices.length > 0 ? `<div style="margin-top:8px"><label class="field-label">Голос</label><select id="tts-voice"><option value="">По умолчанию${input.voiceSettings.defaultVoice ? ` (${esc(input.voiceSettings.defaultVoice)})` : ""}</option>${input.voiceSettings.voices.map((voice) => `<option value="${esc(voice)}" ${input.voiceSettings.voice === voice ? "selected" : ""}>${esc(voice)}</option>`).join("")}</select></div>` : `<div class="tiny" style="margin-top:8px">Список голосов недоступен для текущего TTS-провайдера.</div>`}
      <div style="margin-top:8px"><label class="field-label">Скорость (0.5–2.0)</label><input id="tts-speed" type="number" min="0.5" max="2" step="0.1" value="${esc(input.voiceSettings.speed ?? 1)}" /></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="save-voice-settings">Сохранить голос</button>
      </div>
    </div>
    <div class="card">
      <div class="card-title">AI на устройстве</div>
      <div class="kv-line"><span>Локальная сводка</span><span>${input.builtinAi?.summarizer ? "доступна" : "недоступна в этом браузере"}</span></div>
      <div class="kv-line"><span>Перевод / язык</span><span>${input.builtinAi?.translator || input.builtinAi?.languageDetector ? "доступны" : "недоступны"}</span></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small sec" data-action="summarize-chat" ${input.builtinAi?.summarizer ? "" : "disabled"}>Локально сократить последние сообщения</button>
      </div>
      <div class="tiny" style="margin-top:6px">Использует встроенную модель браузера, если она есть; иначе кнопка отключена. Данные не уходят с устройства.</div>
    </div>
    <div class="card">
      <div class="card-title">Уведомления</div>
      <div class="kv-line"><span>Web Push</span><span>${!features?.push ? "не настроен на сервере" : input.pushSubscribed ? "подключён" : "не подключён"}</span></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="push-enable" ${!features?.push ? "disabled" : ""}>${input.pushSubscribed ? "Переподключить" : "Включить push"}</button>
        ${input.pushSubscribed ? `<button class="btn small sec" data-action="push-disable">Отключить</button>` : ""}
      </div>
      ${input.notifications.length ? `<div class="tiny" style="margin-top:8px">Последние уведомления</div>${input.notifications.slice(0, 5).map((n) => `<div class="kv-line"><span>${esc(n.payload.title)}</span><span>${esc(n.status)}</span></div>`).join("")}` : ""}
    </div>
    <div class="card">
      <div class="card-title">Приложение</div>
      <div class="kv-line"><span>Версия</span><span>${esc(input.meta?.version ?? "")}</span></div>
      <div class="kv-line"><span>PWA</span><span>установите через меню браузера «Добавить на экран Домой»</span></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small sec" data-action="toggle-theme">Сменить тему</button>
        <button class="btn small sec" data-action="logout">Выйти</button>
      </div>
    </div>
    <div class="card flat"><div class="tiny">Данные: ${esc(input.meta?.appBaseUrl || input.origin)} · сессия PWA</div></div>
  `;
}
