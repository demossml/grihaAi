# Виджеты Mini App: реализация и эксплуатация

Реализация плана [PLAN-MINI-APP-WIDGETS.md](./PLAN-MINI-APP-WIDGETS.md).

## Что работает

- **`@griha/widgets`** (`packages/widgets`) — схема виджета, валидация, шаблоны (`timesheet`, `finance`, `approvals`, `tasks`, `report`), SQLite-репозиторий `~/.grish-ai/widgets.sqlite`, access-policy.
- **Agent tools** (`apps/agent/.pi/extensions/telegram-mini-widgets`):
  - `mini_widget_create` — создать виджет из `template + data` или `document`;
  - `mini_widget_send` — отправить в текущий/указанный чат (личка → `web_app`, группа → URL-кнопка `t.me/<bot>/<app>?startapp=w_<id>_<token>`);
  - `mini_widget_update`, `mini_widget_list`, `mini_widget_revoke`, `mini_widget_delete`.
- **Owner API** (`/api/mini/widgets`): create/list/get/validate/patch/delete/send — доступ только владельцу.
- **Public Widget API** (`/api/widgets/*`):
  - `POST /api/widgets/auth` — Telegram `initData` → widget-session (не даёт доступа к `/api/mini/*`);
  - `GET /api/widgets/:id` — документ + viewer/actions;
  - `POST /api/widgets/:id/refresh` — обновление (поддерживает `refreshHandler` для live-провайдеров);
  - `POST /api/widgets/:id/actions/:actionId` — allowlist-действия с idempotency и аудитом.
- **Mini App frontend** (`apps/mini-app`): маршрут `#/w/<id>` и Telegram `start_param` `w_<id>[_<token>]`; рендер `metrics`, `calendar` (Apple-style месячная сетка с навигацией и панелью дня), `table` (фильтры, badge/progress), `bars`, `callout`, `tabs`, actions; состояния доступа/отзыва/истечения. Шаблон `timesheet` показывает вкладки «Календарь» и «Таблица».
- **Отправка**:
  - private: inline `web_app`-кнопка на `https://<mini-url>/#/w/<id>`;
  - group: URL-кнопка `https://t.me/<bot>/<app>?startapp=w_<id>_<token>`.
  - Для группы виджет создаётся с `chatId` / `access={mode:'chat', chatId}`; отправка проверяет, что бот в активном чате.
- **Доступ участника группы**: launch token + `getChatMember` (кэш 5 минут); при недоступности проверки — fail-closed. Владелец имеет доступ всегда.
- **Аудит**: `widgets.sqlite` (`widget_events`, `widget_messages`, `widget_access_tokens`, `widget_action_results`).

## Переменные окружения

- `GRIHA_MINI_APP_URL` — публичный HTTPS URL Mini App (например `https://host/mini`);
- `GRIHA_BOT_USERNAME` / `TELEGRAM_BOT_USERNAME` — username бота для групповых ссылок;
- `GRIHA_MINI_APP_SHORT_NAME` — short name Main Mini App (по умолчанию `app`);
- `GRIHA_MINI_OWNER_IDS` — allowlist владельцев (или `ownerUserId` в `config.json`);
- `GRIHA_MINI_SESSION_SECRET` — секрет подписи сессий (иначе производный от bot token);
- для API-процесса: `HTTPS_PROXY` (если нужен доступ к Telegram `getChatMember` через прокси), `TELEGRAM_API_BASE` (тесты/локальный Bot API).

## BotFather для групп

1. Указать Main Mini App URL: `https://<host>/mini/`.
2. Задать short name (например `app`).
3. В группе агент отправляет URL-кнопку `t.me/<bot>/app?startapp=w_...`; без Main Mini App групповой запуск с `initData` не сработает.

## Проверки

```bash
npm run build -w @griha/widgets
npm run build -w @griha/api
npm run build -w @griha/mini-app
npm test -w @griha/api
npm test -w @griha/agent
npm run typecheck
npm run lint
```

## Ограничения v1

- Live-обновление источника данных требует регистрации `refreshHandler` в API (для 6.7 Coffee нужен общий клиент/провайдер в API-процессе); текущие виджеты — снимок данных, обновляемый агентом через `mini_widget_update`.
- Действия по умолчанию фиксируются в аудите; конкретные side-effect handlers подключаются через `actionHandler`.
- Редактирование уже отправленных сообщений (caption/кнопка) и rich-анонсы — следующий шаг.
- Доступ только для владельца-создателя и участников привязанного чата; полноценные роли admin/manager не включены.
