# Архитектура «Гриша-Секретарь»: PWA + Telegram + BYOK + голос

> **ADR-001 (2026-12-19, R-37):** «два агента» на одном хосте (Telegram pi.dev и API/PWA). Единый учёт расхода — API-ledger (`POST /api/app/usage/record`); cross-DB доступы API ограничены allowlist (`apps/api/src/app/cross-db-policy.ts`, тест `apps/api/src/cross-db.test.ts`), временные read/write исключения Mini App и общий `traces.sqlite` (API дописывает туда PWA-трейсы) перечислены в [docs/adr/ADR-001-two-agents-and-cross-db.md](./adr/ADR-001-two-agents-and-cross-db.md). Новые интеграции — только через HTTP, не через чужие SQLite.


Статус: черновик архитектуры v0.1 (2026-12-18).

Цель: один агентский backend Гриши, к которому подключены несколько каналов:

- **Telegram-бот** - основной канал общения и уведомлений;
- **PWA «Гриша-Секретарь»** - устанавливаемое приложение на телефон/десктоп: чат, голос, настройки, задачи;
- **Telegram Mini App** - быстрый вход и виджеты/страницы;
- **API/интеграции** - MCP/OpenAPI, календарь, почта, файлы, отчёты.

Главный принцип: **один агентный kernel и одна история диалога - несколько адаптеров входа**. Telegram и PWA не должны иметь два разных агента или две разные памяти.

---

## 1. Принципы

1. **Channel-agnostic ядро.** Telegram, PWA и голос нормализуются в одно событие `user_message` + контекст `(tenant, user, chat, channel)`.
2. **BYOK и провайдер-агностичность.** Пользователь подключает своего провайдера/ключ; ключи не попадают в браузер и не логируются.
3. **Push-to-talk сначала, realtime потом.** MVP голоса - запись → STT → агент → TTS. Realtime WebRTC/WebSocket - отдельный этап.
4. **Действия - только через approvals/capabilities.** Агент не выполняет опасные операции без явного разрешения и аудита.
5. **Durable state.** Ходы, инструменты и доставка сообщений проходят через события/очередь; падение процесса не теряет диалог.
6. **Single-tenant сейчас, multi-tenant в модели данных сразу.** `tenant_id`/`user_id` присутствуют с первого дня; физическая изоляция - per-client volume/DB.
7. **PWA не обещает фон.** Постоянный микрофон/wake-word - только native-обёртка; PWA - установка, чат, push-to-talk, push-уведомления.

---

## 2. Высокоуровневая схема

```mermaid
flowchart TB
  subgraph Clients["Клиенты"]
    TG["Telegram Bot\n(long polling/webhook)"]
    PWA["PWA «Гриша-Секретарь»\nчат + push-to-talk + push"]
    MINI["Telegram Mini App\nПульт + виджеты"]
    EXT["Внешние клиенты / API"]
  end

  subgraph Edge["Edge: Caddy / HTTPS"]
    CADDY["Reverse proxy\nTLS, /api, /app, /mini, /widgets"]
  end

  subgraph API["apps/api - Hono BFF"]
    AUTH["Auth\nTelegram initData / PWA session / pairing"]
    CHAT["Chat & Voice API\nSSE/WS, upload audio"]
    CTRL["Control API\nнастройки, виджеты, approvals"]
    PROVIDERS["Provider API\nBYOK, test connection, quotas"]
  end

  subgraph Core["Agent Kernel / Worker"]
    ORCH["Conversation Orchestrator\nturn state machine, routing, budgets"]
    QUEUE["Durable Queue / Outbox\nuser_message, model_call, tool_call, reply"]
    PROV["Provider Gateway\nadapters + model roles + fallback"]
    TOOLS["Tool Runtime\nMCP / OpenAPI / native tools"]
    APPROVE["Approval Gate\ncapabilities, confirmations, audit"]
    SCHED["Scheduler / Triggers\ncron, reminders, events"]
    MEM["Memory & RAG\nSQLite FTS / vectors, summaries"]
    VOICE["Voice Pipeline\nSTT → agent → TTS; later Realtime"]
  end

  subgraph Integrations["Интеграции"]
    TGBOT["Telegram Bot API"]
    CAL["Calendar / Email OAuth"]
    MCP["MCP / OpenAPI servers"]
    FILES["Files / object storage"]
  end

  subgraph Data["Данные (per tenant)"]
    CONFIG["config + provider keys (encrypted)\nmini-settings"]
    DB["SQLite / Postgres\nusers, conversations, messages,\nmemories, tasks, approvals, events"]
    WDB["widgets.sqlite"]
    BLOB["Audio / files / exports"]
  end

  TG --> TGBOT --> ORCH
  PWA --> CADDY --> API
  MINI --> CADDY --> API
  EXT --> CADDY --> API
  API --> AUTH
  API --> CHAT --> QUEUE --> ORCH
  API --> CTRL --> WDB
  API --> PROVIDERS --> CONFIG
  ORCH --> PROV
  ORCH --> TOOLS --> MCP
  ORCH --> APPROVE
  ORCH --> MEM --> DB
  ORCH --> QUEUE
  QUEUE --> TG
  QUEUE --> PWA
  SCHED --> QUEUE
  VOICE --> ORCH
  API --> VOICE
  MEM --> FILES
  ORCH --> CAL
  ORCH --> DB
  API --> DB
  API --> BLOB
```

---

## 3. Компоненты и ответственность

### 3.1. Клиенты

**Telegram Bot (`apps/agent/.pi/extensions/telegram-bot`)**
- Принимает updates, проверяет доступ (owner/allowlist/роль).
- Нормализует сообщения, голосовые, фото, документы.
- Отправляет ответы, файлы, кнопки Mini App, виджеты.
- Команды: `/pult`, `/app`, `/tasks`, `/remind`, `/cancel`, `/status`.
- Не содержит бизнес-логики агента: только адаптер канала.

**PWA «Гриша-Секретарь» (`apps/secretary`, новый)**
- React + Vite (или аналог) + manifest + service worker + Web Push.
- Экраны: чат, голос (push-to-talk / история голосовых), задачи/напоминания, память, настройки провайдера, входящие approvals, профиль.
- Установка на телефон/десктоп; offline-оболочка; SSE/WebSocket для стрима ответа.
- Авторизация: одноразовый pairing-код из Telegram (`/app` → код) или Telegram Login/OAuth; сессия в HttpOnly cookie.
- В браузер не попадают API-ключи провайдеров.

**Telegram Mini App (`apps/mini-app`)**
- Остаётся «Пультом» владельца и страницей виджетов.
- Может открывать чат/голос PWA через deep-link, но не дублирует весь секретарь.

### 3.2. API / BFF (`apps/api`)

- Hono-приложение; единая точка HTTPS.
- Группы маршрутов:
  - `/api/app/auth/*` - pairing, сессии PWA, logout;
  - `/api/app/chat/*` - conversations, messages, send, stream (SSE/WS);
  - `/api/app/voice/*` - upload/transcribe, TTS, realtime session token;
  - `/api/app/providers/*` - BYOK, проверка подключения, модели, лимиты;
  - `/api/app/tasks/*` - задачи, напоминания, календарь;
  - `/api/mini/*` - существующий owner-only Пульт;
  - `/api/widgets/*` - существующие виджеты;
  - `/api/control/*`, `/api/events/*` - существующие control-plane/события.
- Не запускает тяжёлый агентский цикл в HTTP-запросе: принимает команду, пишет в durable queue/outbox, отдаёт события клиенту.

### 3.3. Agent Kernel / Worker

- Один на tenant (может работать в процессе бота или отдельным worker-контейнером).
- Состав:
  - **Conversation Orchestrator** - turn state machine, выбор модели/бюджета, сборка контекста, вызовы инструментов, финализация;
  - **Provider Gateway** - провайдеры, роли моделей, стриминг, fallback, usage/cost;
  - **Tool Runtime** - существующие native tools + MCP/OpenAPI;
  - **Approval Gate** - capabilities, подтверждения, привязка approval к действию, аудит;
  - **Scheduler / Triggers** - cron, напоминания, события календаря/интеграций;
  - **Memory & RAG** - факты, предпочтения, решения, саммари, FTS/вектор;
  - **Voice Pipeline** - STT/TTS и (позже) realtime-сессии.
- Использует существующие подсистемы Griha: `orchestration`, `approvals`, `learning`, `memory`, `reports`, `widgets`.

### 3.4. Provider Gateway (BYOK)

```text
ProviderConfig {
  id, tenantId, userId,
  provider: openai | anthropic | gemini | deepseek | openai_compatible | ollama,
  baseUrl?, model, apiKeyEncrypted, roles: { fast?, main, reasoning?, vision?, realtime? },
  limits: { rpm, dailyTokens, monthlyCost? },
  enabled, createdAt, updatedAt
}
```

- API-ключи шифруются мастер-ключом сервера (KMS/age/env; в v1 - отдельный файл на volume, не в БД в открытом виде).
- Адаптеры приводят провайдеров к единому интерфейсу `chat.stream()`, `embeddings()`, `transcribe()`, `tts()`, `realtime.session()`.
- Роли моделей:
  - `fast` - короткий чат, роутинг, классификация, простые ответы;
  - `main` - обычные задачи;
  - `reasoning` - сложные задачи/анализ;
  - `vision` - OCR/изображения;
  - `realtime` - голосовые сессии (опционально).
- BYOK-режим: ключ пользователя; платформенный режим: ключ тенанта/оператора.
- Обязательные проверки: `test connection`, маскирование ключа в логах, лимиты и failover.

### 3.5. Голос

**MVP - push-to-talk (батч):**
```text
PWA: MediaRecorder (Opus/WebM)
  → POST /api/app/voice/transcribe (multipart)
  → STT adapter (@griha/stt / Whisper / cloud)
  → user_message in conversation
  → Agent Kernel
  → streaming text + TTS chunks
  → PWA: <audio> playback
```
- Целевая задержка: 1-2 с после окончания речи для коротких команд.
- Потоковые partial-транскрипты - если STT поддерживает.
- Аудио хранится ограниченно (retention policy), по умолчанию - не хранить дольше N дней.

**v2 - realtime:**
- WebRTC (рекомендуется для браузера/мобильных) или WebSocket.
- Сервер выдаёт клиенту **ephemeral token** или проксирует аудио; постоянный API-ключ на клиент не попадает.
- VAD, barge-in (перебивание), отмена текущего TTS, контекстное сжатие длинных сессий.
- Провайдеры: OpenAI Realtime / Gemini Live / собственный pipeline STT→LLM→TTS.

### 3.6. Память и контекст
- Разделение: `global user memory` (предпочтения, профиль), `chat memory` (решения/договорённости), `task/reminder state`, `summary` длинных диалогов.
- Хранение: одна SQLite-база (`secretary.sqlite`) с FTS5/LIKE; векторная память не используется.
- Извлечение: только релевантные фрагменты; обязательные лимиты токенов; периодическая суммаризация.
- Приватность: per-user/per-tenant фильтрация, удаление/экспорт, аудит доступа.

### 3.7. Инструменты и интеграции
- **MCP** - основной протокол внешних инструментов; плюс OpenAPI-коннекторы.
- **Native tools** - существующие инструменты Griha (expenses, reports, timesheet, Telegram send, widgets, files).
- **Календарь/почта** - OAuth-коннекторы (Google/Microsoft); события и напоминания.
- **Telegram** - доставка ответов/уведомлений, Mini App-ссылки, виджеты.
- **Web Push** - уведомления PWA (на iOS - только для установленного на Home Screen PWA).
- **Capabilities/approvals** - каждый tool имеет требуемую capability; опасные действия требуют подтверждения.

### 3.8. Хранилище и изоляция

**Сейчас (single-tenant, self-hosted):**
- Общий volume `/data` (или `~/.grish-ai`):
  - `config.json`, `mini-settings.json`;
  - `telegram.sqlite`, `group-memory.sqlite`, `approvals.sqlite`, `moderation.sqlite`, `handoffs.sqlite`, `widgets.sqlite`;
  - `skill-proposals/`, exports, audio/files.
- `tenant_id`/`user_id` в новых таблицах; существующие таблицы мигрируются с owner-контекстом.

**Целевое (multi-tenant SaaS):**
- Postgres (users, tenants, conversations, messages, tasks, approvals, provider configs, audit);
- Redis/очередь для turn events и SSE/WS fan-out (или Postgres LISTEN/NOTIFY);
- S3-совместимое хранилище для аудио/файлов;
- один worker на tenant или пул воркеров с арендой очереди;
- отдельный контейнер/volume на клиента (как в текущем Fleet-направлении) как «выделенный» тариф.

---

## 4. Потоки

### 4.1. Текст из Telegram
```text
Telegram update → Bot adapter → check access/rules → enqueue user_message
→ Orchestrator: route model, load context/memory, tools
→ Provider Gateway (stream) → tool calls (approvals if needed)
→ final answer → Telegram send + persist conversation → audit/metrics
```

### 4.2. Текст из PWA
```text
PWA → POST /api/app/chat/conversations/:id/messages → enqueue turn
→ SSE/WS stream: token deltas, tool status, final, errors
→ history in DB; same conversation can continue in Telegram (channel-agnostic)
```

### 4.3. Голос PWA (MVP)
```text
Hold mic → record → release → upload audio → STT
→ enqueue user_message(audio транскрипт) → agent stream
→ TTS stream/audio URL → playback; при необходимости — approval-кнопки в UI
```

### 4.4. Виджет в группу (уже есть)
```text
Agent tool (mini_widget_create/send) → widgets.sqlite + launch token
→ Telegram message (web_app в личке / URL-кнопка в группе)
→ получатель открывает PWA/Mini App → /api/widgets/auth (Telegram initData)
→ access check (owner / launch token / membership) → календарь/таблица/действия
```

### 4.5. Напоминание/триггер
```text
Scheduler/внешний webhook → enqueue event → Orchestrator
→ при необходимости уведомление в Telegram и/или Web Push PWA
```

---

## 5. Авторизация и доступ

- **Telegram bot:** allowlist/owner/роль из конфига и `ChatRegistry`.
- **Telegram Mini App:** `initData` HMAC + owner/allowlist; сессия owner-only.
- **PWA:** одноразовый pairing-код, сгенерированный ботом в личке (`/app` → код), обмен на HttpOnly session cookie; альтернатива - Telegram Login/OAuth. Код короткоживущий, одноразовый.
- **Multi-user:** роли `owner/admin/member`, capabilities на инструменты, tenant isolation.
- **Provider keys:** только server-side encrypted; в клиент отдаётся только маска и результат `test connection`.
- **Group widgets:** launch token + optional/required membership check; sensitive data - fail-closed.

---

## 6. Развёртывание

### Один сервер / self-hosted (старт)
```text
Caddy (TLS, 443)
  ├─ /app/*        → статика PWA (apps/secretary/dist)
  ├─ /mini/*, /    → Пульт/виджеты (apps/mini-app/dist)
  ├─ /api/*        → griha-api (Hono)
  └─ /widgets/*    → griha-api
griha-agent (bot + worker) ── общий volume /data ── griha-api
STT/TTS: внешние API или локальный сервис (опционально)
```

- `griha-api` и `griha-agent` могут быть отдельными systemd/Quadlet-юнитами, как сейчас.
- На старте общий `/data`; для очереди PWA→агент использовать SQLite outbox или внутренний HTTP/Unix-socket к агенту.
- Прокси/VPN: для Telegram и провайдеров моделей - отдельные маршруты/переменные; healthy-check.
- PWA и Telegram обязаны работать при недоступном одном из каналов.

### SaaS / несколько клиентов
- Caddy/LB → API gateway → tenants.
- Postgres + Redis + S3; per-tenant worker или shared worker pool с lease.
- Отдельный volume/DB на клиента для «выделенного» тарифа; BYOK-ключи шифруются per-tenant.
- Наблюдаемость: latency turn, first token, STT/TTS, tool calls, approval latency, cost/turn.

---

## 7. Этапы реализации

### Этап 0. Фундамент (без нового UI)
- Provider Gateway + BYOK-хранилище + тест подключения.
- Доменные модели: `tenant`, `user`, `conversation`, `message`, `provider_config`, `task`, `reminder`.
- Durable turn queue (outbox) и события для стрима.

### Этап 1. PWA-чат
- `apps/secretary`: React + Vite + manifest + service worker.
- Pairing-код через Telegram-бота; сессия PWA.
- Текстовый чат со стримингом (SSE), история, выбор провайдера/модели.
- Единая история с Telegram (один conversation store).

### Этап 2. Голос MVP
- Push-to-talk: запись Opus → STT → агент → TTS.
- Голосовые сообщения в Telegram и PWA.
- Индикация «слушаю/думаю/говорю», отмена, повтор.

### Этап 3. Секретарь
- Задачи, напоминания, календарь, ежедневная сводка.
- Web Push (установленная PWA) + Telegram-уведомления.
- MCP/OpenAPI-инструменты, approvals, память/RAG.

### Этап 4. Realtime и масштаб
- WebRTC/WebSocket realtime-голос, VAD, barge-in, ephemeral tokens.
- Multi-tenant Postgres/Redis/S3, роли, лимиты, биллинг.
- Native-обёртка (Capacitor/React Native) только при необходимости фона/wake-word.

---

## 8. Что переиспользуем из текущего репозитория
- `apps/api` - Hono, control-plane, Mini App API, widgets API, auth-паттерны.
- `apps/agent` - Telegram bot, orchestration, approvals, memory, learning, reports, widgets, STT-интеграция.
- `apps/mini-app` - shadcn-стиль, PWA-оболочка/UI-компоненты, виджет-рендерер.
- `packages/widgets` - schema/repo/access виджетов.
- `apps/agent/src/runtime/providers` - адаптеры провайдеров и fallback.
- `packages/shared-types`, `@griha/config`, `@griha/stt`, render-tools.

## 9. Открытые решения
1. PWA-фронтенд: React+Vite vs Next.js; рекомендуется React+Vite (статика за Caddy, без SSR) + Workbox.
2. Очередь turn-событий для v1: SQLite outbox vs внутренний HTTP/WS к worker; рекомендуется outbox/события, как в durable orchestration.
3. STT/TTS в MVP: облачные API (проще, качественнее) или локальные (приватнее, дороже по CPU); рекомендуется гибрид: провайдер по умолчанию + локальный fallback.
4. Мультитенантность: сразу SaaS или сначала self-hosted; модель данных делать tenant-aware сразу.
5. Realtime-провайдер: OpenAI Realtime / Gemini Live / собственный STT+LLM+TTS; выбирать после MVP push-to-talk.
