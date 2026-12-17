# Пульт Гриши — Telegram Mini App (реализация)

Mini App реализован в двух частях:

- **Frontend:** `apps/mini-app` — vanilla TypeScript SPA в стиле shadcn/ui (base-nova · neutral), без внешних runtime-зависимостей; собирается в `apps/mini-app/dist`.
- **Backend:** `apps/api/src/mini-app/*` + `apps/api/src/routes/mini.ts` — owner-only API `/api/mini/*` и раздача статики `/mini`.

Дизайн-проект: [docs/design/mini-app/README.md](./design/mini-app/README.md).

## Что умеет

- Вход только через Telegram Mini App: проверка `initData` (HMAC-SHA256 с bot token), проверка `auth_date`, owner-only allowlist, HMAC-сессия на 24 часа.
- Экран отказа без выдачи данных при открытии вне Telegram или чужим пользователем.
- **Главная:** статус Гриши, счётчики «требует внимания», последние группы и изменения.
- **Группы:** список, поиск, фильтры, карточка группы.
- **Карточка группы:** видимость (`mentions_only` / `shared_group` / `archive_only`), сценарий, переключатели правил с источником значения, симулятор «Проверить поведение», кастомные правила, модерация, память, аналитика, диагностика. Изменения сохраняются с ревизией, аудитом и отменой (Undo).
- **Гриша:** стиль (тон/длина/язык/эмодзи/обращение), модель/провайдер (read-only), инструменты, память, обучение, approvals, лимиты, приватность. Существующие поля пишутся в `config.json`, расширенные — в `mini-settings.json`.
- **Входящие:** approvals (подтвердить/отклонить), модерация (dry-run/решение), learning proposals, handoff. Решения меняют реальные SQLite/JSON-хранилища и пишут аудит.
- **Ещё:** правила (библиотека сценариев), память, аналитика, виджеты/страницы, интеграции, настройки/диагностика/аудит.
- **Виджеты (агентские):** `mini_widget_create/send/update/list/revoke/delete`, публичный `/api/widgets/*`, рендер страниц `#/w/<id>` и `start_param` `w_<id>_<token>`, шаблон табеля (календарь Apple-style + таблица). Подробно: [MINI-APP-WIDGETS.md](./MINI-APP-WIDGETS.md).

## Хранилища

Используются существующие данные агента:

- `~/.grish-ai/config.json` — провайдер, модель, стиль, ACL, владелец, секреты (только флаги «настроен»).
- `~/.grish-ai/telegram.sqlite` — `chats`, `user_rules` (V2); при отсутствии — legacy `chat-setup.json` / `rules.sqlite`.
- `~/.grish-ai/group-memory.sqlite` — режим памяти и записи.
- `~/.grish-ai/moderation.sqlite` — правила и решения модерации.
- `~/.grish-ai/handoffs.sqlite` — handoff-очередь.
- `~/.grish-ai/approvals.sqlite` — approval_requests.
- `~/.grish-ai/skill-proposals/*.json` — learning proposals.
- `~/.grish-ai/mini-settings.json` — расширенные настройки ассистента, режимы модерации по чатам, виджеты, интеграции.
- `~/.grish-ai/mini-audit.jsonl` — аудит действий из Mini App.

## Запуск и настройка

1. Соберите frontend и API (или весь монорепозиторий):
   ```bash
   npm run build -w @griha/mini-app
   npm run build -w @griha/api
   ```
2. Задайте переменные окружения API/агента:
   ```bash
   GRIHA_MINI_APP_URL=https://your-host/mini
   GRIHA_MINI_APP_SHORT_NAME=app
   GRIHA_BOT_USERNAME=<username бота без @>
   # при необходимости:
   # GRIHA_MINI_OWNER_IDS=123456789
   # GRIHA_MINI_SESSION_SECRET=<отдельный секрет>
   # GRIHA_MINI_AUTH_MAX_AGE_SEC=3600
   ```
   В `config.json` должен быть задан `ownerUserId` (или `GRIHA_MINI_OWNER_IDS`); bot token берётся из `config.telegram.botToken`.
3. В BotFather укажите URL Mini App `https://your-host/mini/` (или reverse proxy на `/mini`).
4. Бот откроет Пульт по `/pult` (кнопка `web_app` в личке, ссылка `t.me/<bot>/app?startapp=griha` в группах).
5. API обслуживает:
   - `GET /mini/` и `GET /pult/` → SPA (`index.html`, `app.js`, `styles.css`);
   - `POST /api/mini/auth/telegram` и `POST /pult/api/mini/auth/telegram` → `{initData}` → `{token, expiresAt, me}`;
   - остальные `/api/mini/*` / `/pult/api/mini/*` требуют `Authorization: Bearer <token>`;
   - виджеты: `/api/widgets/*` и `/pult/api/widgets/*`.
6. **Размещение корня на `mini.67coffee.ru`:**
   - Если Пульт должен открываться ровно на `https://mini.67coffee.ru/`, корень Caddy этого домена указывает на `griha-api` (`reverse_proxy 172.19.0.1:8787`), а 6.7 Coffee переносится на отдельный поддомен/путь (его `/api/mini/*` конфликтует с Пультом на одном корне).
   - Пульт также доступен на `https://mini.67coffee.ru/pult/`; `6.7 Coffee` при этом остаётся на корне.
   - Групповые виджеты открываются по launch token. По умолчанию `griha-api` не делает сетевой `getChatMember` (доступен по подписанной ссылке); для строгой проверки участников задайте `GRIHA_WIDGET_VERIFY_MEMBERSHIP=1` и обеспечьте API доступ к Bot API.
   - в Caddy для `mini.67coffee.ru` добавить маршрут без переписывания путей:
     ```caddy
     handle /pult /pult/* {
       reverse_proxy 172.19.0.1:8787
     }
     ```
   - env бота/API:
     ```bash
     GRIHA_MINI_APP_URL=https://mini.67coffee.ru/pult
     GRIHA_BOT_USERNAME=griha_ai_bot
     GRIHA_MINI_APP_SHORT_NAME=pult
     GRIHA_MINI_OWNER_IDS=5700958253
     ```
   - фронтенд сам определяет префикс API: на `/mini/` — `/api`, на `/pult/` — `/pult/api`.

## Безопасность

- `initData` проверяется на сервере: HMAC-SHA256 с `WebAppData` ключом из bot token; `signature` (если есть) входит в data-check-string; `auth_date` ограничен по свежести.
- Сессионный токен — HMAC-SHA256 от payload, TTL 24 часа; при смене владельца старые токены перестают проходить проверку.
- `owner-only`: при отсутствии владельца вход запрещён (`owner_not_configured` / `not_owner`).
- В ответах API никогда не возвращаются секреты — только булевы флаги.
- Статика `/mini` не содержит данных; все данные доступны только через авторизованные `/api/mini/*`.

## Ограничения текущей версии

- Модерация: решения сохраняются (`approved`/`rejected`), но live-исполнение (delete/restrict) не выполняется — в API-процессе нет Telegram-исполнителя; dry-run кандидаты остаются dry-run.
- Инструменты/лимиты/learning-флаги сохраняются в `mini-settings.json`; часть из них пока не подключена к runtime-исполнению агента (стиль и модель уже действуют через `config.json`).
- Виджеты — интерактивные страницы Mini App (метрики, календарь, таблица, действия), отправляемые агентом в личку и группы; live-провайдеры данных и side-effect action-handlers подключаются через API-хуки.
- Интеграции сохраняют желаемое состояние в `mini-settings.json`; реальные подключения (OAuth/MCP/Calendar) настраиваются отдельно.
- Полноценные роли (admin/manager/member) не включены — только owner.

## Проверки

```bash
npm test -w @griha/api
npm run typecheck
npm run lint
npm run build
```
