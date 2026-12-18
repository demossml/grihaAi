# 13. Интеграция PWA с Mini App, Пультом и виджетами

## 1. Цель
Сохранить существующие Пульт/виджеты и использовать их из PWA/секретаря: агент создаёт виджеты (табель, отчёты), отправляет в Telegram, получатель открывает их; PWA показывает те же виджеты и умеет открыть Пульт.

## 2. Текущее состояние (уже реализовано)
- `packages/widgets` (`@griha/widgets`): schema/validation/templates (`timesheet`, `finance`, `approvals`, `tasks`, `report`), `WidgetRepository` (`widgets.sqlite`), `evaluateWidgetAccess`, launch tokens, `formatWidgetAnnouncement`.
- `apps/api/src/routes/widgets.ts`: `/api/widgets/auth` (любой Telegram initData → widget session), `GET /api/widgets/:id`, actions, refresh; membership/launch token checks.
- `apps/api/src/routes/mini.ts`: owner-only `/api/mini/*`; `/api/mini/widgets` CRUD/send; static `/`, `/mini`, `/pult` (алиасы), `miniStaticRoutes`.
- `apps/agent/.pi/extensions/telegram-mini-widgets/index.ts`: tools `mini_widget_create`, `mini_widget_send`, `mini_widget_update`, `mini_widget_list`, `mini_widget_revoke`, `mini_widget_delete`; отправка через `TelegramBotController.sendMiniAppToChat` (private web_app / group URL button).
- `apps/mini-app`: Пульт + widget renderer (`calendar` Apple-style, `table`, tabs, actions, фильтры) + PWA-like CSS.
- `apps/agent/.pi/extensions/core-agent/index.ts`, `pool-routing.ts`: промпты про виджеты/PDF.

## 3. Решения по интеграции
### 3.1. Разделение приложений
- **PWA `apps/secretary`** — личный секретарь: чат, голос, задачи, память, настройки.
- **Mini App `apps/mini-app`** — Пульт владельца (настройки групп, правила, модерация, память, аналитика) + рендер виджетов.
- Оба используют общий API/BFF (`apps/api`) и один дизайн-язык (shadcn tokens).
- В PWA: пункт меню «Пульт» открывает `https://<host>/` или `/mini` (если настроено); в Mini App: ссылка «Открыть PWA» (если `GRIHA_APP_URL`).
- Виджеты — общий пакет `@griha/widgets`; рендерер можно вынести в общий модуль/пакет (`packages/widget-render` или дублировать с тестами), чтобы PWA показывала виджеты без iframe.

### 3.2. Как PWA открывает виджет
1. В чате приходит ссылка/карточка «Открыть виджет» (URL `https://host/#/w/<id>_<token>` или start_param для Mini App).
2. В PWA можно открыть `/widgets/:id` внутри приложения:
   - если PWA авторизована cookie-сессией, `GET /api/app/widgets/:id` (новый endpoint, проверяет tenant/user + owner/launch token) возвращает документ;
   - либо PWA открывает существующий `/api/widgets/:id` с widget-session (Telegram initData) — но в обычном браузере initData нет; поэтому для PWA нужен отдельный owner/session endpoint.
- Рекомендуется добавить **`GET /api/app/widgets/:id`** (owner/tenant) + **`POST /api/app/widgets/:id/actions/:actionId`** (те же allowlist handlers) поверх `@griha/widgets`; Mini App продолжает использовать `/api/widgets/*`.
- В PWA рендерер: `calendar`, `table`, `metrics`, `bars`, `tabs`, `actions`; те же shadcn-стили.

### 3.3. Общий рендерер
- Создать `packages/widget-render` (React-компоненты) или `apps/secretary/src/widgets/*` + `apps/mini-app` использует тот же код (если mini-app остаётся vanilla — рендерер на TS/DOM в общем пакете, либо PWA рендерит React-версию, а Mini App остаётся как есть до объединения).
- Практичный путь: `packages/widget-view` с чистыми функциями `renderWidgetToHtml(document, state)` (без React) — использовать в mini-app (vanilla) и в PWA через `dangerouslySetInnerHTML` нельзя из-за XSS; лучше React-компоненты в `packages/widgets-ui`. В v1 PWA может рендерить свои React-компоненты по тем же schema; покрыть общими тестами snapshot/JSON.

### 3.4. Отправка виджетов
- Агент создаёт/отправляет виджет из любого канала (Telegram/PWA-чат) — tool `mini_widget_send` уже умеет отправлять в chatId; если агент работает в PWA-чате без Telegram chatId — отправка только по явному `chatId` из настроек/списка чатов бота; иначе виджет открывается в PWA.
- При отправке в PWA-чат: сохранить `widgetId` в сообщении/карточке; PWA показывает кнопку «Открыть виджет».
- Групповой доступ: launch token + membership/участник чата (см. текущую реализацию; `GRIHA_WIDGET_VERIFY_MEMBERSHIP=1` для строгой проверки).

## 4. API-расширения
| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/app/widgets` | список виджетов tenant/user (владелец) |
| POST | `/api/app/widgets` | создать (document/template/data) |
| GET | `/api/app/widgets/:id` | документ + viewer state (owner/tenant) |
| PATCH/DELETE | `/api/app/widgets/:id` | обновить/удалить |
| POST | `/api/app/widgets/:id/actions/:actionId` | действие (тот же allowlist) |
| POST | `/api/app/widgets/:id/refresh` | refresh hook |
| POST | `/api/app/widgets/:id/send` | передать в Telegram-бот / PWA-чат |

- Валидация/хранение — `@griha/widgets`; auth — cookie PWA + capability `widgets.manage`; чужой виджет → 404.
- Для PWA-чата: tool `mini_widget_send` может возвращать `{widgetId, pwaUrl}`; сообщение в БД с `attachments`/`meta` содержит ссылку на виджет.

## 5. Где код
```text
packages/widgets/ (существующий) — schema/repo/access/templates
packages/widgets-ui/ (опционально) — React-рендерер
apps/api/src/routes/app/widgets.ts       # cookie-auth owner API (адаптер к @griha/widgets)
apps/api/src/routes/widgets.ts           # существующий public widget API
apps/agent/.pi/extensions/telegram-mini-widgets/index.ts  # tools (существующий)
apps/agent/.pi/extensions/core-agent/index.ts             # промпт: табель=PDF, виджет=по явному запросу
apps/secretary/src/routes/widgets.tsx
apps/mini-app/src/app.ts                 # существующий Пульт/рендерер
```

## 6. Оптимизация
- Не дублировать виджет-данные в `messages`: хранить ссылку/ID, документ — в `widgets.sqlite`.
- Кэшировать `GET /api/app/widgets/:id` в TanStack Query на 30–60 с; после actions инвалидировать.
- Рендер больших таблиц (500 строк) — пагинация/виртуализация в PWA/календаре.
- Launch token не класть в логи; URL с токеном — только в сообщении/кнопке.
- Общие schema/validation — один пакет, без расхождений между Mini App и PWA.

## 7. Тестирование
- Unit `@griha/widgets`: схема/лимиты, launch token, access policy, шаблоны (calendar+table).
- Integration API: PWA session → создать/получить виджет; чужой tenant → 404; action permissions; отправка в группу (mock Telegram sender).
- E2E: агент создаёт табель → Telegram-сообщение с кнопкой → участник открывает (mock membership) → календарь/таблица; PWA-чат показывает карточку виджета → open.
- Regression: существующие `/api/mini/widgets`, `/api/widgets/*`, `telegram-mini-widgets` тесты зелёные.
- Security: XSS через текст ячеек (экранирование), prompt injection не создаёт виджет с опасными URL, launch token replay/expiry.

## 8. Критерии приёмки
- [ ] PWA показывает виджеты и умеет выполнять разрешённые действия; чужие данные недоступны.
- [ ] Существующие Пульт/Mini App/widget-ссылки продолжают работать.
- [ ] Агент по-прежнему отправляет виджеты в Telegram-группы; участники получают доступ по launch token/членству.
- [ ] Табель по умолчанию — PDF (существующее решение), виджет — только по явному запросу.
- [ ] Нет дублирования кода схемы/валидации.

## 9. Риски
- Два разных рендерера (vanilla/React) могут разойтись по поведению — покрыть общими schema/тестами и стремиться к общему пакету.
- Cookie PWA + Telegram initData: не путать сессии; владелец в PWA не обязан иметь widget-token.
- Большие документы/частые refresh — лимиты и кэш.
