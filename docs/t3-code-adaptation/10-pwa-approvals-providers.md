# 10. PWA: approvals-центр, permission modes и provider picker

## Цель
Дать пользователю единый экран управления доверием и моделями: что агент может делать без спроса, какие подтверждения ждут, каким провайдером/моделью он отвечает.

## Текущее состояние
- PWA: `apps/secretary/src/app.ts` - экран Providers, Settings, Chat; approvals API пока отсутствует.
- API: `apps/api/src/app/providers/*`, `apps/api/src/routes/app/*`; `ApprovalService` в агенте.
- PWA-стили: формы/поля уже есть в `apps/secretary/src/styles.css`.

## Подпункты и решения

### 10.1. Approvals-центр
- Экран/вкладка «Подтверждения»: badge pending в bottom nav/topbar.
- Фильтры: pending / all / resolved.
- Карточка: tool name, риск, аргументы (redacted), turn/conversation, expiresAt, кнопки Approve/Reject/Allow for session.
- SSE обновляет список в реальном времени; после решения - toast + обновление.
- API: `GET /api/app/approvals`, `POST /api/app/approvals/:id/decide` (см. 03).

### 10.2. Permission modes
- В Settings (и/или на экране Approvals): выбор режима `default / auto_safe / strict / readonly` с описанием рисков.
- Показывать текущий режим в header чата; смена пишется в `user_settings` + audit.
- Смена режима не отменяет уже выданные approvals; новые проверяются по новому режиму.
- Подсказка, какие инструменты требуют approve в выбранном режиме.

### 10.3. Provider picker и модель
- В header чата - компактный селектор: провайдер + модель (`main`), кнопка настроек.
- Экран Providers: список (label, kind, модели fast/main/reasoning, enabled, keyHint), форма добавления/редактирования, «Проверить», «Сделать активным», «Удалить».
- Возможности провайдера (streaming/tools/vision/audio) показывать бейджами; недоступные роли дизейблить.
- Смена модели на лету применяется к следующему turn; текущий turn не переключается (или явно указано).
- UX ключа: password input, не показывать после сохранения; при смене - «Оставьте пустым, чтобы не менять» (или отдельная логика update).
- Ошибки test connection: понятные коды (`auth`, `network`, `model_not_found`).

### 10.4. Usage/limits и статус
- Показывать расход токенов/ошибки за день/месяц (если usage пишется), предупреждение при лимите.
- В Settings - статус PWA/worker, версия, environment health, кнопка «Проверить соединение».
- Голос: настройка TTS голоса/скорости (browser fallback), выбор авто-озвучивания.

### 10.5. Безопасность UI
- Ключи никогда не рендерятся в DOM после сохранения; использовать `autocomplete="off"`, `type="password"`.
- Approvals нельзя подтвердить без явного действия; диалог confirm для destructive-действий.
- При 401/403 - корректные экраны, не показывать stack trace.

## Файлы
- `apps/secretary/src/app.ts` - экраны Approvals/Provider picker/Permission modes.
- `apps/secretary/src/styles.css` - компоненты карточек/бейджей.
- `apps/api/src/routes/app/approvals.ts`, `providers/routes.ts`, `auth` (settings).
- `packages/secretary-data` - `user_settings`.

## Оптимизация
- Не перезапрашивать список providers на каждый рендер; кэш состояния + invalidate после mutate.
- SSE для approvals; fallback polling 10-15 с при отсутствии SSE.
- Формы без перерисовки всего экрана; сохранять фокус.

## Тестирование
- E2E: создать provider (mock/DeepSeek fake), test connection, активировать, выбрать модель в чате.
- Approvals: pending появляется по SSE, approve/reject обновляет UI и чат.
- Permission mode: переключение меняет поведение worker (integration).
- Security: ключ не возвращается API/DOM; чужой approval -> 403.
- Mobile 390px: карточки и формы не выходят за экран.

## Критерии приёмки
- Пользователь видит и управляет всеми pending approvals из PWA.
- Может сменить permission mode и понять последствия.
- Может подключить DeepSeek/OpenAI-compatible и выбрать модель без утечки ключа.
