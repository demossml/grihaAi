# Техническое задание: Griha AI / «Гриша-Секретарь» (3.0)

**Версия:** 1.0
**Дата:** 2026-12-19
**Проект:** `grihaAi`
**Статус:** действующее ТЗ / базовая спецификация продукта и кодовой базы

> Документ фиксирует **100% текущего состояния** (что уже реализовано в коде), **100% требований** (что должно быть) и **технологические решения** (что уже выбрано, что предлагается внедрить). Технические детали подтверждаются исходниками в репозитории и документами в `docs/`.

---

## 1. Миссия и продуктовая цель

### 1.1 Миссия
Сделать **персонального AI-секретаря Гришу**, с которым можно общаться текстом и голосом как с ChatGPT/GPT, который:

- работает в Telegram и в устанавливаемом PWA-приложении;
- помнит пользователя и контекст без раздувания токенов;
- выполняет задачи, напоминания, отчёты, табели, виджеты и действия через инструменты;
- безопасно работает с подтверждениями и правами;
- использует DeepSeek-first / BYOK-провайдеров;
- разворачивается на собственном сервере клиента;
- имеет инженерное качество уровня T3 Code: durable-очередь, events, approvals, capabilities, аудит, тесты, восстановление.

### 1.2 Продуктовые цели
1. **Один агент — несколько каналов:** Telegram-бот, PWA `/app/`, Пульт Mini App `/`, виджеты.
2. **Экономный диалог:** короткий контекст, быстрые ответы, прозрачный расход токенов.
3. **Голосовой режим:** push-to-talk + короткий голосовой ответ, позже — realtime.
4. **Секретарь, а не чат-игрушка:** задачи, напоминания, память, календарь/отчёты, документы, виджеты.
5. **Надёжность:** очередь, восстановление после рестартов, approvals, аудит, лимиты.
6. **Self-hosted / BYOK:** данные и ключи на сервере клиента; DeepSeek по умолчанию.
7. **Готовность к SaaS:** tenant-aware модель данных и путь к Postgres/Redis/S3.

### 1.3 Не-цели текущего этапа
- Полный feature parity с T3 Code по coding-функциям (worktrees, terminal, diff, PR) — только опциональный отдельный skill.
- Полноценная native-оболочка iOS/Android — только при необходимости фона/wake-word.
- Замена 6.7 Coffee и его данных — Гриша работает рядом на том же домене/в отдельных путях.
- Realtime speech-to-speech как обязательный режим — только за флагом и при наличии аудио-провайдера.

---

## 2. Пользователи, роли и каналы

### 2.1 Роли
| Роль | Назначение | Capabilities (базово) |
|---|---|---|
| `owner` | Владелец инсталляции | `*` (все права) |
| `admin` | Администратор | chat, voice, tasks, memory, providers, widgets, notifications, approvals, jobs, remote.control, audit.read, usage.read |
| `member` | Участник (будущий multi-user) | chat, voice, tasks, memory.read, widgets.read, notifications.read, jobs.read/write, usage.read |
| `viewer` | Только чтение/наблюдение | chat, memory.read, voice.read, notifications.read |

Права проверяются на сервере (capability middleware), а также на уровне инструментов и approvals. Права могут только сужаться (permission-mode ceiling).

### 2.2 Режимы разрешений (permission modes)
| Режим | Поведение |
|---|---|
| `readonly` | Запрещены write-инструменты и любые изменения |
| `strict` | Рискованные действия требуют approval |
| `default` | Обычные действия разрешены, high-risk требует approval |
| `auto_safe` | Автоматически разрешены safe/low/medium, high-risk требует approval |

Политика: `toolApprovalDecision(mode, risk)` в `packages/secretary-core/src/mode-limit.ts`.

### 2.3 Каналы
1. **Telegram-бот** (`@griha_ai_bot`): личка, группы, команды, файлы, голос, Mini App, виджеты.
2. **Пульт Mini App** (`/`, `/mini/`, `/pult/`): owner-only управление Гришей.
3. **PWA «Гриша-Секретарь»** (`/app/`): чат, голос, задачи, память, провайдеры, approvals, виджеты, фоновые задачи, настройки.
4. **Публичные виджеты** (`/api/widgets/*`): страницы виджетов для участников групп.
5. **API/интеграции:** control plane, peers, MCP, внешние инструменты.

---

## 3. Термины

- **Turn** — один ход обработки сообщения пользователя (durable состояние `queued → running → waiting_approval/completed/failed/cancelled`).
- **Conversation** — диалог (thread) с историей сообщений.
- **Dialogue mode** — `chat` (экономный диалог без инструментов), `agent` (секретарь с инструментами), `auto` (детерминированный выбор).
- **Widget** — интерактивная страница Mini App (метрики, таблица, календарь, табы, действия), открываемая из Telegram.
- **Provider** — подключение LLM-провайдера (DeepSeek/OpenAI-compatible/mock) с зашифрованным API-ключом.
- **Approval** — запрос подтверждения опасного действия, привязанный к canonical action hash.
- **Capability** — право на действие/маршрут.
- **Tenant** — изолированный владелец данных (сейчас по умолчанию один `default`).
- **BYOK** — bring your own key: пользователь хранит свой API-ключ в зашифрованном виде.

---

## 4. Архитектура

### 4.1 Логическая схема
```text
Telegram (личка/группы)
   │
   ├─ Telegram Bot (apps/agent, grammy + pi.dev runtime + extensions)
   │        │
   │        ├─ tools / MCP / skills / memory / approvals / learning
   │        ├─ PDF/Excel/OCR/timesheet/widgets tools
   │        └─ shared SQLite files (/data/.grish-ai)
   │
   └─ Mini App / PWA
            │
Caddy (HTTPS, домен mini.67coffee.ru)
   ├─ /app/           → apps/secretary (PWA, static)
   ├─ /, /mini, /pult → apps/mini-app (Пульт owner-only)
   ├─ /api/app/*      → apps/api (Secretary app API)
   ├─ /api/widgets/*  → apps/api (публичные виджеты)
   ├─ /api/mini/*     → apps/api (owner-only Пульт API)
   └─ /api/*          → apps/api (control/auth/peers/MCP/settings)
                         │
                         ├─ @griha/secretary-data (SQLite)
                         ├─ @griha/providers (BYOK/LLM)
                         └─ TurnWorker (очередь/SSE/approvals/jobs)
```

### 4.2 Компоненты и границы
| Компонент | Путь | Ответственность | Статус |
|---|---|---|---|
| Agent/Telegram runtime | `apps/agent` | Telegram-бот, pi.dev-агент, расширения, инструменты, память, обучение, отчёты | Реализовано, legacy-ядро |
| API/BFF | `apps/api` | Hono API, `/api/app`, `/api/mini`, `/api/widgets`, control/peers/auth/MCP, static PWA | Реализовано |
| PWA «Гриша-Секретарь» | `apps/secretary` | Текст/голос/задачи/память/провайдеры/approvals/jobs/widgets/settings | Реализовано (vanilla TS, v0.1) |
| Пульт Mini App | `apps/mini-app` | Owner-панель управления Гришей | Реализовано |
| Widget core | `packages/widgets` | Схема, шаблоны, SQLite, access policy | Реализовано |
| Secretary core | `packages/secretary-core` | Типы, роли, capabilities, permission modes, canonical JSON/hash | Реализовано |
| Secretary data | `packages/secretary-data` | SQLite-репозитории: users, sessions, conversations, turns, providers, tasks, reminders, memory, approvals, jobs, notifications, usage, voice | Реализовано |
| Provider gateway | `packages/providers` | BYOK AES-256-GCM, OpenAI-compatible/DeepSeek, mock, model catalog/capabilities, URL policy, timeout | Реализовано |
| TTS gateway | `packages/tts` | Интерфейс TTS + mock/OpenAI-compatible adapter | Интерфейс готов, реальный провайдер не подключён |
| STT | `packages/stt` | Локальный STT-адаптер (Python/whisper-подобный) | Реализовано legacy, требует настройки |
| Render/report tools | `packages/render-*`, `apps/render-cli` | PDF/JSON-render отчёты, CLI | Реализовано |
| Observability | `packages/observability`, `apps/obs-cli` | Метрики/наблюдаемость | Реализовано |
| Deploy | `deploy/*` | systemd/Quadlet/backup/update-safe/env example | Реализовано, требует проверки на сервере |

### 4.3 Потоки данных

**Telegram-сообщение:**
```text
update → проверка ACL/чата → session context → агент (pi.dev)
→ provider/model routing → tools/approvals/memory → ответ в чат
→ сохранение истории/аудита
```

**PWA-чат:**
```text
PWA → POST /api/app/chat/:id/messages (Idempotency-Key, dialogueMode)
→ запись user message + turn в SQLite
→ TurnWorker (в API-процессе или отдельно)
→ provider stream → turn_events (turn.started, message.delta, tool.*, approval.*, done)
→ SSE /api/app/chat/turns/:id/stream → PWA
```

**Голос (MVP):**
```text
PWA push-to-talk → Web Speech API (или MediaRecorder + /voice/transcribe)
→ текст в composer / авто-отправка в chat mode
→ SSE-ответ → предложения → speechSynthesis (или /voice/tts)
→ barge-in: новая запись останавливает TTS/стрим
```

**Виджет в группе:**
```text
агент создаёт widget (template/document)
→ /api/mini/widgets/:id/send → сообщение с web_app (личка) или URL-кнопкой (группа)
→ launch token + access policy (strict/token)
→ /api/widgets/auth (Telegram initData) → GET /api/widgets/:id
→ PWA/Mini App renderer (календарь/таблица/действия)
```

---

## 5. Что реализовано (текущее состояние)

### 5.1 Telegram-бот и агентное ядро (`apps/agent`)
Реализовано:
- `@earendil-works/pi-*` 1.10.0 runtime, long polling, proxy support (`https-proxy-agent`).
- Команды бота: `/pult`, `/app`, `/dashboard`, `/approvals`, `/receipts`, `/settings`, `/diagnose`, `/visibility`, `/pair` и базовые команды; `/app` создаёт одноразовый pairing-код для PWA (только owner в личке).
- Групповая логика: ACL, статусы чатов, правила, пресеты, видимость, упоминания, модерация (privacy/risk), участники.
- Память: `runtime/memory` (SQLite, RAG/поиск, summary), обучение/learning pipeline, skill proposals, handoffs.
- Инструменты и расширения: множество `.pi/extensions/*`: core-agent, telegram-bot, telegram-mini-app, telegram-mini-widgets, telegram-widget-send, documents, excel-export, coffee-timesheet, cleaning, reminders, cron, approvals, governance, security, user-rules, chat-setup и др.
- Отчёты: PDF-шаблоны (`render-tools`, `@json-render/react-pdf`), Excel (`exceljs`), табель 6.7 Coffee (`coffee_timesheet_pdf`), PPTX, OCR/PDF (`pdfjs-dist`).
- Провайдеры: существующий `runtime/providers` (pi/http adapters, registry, quota-store) + общий `@griha/providers`.
- Оркестрация: `runtime/orchestration` (queue-store, effect-worker, event-sink, orchestrator) — база для durable-очереди.
- Proactive/notifications: `runtime/proactive`, `runtime/notifications/policy`, `services/reminders`.
- MCP runtime: `runtime/mcp` (реестр/клиент), skills: `packages/skills`, skill-инструменты.
- Наблюдаемость/аудит: `@griha/observability`, governance/audit.

Ограничения:
- Реальный BotFather/секреты Telegram и деплой на сервере не входят в текущую локальную проверку.
- Множество legacy-расширений; единый assistant-kernel для Telegram/PWA находится в переходном состоянии (часть Telegram-логики ещё в `apps/agent`).

### 5.2 Пульт Mini App (`apps/mini-app`)
Реализовано:
- Owner-only Telegram initData auth (HMAC от bot token, `auth_date`, `signature` учитывается корректно).
- Экраны: главная/обзор, группы, чат/детали группы, правила, память, аналитика, входящие (approvals/moderation/learning/handoffs), ещё, интеграции, настройки/диагностика/аудит, правила пользователя, симулятор.
- Управление чатами: пресеты, настройки, правила (CRUD), memory actions, inbox decisions, undo, assistant settings, integrations state, diagnostics, audit.
- Виджеты: список/создание/удаление/отправка, валидация, просмотр; встроенный календарный и табличный renderer (timesheet).
- Мобильная адаптация layout, shadcn-style CSS, root/mount `/`, `/mini`, `/pult`.
- `mini-settings.json` для части расширенных настроек и аудит-события; ACL/owner.

Ограничения:
- Часть расширенных настроек mini-settings не влияет на runtime (описано в документации); интеграции — metadata/состояние, без реальных OAuth-подключений.
- Модерация в Mini App сохраняет решения, но live-исполнение зависит от Telegram-исполнителя/агента.

### 5.3 Виджеты (`packages/widgets`, `/api/widgets`, `/api/mini/widgets`, агентские tools)
Реализовано:
- Строгая JSON-схема `schemaVersion: 1`: блоки `heading`, `text`, `metrics`, `table`, `bars`, `callout`, `divider`, `calendar`, `tabs`; actions (`ack`, `approve`, `deny`, `confirm_receipt`, `skip`, `timesheet.approve`).
- Валидация лимитов (размер, блоки, строки, колонки, строки/URL и т.д.), запрет произвольного HTML/JS.
- Шаблоны: `timesheet` (календарь Apple-style + вкладка «Таблица»), `finance`, `approvals`, `tasks`, `report`, `custom`.
- SQLite `widgets.sqlite`: widgets, versions?/messages, events, access tokens, action results; TTL/expiry, revoke, refresh.
- Доступ: `owner`, `chat` (strict membership по умолчанию; `token` — явный fallback), `users`; launch tokens; `getChatMember` при наличии bot token/сети; owner bypass.
- Публичный API: `POST /api/widgets/auth`, `GET /api/widgets/:id`, `POST /api/widgets/:id/refresh`, `POST /api/widgets/:id/actions/:actionId`.
- Owner API: `/api/mini/widgets` CRUD/validate/send; отправка в личку web_app-кнопкой, в группу — URL-кнопкой `t.me/...?...startapp=...`.
- Агентские tools: `mini_widget_create/send/update/list/revoke/delete`, `telegram-mini-app` bridge; шаблон табеля; календарный renderer в PWA/Mini App.

Ограничения:
- Реальная проверка `getChatMember` требует доступа API-процесса к Telegram API (proxy/VPN/токен); без него strict-режим fail-closed.
- Live data providers и edit sent messages — контракт `refreshHandler`/hooks есть, production-провайдеры подключаются отдельно.
- Actions по умолчанию фиксируются/выполняются через injectable handler; внешние side effects (6.7 Coffee и т.п.) требуют адаптера.

### 5.4 PWA «Гриша-Секретарь» (`apps/secretary`)
Реализовано:
- Vanilla TypeScript + CSS, сборка `tsc` + copy-assets; manifest, service worker (cache shell + push/notification handlers), иконки 192/512, installable PWA.
- Экраны: вход/authentication, чат, задачи, память, провайдеры, виджеты, подтверждения, фоновые задачи, «Ещё», настройки.
- Авторизация: pairing-код из Telegram `/app` → `/api/app/auth/pair/claim`, HttpOnly session cookie; dev-login/pair-request только при dev-режиме и loopback/dev-token; logout отзывает серверные сессии.
- T3-style mobile thread: AppBar, скрытие bottomnav в чате, прокручиваемая лента, нижний composer dock, auto-grow textarea до 6 строк, send/stop, mic, вложения (placeholder), модель/статус, Enter/Shift+Enter/IME, visualViewport/safe-area, scroll-to-bottom, copy/speak, tool/activity/approval cards.
- Чат: conversations, SSE streaming (`turn.started`, `message.delta`, `tool.*`, `approval.required/resolved`, `steer.queued/consumed`, `done`), cancel, queue/steer API, dev worker tick.
- Голос: push-to-talk; Web Speech API при наличии; fallback MediaRecorder → `/api/app/voice/transcribe`; TTS через `speechSynthesis` / серверный `/tts`; запись/таймер/транскрипция; авто-отправка в режиме «Диалог»; barge-in.
- Задачи/напоминания: CRUD, snooze, отображение, создание через чат (tools `task_create/list`, `reminder_create`).
- Память: список/поиск/создание/удаление; top-K в контексте.
- Провайдеры: BYOK-форма (kind, baseUrl, models, apiKey), тест, активация, удаление; ключ не возвращается; модель/каталог.
- Approvals: список, approve/reject, permission mode; в ленте — карточки.
- Виджеты: список, создание, открытие/просмотр, удаление.
- Фоновые задачи: digest, reminder_dispatch, subagent, noop; создание/список/отмена; результаты.
- Настройки: профиль/часовой пояс, permission mode, usage breakdown, дневной лимит токенов, тема, установка PWA, выход.
- Экономный диалог: переключатель режима `Авто / Диалог / Секретарь` в composer; в `chat` — быстрый профиль, без tools, короткие ответы; в `agent` — JIT tools; `auto` — эвристика.

Ограничения/tech debt:
- PWA написан на vanilla TS, не React/Vite (план React+Vite не реализован).
- Web Push: sender `web-push` с VAPID реализован (`apps/api/src/app/notifications/dispatcher.ts`); без `GRIHA_VAPID_PUBLIC_KEY/PRIVATE_KEY` push выключен (degraded fallback на Telegram).
- Серверный STT/TTS не подключён по умолчанию (DeepSeek не даёт аудио API); адаптеры `@griha/stt`/`@griha/tts` и `scripts/voice-smoke.sh` готовы; браузерный Web Speech/MediaRecorder — fallback (обновлено 2026-12-19, R-17).
- Вложения реализованы: текст/PDF извлекаются, изображения уходят в DeepSeek Vision (`deepseek-flash`) с кэшем и лимитом байт на ход (обновлено 2026-12-19, R-21).
- Реальные Telegram/HTTPS/мобильные проверки — на инженере.

### 5.5 API `/api/app/*` и доменные сервисы (`apps/api`, `@griha/secretary-*`)
Реализовано:
- `POST /api/app/auth/pair/claim`, `/auth/pair/request` (dev/guarded), `/auth/dev-login` (dev/guarded), `/auth/logout`, `GET /auth/sessions`, `GET/PATCH /me`.
- `GET /api/app/meta`, `GET /api/app/usage`, `GET /api/app/audit`, `POST /api/app/dev/tick`, `/dev/reminders/dispatch` (dev/capability).
- Providers: CRUD `/api/app/providers`, `GET /providers/catalog`, `POST /:id/test`, `/:id/activate`.
- Chat: conversations CRUD, messages, queue, turns, steer, cancel, SSE stream.
- Tasks/reminders CRUD + snooze; memory CRUD/search; widgets CRUD; approvals list/decide; jobs list/create/get/cancel; push subscriptions/vapid/notifications; voice transcribe/tts/assets.
- Capability middleware: route→capability table; per-route audit denials; permission modes; approval actionHash/consume; expiry/negative tests.
- Rate limiting: auth, chat messages/steer, stream requests + per-user active SSE limit, voice upload/TTS, generic fallback; voice daily bytes quota.
- Readiness `/ready`: config, DB `quick_check`, master key, storage writable, worker started and fresh heartbeat (if auto-start), queue lag, provider configuration.
- Deps upgrade: `@earendil-works/pi-*` 1.10.0, overrides; `npm audit --omit=dev`: 0 critical/high, 8 moderate (на 2026-12-19).
- Local tests: core 4, data 4, providers 9, API 69, agent 2032; PWA E2E (headless Chrome) сценарии чата/режима/настроек/voice.

### 5.6 Провайдеры, BYOK, модели
Реализовано:
- `packages/providers`: `ProviderError`, `ChatRequest/ChatChunk`, `ProviderAdapter`, `OpenAICompatibleAdapter` (SSE, tool_calls, usage, error classification), `MockProviderAdapter`, model roles (`fast/main/reasoning/vision/realtime`), `resolveModel`.
- `crypto.ts`: AES-256-GCM, master key (32 bytes base64), AAD `tenant:user:provider`, `generateMasterKey/parseMasterKey/encryptSecret/decryptSecret`.
- `capabilities.ts`: честные capabilities/descriptors провайдеров; `model-catalog.ts`: bundled catalog + defaults/reconciliation; `url-policy.ts`: https-only/private-block/allowlist/Ollama-local flag, `redirect: manual`.
- ProviderService: create/update/list/delete/test/activate, encryption; env `DEEPSEEK_API_KEY` fallback только owner/admin или `GRIHA_SHARED_PROVIDER=1`; devMode mock fallback.
- Worker: tool-call loop, timeouts (total/idle), AbortController при cancel, heartbeat lease, `chat` uses fast role/maxTokens 300, `agent` main/600; approvals pause/resume.
- Usage: `provider_usage` поля mode/context/summary/memory/tool-schema/cache-hit; daily budget check; `/api/app/usage`.

### 5.7 Экономный диалог (реализовано в main на 2026-12-19)
Реализовано:
- `apps/api/src/app/turns/context-builder.ts`: `ContextBudget`, `chooseDialogueMode`, `extractiveSummary`, `buildDialogueContext`, `estimateTokens`.
- Budget default: static prefix ~, recent messages, summary, top-K memory (words query + char budget), user message, maxOutput (chat 300/agent 600).
- `chat` — без tools; `agent` — JIT subset (max 2) по ключевым словам; `auto` — эвристика.
- `dialogue_state` таблица, `turns.mode`, usage fields; summary extraction после 12+ сообщений; `daily_token_budget` в user_settings; budget enforcement в worker.
- PWA: mode chip, авто-отправка после STT в chat mode, TTS по предложениям, barge-in, usage card + дневной лимит в настройках.
- Тесты `economy.test.ts` и обновлённые API/PWA проверки.

### 5.8 T3 Code-паттерны и аудит
Реализовано/добавлено:
- canonicalize JSON + SHA-256 actionHash;
- permission-mode ceilings/narrowing;
- route capability middleware;
- SSE hardening (`retry`, `no-store/null`, heartbeat, budget);
- durable `turn_steering`, queue/steer/interrupt;
- approvals store/API + PWA;
- background jobs/subagent + PWA;
- `/ready`, `deploy/update-safe.sh`;
- `THIRD_PARTY_NOTICES.md` с MIT T3 Code;
- аудит F-01…F-12: все 12 исправлений внесены, регрессионные тесты добавлены (см. `docs/AUDIT-REPORT-GRIHA.md`, `docs/audit-fix-plans/`).

---

## 6. Что не реализовано / частично / требует внешних ресурсов

| Область | Статус | Что нужно |
|---|---|---|
| Telegram production | BLOCKED | BotFather Main Mini App URL, bot token, owner IDs, `/app`/`/pult`, Caddy/HTTPS, проверка на телефоне |
| Домен/HTTPS | BLOCKED | `mini.67coffee.ru` → `griha-api`, TLS, DNS/Caddy; инженер |
| Реальный DeepSeek | PARTIAL | API-ключ; live latency/usage; ключ через PWA/env |
| STT/TTS | PARTIAL | Web Speech/MediaRecorder fallback; серверные адаптеры готовы, провайдер/локальные модели не подключены |
| Embeddings/RAG | REMOVED | векторная память удалена: память в одном SQLite (`secretary.sqlite`) через FTS5/LIKE + importance/recency; `@griha/embeddings`, `sqlite-vec`, `memory_embeddings` не используются |
| Web Push | PARTIAL | subscriptions/VAPID endpoint/Service Worker + sender `web-push` (R-28); нужны VAPID-ключи (`GRIHA_VAPID_PUBLIC_KEY/PRIVATE_KEY`) |
| Уведомления/напоминания | PARTIAL | dispatch (Telegram + Web Push, per-channel retry, таймауты, fan-out участникам чата) реализован; нужны bot token/VAPID на сервере |
| Календарь/почта/CRM | NOT IMPLEMENTED | OAuth-провайдеры/коннекторы (есть Noop providers) |
| Multi-tenant/SaaS | PARTIAL | tenant_id/роли есть; Postgres/Redis/S3, quotas/billing, изоляция вложений не внедрены |
| Billing | NOT IMPLEMENTED | платёжный провайдер, тарифы, лимиты |
| Linked environments | PARTIAL | peers API/токены/OAuth/PKCE; PWA-экран/relay — нет |
| MCP UI/интеграции | PARTIAL | MCP runtime в агенте; PWA-каталог/настройки — нет |
| ACP/coding sandbox | NOT IMPLEMENTED (опционально) | отдельный skill, worktrees/diff/PR/sandbox |
| Native iOS/Android | NOT IMPLEMENTED (опционально) | Capacitor/React Native/wake-word/фон |
| Реальные video/realtime voice | NOT IMPLEMENTED (опционально) | OpenAI Realtime/Gemini Live/локальный стек + платный трафик |
| React/Vite PWA | NOT IMPLEMENTED | сейчас vanilla TS; миграция — по мере роста UI |
| Production load/chaos | NOT VERIFIED | k6/autocannon, 10-50 SSE/чатов, backup/restore, VPN failover |

---

## 7. Функциональные требования (что должно быть)

Приоритеты: **P0** — обязательно для рабочего запуска; **P1** — полноценный секретарь; **P2** — масштаб/SaaS/опции.

### 7.1 Авторизация и доступ (P0)
- **FR-AUTH-1:** Telegram Mini App авторизуется через `initData` с проверкой HMAC, `auth_date`, `signature`.
- **FR-AUTH-2:** PWA входит по одноразовому pairing-коду из `/app` (TTL, одноразовость, hash в БД) и получает HttpOnly/SameSite/Secure cookie.
- **FR-AUTH-3:** Logout отзывает серверные сессии; `/auth/sessions` показывает активные; сессии истекают/отзываются.
- **FR-AUTH-4:** Dev-login/pair-request недоступны в production; при dev-режиме — только loopback или dev-token; `NODE_ENV=production` + dev запрещён.
- **FR-AUTH-5:** Все `/api/app/*` маршруты требуют сессию, кроме `/meta` и `/auth/pair/claim`; capability-проверка на маршрутах; отказы в audit.
- **FR-AUTH-6:** Чужие conversation/task/reminder/memory/widget/approval/job/provider недоступны (IDOR-защита), tenant isolation.
- **FR-AUTH-7:** Никаких секретов/API-ключей в ответах/логах/URL.

### 7.2 Telegram-бот (P0)
- **FR-TG-1:** Long polling/устойчивость к сетевым сбоям, ретраи, лимиты Telegram.
- **FR-TG-2:** Команды `/pult`, `/app`, `/settings`, `/diagnose`, `/visibility`, `/pair`, `/dashboard`, `/approvals`, `/receipts` (по фичам).
- **FR-TG-3:** Личка и группы: ACL, статусы чата, правила, пресеты, упоминания, модерация, память, workspace.
- **FR-TG-4:** Приём/обработка текста, фото/OCR, документов/PDF, Excel/PPTX, голоса (STT), отправка файлов/отчётов.
- **FR-TG-5:** `/app` выдаёт owner-код для PWA в личке; `/pult` отправляет web_app в личке и URL-кнопку в группе.
- **FR-TG-6:** Групповые виджеты: отправка в чат, доступ участников по launch token/membership, revoke/expiry.
- **FR-TG-7:** Напоминания/уведомления доставляются в Telegram (P1 — dispatcher).
- **FR-TG-8:** Никаких ложных обещаний: PDF/табель/отчёт — только реальные данные/инструменты.

### 7.3 Пульт Mini App (P0/P1)
- **FR-PULT-1:** Owner-only вход, обзор, чаты, чат-детали, настройки/пресеты, правила, память, inbox, аналитика, виджеты, интеграции, диагностика, аудит.
- **FR-PULT-2:** Симулятор политики чата соответствует фактическому `ChatPolicyEngine` (дефолты/правила).
- **FR-PULT-3:** Настройки ассистента и mini-settings отражаются в runtime или явно помечены как metadata.
- **FR-PULT-4:** Виджеты: список/создание/редактирование/удаление/отправить; календарь/таблица читаемы на телефоне.
- **FR-PULT-5:** PWA/Mini App mobile: без горизонтального скролла, читаемые кнопки 44px, safe-area.

### 7.4 PWA «Гриша-Секретарь» (P0/P1)
- **FR-PWA-1:** Устанавливаемая PWA (manifest, SW, icons, standalone) на `/app/`; offline shell; cache обновляется по версии.
- **FR-PWA-2:** T3-style mobile thread: AppBar, лента, нижний composer, mic/send/stop, auto-grow, IME/safe-area, скролл-кнопка, карточки tool/approval.
- **FR-PWA-3:** Chat: отправка с Idempotency-Key, SSE streaming/resume/cancel, отображение ошибок/статусов; история сохраняется.
- **FR-PWA-4:** Задачи/напоминания: CRUD, snooze, due/nextRun, статусы, часовой пояс.
- **FR-PWA-5:** Память: поиск/добавление/удаление; изоляция; top-K в контексте.
- **FR-PWA-6:** Провайдеры: BYOK форма, test/activate/delete, каталог, никаких ключей в браузере после отправки.
- **FR-PWA-7:** Approvals: список, approve/reject, permission modes, аудит.
- **FR-PWA-8:** Фоновые задачи: создать/список/результат/отмена.
- **FR-PWA-9:** Виджеты: список/открытие/просмотр/удаление.
- **FR-PWA-10:** Голос: push-to-talk; браузерный STT/TTS fallback; серверные адаптеры; запись/таймер/ошибки; barge-in.
- **FR-PWA-11:** Настройки: профиль/TZ, тема, usage breakdown, дневной лимит, logout, install prompt.
- **FR-PWA-12:** Экономный режим: переключатель Авто/Диалог/Секретарь, отображение режима, авто-отправка голоса в chat.

### 7.5 Диалог и агентное ядро (P0/P1)
- **FR-AGENT-1:** Единый turn-контур для Telegram/PWA/voice; durable статусы, lease, recovery.
- **FR-AGENT-2:** Tool loop с лимитом итераций; tool results не раздувают контекст; JIT tools.
- **FR-AGENT-3:** `chat` без инструментов, короткий ответ, дешёвая/быстрая модель; `agent` — инструменты/действия; `auto` — правила.
- **FR-AGENT-4:** Контекст: system prefix, summary, recent messages, top-K memory, бюджет; prompt caching стабильного префикса.
- **FR-AGENT-5:** Ошибки провайдера классифицируются; timeout/idle; cancel прерывает; transient retry/acknowledge.
- **FR-AGENT-6:** Usage записывается по каждому вызову; дневной лимит; понятная ошибка при превышении.
- **FR-AGENT-7:** Approvals: риск-политика, action hash, пауза turn, resume после decision, consume один раз, expiry.
- **FR-AGENT-8:** Scheduling/напоминания/фоновые jobs; subagent только с capability.

### 7.6 Провайдеры и модели (P0/P1)
- **FR-PROV-1:** Единый gateway для DeepSeek/OpenAI-compatible/mock; OpenAI-compatible `baseUrl` + `/chat/completions`.
- **FR-PROV-2:** BYOK AES-256-GCM, master key из env/файла 0600; ключ не возвращается; ротация ключа (P1).
- **FR-PROV-3:** Роли моделей fast/main/reasoning/vision/realtime; default для DeepSeek; capability matrix/catalog.
- **FR-PROV-4:** SSRF-защита URL: https-only по умолчанию, запрет private/loopback/link-local/metadata, allowlist, `redirect: manual`; Ollama local — явный флаг.
- **FR-PROV-5:** Error classes (`usage_limit/auth/context_overflow/transient/unknown`), retry policy, honest capabilities.
- **FR-PROV-6:** Реальные STT/TTS/embeddings — отдельные адаптеры; DeepSeek не используется для аудио/эмбеддингов.

### 7.7 Память, задачи, напоминания (P1)
- **FR-MEM-1:** Память хранится по tenant/user/kind/importance; CRUD/search; retention/удаление.
- **FR-MEM-2:** Секреты/токены не попадают в память; PII-политика.
- **FR-TASK-1:** Задачи (title/details/due/priority/status) и напоминания (once/rrule, schedule, timezone, nextRun, snooze).
- **FR-TASK-2:** Напоминания диспетчеризуются с идемпотентностью; доставка в Telegram/Web Push после настройки.
- **FR-NOTIF-1:** Уведомления дедуплицируются, имеют статус/attempts; тихие часы/приоритеты (P1).
- **FR-CAL-1 (P2):** Календарь/почта OAuth-коннекторы, синхронизация событий/писем.

### 7.8 Виджеты (P1)
- **FR-WGT-1:** Строгая схема/валидация/лимиты; шаблоны; календарь+таблица для табеля.
- **FR-WGT-2:** Owner API + public API + access policy (`owner/chat/users`, strict/token), TTL/revoke, launch tokens.
- **FR-WGT-3:** Отправка в личку (web_app) и группу (URL/t.me), участники открывают с Telegram initData.
- **FR-WGT-4:** Actions с permission+idempotency+audit; внешние side effects — через handler/интеграцию.
- **FR-WGT-5:** Live refresh/update и редактирование отправленных сообщений (P1/P2).
- **FR-WGT-6:** XSS-safe renderer (schema-only, без HTML/JS).

### 7.9 Инфраструктура, эксплуатация, security (P0/P1)
- **FR-OPS-1:** `/health`, `/ready` (config, DB quick_check, master key, storage, worker + heartbeat, queue, provider), статус 200/503.
- **FR-OPS-2:** Backup SQLite/JSON перед обновлением; restore; update-safe с проверкой ready и rollback-командой.
- **FR-OPS-3:** Env-документация и разделение dev/prod; Caddy TLS; proxy для API/Telegram при необходимости.
- **FR-OPS-4:** Rate limiting auth/chat/voice/SSE/widgets; voice daily quota; лимиты размеров.
- **FR-OPS-5:** Audit events по auth/provider/approval/job/action/turn failures; без секретов.
- **FR-OPS-6:** Metrics/SLO (latency, errors, queue lag, SSE, tokens/cost), структурные логи.
- **FR-SEC-1:** Capability enforcement на всех новых маршрутах; отсутствие IDOR/CSRF; cookie Secure/HttpOnly/SameSite.
- **FR-SEC-2:** Зависимости без critical/high (регулярный `npm audit`), третьи лицензии фиксируются.
- **FR-SEC-3:** SSRF, path traversal, XSS, prompt injection, approval bypass — тесты и ревью.

### 7.10 Multi-tenant/SaaS (P2)
- **FR-SAAS-1:** tenant_id во всех таблицах; отдельные DB/volume или RLS в Postgres.
- **FR-SAAS-2:** регистрация/аккаунты, роли, лимиты/квоты, usage-метрики, биллинг (Stripe/ЮKassa), DPA/удаление данных.
- **FR-SAAS-3:** Per-tenant provider keys, изоляция файлов/аудио/векторов; аудит доступа.
- **FR-SAAS-4:** Горизонтальная очередь (Postgres/Redis/pg-boss), object storage (S3/MinIO), Prometheus/Grafana.

---

## 8. Нефункциональные требования

### 8.1 Производительность и стоимость
| Метрика | Цель |
|---|---|
| Средний входной контекст `chat` | ≤ 2k токенов |
| Ответ `chat` (голос) | 1-3 предложения, ≤ 300 выходных токенов |
| Первый токен ответа (нормальная сеть) | ≤ 2-3 с |
| Первый звук TTS после окончания речи | ≤ 1.5-2 с |
| API p95 (обычные чтения) | ≤ 300-500 мс локально |
| SSE heartbeat | ≤ 20-30 с |
| Лимит активных SSE на пользователя | 5 (настраиваемо) |
| Voice upload | ≤ 25 МБ/файл, ≤ 50 МБ/сутки по умолчанию |
| Prompt caching | стабильный system/tools-префикс; замер `cacheHitTokens` при поддержке провайдера |
| Дневной лимит токенов | настраиваемый, 0 = без лимита; при превышении — понятная ошибка |

### 8.2 Надёжность
- Durable-turn: сообщение не теряется при рестарте; lease/heartbeat; requeue stale; идемпотентность по ключу.
- SQLite WAL, `busy_timeout`, `quick_check`; backup/restore; safe update/rollback.
- Ошибки провайдера/сети не роняют процесс; cancel/timeout; graceful errors.
- Мобильный клиент переживает обрыв SSE (EventSource/afterSeq/Last-Event-ID).

### 8.3 Безопасность и приватность
- Ключи провайдеров зашифрованы; master key не в клиенте; dev-режим запрещён в production.
- All API authorization server-side; capabilities; approval binding; rate limiting.
- Логи/аудит без секретов и лишнего PII; retention; delete user data (P1).
- Dependency audit и минимальная поверхность; Caddy/TLS; proxy fail-closed для sensitive.
- Prompt injection: внешний контент не исполняет actions без approvals; capabilities на tools.

### 8.4 Совместимость и UX
- Мобильные ширины 320-430px: без горизонтального скролла; touch ≥44px; safe-area; IME.
- PWA installable (manifest/SW/icons), theme light/dark.
- Telegram Mini App owner auth и PWA cookie auth не смешиваются.
- Accessibility: контраст, focus, aria-label у icon-кнопок; поддержка клавиатуры в PWA.

### 8.5 Сопровождаемость
- TypeScript strict, typecheck/lint/build; node:test + tsx; фикстуры/CI; документация в `docs/`.
- Feature flags и обратная совместимость; миграции SQLite additive; откат.
- Один агентный kernel для каналов; избегать дублирования логики.

---

## 9. Технологии: решения и что внедрять

### 9.1 Уже выбрано и используется
| Слой | Технология | Где/как |
|---|---|---|
| Runtime | Node.js 26, npm 11, TypeScript 7, ES modules | Все `apps/*`, `packages/*` |
| Монорепо | npm workspaces + Turborepo | `package.json`, `turbo` |
| API | Hono 4 + `@hono/node-server` | `apps/api` |
| Telegram | grammy 1.46, long polling, proxy `https-proxy-agent` | `apps/agent` |
| Agent runtime | `@earendil-works/pi-*` 1.10.0, extensions | `apps/agent/.pi/extensions` |
| БД | SQLite (`better-sqlite3`), WAL, FTS5/LIKE; без `sqlite-vec` | `packages/secretary-data`, legacy DB |
| Валидация | Zod 4 | API/маршруты/схемы |
| Tool schemas | TypeBox 1.3 | pi extensions |
| Провайдеры | OpenAI-compatible/DeepSeek HTTP API, SSE | `packages/providers`, `runtime/providers` |
| Крипто | Node crypto AES-256-GCM, HMAC-SHA256, SHA-256 | `@griha/providers`, auth |
| PWA | Vanilla TS + CSS, manifest, Service Worker, Web Speech/MediaRecorder | `apps/secretary` |
| Mini App | Vanilla TS + shadcn-style CSS | `apps/mini-app` |
| Отчёты | `@json-render/react-pdf`, `pdfjs-dist`, `exceljs`, `pptxgenjs`, React 19 для PDF | `packages/render-*`, `apps/agent` |
| Тесты | `node:test` + `tsx`; headless Chrome CDP для UI | `tests`, `src/*.test.ts` |
| Деплой | systemd/Quadlet, Caddy, bash backup/update scripts | `deploy/*` |
| Наблюдаемость | `@griha/observability` + audit/usage таблицы | packages/apps |

### 9.2 Осознанные ограничения выбора
- **DeepSeek-first:** DeepSeek API — LLM (chat/reasoning/tools/vision через `deepseek-flash` с image_url); **нет STT/TTS/embeddings/realtime audio**. Для голоса нужен браузерный Web Speech/MediaRecorder или локальный/внешний STT/TTS; для embeddings — локальный/OpenAI-compatible провайдер; для realtime — отдельный аудио-провайдер.
- **SQLite-first:** один инстанс/небольшая нагрузка; для SaaS/горизонтального масштабирования нужен Postgres/Redis/S3.
- **Vanilla PWA:** быстро и без тяжёлых зависимостей; при росте UI — миграция на React+Vite (см. 9.3).
- **T3 Code:** берём паттерны/малые pure-модули (MIT), не переносим Effect/Orchestrator/ChatView целиком.
- **Caddy/systemd:** текущий целевой деплой на Mac mini/VPS; контейнерный Quadlet-контур есть, но требует проверки.

### 9.3 Что нужно начать использовать (рекомендуемые технологии)
| Направление | Технология/инструмент | Зачем/когда |
|---|---|---|
| Масштабируемая БД | PostgreSQL + `pgvector` (или SQLite до SaaS) | multi-tenant, конкурентность, поиск embeddings; после MVP |
| Очередь/кэш | Redis + BullMQ/pg-boss (или durable SQLite до порога) | фоновые jobs, rate limit, SSE-координация; при росте/нескольких процессах |
| Файлы/аудио | S3-совместимое хранилище (MinIO/облако) | голос, вложения, бэкапы; SaaS/рост |
| Push | `web-push` + VAPID-ключи, Service Worker push | реальная доставка Web Push (сейчас только subscriptions/endpoint) |
| Голос | локальный Whisper/whisper.cpp или STT-провайдер; Piper/TTS-провайдер | серверный STT/TTS по умолчанию; DeepSeek аудио не даёт |
| Embeddings/RAG | локальная embedding-модель или OpenAI-compatible embeddings + pgvector | семантическая память; FTS остаётся fallback |
| Realtime voice | OpenAI Realtime/Gemini Live/WebRTC/WS | только за флагом после push-to-talk MVP |
| PWA UI | React 19 + Vite + Tailwind/shadcn/ui (при росте) | сложные компоненты/состояние; сейчас vanilla TS достаточен для v0.1 |
| E2E | Playwright (в CI) | стабильные мобильные сценарии PWA/Telegram; CDP оставить для быстрых проверок |
| API-контракты | OpenAPI/JSON Schema генерация + typed client | единый контракт PWA/Telegram/интеграций |
| Наблюдаемость | Prometheus/Grafana + OpenTelemetry/структурные логи | SLO/алерты latency/errors/tokens/queue |
| Секреты | KMS/Vault/age или Docker secrets | master key/API-ключи при SaaS; сейчас env/файл 0600 |
| CI/CD | GitHub Actions: typecheck/lint/build/test/audit | обязательные проверки PR; сейчас локальные прогоны |
| Биллинг | Stripe/ЮKassa + meters (tokens/voice/jobs) | SaaS-тарифы; P2 |
| Контейнеры | Podman/Quadlet/Docker Compose + healthchecks | воспроизводимый deploy; текущие systemd/Quadlet скрипты требуют staging-проверки |

---

## 10. Данные и хранилище

### 10.1 Файлы данных (по умолчанию в `getConfigDir()` / `~/.grish-ai` или `GRISH_AI_HOME`)
- `config.json` — provider/model/apiKey (legacy), ownerUserId, ACL, Telegram token (существующая конфигурация).
- `secretary.sqlite` — новая модель PWA/секретаря (tenant/user/session/conversation/message/turn/events/provider/task/reminder/memory/approval/job/notification/usage/voice/audit).
- `widgets.sqlite` — виджеты/сообщения/события/токены/результаты действий.
- `telegram.sqlite`, `group-memory.sqlite`, `moderation.sqlite`, `approvals.sqlite`, `handoffs.sqlite`, `memory.sqlite` и др. legacy-модули (см. код/документацию).
- `master.key` — автоматически сгенерированный master key (0600), если не задан `GRIHA_MASTER_KEY`.
- `voice/` — аудио-ассеты (voice_assets) с TTL/лимитом.
- `mini-settings.json` — расширенные настройки Mini App (часть — metadata).
- `backup/` (по deploy-скриптам) — снапшоты перед обновлением.

### 10.2 Ключевые таблицы `secretary.sqlite`
- `tenants`, `users` (role, telegram_id, timezone, display_name), `pair_codes`, `sessions`.
- `conversations`, `messages`, `turns` (channel, status, idempotency, mode, lease, worker, attempts), `turn_events` (seq/type/payload), `turn_steering`, `turn_pending_tools`, `dialogue_state`.
- `provider_configs` (encrypted api key, models/limits/enabled), `provider_usage` (tokens/cost/mode/breakdown).
- `tasks`, `reminders`, `memory_items` (+ index/FTS/поиск), `notifications`, `push_subscriptions`.
- `app_approvals` (action_hash/risk/expiry/status/decider), `background_jobs` (kind/lease/result).
- `voice_assets`, `audit_events`, `user_settings` (permission_mode, daily_token_budget).

### 10.3 Требования к данным
- Additive SQLite migrations; `CREATE TABLE IF NOT EXISTS`; backup перед обновлением; `quick_check` в `/ready`.
- Tenant/user scoping в каждом запросе; индексы по tenant/user/status/created_at; WAL; busy_timeout.
- Retention: голосовые ассеты/уведомления/логи — настраиваемый TTL; PII-удаление (P1).
- Для SaaS: Postgres с `tenant_id`/RLS, object storage, шифрование полей/бэкапов, миграция SQLite→Postgres.

---

## 11. API и контракты (сводка)

### 11.1 PWA API `/api/app/*`
- Auth: `POST /auth/pair/claim`, `POST /auth/pair/request` (dev/guarded), `POST /auth/dev-login` (dev/guarded), `GET /auth/sessions`, `POST /auth/logout`.
- Profile/meta/usage: `GET/PATCH /me` (displayName/timezone/permissionMode/dailyTokenBudget), `GET /meta`, `GET /usage`, `GET /audit`.
- Providers: `GET/POST /providers`, `GET /providers/catalog`, `PATCH/DELETE /providers/:id`, `POST /providers/:id/test|activate`.
- Chat: `GET/POST /chat`, `GET /chat/:id/messages`, `GET /chat/:id/queue`, `POST /chat/:id/messages` (Idempotency-Key, `dialogueMode`), `GET /chat/turns/:turnId`, `POST /chat/turns/:turnId/steer|cancel`, `GET /chat/turns/:turnId/stream` (SSE).
- Tasks/reminders: CRUD `/tasks`, `/reminders`, `POST /reminders/:id/snooze`.
- Memory: `GET/POST /memory`, `PATCH/DELETE /memory/:id`.
- Widgets: `GET/POST /widgets`, `GET/DELETE /widgets/:id`.
- Approvals: `GET /approvals`, `POST /approvals/:id/decide`.
- Jobs: `GET/POST /jobs`, `GET /jobs/:id`, `POST /jobs/:id/cancel`.
- Voice: `POST /voice/transcribe` (multipart audio), `POST /voice/tts`, `GET /voice/assets/:id`.
- Push/notifications: `GET /push/vapid-public-key`, `POST/GET /push/subscriptions`, `DELETE /push/subscriptions/:id`, `GET /notifications`.
- Dev (devMode + capability `system.dev`): `POST /dev/tick`, `/dev/reminders/dispatch`.

SSE events: `turn.queued`, `turn.started`, `message.delta`, `message.completed`, `tool.started`, `tool.finished`, `approval.required`, `approval.resolved`, `steer.queued`, `steer.consumed`, `turn.resumed`, `turn.failed`, `done`, `refresh`.
SSE headers: `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-store, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`, `retry: 2000`, heartbeat ~20s, event id = seq.

### 11.2 Публичные виджеты `/api/widgets/*`
- `POST /auth` (Telegram initData любого пользователя → widget session token), `GET /:id` (launch token + access), `POST /:id/refresh`, `POST /:id/actions/:actionId` (idempotency, permission).
- Access: owner; users allowlist; chat — `membership: strict` (по умолчанию, нужен подтверждённый member) или `token` (явный fallback). Launch token — дополнительный секрет, не единственная защита при strict.

### 11.3 Пульт `/api/mini/*` (owner-only)
- Auth: `POST /auth/telegram`; профиль `/me`, `/meta`, `/overview`.
- Chats: `/chats`, `/chats/:chatId`, settings/preset/preview/simulate/rules.
- Inbox/approvals/moderation/learning/handoffs, memory, insights, assistant settings, widgets (CRUD/validate/send), integrations, diagnostics, audit.

### 11.4 Legacy/control API
- `/api/auth/*`, `/api/control/*`, `/api/settings/*`, `/api/events/*`, `/api/mcp/*`, `/api/admin/*`, `/api/peers/*`, `/health`, `/transcribe`, `/panel`, OAuth/PKCE/peers (см. `apps/api/src/routes`).

---

## 12. Конфигурация, деплой, эксплуатация

### 12.1 Основные env
| Переменная | Назначение |
|---|---|
| `GRISH_AI_HOME` | Каталог данных (по умолчанию `~/.grish-ai` / `/data/.grish-ai`) |
| `GRISH_AI_SECRETARY_DB` | Путь к `secretary.sqlite` |
| `GRIHA_SECRETARY_PWA=1` | Включает `/api/app` и `/app` статику (по умолчанию выключено) |
| `GRIHA_SECRETARY_WORKER=1` | Авто-старт TurnWorker (без него turn не обрабатываются, кроме dev tick) |
| `GRIHA_WORKER_HEARTBEAT_MS` / `GRIHA_WORKER_HEARTBEAT_MAX_MS` | Интервал heartbeat worker и допустимый возраст для `/ready` (defaults 5000/30000 ms) |
| `GRIHA_SECRETARY_DEV=1` + `GRIHA_SECRETARY_DEV_TOKEN` | Dev endpoints; запрещён при `NODE_ENV=production`; вне loopback нужен token |
| `GRIHA_APP_URL` | Публичный URL PWA (например `https://mini.67coffee.ru/app`) |
| `GRIHA_MASTER_KEY` | Base64 32-byte ключ AES-256-GCM; иначе файл `master.key` (0600) |
| `GRIHA_MINI_OWNER_IDS`, `config.ownerUserId` | Owner(s) для `/app`-кода/PWA |
| `DEEPSEEK_API_KEY` | Платформенный ключ (только owner/admin или при `GRIHA_SHARED_PROVIDER=1`) |
| `DEEPSEEK_BASE_URL` | Base URL DeepSeek (default `https://api.deepseek.com`) |
| `GRIHA_PROVIDER_ALLOW_HTTP/ALLOW_PRIVATE/ALLOWED_HOSTS` | Политика URL провайдеров; `GRIHA_OLLAMA_ALLOW_LOCAL=1` для локальной Ollama |
| `GRIHA_PROVIDER_TIMEOUT_MS` / `GRIHA_PROVIDER_IDLE_TIMEOUT_MS` | Таймауты LLM (total/idle) |
| `GRIHA_APP_MAX_SSE_PER_USER` | Лимит активных SSE (default 5) |
| `GRIHA_VOICE_DAILY_BYTES`, `GRIHA_VOICE_DIR` | Голосовые лимиты/пути |
| `GRIHA_SECRETARY_REALTIME=1` | Включает живой WebSocket-диалог `/api/app/voice/live` (16 kHz PCM16, VAD, streaming STT, TTS) |
| `GRIHA_STT_STREAM_SCRIPT`, `GRIHA_STT_MODEL`, `GRIHA_STT_LANGUAGE` (default `ru`), `GRIHA_STT_INITIAL_PROMPT`, `GRIHA_STT_BEAM_SIZE`, `GRIHA_STT_PYTHON` | Long-lived faster-whisper bridge для живого голоса (`apps/agent/scripts/stt_stream.py`); partial использует последние 8 секунд, final - полный буфер |
| `GRIHA_LIVE_MAX_SESSIONS_PER_USER`, `GRIHA_LIVE_ALLOWED_ORIGINS`, `GRIHA_LIVE_FILLER_TEXT`, `GRIHA_LIVE_TTS=0`, `GRIHA_LIVE_FILLER_TTS=0` | Лимиты/настройки живого голоса |
| `GRIHA_STT_PROVIDER=mock/local/openai_compatible`, `GRIHA_STT_BASE_URL`, `GRIHA_STT_API_KEY`, `GRIHA_STT_MODEL`, `GRIHA_STT_LANGUAGE` (default `ru`, `auto` для автоопределения), `GRIHA_STT_INITIAL_PROMPT`, `GRIHA_STT_BEAM_SIZE`, `GRIHA_STT_VAD_FILTER`, `GRIHA_STT_TIMEOUT_MS`, `GRIHA_STT_SCRIPT`, `GRIHA_STT_PYTHON` | Серверный STT: OpenAI-compatible `/audio/transcriptions`, локальный faster-whisper или mock; по умолчанию русский язык и доменный prompt для точности; base URL проходит SSRF-политику |
| `GRIHA_TTS_PROVIDER=mock/local/openai_compatible`, `GRIHA_TTS_BASE_URL`, `GRIHA_TTS_API_KEY`, `GRIHA_TTS_MODEL`, `GRIHA_TTS_VOICE`, `GRIHA_TTS_TIMEOUT_MS`, `GRIHA_PIPER_BIN`, `GRIHA_PIPER_MODEL`, `GRIHA_PIPER_TIMEOUT_MS` | Серверный TTS: локальный Piper (WAV), OpenAI-compatible `/audio/speech` или mock; PWA использует серверный TTS при наличии и падает на `speechSynthesis` |
| ~~`GRIHA_OPEN_REGISTRATION`~~ | Удалено: вход только по одноразовому коду приглашения (создаёт только суперадмин через `/invite`) |
| `GRIHA_RETENTION_TURN_EVENTS_DAYS`, `GRIHA_RETENTION_AUDIT_DAYS`, `GRIHA_RETENTION_USAGE_DAYS`, `GRIHA_RETENTION_JOBS_DAYS`, `GRIHA_RETENTION_NOTIFICATIONS_DAYS` | Retention/compaction старых событий, аудита, usage, jobs и уведомлений (default 30/90/180/30/30 дней) |
| *(удалено)* `GRIHA_EMBEDDINGS_*` | Не используются: векторная память удалена, память работает через SQLite FTS5/LIKE |
| `GRIHA_VAPID_PUBLIC_KEY/PRIVATE_KEY`, `GRIHA_VAPID_SUBJECT` | VAPID для Web Push; `NotificationDispatcher` отправляет push в сохранённые подписки |
| `GRIHA_GOOGLE_CLIENT_ID`, `GRIHA_GOOGLE_CLIENT_SECRET`, `GRIHA_OAUTH_REDIRECT_BASE`, `GRIHA_OAUTH_MOCK=1` | OAuth-коннекторы календаря/почты (Google Calendar/Gmail) и mock-коннектор для dev/тестов |
| `GRIHA_MINI_APP_URL`, `GRIHA_MINI_APP_SHORT_NAME`, `GRIHA_BOT_USERNAME` | Ссылки Mini App/виджеты/`/pult`; Main Mini App в BotFather |
| `TELEGRAM_BOT_TOKEN` / `config.json` Telegram token | Токен бота (агент/API для widget membership) |
| `HTTPS_PROXY` / `https-proxy-agent` | Сеть Telegram/провайдеров; API-процессу нужен доступ для `getChatMember` при strict-виджетах |
| `NODE_ENV=production` | Запрет dev-режима, Secure cookies; обязателен для prod |

### 12.2 Деплой-топология
- **Сейчас/цель 1:** Caddy на `mini.67coffee.ru` → `griha-api` (порт 8787; проверить точный порт в deploy), статические `/app`, `/`, `/mini`, `/pult`; отдельный `griha-ai` процесс (бот+агент) с общим `/data`; systemd/Quadlet.
- **Caddy:** `/app/*` → PWA; `/api/app/*` → API; `/api/widgets/*`, `/api/mini/*`, `/api/*`, `/` → соответствующие сервисы/статика; HTTPS/TLS обязателен для PWA/SW/Push.
- **BotFather:** Main Mini App URL для `@griha_ai_bot` → `https://mini.67coffee.ru/` (Пульт) или согласованный путь; short name для group-ссылок; не переиспользовать 6.7 Coffee-настройки без явного решения.
- **Обновление:** `deploy/update-safe.sh` (snapshot → pull → install → build → restart → `/ready` smoke → backup/rollback); `deploy/backup-client.sh` + timer; проверить на staging.
- **Порты/прозрачность:** `GRIHA_APP_URL` для PWA; group widget ссылки зависят от `GRIHA_BOT_USERNAME`/short name; проверить Caddy/HTTPS/прокси.

### 12.3 Требования к production-запуску
- `GRIHA_SECRETARY_PWA=1`, `GRIHA_SECRETARY_WORKER=1`, `GRIHA_APP_URL`, owner, master key; `NODE_ENV=production`; dev-режим выключен.
- Caddy/HTTPS/домен проверены; `/app/` + assets (`/app/app.js`, `/app/styles.css`, `/app/sw.js`, `/app/manifest.webmanifest`, `/app/icons/icon-192.png`) → 200; `/api/app/meta` ok; `/ready` ready.
- BotFather Main Mini App, `/pult`, `/app` pairing, owner IDs; проверка в личке и группе с телефона.
- DeepSeek-ключ выдан через PWA или env; provider test success.
- STT/TTS: браузерный fallback доступен; серверный провайдер настроен при необходимости.
- Backup/restore rehearsal; `/ready`/health мониторинг; логи без секретов.

---

## 13. Безопасность и приватность (обязательные инварианты)

1. **Auth:** session cookie HttpOnly/Secure/SameSite в production; pairing code одноразовый/TTL/hash; logout revokes; dev endpoints недоступны публично; `initData` HMAC/`auth_date`/`signature`; capability enforcement на каждом маршруте.
2. **IDOR/tenant:** все запросы фильтруют tenant/user; чужие id → 404/403; тесты на членство/роли.
3. **Secrets:** API keys шифруются AES-256-GCM, master key не в git/логах/клиенте; `dev-token` не логируется; `.env`/config не коммитятся; `npm audit` без critical/high.
4. **SSRF:** provider baseUrl — https-only, блок private/loopback/link-local/metadata, allowlist, `redirect: manual`; Ollama local только явным флагом.
5. **XSS:** PWA/Mini App шаблоны экранируют значения; виджеты — только schema, без HTML/JS; CSP — добавить (P1).
6. **CSRF:** SameSite=Lax + origin-check для state-changing запросов (P1 усилить).
7. **Prompt injection/tools:** только allowlist инструментов; внешние данные помечаются как untrusted; опасные действия через approvals/capabilities; tool args redacted; actionHash; одноразовый consume.
8. **Rate limiting:** auth/chat/voice/SSE/widgets; лимиты размера; voice daily quota; защита от спама/DoS.
9. **Widgets:** strict membership по умолчанию; token-режим явный; launch tokens короткоживущие/привязаны к widget/chat; revoke/expiry; PII-виджеты только strict.
10. **Аудит/приватность:** audit events без PII/секретов; лог редиректов/ошибок без токенов; retention; backup защищён; удаление данных по запросу (P1).
11. **Зависимости:** фиксировать обновления, `npm audit`, лицензии (`THIRD_PARTY_NOTICES.md`), не тянуть непроверенные пакеты.
12. **Dev/prod:** `GRIHA_SECRETARY_DEV` запрещён в prod; тестовые данные не смешивать с prod; отдельные owner/бот для staging.

---

## 14. Тестирование и качество

### 14.1 Уровни
- **Unit:** `packages/secretary-core` (capabilities/mode/canonical/JSON hash), `@griha/secretary-data` (SQLite/миграции/очереди/аудит/память), `@griha/providers` (crypto, model roles, SSE, tool_calls, URL policy, timeout), widgets schema/access.
- **Integration:** API app-api (auth/pairing/logout/dev-guard/rate limits/providers/chat turn/SSE/voice/tasks/reminders/memory/widgets/approvals/jobs/usage/ready), widgets tests, mini-app tests, t3-baseline (capabilities/approvals/modes).
- **E2E:** headless Chrome против локального API: PWA login, T3 mobile thread, mode toggle, chat streaming, voice recording/stop, settings budget, widget calendar/table, approvals/jobs; плюс существующий Mini App E2E.
- **Regression:** `npm run typecheck`, `npm run lint`, `npm run build`, package/API/agent tests; `npm audit --omit=dev`; `npm ci --ignore-scripts` проверка lockfile.
- **Non-CI / manual:** Telegram BotFather `/app`/`/pult` pairing, group widget membership (strict token), mobile PWA install, HTTPS/SW/Web Push, real DeepSeek latency/cost, real STT/TTS, VPN/network faults, backup/restore on copy.

### 14.2 Последние подтверждённые результаты (2026-12-19, после Wave 0 + Wave 1)
- `npm run typecheck` — 37/37
- `npm run lint` — OK
- `npm run build` — 22/22
- `@griha/secretary-core` — 6/6
- `@griha/secretary-data` — 12/12
- `@griha/providers` — 16/16
- `@griha/api` — 174/174 (см. IMPLEMENTATION-REPORT-2026-12-19.md — точное число на момент отчёта)
- `@griha/agent` — 2032/2032 (полный набор в CI; точечные unit-тесты 2026-12-19 — 21/21)
- `npm audit --omit=dev` — 0 critical, 0 high, 9 moderate
- E2E Playwright — `BLOCKED` в sandbox (нет `libglib-2.0.so.0`), выполняется в CI (R-34).
- Подробности: `docs/audit/IMPLEMENTATION-REPORT-2026-12-19.md`.

### 14.3 Требования к новому коду
- TypeScript strict; никаких `any` без обоснования; Zod/TypeBox на границах; ошибки классифицированы.
- Тесты на поведенческие инварианты (не только снимки); граничные случаи (пустые значения, лимиты, ошибки сети, IDOR, rate limit, approvals, timeout/cancel).
- Feature flags; миграции additive; обратная совместимость legacy `/pult`/Telegram; документация/ROADMAP при изменении поведения.
- Не логировать секреты/PII; не коммитить `.env`/ключи/мастер-ключи.

---

## 15. Дорожная карта (осталось до полного продукта)

### P0 — закрыть запуск
- [ ] Production-конфиг и деплой: Caddy/HTTPS, `GRIHA_SECRETARY_PWA=1/WORKER=1`, `GRIHA_APP_URL`, owner, master key, `NODE_ENV=production`.
- [ ] BotFather Main Mini App, короткое имя, проверка `/pult` и `/app` на телефоне.
- [ ] DeepSeek-ключ/провайдер: живой тест, latency/usage.
- [ ] Проверка `/app/`, `/api/app/meta`, `/ready`, PWA install/SW/manifest/icons; endpoint `/app` assets.
- [ ] Backup/restore + update-safe rehearsal на копии; VPN/proxy failover.
- [ ] Тесты на реальном устройстве: чат, голос, задачи, память, approvals, view.

### P1 — полноценный секретарь
- [ ] Реальные Telegram/Web Push доставки уведомлений/напоминаний (dispatcher, VAPID, `web-push`).
- [ ] Серверный STT/TTS (локальный Whisper/Piper или внешний adapter), аудио-ассеты/TTL.
- [ ] Embeddings/RAG (локальный/OpenAI-compatible embeddings) и семантическая память.
- [ ] Live data providers для виджетов (6.7 Coffee/табель) и edit sent messages.
- [ ] Вложения в PWA, выбор модели/провайдера в composer, queue/steer UI, real approvals in chat.
- [ ] Календарь/почта OAuth-коннекторы, напоминания/повторения, timezone/DST.
- [ ] PWA UX: Web Push, push notifications, accessibility, error/offline states; миграция на React+Vite при необходимости.
- [ ] Production observability: метрики/SLO/алерты/audit retention.

### P2 — масштаб/SaaS/опции
- [ ] PostgreSQL + pgvector + Redis/BullMQ/pg-boss + S3/MinIO; миграция SQLite→Postgres.
- [ ] Multi-tenant: tenant_id/RLS, роли, квоты, usage/биллинг (Stripe/ЮKassa), tenant onboarding.
- [ ] Linked environments PWA UI/relay; MCP UI; skills management.
- [ ] Realtime voice (WebRTC/WS) за флагом; native wrapper (Capacitor/RN) при фоне/wake-word.
- [ ] ACP/coding sandbox/worktrees/diff/PR — отдельный опциональный skill; не влияет на секретаря.
- [ ] Fleet Manager (n2.md) — отдельный проект/контур, если появятся клиенты/инстансы.

---

## 16. Риски и открытые решения

### 16.1 Риски
- **Сеть/VPN:** Telegram/DeepSeek/STT/TTS могут быть недоступны; нужны ретраи, таймауты, health, failover прокси.
- **Секреты/деплой:** без инженера нельзя проверить BotFather/HTTPS/Telegram/провайдеров; dev-режим на публичном сервере даст owner takeover (уже закрыт guard/запрет prod).
- **STT/TTS/embeddings:** DeepSeek их не даёт (аудио/эмбеддинги); vision поддержан через `deepseek-flash` + image_url. Для голоса/семантики нужны локальные или внешние модели.
- **Токены/стоимость:** длинные таблицы/tool outputs/история могут раздуть prompt; обязательны бюджеты, JIT tools, summary, usage-лимиты.
- **Widget membership:** strict требует сетевого доступа API к Telegram; иначе fail-closed (виджеты не откроются) — осознанный tradeoff.
- **SQLite scaling:** блокировки/один файл при росте; до SaaS нужен Postgres/очередь.
- **Зависимости:** npm audit периодически находит новые уязвимости; нужен регулярный процесс и lockfile/CI.
- **Mobile WebView:** клавиатура/скролл/safe-area, особенно iOS Telegram WebView; нужны ручные проверки.

### 16.2 Открытые решения (нужны владельцу/инженеру)
1. **PWA framework:** оставить vanilla TS v1 или перейти на React+Vite? (рекомендация: оставить vanilla до стабилизации UX; мигрировать при росте компонентов).
2. **Push:** внедрять Web Push (`web-push`) сейчас или после Telegram-доставки? Нужны VAPID-ключи и HTTPS.
3. **STT/TTS:** локальные (whisper.cpp/Piper) или облачный провайдер? DeepSeek не подходит для аудио. Нужны модели/ключи/лимиты.
4. **Embeddings:** локальная модель или внешний OpenAI-compatible? Нужен выбор и хранение векторов.
5. **SaaS vs self-hosted:** когда включать Postgres/Redis/S3, биллинг, регистрацию.
6. **BotFather/Main Mini App:** какой URL (`/` Пульт или `/app` PWA?) для `@griha_ai_bot`; как сосуществовать с 6.7 Coffee.
7. **Календарь/почта:** какие OAuth-провайдеры и объём данных (P1/P2).
8. **Realtime voice/native:** готовность платить за realtime-аудио и делать native-обёртку.

---

## 17. Критерии приёмки / Definition of Done

### 17.1 Технические
- `npm run typecheck`, `npm run lint`, `npm run build`, все тесты пакетов/API/agent зелёные; `npm audit --omit=dev` без critical/high; lockfile воспроизводим (`npm ci`).
- `/ready` возвращает `ok:true, status:"ready"` с реальными проверками DB/storage/masterKey/worker.
- Auth/pairing/logout/sessions/IDOR/capability/rate-limit/approval/SSRF/SSE/timeout покрыты тестами.
- Миграции SQLite additive и переживают рестарт; backup/restore проверены.
- PWA собирается, устанавливается, работает на 320-430px, без горизонтального скролла; E2E покрывает чат/режимы/голос/настройки.

### 17.2 Продуктовые
- Владелец входит в PWA по `/app`-коду; видит чат, задачи, память, провайдеров, approvals, виджеты, jobs, usage.
- В Telegram работают `/pult`, `/app`, групповые сообщения/правила/виджеты; виджет открывается участником группы (strict/token по политике).
- Владелец задаёт задачу/напоминание/память/табель; агент использует реальные данные, не выдумывает; действия с high-risk требуют approval.
- `chat`-режим отвечает коротко/быстро без инструментов; `agent` выполняет действие; дневной лимит и usage отображаются.
- Голос: push-to-talk → текст → ответ → голос (browser fallback или настроенный STT/TTS), interrupt работает.
- Все секреты и внешние настройки — на сервере/инженере; в git/логах/клиенте ключей нет.

---

## 18. Приложения

### 18.1 Основные пути
- `apps/agent` — Telegram-бот/агент/расширения/legacy-инструменты.
- `apps/api` — Hono API: `src/app/*` (secretary), `src/routes/*` (app/mini/widgets/control/peers/auth/mcp/settings/panel), `src/index.ts`, `src/routes/app-static.ts`.
- `apps/secretary` — PWA: `src/app.ts`, `src/styles.css`, `public/manifest.webmanifest`, `public/sw.js`, `public/icons/*`.
- `apps/mini-app` — Пульт: `src/app.ts`, `src/api.ts`, `src/styles.css`.
- `packages/secretary-core` — типы/роли/capabilities/mode/canonical/hash.
- `packages/secretary-data` — `src/store.ts` + tests.
- `packages/providers` — crypto/openai-compatible/mock/registry/model-catalog/capabilities/url-policy + tests.
- `packages/tts` — TTS интерфейс/adapters.
- `packages/widgets` — schema/templates/repo/access + tests.
- `packages/stt` — STT adapter; `packages/render-*`, `packages/report-data`, `packages/skills`, `packages/observability`.
- `deploy/` — `griha-ai.service`, `griha@.container`, `griha-ai.env.example`, `backup-client.sh`, `griha-ai-backup.service/.timer`, `provision-client.sh`, `update-safe.sh`.
- `docs/` — архитектура, планы, аудит, тематические документы (полный индекс — в `docs/` и `README`).

### 18.2 Ключевые документы
- [ARCHITECTURE-SECRETARY.md](./ARCHITECTURE-SECRETARY.md) — архитектура секретаря/PWA.
- [SECRETARY-PWA.md](./SECRETARY-PWA.md) — PWA и запуск/ограничения.
- [MINI-APP.md](./MINI-APP.md), [MINI-APP-WIDGETS.md](./MINI-APP-WIDGETS.md) — Пульт и виджеты.
- [PLAN-ECONOMY-DIALOGUE.md](./PLAN-ECONOMY-DIALOGUE.md) — экономный диалог/голос.
- [PLAN-T3-MOBILE-COMPOSER.md](./PLAN-T3-MOBILE-COMPOSER.md), [IMPLEMENTATION-PLAN-T3-MOBILE-COMPOSER.md](./IMPLEMENTATION-PLAN-T3-MOBILE-COMPOSER.md) — T3 mobile chat UX.
- [AUDIT-PLAN-GRIHA.md](./AUDIT-PLAN-GRIHA.md), [AUDIT-REPORT-GRIHA.md](./AUDIT-REPORT-GRIHA.md), [audit-fix-plans/](./audit-fix-plans/) — аудит и планы исправлений.
- [t3-code-adaptation/](./t3-code-adaptation/) — разбор T3 Code и планы внедрения паттернов.
- [secretary-plan/](./secretary-plan/) — большие планы по 18 направлениям (провайдеры, данные, очередь, auth, API, kernel, PWA, голос, память, tools, задачи, уведомления, виджеты, deploy, security, testing, multi-tenant, roadmap).
- [ORCHESTRATION.md](./ORCHESTRATION.md), [SECURITY.md](./SECURITY.md), [OBSERVABILITY.md](./OBSERVABILITY.md), [RUNBOOK.md](./RUNBOOK.md), [SLO.md](./SLO.md), [SYSTEM_UPDATE.md](./SYSTEM_UPDATE.md), [TELEGRAM-ARCHITECTURE.md](./TELEGRAM-ARCHITECTURE.md), [SECRETARY.md](./SECRETARY.md) — профильные контракты/эксплуатация.

### 18.3 Быстрые команды
```bash
# проверки
npm run typecheck
npm run lint
npm run build
npm test -w @griha/secretary-core
npm test -w @griha/secretary-data
npm test -w @griha/providers
npm test -w @griha/api
npm test -w @griha/agent
npm run build -w @griha/secretary
npm audit --omit=dev

# локальный dev-запуск PWA (без Telegram-секретов)
# GRISH_AI_HOME=/tmp/griha GRIHA_SECRETARY_DEV=1 GRIHA_MINI_OWNER_IDS=<id> npm run ...   # devMode без PWA: режимы PWA и DEV взаимоисключающие
# POST /api/app/auth/dev-login (devMode, loopback/dev-token) -> cookie -> открыть /app/

# production (после инженера)
# GRIHA_SECRETARY_PWA=1 GRIHA_SECRETARY_WORKER=1 GRIHA_APP_URL=https://mini.67coffee.ru/app
# systemctl restart griha-api griha-ai; curl /ready; /app/; /api/app/meta
```

### 18.4 Статус документа
- Документ описывает состояние репозитория на 2026-12-19, включая реализацию экономного диалога в `main`. Исторический срез аудита до публикации сохранён в `docs/audit/AUDIT-REPORT-2026-12-19.md`.
- Все утверждения о live-Telegram/DeepSeek/HTTPS/STT/TTS/Web Push считаются **неподтверждёнными**, пока инженер не выполнит production-проверку и не пришлёт результаты.
- Изменения продукта должны сопровождаться обновлением этого ТЗ и профильных документов в `docs/`.
