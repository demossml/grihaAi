# Гриша-Секретарь (PWA) — реализация v0.1

> **Статус на 2026-12-19 (после Wave 0 + Wave 1 дорожной карты):** добавлены права (tool allowlist, viewer read-only, /me без самоповышения), usage-ledger с `costUsd` и прайс-листом, бюджеты сотрудников/чата (TZ), unit-экономика (baseline в `docs/audit/IMPLEMENTATION-REPORT-2026-12-19.md`), надежность (expiry approvals, SSE reconnect/дедуп, push-доставка, идемпотентные tool-effects, батчинг), безопасность (CSP, SSRF/DNS, prompt-injection boundary, rate-limit по XFF, secret-фильтр), `/metrics` и `/ready` c диск/очередь/провайдер. См. `docs/audit/IMPLEMENTATION-REPORT-2026-12-19.md`.
>

Реализован вертикальный срез архитектуры из [docs/ARCHITECTURE-SECRETARY.md](./ARCHITECTURE-SECRETARY.md) без Telegram-секретов и без внешних API-ключей: чат, голос (браузерный STT + TTS), задачи/напоминания, память, BYOK-провайдеры (DeepSeek/OpenAI-compatible/mock), виджеты, PWA manifest/service worker.

## Компоненты
- `apps/secretary` — устанавливаемая PWA (vanilla TypeScript, shadcn-style CSS, manifest, service worker, push-обработчик). Собирается в `dist`, отдаётся API по `/app/`.
- `packages/secretary-core` — доменные типы, роли/capabilities (`@griha/secretary-core`).
- `packages/secretary-data` — SQLite-хранилище (`secretary.sqlite`): users/tenants, pairing, sessions, conversations/messages, turns/turn_events, providers, tasks/reminders, notifications, push subscriptions, memory, voice_assets, audit (`@griha/secretary-data`).
- `packages/providers` — AES-256-GCM BYOK vault, OpenAI-compatible/DeepSeek streaming adapter (SSE + tool calls + usage), mock adapter, model roles (`@griha/providers`).
- `packages/tts` — TTS boundary + mock + OpenAI-compatible `/audio/speech` (`@griha/tts`).
- `apps/api/src/app/*` + `apps/api/src/routes/app/*` — `/api/app/*` BFF: meta, auth/pairing/dev-login, providers, chat + SSE, voice, tasks/reminders, memory, widgets, push/notifications, audit, dev worker tick.
- `apps/agent` — команда Telegram `/app` (создаёт pairing-код для PWA) при `GRIHA_SECRETARY_PWA=1`.

## API (основное)
- `GET /api/app/meta` — публичные фичи/флаги.
- `POST /api/app/auth/pair/claim` `{code}` → cookie `griha_app_session`.
- `POST /api/app/auth/dev-login` — только при `GRIHA_SECRETARY_DEV=1`.
- `POST /api/app/auth/pair/request` — dev-генерация кода (в production код выдаёт бот `/app`).
- `GET/POST/PATCH/DELETE /api/app/providers*`, `POST /api/app/providers/:id/test|activate`.
- `GET/POST /api/app/chat`, `GET/POST /api/app/chat/:id/messages`, `GET /api/app/chat/turns/:id/stream` (SSE), `POST /api/app/chat/turns/:id/cancel`.
- `POST /api/app/voice/transcribe` (multipart audio), `POST /api/app/voice/tts`, `GET /api/app/voice/assets/:id`.
- `/api/app/tasks`, `/api/app/reminders` (CRUD + snooze).
- `/api/app/memory` (CRUD + search).
- `/api/app/widgets` (list/create/get/delete; шаблоны `@griha/widgets`).
- `/api/app/push/vapid-public-key|subscriptions`, `/api/app/push/notifications`.
- `POST /api/app/dev/tick` — только dev; выполняет один turn (для локальной проверки без фонового worker).

## Запуск локально
```bash
npm install
npm run build -w @griha/secretary-core -w @griha/secretary-data -w @griha/providers -w @griha/tts
npm run build -w @griha/secretary -w @griha/api

export GRISH_AI_HOME="$HOME/.grish-ai"
export GRIHA_SECRETARY_PWA=1
export GRIHA_SECRETARY_DEV=1              # локальный вход без Telegram-бота
export GRIHA_SECRETARY_WORKER=1           # фоновый turn-worker (в API-процессе)
export GRIHA_MINI_OWNER_IDS=5700958253    # ваш Telegram ID (owner)
export GRIHA_MASTER_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64"))')"
# опционально: export DEEPSEEK_API_KEY=...
npm run dev -w @griha/api
```
Открыть `http://localhost:<port>/app/` (в `dev`-режиме доступна кнопка локального входа; либо `/app` в Telegram-боте после добавления команды).

Для реального Telegram-входа (после настройки инженером):
- в боте владельцу: `/app` → одноразовый код (5 минут);
- в PWA ввести код → cookie-сессия;
- для фоновых ответов PWA поставить `GRIHA_SECRETARY_WORKER=1` (или запускать `worker.tick()` в отдельном процессе).

## Переменные окружения
| Переменная | Назначение |
|---|---|
| `GRIHA_SECRETARY_PWA=1` | включает `/api/app/*`, `/app/`, команду `/app` |
| `GRIHA_SECRETARY_DEV=1` | dev-login/pair-request/dev tick; **не включать в production** |
| `GRIHA_SECRETARY_WORKER=1` | фоновый worker turns в API-процессе |
| `GRIHA_MASTER_KEY` | base64 32 байта; если не задан — создаётся `~/.grish-ai/master.key` (0600) |
| `GRIHA_APP_URL` | публичный URL PWA (например, `https://host/app`) |
| `GRIHA_MINI_OWNER_IDS` / `config.ownerUserId` | владелец (Telegram ID) |
| `GRIHA_TZ` | часовой пояс (по умолчанию `Europe/Moscow`) |
| `DEEPSEEK_API_KEY` | опционально: платформенный fallback-провайдер DeepSeek (иначе BYOK в UI) |
| `GRIHA_VAPID_PUBLIC_KEY` / `GRIHA_VAPID_PRIVATE_KEY` | для Web Push (если настроены) |
| `GRIHA_STT_PROVIDER` / `GRIHA_STT_BASE_URL` / `GRIHA_STT_API_KEY` / `GRIHA_STT_MODEL` | серверный STT (mock/local/openai-compatible) |
| `GRIHA_TTS_PROVIDER` / `GRIHA_TTS_BASE_URL` / `GRIHA_TTS_API_KEY` / `GRIHA_TTS_MODEL` / `GRIHA_TTS_VOICE` | серверный TTS (mock/openai-compatible) |

## Голос
- В браузере, где доступен `SpeechRecognition`/`webkitSpeechRecognition` (Chrome), голосовой ввод идёт через браузерный STT; ответ можно озвучить через `speechSynthesis`.
- Fallback: запись `MediaRecorder` → `POST /api/app/voice/transcribe` (серверный STT: `@griha/stt` OpenAI-compatible/local/mock; при отсутствии — браузерный Web Speech API). Серверный TTS — через `@griha/tts` (`/api/app/voice/tts`); PWA использует его при `features.serverTts`, иначе `speechSynthesis`. При сбое TTS — fallback на браузер.
- DeepSeek не предоставляет STT/TTS/embeddings; для серверного голоса нужен локальный или внешний STT/TTS-провайдер. Память работает в гибридном режиме: SQLite LIKE + embeddings/RAG (`sqlite-vec`, offline hashing или OpenAI-compatible `/embeddings`, top-K, изоляция tenant/user, очистка индекса при удалении/изменении текста).

## Инструменты, веб-доступ и системный промпт (обновлено 2026-12-23)

- Единый каталог инструментов — `@griha/tool-catalog` (`packages/tool-catalog/src/index.ts`). Из него собираются OpenAI-схемы, `PWA_TOOL_META`, `ToolRegistry` и `DecisionCore`; отдельные ручные списки больше не являются источником правды.
- В PWA доступны:
  - `http_request` — авторизованные API, JSON, POST/PUT/PATCH/DELETE;
  - `web_search` — поиск в интернете (Brave/Tavily/SearXNG/DuckDuckGo fallback);
  - `web_fetch` — чтение публичных страниц (Readability → markdown/text, кэш 15 минут, пагинация `offset`/`maxChars`);
  - `coffee_sales_sellers`, `coffee_timesheet_get`, `coffee_timesheet_periods`, `coffee_timesheet_status`;
  - `tgcli_*` — Telegram CLI (GramJS): подключение аккаунта через диалог (api_id/api_hash/телефон/код/2FA), чаты, сообщения, поиск, отправка с подтверждением; подробно в `docs/TGCLI.md`;
  - память, задачи, напоминания, финансы, календарь, почта;
  - owner-only `evolution_*` — расследования Grisha Evolution.
- В режиме `agent` модель получает базовый набор инструментов канала и доменные инструменты; `DecisionCore` больше не отрезает все инструменты из-за ключевого слова. Короткие follow-up («сегодня», «да», «где отчёт», «можешь сделать запрос») наследуют предыдущий план, кроме сообщений про Evolution/контур/ошибки. Сотрудники по-прежнему ограничены активными assignments и allowlist.
- Лимит схем инструментов в запросе — `GRIHA_DIALOGUE_MAX_TOOLS` (по умолчанию 14, до 20).
- `web_fetch`/`web_search` включаются флагами `GRIHA_WEB_TOOLS_ENABLED`, `GRIHA_WEB_FETCH_ENABLED`, `GRIHA_WEB_SEARCH_ENABLED`. Провайдер поиска — `GRIHA_WEB_SEARCH_PROVIDER` (`auto|brave|tavily|searxng|duckduckgo`), ключи — `GRIHA_WEB_SEARCH_BRAVE_KEY`, `GRIHA_WEB_SEARCH_TAVILY_KEY`, `GRIHA_WEB_SEARCH_SEARXNG_URL`. Без ключей работает DuckDuckGo fallback.
- Одноразовые секреты: `usageMode=single_use` расходуется ровно один раз через `claimForRequest`; повторный вызов даёт `secret_single_use_consumed`. См. `docs/EXTERNAL-API-SECRETS.md`.
- Системный промпт PWA (`apps/api/src/app/turns/context-builder.ts`, `staticSystemPrompt`) и Telegram-политики (`apps/agent/.pi/extensions/core-agent/index.ts`) обновлены: модель знает про `web_search`, `web_fetch`, `http_request`, табель 6.7 Coffee, одноразовые ключи и правило сообщать фактические коды ошибок инструментов. В промпт не попадает значение секрета — только `secret:NAME`.
- `runTurnLoop` делает один повтор, если модель написала «сейчас проверю/отправлю/сохраню», но не вызвала инструмент; невалидный JSON аргументов возвращает `invalid_tool_arguments`, неизвестный инструмент — `unknown_tool` со списком доступных.
- В логах инструментов сохраняются sanitized `args_summary` и `duration_ms`; ошибки провайдера содержат `causeCode`, `turn_finished` при fail логируется как INFO, чтобы не дублировать ERROR-группу.

## Ограничения v0.1 (честно)
- Telegram-секреты (`botToken`, BotFather, owner IDs) и деплой — за инженером.
- Web Push: подписки, VAPID-public-key endpoint и серверный `NotificationDispatcher` с `web-push` готовы; для реальной доставки нужны VAPID-ключи и активные подписки PWA.
- Модерация/внешние интеграции/календарь OAuth/биллинг/мультитенант Postgres — контракты и планы в `docs/secretary-plan/`, не включены в этот срез.
- `worker` выполняет DeepSeek/mock chat и базовые tools (`task_create`, `task_list`, `reminder_create`, `memory_save`, `memory_search`); approvals для внешних действий — в следующих этапах.
- PWA использует vanilla TypeScript (в окружении недоступны react-dom/Vite/Tailwind), при этом сохраняет shadcn-токены/компоненты и устанавливается как PWA.

## Тесты
```bash
npm run typecheck
npm run lint
npm run build
npm test -w @griha/secretary-core
npm test -w @griha/secretary-data
npm test -w @griha/providers
npm test -w @griha/api
npm test -w @griha/agent
```
Покрыто: crypto/AAD, model roles, SSE/tool-call парсинг, миграции/репозитории, pairing/sessions, provider CRUD без утечки ключей, chat/turn idempotency/SSE/cancel, tasks/reminders/memory/widgets, voice upload/TTS, static PWA, существующий Telegram/Пульт/виджеты (58 API tests, 2032 agent tests).
