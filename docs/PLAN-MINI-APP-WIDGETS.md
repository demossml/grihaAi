# План: инструмент агента для создания и отправки виджетов через Mini App

**Задача:** агент Гриша через Telegram-бота создаёт интерактивные веб-виджеты (например, табель 6.7 Coffee, расходы, согласования, задачи) и отправляет их в личные сообщения и группы, где он состоит.

**Главное решение:** Telegram не позволяет обычным production-ботам отправлять встроенные HTML-виджеты `sendWidget` (ошибка `INPUT_MEDIA_WIDGET_NOT_ALLOWED`), а в группах `web_app`-кнопки запрещены Bot API. Поэтому «виджет» реализуется как **страница внутри существующего Telegram Mini App** + сообщение в чате с кнопкой/ссылкой на неё:

- личка: inline `web_app`-кнопка;
- группа: URL-кнопка `https://t.me/<bot>/<app>?startapp=w_<widgetId>_<token>` (или ссылка текстом, если Main Mini App в BotFather не настроен);
- плюс краткий текстовый/rich-анонс с ключевыми цифрами, чтобы сообщение было полезно и без открытия страницы.

---

## 1. Цели и границы

### Входит в v1
- создание виджетов агентом из структурированных данных, которые он уже получил инструментами (табель, расходы, таблицы);
- просмотр виджета в Mini App;
- отправка в текущий чат и в другой чат, где бот является участником;
- доступ: владелец всегда; участники группы — после проверки членства; закрытые виджеты — только owner/allowlist;
- read-only интерактивность: таблицы, фильтры по периоду, метрики, диаграммы, обновление данных;
- аудит и отзыв (revoke) виджета;
- шаблон `timesheet` для табеля.

### Не входит в v1 (следующие этапы)
- произвольный HTML/JS/CSS внутри виджета (запрещено по безопасности);
- публичные виджеты без Telegram-авторизации;
- редактирование данных из таблицы (кроме явно разрешённых action-кнопок);
- полноценный drag-and-drop конструктор в Mini App;
- встроенные Telegram HTML-виджеты (`sendWidget`) — заблокированы Telegram.

---

## 2. Архитектура

```
Telegram chat
   │  сообщение с кнопкой (web_app / URL)
   ▼
Mini App (apps/mini-app)
   │  Telegram.WebApp.initData + startapp=w_<id>_<token>
   ▼
Widget API (/api/widgets/*)  ──►  @griha/widgets (schema + SQLite repo + access)
   │                                   ▲
   │ getChatMember (Bot API, членство)  │
   ▼                                   │
widgets.sqlite (~/.grish-ai)  ◄── Agent tool-extension (mini_widget_create/send/...)
```

### Почему отдельный публичный/групповой API, а не `/api/mini/*`
Текущий `/api/mini/*` жёстко owner-only: это «Пульт Гриши». Участник группы не должен получать доступ к настройкам бота. Поэтому:

- `/api/mini/*` остаётся owner-only (без изменений);
- `/api/widgets/*` — отдельный контур для просмотра/действий с виджетами;
- у него своя middleware-аутентификация: валидный Telegram `initData` от любого пользователя, подписанный тем же bot token, но **без** owner-проверки; доступ к конкретному виджету проверяется отдельно.

### Общий пакет `@griha/widgets`
Новый workspace-пакет, который используют и API, и агентский tool:

- `schema.ts` — типы и строгая валидация widget JSON (без eval/HTML);
- `repo.ts` — SQLite-репозиторий `widgets.sqlite` (WAL, миграции);
- `access.ts` — правила доступа (`owner` / `chat` / `users`), проверка launch token;
- `render.ts` / `format.ts` — серверная нормализация/санитизация данных, лимиты, расчёт краткого анонса для сообщения;
- `templates.ts` — шаблоны `timesheet`, `finance`, `approvals`, `tasks`, `report`.

Так агентский процесс создаёт виджет в том же `widgets.sqlite`, который читает API-процесс; не нужен HTTP-вызов из бота в API и не нужен отдельный service-token.

---

## 3. Модель виджета

Widget — это версионированный JSON-документ, состоящий из разрешённых блоков. **Никакого произвольного HTML, JS, CSS, внешних fetch-запросов и сторонних iframe.**

### Схема верхнего уровня
```ts
interface WidgetDocument {
  schemaVersion: 1;
  kind: "timesheet" | "finance" | "approvals" | "tasks" | "report" | "custom";
  title: string;                 // 2..120
  description?: string;          // до 500
  access: {
    mode: "owner" | "chat" | "users";
    chatId?: string;             // обязателен для mode=chat
    userIds?: string[];          // для mode=users
  };
  blocks: WidgetBlock[];         // до 20 блоков
  actions?: WidgetAction[];      // до 8 действий
  meta: {
    createdAt: string;
    updatedAt: string;
    expiresAt?: string;
    template?: string;
    sourceTool?: string;         // например coffee_timesheet
  };
}
```

### Разрешённые блоки (`blocks`)
- `heading` — заголовок/подзаголовок;
- `text` — абзац (plain text, переносы строк, без HTML);
- `metrics` — плитки: label, value, hint, tone (`default|success|warning|danger`);
- `table` — колонки (`key`, `label`, `type`: `text|number|money|date|percent|badge|progress`) и строки; фильтры по колонкам; до 500 строк, 30 колонок;
- `bars` — горизонтальные бары: label, value, max, hint;
- `callout` — информационный/предупреждающий блок;
- `tabs` — до 5 вкладок, внутри каждой — вложенные блоки (кроме вложенных tabs);
- `divider`.

### Действия (`actions`, опционально)
```ts
interface WidgetAction {
  id: string;                    // стабильный id, например "approve"
  label: string;
  variant?: "default" | "secondary" | "destructive";
  permission: "owner" | "chat_admin" | "chat_member";
  confirm?: string;              // текст подтверждения
}
```
В v1 действия только из allowlist-обработчиков (`ack`, `approve`, `deny`, `confirm_receipt`, `timesheet.approve`). Никаких произвольных URL и shell-команд. Если действие не имеет зарегистрированного обработчика — создание виджета отклоняется.

### Пример: интерактивный табель
```json
{
  "schemaVersion": 1,
  "kind": "timesheet",
  "title": "Табель 6.7 Coffee — декабрь 2026",
  "description": "Смены и часы сотрудников",
  "access": { "mode": "chat", "chatId": "-1001234567890" },
  "blocks": [
    {
      "type": "metrics",
      "items": [
        { "label": "Смен", "value": "128" },
        { "label": "Часов", "value": "1 024" },
        { "label": "Переработка", "value": "12 ч", "tone": "warning" }
      ]
    },
    {
      "type": "table",
      "id": "shifts",
      "filterBy": ["date", "employee", "status"],
      "columns": [
        { "key": "date", "label": "Дата", "type": "date" },
        { "key": "employee", "label": "Сотрудник", "type": "text" },
        { "key": "shift", "label": "Смена", "type": "text" },
        { "key": "hours", "label": "Часы", "type": "number" },
        { "key": "status", "label": "Статус", "type": "badge" }
      ],
      "rows": [
        { "date": "2026-12-01", "employee": "Иван", "shift": "09:00–18:00", "hours": 8, "status": "Подтверждено" },
        { "date": "2026-12-02", "employee": "Анна", "shift": "12:00–21:00", "hours": 8, "status": "Ожидает" }
      ]
    },
    { "type": "callout", "tone": "default", "text": "Данные обновлены 17.12.2026 18:40" }
  ],
  "actions": [
    { "id": "timesheet.approve", "label": "Утвердить табель", "permission": "owner", "confirm": "Утвердить табель за декабрь?" }
  ],
  "meta": { "template": "timesheet", "sourceTool": "coffee_timesheet" }
}
```

### Лимиты
- JSON документа — до 256 КБ (в v1; конфигурируемо);
- строк в таблице — до 500, колонок — до 30, блоков — до 20, действий — до 8;
- строка — до 500 символов; URL в `link` — только `https://`, до 2048;
- общее число активных виджетов — лимит на владельца (например, 500);
- данные не дублируются в `startapp` и URL.

---

## 4. Хранилище: `widgets.sqlite`

Файл `~/.grish-ai/widgets.sqlite`, WAL, миграции как в остальных сервисах.

```sql
CREATE TABLE widgets (
  id TEXT PRIMARY KEY,              -- w_<10-16 символов base32>
  owner_user_id TEXT NOT NULL,
  workspace_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  document_json TEXT NOT NULL,
  access_mode TEXT NOT NULL,        -- owner | chat | users
  chat_id TEXT,
  access_json TEXT,
  status TEXT NOT NULL DEFAULT 'active', -- active | revoked | expired
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE TABLE widget_messages (
  id TEXT PRIMARY KEY,
  widget_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  chat_type TEXT NOT NULL,          -- private | group | supergroup | channel
  message_id INTEGER,
  button_kind TEXT NOT NULL,        -- web_app | url | link_text
  created_at TEXT NOT NULL
);

CREATE TABLE widget_events (
  id TEXT PRIMARY KEY,
  widget_id TEXT NOT NULL,
  actor_user_id TEXT,
  event TEXT NOT NULL,              -- created | sent | viewed | action | update | revoked
  payload_json TEXT,
  created_at TEXT NOT NULL
);
```

Индексы: `widgets(chat_id)`, `widgets(status)`, `widget_messages(widget_id)`, `widget_events(widget_id, created_at)`.

Дополнительно:
- стартовая таблица `widgets` в `mini-settings.json` больше не используется как хранилище виджетов; существующие метаданные мигрируются или удаляются;
- при удалении/отзыве виджета сообщения в чатах не удаляются автоматически, но кнопка ведёт на экран «Виджет отозван»;
- срок жизни/очистка: `expiresAt` и периодическая чистка «просроченных» записей (или фоновый job).

---

## 5. Доступ и безопасность

### 5.1. Аутентификация Mini App
1. Mini App отправляет `Telegram.WebApp.initData` на `POST /api/widgets/auth`.
2. Сервер валидирует `hash` через HMAC-SHA256 с bot token (все поля кроме `hash`, включая `signature`), проверяет `auth_date`, извлекает `user.id`.
3. Сервер выдаёт **widget-session token** (HMAC, 30–60 мин): `{sub, role:"telegram_user", iat, exp}`.
4. Этот токен **не даёт** доступа к `/api/mini/*` (owner-only контур).

### 5.2. Проверка доступа к виджету
`GET /api/widgets/:id` и actions проверяют по порядку:
1. Виджет существует, `status=active`, не истёк.
2. `owner_user_id === session.sub` → разрешено всегда.
3. `access.mode === "users"` → `sub` в `userIds`.
4. `access.mode === "chat"`:
   - виджет привязан к `chatId`;
   - проверяется launch token из `startapp` (`w_<id>_<token>`), который был сгенерирован при отправке в этот чат;
   - дополнительно — `getChatMember(chatId, sub)` через Telegram Bot API с кэшем 5 минут; для виджетов с персональными данными (табель) проверка членства обязательна. Если проверить нельзя (сеть/бот удалён) — доступ запрещается, кроме owner;
   - для launch token: хранить hash токена в `widget_access_tokens` (widget_id, chat_id, token_hash, expires_at, revoked_at), токен в startapp — случайный, не содержит данных.
5. Иначе — `403 widget_forbidden`.

> Если API-процесс вызывает Telegram `getChatMember`, ему нужен тот же `HTTPS_PROXY`, что и боту (или вызов через общий прокси-слой), и bot token из конфига. Если это невозможно — для закрытых групп использовать launch token + отказ от отображения персональных данных без membership-check.

### 5.3. Защита
- Никакого HTML/JS в схеме; рендер только по allowlist-компонентам; текст экранируется.
- Нет секретов/данных в URL: только `widgetId` + случайный launch token.
- Валидация размеров/строк/URL на сервере.
- Action API: проверка permission, allowlist обработчика, идемпотентность (`Idempotency-Key`), аудит, rate limit.
- Отзыв виджета (`revoke`) и удаление (`delete`) владельцем; при отзыве все launch tokens/сессии виджета инвалидируются.
- Данные табеля/расходов — чувствительные: не логировать строки в `widget_events`; хранить только метаданные действий; TTL/удаление по запросу.
- Создавать/отправлять виджеты может только владелец (агент действует от его имени); в будущем — роли admin.

---

## 6. API контракты

### 6.1. Widget API (для Mini App)
| Метод | Путь | Назначение |
|---|---|---|
| POST | `/api/widgets/auth` | Обмен `initData` на widget-session token |
| GET | `/api/widgets/:id` | Документ виджета + нормализованные данные + viewer/access state |
| POST | `/api/widgets/:id/actions/:actionId` | Выполнить разрешённое действие |
| POST | `/api/widgets/:id/refresh` | Обновить живой источник (если подключён) |

Ответ `GET /api/widgets/:id`:
```json
{
  "ok": true,
  "widget": {
    "id": "w_ab12cd34ef",
    "kind": "timesheet",
    "title": "Табель 6.7 Coffee — декабрь 2026",
    "description": "Смены и часы сотрудников",
    "version": 3,
    "updatedAt": "2026-12-17T18:40:00Z",
    "expiresAt": null,
    "blocks": [...],
    "actions": [
      { "id": "timesheet.approve", "label": "Утвердить табель", "variant": "default" }
    ]
  },
  "viewer": { "userId": "777000111", "canAct": true, "isOwner": false }
}
```
Ошибки: `401 widget_auth_required`, `403 widget_forbidden`, `404 widget_not_found`, `410 widget_expired`, `410 widget_revoked`, `429 rate_limited`.

### 6.2. Owner API (в существующем `/api/mini/*`)
| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/mini/widgets` | Список виджетов владельца |
| POST | `/api/mini/widgets` | Создать/сохранить (предпросмотр) |
| GET | `/api/mini/widgets/:id` | Документ + отправленные сообщения |
| PATCH | `/api/mini/widgets/:id` | Обновить документ/данные |
| DELETE | `/api/mini/widgets/:id` | Удалить/отозвать |
| POST | `/api/mini/widgets/:id/send` | Отправить в чат (альтернатива tool-вызову) |
| POST | `/api/mini/widgets/validate` | Проверить schema/данные |

Создание из агента идёт через общий пакет `@griha/widgets`, но owner API нужен для управления из Mini App UI («Мои виджеты»).

### 6.3. Контракт для агентского инструмента
Tool возвращает:
- при создании: `{widgetId, route:"w_<id>", previewUrl, version}`;
- при отправке: `{ok, chatId, messageId, url, buttonKind:"web_app"|"url"}`;
- при ошибке: `{ok:false, errorCode, message}` с человекочитаемой причиной.

---

## 7. Инструменты агента

### 7.1. Состав инструментов
Новый extension: `apps/agent/.pi/extensions/telegram-mini-widgets/index.ts` (регистрируется в `TelegramSessionPool`).

1. **`mini_widget_create`**
   - Параметры: `title`, `description?`, `kind`, `template?` (`timesheet|finance|approvals|tasks|report`), `blocks` или `data` для шаблона, `access` (`owner|chat|users`), `targetChatId?`, `expiresInHours?`.
   - Валидирует через `@griha/widgets`, сохраняет в `widgets.sqlite`.
   - Возвращает `widgetId`, `route` и `previewUrl`.
   - Не отправляет сообщение сам.

2. **`mini_widget_send`**
   - Параметры: `widgetId`, `chatId?` (по умолчанию текущий чат из session context), `caption?`, `buttonText?`.
   - Проверяет, что бот состоит в целевом чате (для групп — из `ChatRegistryService`/Telegram API; для лички — пользователь писал боту или есть в users).
   - Если `access.mode=owner`, а отправка в группу/другому пользователю — запрещает или автоматически требует явного `access.mode=chat/users`.
   - Генерирует launch token для пары `(widgetId, chatId)`.
   - Отправляет сообщение через текущий bot instance:
     - личка: `web_app`-кнопка на `${GRIHA_MINI_APP_URL}/#/w_<id>_<token>`? Для `web_app` URL можно использовать hash-route; start_param для web_app кнопки не обязателен, но route должен вести в Mini App. Внутри Mini App токен берётся из `start_param` или query/hash; проще передавать `w_<id>_<token>` в `startParam` web_app URL, если Bot API поддерживает; иначе в hash `#/w/<id>?t=<token>`. Нужно проверить точный формат Telegram WebApp `web_app` URL и не хранить токен в логе.
     - группа: URL-кнопка `https://t.me/<bot>/<app>?startapp=w_<id>_<token>`; если shortName/botUsername не настроены — текстовая ссылка на `GRIHA_MINI_APP_URL` с предупреждением (но без initData это может не сработать — требовать BotFather-настройку).
   - Возвращает `messageId`, `url`, `buttonKind`.

3. **`mini_widget_update`**
   - Обновить `title/description/blocks/data/access/status`; версия увеличивается; можно добавить кнопку «обновить» в уже открытом виджете (клиент увидит новый `version`).
   - Опционально `edit_sent_messages` — обновить caption/кнопки в уже отправленных сообщениях (если сохранены message_id и бот может `editMessageReplyMarkup`/`editMessageText`).

4. **`mini_widget_list`** — список виджетов (id, title, kind, status, chatId, updatedAt).

5. **`mini_widget_revoke` / `mini_widget_delete`** — отозвать доступ/удалить.

> Старый `send_widget` остаётся только для явного запроса HTML-виджета и по-прежнему блокируется Telegram в production. В промпте агента: для интерактивных виджетов/табеля/дашборда использовать `mini_widget_*`; для общего «Пульта Гриши» — `send_mini_app`.

### 7.2. Расширение системного промпта и маршрутизации
- В `core-agent/index.ts` добавить инструкции:
  - «Если пользователь просит интерактивный виджет/табель/дашборд, который можно открыть в Telegram: собери данные, вызови `mini_widget_create`, затем `mini_widget_send` в текущий чат. Не пытайся использовать `send_widget` (HTML) и не отправляй PDF вместо виджета».
  - «Для отправки в другую группу проверь, что бот в ней состоит; иначе попроси добавить бота».
- В `pool-routing.ts` / intent detection: маркеры «виджет», «табель», «интерактивная таблица», «дашборд», «страница с данными» → формат `widget`; не путать с `send_mini_app` (общий Пульт).
- В `TelegramSessionPool.ts` зарегистрировать extension.
- В tool description дать 1–2 компактных примера JSON (табель/расходы) и лимиты.

### 7.3. Как агент получает данные для табеля
- v1: агент вызывает существующий инструмент получения табеля (6.7 Coffee API) → получает JSON → создаёт snapshot-виджет через `mini_widget_create` / шаблон `timesheet`.
- v2: в `@griha/widgets` добавить `dataSource` (`timesheet`, `expenses`, `approvals`) и общий provider-клиент, доступный API-процессу; `POST /api/widgets/:id/refresh` обновляет данные без участия LLM.
- Важно: агент не придумывает цифры; если источник недоступен — возвращает ошибку и не создаёт фиктивный виджет.

---

## 8. Отправка в Telegram: детали и ограничения

### 8.1. Личный чат
- `sendMessage` с inline keyboard:
```json
{
  "text": "Табель 6.7 Coffee — декабрь: 128 смен, 1024 часа",
  "reply_markup": {
    "inline_keyboard": [[
      { "text": "Открыть табель", "web_app": { "url": "https://<mini-host>/mini/#/w/<id>" } }
    ]]
  }
}
```
- `web_app` требует HTTPS URL, допустим только в private (и в inline-режиме по правилам Telegram); наш бот отправляет пользователю в личку.
- Токен доступа: `start_param` для `web_app`-кнопки не гарантируется; надёжнее передать `w_<id>_<token>` в hash-route и разобрать его в Mini App. Токен одноразовый? Нет, до истечения; не логировать.

### 8.2. Группа / супергруппа
- `web_app`-кнопки в группах запрещены Bot API.
- Отправляем:
  - текст-анонс (до 1024 символов) + inline URL-кнопку:
```json
{ "text": "Табель 6.7 Coffee за декабрь готов", "reply_markup": { "inline_keyboard": [[
  { "text": "Открыть табель", "url": "https://t.me/<bot>/<app>?startapp=w_<id>_<token>" }
]]}}
```
- Если `t.me/<bot>/<app>` не настроен в BotFather (Main Mini App URL/Short Name), отправлять ссылку на `GRIHA_MINI_APP_URL` и явно сообщать владельцу, что для групп нужен Main Mini App; **не** отправлять `web_app`-кнопку в группу.
- Если бот не может писать в чат/не состоит в нём — вернуть понятную ошибку, не ретраить бесконечно.
- Для каналов — только если бот админ и есть право публикации; в v1 можно ограничить группы/личку.
- Ограничения длины: текст 4096, caption 1024, кнопка 64 символа; соблюдать при генерации анонса.
- После отправки сохранять `widget_messages` (chatId, messageId, buttonKind) для аудита/отзыва/обновления сообщения.

### 8.3. Целевые чаты
- По умолчанию — текущий чат (личка или группа), откуда пришёл запрос.
- Явный `chatId` в `mini_widget_send` разрешён только если:
  - это чат из `ChatRegistryService` с `status=active` (бот присутствует), либо
  - для лички — пользователь из users/владелец.
- Нельзя отправлять по произвольному числу/ссылке; проверка членства обязательна.

---

## 9. Mini App frontend

### 9.1. Маршруты
- `start_param` / hash:
  - `w_<widgetId>_<token>` → экран виджета;
  - `#/w/<widgetId>` (для owner-предпросмотра) → экран виджета;
- остальные маршруты `#/griha`, `#/chats`, ... не меняются.

### 9.2. Экран `WidgetScreen`
Состояния: loading skeleton → widget / access denied / revoked / expired / not found / network error с кнопкой «Повторить».
Структура:
- Header: название, бейдж «Группа/Личный», дата обновления, кнопка «Обновить» (если доступно), `BackButton`;
- Renderer блоков:
  - `metrics` — карточки shadcn (значение, подпись, tone);
  - `table` — адаптивная таблица: на узком экране карточки/горизонтальный скролл, сортировка/фильтры по `filterBy`, badge/tone, числа с выравниванием;
  - `bars` — прогресс-бары/столбцы shadcn;
  - `callout`, `text`, `heading`, `tabs`;
- Action bar: кнопки действий с подтверждением (Dialog) и состоянием выполнения/успеха/ошибки; после действия — обновить данные/показать toast;
- Footer: `Виджет обновляется автоматически/вручную`, возраст данных, предупреждение если данные snapshot.
- Владелец видит кнопку «Открыть в Пульте» / «Настройки виджета» (переход на owner-only экран), обычный участник — нет.

### 9.3. Компоненты
Добавить в `apps/mini-app`: `WidgetScreen`, `WidgetBlockRenderer`, `DataTable`, `MetricCard`, `BarList`, `ActionBar`, `WidgetError`. Использовать существующие shadcn-токены/стили; не тащить библиотеки.

### 9.4. Авторизация клиента
- При открытии `w_*` сначала вызвать `POST /api/widgets/auth` с `Telegram.WebApp.initData`, сохранить widget-session в памяти (не в localStorage; sessionStorage допустим).
- Затем `GET /api/widgets/:id` с `Authorization: Bearer <widget-session>`.
- Если `initData` пуст (открыто вне Telegram) — экран «Откройте виджет через Telegram».
- Owner-сессия `/api/mini/*` не требуется для просмотра виджета; owner может открыть и через widget-сессию (owner проверяется по userId).

---

## 10. Интерактивность и обновление данных

### v1 (обязательно)
- Клиентские фильтры/табы/сортировка по уже загруженным данным.
- Кнопка «Обновить» → повторный `GET /api/widgets/:id`; если включён `dataSource`, API обновляет data.
- Действия `ack/approve/deny` (если есть обработчик) с audit и idempotency.

### v2 (после v1)
- `dataSource` в документе: `{ type:"provider", name:"coffee_timesheet", params:{...} }`.
- API-провайдеры (общие сервисы/клиенты): `timesheet`, `expenses`, `approvals`, `group_status`.
- `POST /api/widgets/:id/refresh` с TTL-кэшем (например 60 сек), ошибки источника показываются как «Данные устарели» без падения страницы.
- Редактирование табеля/отметок — только через зарегистрированные action-handlers с проверкой роли и подтверждением; изменения пишутся в исходную систему (6.7 Coffee) и в `widget_events`.

---

## 11. Шаблоны

`@griha/widgets/templates`:
- **timesheet** — метрики (смены/часы/переработка), таблица смен с фильтрами по дате/сотруднику/статусу, действие «Утвердить» (owner).
- **finance** — расходы/бюджет по категориям (как существующий finance widget, но как страница Mini App).
- **approvals** — список согласований с действиями approve/deny.
- **tasks** — чек-лист/статусы задач.
- **report** — произвольная таблица/метрики из данных агента.

Шаблон — это функция `buildTimesheetWidget(input)`, которая возвращает валидный `WidgetDocument`; агент может передать `template:"timesheet"` + `data`, не собирая JSON вручную. Для нестандартных случаев — `blocks` напрямую.

---

## 12. Ошибки и лимиты

| Ситуация | Поведение |
|---|---|
| Виджет не прошёл валидацию | tool возвращает список ошибок по блокам; ничего не сохраняется |
| Нет данных источника | не создавать фиктивный виджет; вернуть «данные недоступны» |
| Бот не в целевом чате | `mini_widget_send` возвращает `bot_not_in_chat` + список доступных чатов |
| `GRIHA_MINI_APP_URL` не задан | создание возможно (preview), отправка — ошибка с инструкцией настройки |
| Группа без BotFather Main Mini App | отправить ссылку + предупреждение; не использовать web_app |
| Пользователь не в группе | `403 widget_forbidden` в Mini App |
| Виджет отозван/истёк | `410` + экран «Виджет больше недоступен» |
| Действие не разрешено | `403`; в UI кнопка скрыта/disabled |
| Повтор действия | idempotency-key возвращает прежний результат |
| Telegram rate limit | backoff/retry в send; не дублировать сообщение при повторе tool-вызова (dedupe по idempotency) |

---

## 13. Тестирование

### Unit
- валидация schema: все блоки, лимиты, запрет HTML/JS/внешних URL, неизвестные типы;
- шаблон `timesheet` → валидный документ;
- access matrix: owner / chat member / outsider / users / revoked / expired;
- startapp парсинг `w_<id>_<token>`, подпись/срок токена;
- формат сообщений: private `web_app`, group `url`, fallback link.

### Integration (temp `GRISH_AI_HOME` + fake Telegram API)
- create → send в личку → в сообщении `web_app`-кнопка, URL открывает `#/w/<id>`;
- create → send в группу → `url`-кнопка `t.me/<bot>/<app>?startapp=...`, нет `web_app`;
- отправка в чат, где бота нет → ошибка;
- member открывает виджет → 200; outsider → 403; owner → 200;
- revoke → 410; update → version+1;
- action approve с idempotency → один результат, audit;
- миграция старых metadata-виджетов.

### Frontend E2E (headless Chrome)
- открытие `/#/w/<id>`, рендер metrics/table/bars/filters;
- адаптив 360–430px, темная тема;
- loading/error/forbidden/revoked;
- action dialog и toast;
- скриншоты табеля.

### Регрессии
- существующие 43 API-теста и 2023 agent-теста;
- `send_mini_app` для «Пульта Гриши» продолжает работать;
- `send_widget` остаётся блокируемым Telegram без ретраев.

---

## 14. Этапы внедрения

### Этап 0. Контракты и общий пакет
- `packages/widgets`: schema, validation, templates, sqlite repo, access policy, tests.
- Миграции `widgets.sqlite`; удалить metadata-хранилище из `mini-settings.json` или пометить deprecated.

### Этап 1. Owner API + Mini App просмотр
- `/api/mini/widgets` расширить (create/update/get/delete/validate).
- `/api/widgets/auth`, `/api/widgets/:id`, `/api/widgets/:id/actions/*`.
- `apps/mini-app`: `WidgetScreen`, `WidgetBlockRenderer`, `start_param`/hash, widget-session.
- Проверка: владелец создаёт виджет из API и открывает `#/w/<id>`.

### Этап 2. Агентские инструменты
- extension `telegram-mini-widgets` (`mini_widget_create/send/update/list/revoke`), bridge send;
- регистрация в `TelegramSessionPool`, промпт в `core-agent`, маршрутизация в `pool-routing`;
- отправка private/group, проверка целевого чата, launch tokens;
- шаблон `timesheet`.

### Этап 3. Групповой доступ и безопасность
- membership check через Telegram Bot API + кэш; proxy env для API;
- launch token store; revoke/expire; audit;
- UI ошибок доступа; тесты матрицы доступа.

### Этап 4. Интерактивные действия и live-данные
- action handlers + idempotency;
- `dataSource`/refresh для табеля/расходов;
- обновление sent messages (caption/button) при изменении виджета;
- расширенные шаблоны.

### Этап 5. Харденинг и релиз
- rate limits, лимиты, мониторинг, документация (`docs/MINI-APP-WIDGETS.md`), runbook;
- BotFather инструкция для групп (Main Mini App URL `/mini/`, short name);
- финальные E2E/скриншоты/деплой.

---

## 15. Файлы (план)

| Область | Файлы |
|---|---|
| Shared package | `packages/widgets/src/{schema,repo,access,templates,format}.ts`, `packages/widgets/package.json`, tests |
| API auth/routes | `apps/api/src/routes/widgets.ts`, `apps/api/src/mini-app/widget-auth.ts`, `apps/api/src/index.ts` |
| Mini App API | `apps/api/src/routes/mini.ts` (widgets CRUD/send), `apps/api/src/mini-app/provider.ts` |
| Mini App frontend | `apps/mini-app/src/{widget-screen,widget-renderer,api}.ts`, `apps/mini-app/src/app.ts`, `apps/mini-app/src/styles.css` |
| Agent | `apps/agent/.pi/extensions/telegram-mini-widgets/index.ts`, `.../telegram-bot/widget-send-bridge.ts` (или новый bridge), `TelegramBotController.ts`, `TelegramSessionPool.ts`, `core-agent/index.ts`, `pool-routing.ts` |
| Telegram helpers | `apps/agent/src/services/telegram/TelegramMiniAppService.ts` (widget URL/token), `TelegramApiExt.ts` |
| Storage | `packages/widgets` + `~/.grish-ai/widgets.sqlite` |
| Docs | `docs/MINI-APP-WIDGETS.md`, обновление `docs/MINI-APP.md` |

---

## 16. Риски и решения

| Риск | Решение |
|---|---|
| Telegram запрещает `web_app` в группах | В группах только URL-кнопка `t.me/...?startapp=...`; в личке `web_app` |
| `t.me/<bot>/<app>` не работает без BotFather Main Mini App | Инструкция по BotFather обязательна; fallback — текстовая ссылка с предупреждением, не отправлять web_app в группу |
| Участник переслал ссылку наружу | launch token + обязательная проверка членства (getChatMember) для PII; owner-only для чувствительных виджетов |
| API-процесс не имеет доступа к Telegram API/прокси | Настроить HTTPS_PROXY для API; кэш членства; при недоступности проверки — deny (fail-closed) |
| Данные табеля в логах | Не логировать rows; `widget_events` только метаданные; TTL |
| Агент галлюцинирует данные | Виджет создаётся только из tool-результатов/шаблона; при отсутствии данных — ошибка |
| Telegram rate limits | Кэш, backoff, дедупликация отправок по idempotency |

---

## 17. Критерии приёмки

- [ ] Агент из лички/группы по запросу «сделай интерактивный табель» вызывает `mini_widget_create` → `mini_widget_send` и отправляет сообщение с кнопкой.
- [ ] В личке кнопка `web_app` открывает Mini App на странице виджета; в группе — URL-кнопка `t.me/...?startapp=...`.
- [ ] Участник группы открывает виджет и видит таблицу/метрики; посторонний получает понятный отказ.
- [ ] Владелец может обновить/отозвать виджет; отозванный виджет показывает «недоступен».
- [ ] HTML/JS в данных не исполняется; лимиты соблюдаются.
- [ ] Все действия и отправки попадают в аудит.
- [ ] Существующие Mini App (owner-only), `send_mini_app`, API и agent тесты не сломаны.
