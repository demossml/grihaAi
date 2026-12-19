# IMPLEMENTATION REPORT — Wave 0 (P0, R-01…R-18)

**Дата:** 2026-12-19 · **Исполнитель:** агент-исполнитель (поток M0, Wave 0) · **Владелец:** di Sh
**Входной commit:** `a7d16ca361b4cfebf87fe4a92573bc454b609f2a` (main, чистая рабочая копия) · **Выходной commit:** `7dcf38262a21f1f57e7deedd7ff6a3e8eed09ca6`
**Push в GitHub:** `BLOCKED` — в sandbox нет GitHub-токена/ssh (`gh auth status` — not logged in, `GH_TOKEN`/`GITHUB_TOKEN` не заданы). Все коммиты локальные; подготовлены bundle и patch-серия (см. §6).

---

## 1. Сводка по задачам Wave 0

| ID | Статус | Commit | Что сделано | Доказательство (файлы / тесты) | Остаток / блокер |
|---|---|---|---|---|---|
| **R-01** `allowedTools` поручений | **done** | `f02035b` | `allowedToolsForUser`/`isToolAllowedForUser` в `@griha/secretary-core`; employee может вызывать только инструменты из активных поручений (нет поручений → ни одного); проверка до approval-решения в `processToolBatch` (`permission_denied`, событие `tool.finished`, audit `tool.permission_denied`); `selectToolNames` фильтрует схемы по allowlist; флаг `GRIHA_ENFORCE_TOOL_ALLOWLIST=0` отключает. | `apps/api/src/security-allowlist.test.ts` (4 теста: denied+схемы не уходят модели, allowed выполняется, без поручений deny, owner без ограничений); `packages/secretary-core/src/index.test.ts` | — |
| **R-02** запрет самоповышения в `PATCH /me` | **done** | `f02035b` | `dailyTokenBudget`/`permissionMode` в `PATCH /me` только для owner/admin; иначе 403 `capability_denied` + audit `capability.denied`; `displayName`/`timezone` доступны всем; текст лимита для employee — «обратитесь к администратору»; PWA скрывает поле лимита для не-owner/admin. | `apps/api/src/security-rights.test.ts` (employee/member/viewer → 403, owner → 200, audit); `apps/api/src/app/index.ts`, `apps/secretary/src/app.ts` | — |
| **R-03** tenant viewer ⇒ read-only | **done** | `f02035b` | Централизованный guard в `requireAppCapability` (`viewerWriteBlocked`: любой мутирующий `chat`-маршрут → 403 `conversation_read_only` + audit) + явные проверки в `POST /chat`, messages/steer/cancel/reminders, `POST /attachments`; viewer сохраняет чтение (включая «свои» чаты). | `apps/api/src/security-rights.test.ts` (создание чата, group-чат editor, legacy own-чат, reminders, settings, вложения; owner пишет) | PWA role-UI (скрыть composer) — R-33 (Wave 1) |
| **R-04** инвайты: только owner даёт admin, дефолт employee, атомарность | **done** | `f02035b` | `canGrantRole` в `secretary-core` (owner → все кроме owner; admin → ниже admin); `POST /invites` и `PATCH /members` используют его (403 `admin_role_requires_owner`/`role_grant_forbidden` + audit); дефолт инвайта `employee`; `redeemInvite` — атомарный `UPDATE ... WHERE used_at IS NULL` в транзакции вместе с созданием пользователя и членством. | `apps/api/src/security-rights.test.ts` (admin→admin 403, admin→employee/member 201, owner→admin 201, дефолт employee, повторный claim `invite_invalid`, store-level duplicate), `packages/secretary-core/src/index.test.ts` | Rate-limit `invite-claim` по коду/IP — R-29 (Wave 1) |
| **R-05** актуальные модели/каталог DeepSeek, `fast != main` | **done** (live-проверка BLOCKED) | `dc844f9` | Каталог: `deepseek-flash` (default, vision), `deepseek-v4-pro` (reasoning), `deepseek-chat`/`deepseek-reasoner` → `status:"discontinued"`; `defaultModelsFor("deepseek")` = main `deepseek-v4-pro`, fast/vision `deepseek-flash`, reasoning `deepseek-v4-pro`; `legacyModelsFor` + `ProviderService.list().legacyModels` (UI «устарела»), предупреждение в audit `provider.models.legacy_warning` (один раз на конфиг), авто-миграция по `GRIHA_MIGRATE_LEGACY_MODELS=1` (`provider.models.migrated`); PWA дефолты/плейсхолдеры обновлены; `DECISIONS.md` §5 обновлён. | `packages/providers/src/catalog.test.ts`, `packages/providers/src/pricing.test.ts` (defaults/каталог), `apps/api/src/usage-ledger.test.ts` (payload model: chat → `deepseek-flash`, agent → `deepseek-v4-pro`; миграция/warning) | Живой smoke с реальным DeepSeek-ключом и окончательный выбор `main` (pro vs flash) — **BLOCKED (owner)**; входная цена `deepseek-v4-pro` в прайсе масштабирована (см. риск) |
| **R-06** единая обёртка вызова | **done** | `dc844f9` | `apps/api/src/app/turns/provider-call.ts`: `runProviderCall` — `checkLimits` до вызова (`ProviderLimitError`), `maxTokens` обязателен, `recordUsage` в `finally` (cancel/ошибка/частичный стрим), оценка токенов при отсутствии usage (`estimated=1`), `costUsd`; подключено в `executeTurn` (все итерации) и `executeJob("subagent")`; subagent: `maxTokens` = `GRIHA_SUBAGENT_MAX_TOKENS` (default 600, clamp 100..2000), проверка дневного бюджета и бюджета чата (`conversationId` в input джобы), attribution по каждой LLM-итерации; `recordDialogueUsage` удалён. | `apps/api/src/usage-ledger.test.ts` (обычный ход, subagent 1 строка usage + max_tokens, cancel → 1 строка estimated, approval → 2 строки сумма 210/25, бюджет subagent → `daily_budget_exceeded` без вызова провайдера) | — (учёт теперь по-вызовный: approval-ход = 2 строки, сумма сходится; персист `usage_pending` не нужен) |
| **R-07** `costUsd`, прайс, `monthlyCostUsd`, UI | **done** | `dc844f9` | `packages/providers/src/pricing.ts`: `MODEL_PRICING` (flash: 0.30/0.006/1.20; v4-pro: 0.99/0.02/3.96), `PRICING_VERSION`, `estimateCostUsd` (cache-hit по 50× дешевле, peak-консервативно); `provider_usage.estimated/cache_hit_tokens` (+ `prompt_cache_hit_tokens` из DeepSeek); `checkLimits` использует `month.costUsd`; UI usage-card показывает реальную сумму и подпись «оценка по прайсу peak». | `packages/providers/src/pricing.test.ts`; `apps/api/src/usage-ledger.test.ts` (monthCostUsd>0 → `provider_monthly_cost_limit_exceeded`, провайдер не вызывается); `getUsageSummary` с `billing_user_id` | Off-peak окна и точная цена входа v4-pro — подтвердить по живому ключу/официальному прайсу (owner) |
| **R-08** Telegram-рантейм: usage-ledger и дневные бюджеты | **partial** (ядро done) | `b1e8daf` | `QuotaStore`: `provider_usage_daily` + `dailyUsage()` + `usageDayKey` (GRIHA_TZ); `apps/agent/src/runtime/providers/telegram-usage.ts`: `TelegramUsageLedger` (локальный ledger + forward в `POST /api/app/usage/record`, дневной бюджет `GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET`, `GRIHA_TELEGRAM_USAGE=0` выключает), `recordAssistantMessageUsage` (pi `message_end` usage, cacheRead), `recordEstimatedTurnUsage` (fallback по длине); хук в `TelegramSessionPool`: запись usage в subscribe + бюджетная проверка до `session.prompt` («Дневной лимит…»), `/usage` читает ledger (сегодня + всего); API-эндпоинт ingest с bearer-токеном `GRIHA_USAGE_INGEST_TOKEN` (404 без токена, 401 неверный, 404 неизвестный пользователь, cost считается через общий прайс, audit `usage.ingest`). | `apps/agent/tests/unit/telegram-usage.test.ts` (3 теста: ledger/бюджет/forward, смена дня МСК, message_end/оценка/выключение); `apps/api/src/usage-ledger.test.ts` describe «usage ingest endpoint» | Не обёрнуты отдельным учётом: vision/OCR, personal-learning, cron, flash-роутер (остаются без ledger-строк; `OcrRateLimiter` как барьер сохранён); smoke с реальным Telegram-ботом — **BLOCKED (owner: сервер/бот-токен)**. Бюджет по умолчанию 0 (без лимита) — включить значением `GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET` (напр. 50000) после наблюдения |
| **R-09** бюджеты сотрудников и чата: дефолт, TZ, атрибуция, групповой контекст | **done** | `dc844f9` | Дефолтный дневной бюджет employee = `GRIHA_DEFAULT_EMPLOYEE_DAILY_TOKENS` (20000) при создании/инвайте; `startOfDayInTimeZone`/`startOfMonthInTimeZone` (`GRIHA_TZ`/TZ пользователя, Europe/Moscow) в `getUsageSummary` и `getConversationUsageToday`; `provider_usage.conversation_id`/`billing_user_id`/`job_id`, `getConversationUsageToday` по `conversation_id` (+ legacy join) — видит subagent с `conversationId`; групповой контекст вернулся к общему бюджету 600 токенов / 8 сообщений. | `apps/api/src/budgets.test.ts` (граница дня МСК, дефолт бюджета/env/инвайт, subagent в бюджете чата + `conversation_budget_exceeded`, групповой контекст ≤ personal); `packages/secretary-core/src/index.test.ts` (time) | — |
| **R-10** `expireApprovals()` в `tick()` | **done** | `f3f0a96` | `store.expireApprovals({onExpired})` (для worker — не requeue, а callback); `worker.expireApprovalsInTick` в `tick()`: approval `expired`, события `approval.expired`/`message.completed`/`turn.failed`/`done`, сообщение «Подтверждение истекло (10 минут)», `finishTurn(failed, approval_expired)` (очищает pending tool), audit прогресса поручений; новые типы событий/статусов: `approval.expired`, `TurnStatus "interrupted"`. | `apps/api/src/reliability.test.ts` describe «approval expiry in tick» (11 мин → turn failed, pending tool null, задача не создана, события, сообщение) | PWA-обработка `approval.expired` — R-39 (Wave 2) |
| **R-11** SSE reconnect: `Last-Event-ID`, дедуп | **done** | `f3f0a96` | `resolveInitialEventSeq(queryAfterSeq, lastEventId)` — `afterSeq>0` участвует только если >0, приоритет max с `Last-Event-ID`; применено к `/chat/turns/:id/stream` и `/chat/:id/events`; PWA не шлёт `?afterSeq=0`, дедуплицирует события по `lastEventId` (message.delta/message.completed). | `apps/api/src/reliability.test.ts` describe «SSE reconnect» (unit + HTTP: `Last-Event-ID: 4` + `afterSeq=0` → id 5,6; `afterSeq=1` → 2..6) | Реальный e2e reconnect в Chromium — **BLOCKED (libglib в sandbox; CI/локально владелец)** |
| **R-12** `update-safe.sh`, backup, deploy-артефакты API/PWA | **done** (staging-проверка BLOCKED) | `7dcf382` | `deploy/update-safe.sh` переписан: полный снапшот (`VACUUM INTO`/sqlite3 `.backup`, `master.key`, `*.json`, `attachments/ voice/ exports/ reports/`), `npm ci`, build, restart, `/ready`-gate, **авто-rollback** (`git reset --hard prevSha` + restore + rebuild + restart + `/ready`, коды 1/2); `deploy/test-update-safe.sh` (самотест на копии с fake `/ready`); `deploy/backup-client.sh`: tar.gz (chmod 600), SQLite-снапшоты с `quick_check`, `manifest.sha256`, ротация (14), restore-подсказка; `apps/agent/scripts/backup.ts`: `backupFullState` (sqlite+integrity+master.key+config+директории+`manifest.json` с sha256); новые `deploy/griha-api.service`, `deploy/griha-api@.container`; `Containerfile` target `runtime-api`; `griha-ai.env.example` — все PWA/VAPID/STT/TTS/RETENTION/budget/ingest-переменные; `docs/RUNBOOK.md` — секция update/backup/restore. | `bash deploy/test-update-safe.sh` (3 сценария: авто-rollback при сломанном build, успешное обновление + снапшот sqlite/master.key/attachments/exports, статические проверки env/units/Containerfile — PASS); `apps/agent/tests/unit/backup.test.ts` (full state backup + manifest + quick_check + chmod 700) | Прогон на реальном сервере/staging, `systemd-analyze verify` в системе с systemd, rehearsal restore — **BLOCKED (owner: доступ к серверу)** |
| **R-13** `homedir()/.grish-ai` → `getConfigDir()` | **done** | `f3f0a96` | `migrateLegacyConfigFile`/`resolveConfigPath` в `@griha/config` (однократная миграция из `~/.grish-ai`, без перезаписи); 7 мест заменены (`excelWorkbook`, `report-renderer`, `cron`, `sqlite-rag-memory`, `multi-agent`, `proactive-assistant`, `personal-learning`); `grep homedir()*grish-ai` в `apps/agent/src` и `.pi` → 0. | `apps/agent/tests/unit/config-dir.test.ts` (GRISH_AI_HOME, миграция file/subdir, не перезаписывает, missing no-op, default ~/.grish-ai) | — |
| **R-14** идемпотентность side-effects при рестарте | **done** | `f3f0a96` | Таблица `tool_effects` (UNIQUE(turn_id, tool_call_id)) + `getToolEffect/recordToolEffect/countToolEffects`; `runToolOnce` в worker (повторный `tool_call_id` → replay сохранённого результата, событие `tool.finished {replayed:true}`, без повторного `tool.started`/INSERT); `requeueStaleTurns` при наличии исполненных tools → `interrupted` + `interrupted_after_tool_effects` (без повторного LLM-вызова); job lease = `GRIHA_PROVIDER_TIMEOUT_MS + 30s`, `heartbeatJob` каждые 10 с (`BackgroundJob.leaseUntil`). | `apps/api/src/reliability.test.ts` describe «idempotent tool effects and leases» (дубль `tool_call_id` → 1 задача; краш после tool-батча → `interrupted`, задач 1, fetch не повторяется; lease/ heartbeat) | Терминальный статус назван `interrupted` (добавлен в `TurnStatus`, SSE его завершает); UI-лейбл — в R-33/R-39 |
| **R-15** батчинг delta, `getTurn` из цикла, параллельность, порядок tick | **done** | `f3f0a96`, `7dcf382` | `message.delta` батчится (`GRIHA_STREAM_BATCH_MS`, default 60 мс; `0` — отключить), финальный flush в `finally`; проверка cancel в стриме ≤ раз в 200 мс (cancelWatch остаётся); `appendEvent` — один `INSERT ... RETURNING id, seq` без MAX-запроса/транзакции; `tick()`: requeue → expireApprovals → claim до K слотов (`GRIHA_WORKER_CONCURRENCY`, default 2, 1..8) → housekeeping (retention/reminders/notifications) → ожидание слотов; интервал `worker.start` 200 мс. | `apps/api/src/reliability.test.ts` describe «stream batching and worker concurrency» (300 чанков → ≤10 delta, текст полный, getTurn ≤10, 300 чанков ≈ <2 с; 2 turn'а параллельно: maxInFlight ≥ 2) | Prepared-statement кэш и wake-on-createTurn не делались (тик 200 мс; R-24/Wave 1) — не блокирует критерий (≤10 delta, START ≤3 SQL/итерация) |
| **R-16** cosine-fallback не блокирует event loop | **done** | `f3f0a96` | `searchVecIndex` возвращает `null` только когда индекс недоступен (disabled/dim mismatch/error); при здоровом `sqlite-vec` пустой результат — авторитетный (полный blob-скан не запускается); fallback ограничен (`GRIHA_VECTOR_FALLBACK_LIMIT`, default 500, newest first); `searchMemoryByVectorAsync` (батчи по 64 + `setImmediate`), используется в `memory` route и `memory_search`; `vectorIndexStatus()` (drift) + `checks.vectorIndex` в `/ready` (не критичный, сигнал деградации). | `packages/secretary-data/src/memory-rag.test.ts` describe «vector index fallback behaviour» (drift=1 не попадает в выдачу при здоровом индексе; vec off → bounded fallback sync/async; status) | — |
| **R-17** production-голос (локальные STT/TTS) | **partial / BLOCKED** | `7dcf382` | Код адаптеров уже был (`@griha/stt`, `@griha/tts`, env-имена DECISIONS); добавлены `scripts/voice-smoke.sh` (meta `serverStt/serverTts`, 3 ru-аудио → `/voice/transcribe`, 3 текста → `/voice/tts` WAV, latency) и секция 7 в `docs/VOICE-STT-SETUP.md` (установка, env, smoke, iPhone-чек-лист, запись latency). | `bash -n scripts/voice-smoke.sh`; негативный прогон (без сервера) печатает понятные FAIL по `serverStt`/`serverTts`; `apps/api/src/voice-providers.test.ts` зелёный | **BLOCKED (owner+engineer):** установка `faster-whisper`/`piper`/моделей и drop-in env на сервере, реальный smoke 3/3+3/3, замер latency, iPhone-проверка Автоголоса/barge-in |
| **R-18** общий чат: провайдер и бюджет владельца чата | **done** | `dc844f9` | В `executeTurn` для group: `billingUser = conversation.createdBy ?? userId` (флаг `GRIHA_GROUP_BILLING=author` — откат), `getRuntime`/`checkLimits` от биллинг-пользователя, личный `dailyTokenBudget` только для personal, бюджет чата по `conversation_id`; usage-атрибуция: `user_id` = автор, `billing_user_id` = владелец чата, `conversation_id`; `getUsageSummary` учитывает `billing_user_id` (расход группы в лимитах владельца); текст «провайдер чата не настроен» для группы. | `apps/api/src/budgets.test.ts` describe «group chat billing owner» (prod-режим: employee без своего провайдера получает ответ на ключе владельца; личный бюджет 1 не блокирует группу, но блокирует личный чат; `tokenBudgetDaily` → блокировка для любого автора; строки usage: user_id/billing_user_id/conversation_id) | Решение владельца «кто платит» (по умолчанию — владелец чата; откат флагом) |

---

## 2. Результаты проверок (после последнего изменения кода, commit `7dcf382`)

| Проверка | Результат |
|---|---|
| `npm run typecheck` | **PASS** — 37/37 задач |
| `npm run lint` | **PASS** — eslint apps packages без ошибок |
| `npm run build` | **PASS** — 22/22 задач |
| `npm test -w @griha/secretary-core` | **PASS** — 6/6 |
| `npm test -w @griha/secretary-data` | **PASS** — 9/9 |
| `npm test -w @griha/providers` | **PASS** — 13/13 |
| `npm test -w @griha/api` | **PASS** — 121/121 |
| `npm test -w @griha/agent` | **частично** — полный набор не уложился в лимит времени sandbox (`BLOCKED: timeout`, не падение); релевантные тесты запущены точечно: `telegram-usage`, `config-dir`, `backup`, `provider-quota-manifest`, `telegram-prompt-timeout` → **18/18 PASS** |
| `npm run test:e2e` | **BLOCKED** — Chromium не запускается: `libglib-2.0.so.0: cannot open shared object file`; 7 e2e-тестов не выполнялись (нужен CI/образ с зависимостями, R-34) |
| `npm audit --omit=dev --audit-level=high` | **PASS по порогу high** — 0 high/critical; 9 moderate (`semver` ReDoS через `@earendil-works/pi-coding-agent`, fix — breaking downgrade; не входит в высокий порог) |
| `bash deploy/test-update-safe.sh` | **PASS** — авто-rollback, успешное обновление, статические проверки артефактов |
| `git status` | чистый; HEAD `7dcf382` (код) + docs-коммит отчёта |

---

## 3. Что осталось владельцу / инженеру

1. **Push в GitHub** — `BLOCKED`: локальные коммиты + `git bundle`/`format-patch` (см. §6). Применить: `git fetch /workspace/griha-ai-wave0.bundle main:wave0 && git merge wave0` или `git am /workspace/griha-ai-wave0-patches/*.patch`.
2. **Живой DeepSeek-ключ (R-05/R-07):** подтвердить `main` (сейчас `deepseek-v4-pro`, fast/vision `deepseek-flash`), проверить актуальные цены (в частности вход `deepseek-v4-pro` в `pricing.ts` масштабирован и помечен комментарием), off-peak не применяется; прогнать `npm run smoke:deepseek`; при необходимости — `GRIHA_MIGRATE_LEGACY_MODELS=1` и рестарт.
3. **Telegram (R-08):** задать `GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET` (например 50000) и при желании `GRIHA_USAGE_INGEST_TOKEN` в обоих процессах (agent + API) с `GRIHA_API_URL`, чтобы расход Telegram попадал в общий ledger; проверить `/usage` в боте; при желании обернуть vision/OCR/learning/cron/flash-роутер — следующий шаг.
4. **Голос (R-17):** установить `faster-whisper`/`ffmpeg`/`piper` + ru-модель, drop-in env (см. `docs/VOICE-STT-SETUP.md` §7), рестарт `griha-api.service`, `GET /api/app/meta` → `serverStt/serverTts=true`, `scripts/voice-smoke.sh` (положить 3 ru-аудио в `scripts/voice-smoke-audio/`), iPhone-чек-лист, записать latency.
5. **Сервер/деплой (R-12):** `systemctl --user daemon-reload` для новых `griha-api.service`/`griha-api@.container`, rehearsal `deploy/update-safe.sh` на копии, restore-drill из `deploy/backup-client.sh` (`docs/RUNBOOK.md`).
6. **E2E (R-11 и др.):** запустить `npm run test:e2e` в CI/локально с Chromium-зависимостями (R-34).
7. **Решения:** подтвердить, что employee без активных поручений не имеет инструментов (R-01, по умолчанию так), что в группе платит владелец чата (R-18), и дефолтный бюджет employee 20000 (`GRIHA_DEFAULT_EMPLOYEE_DAILY_TOKENS`).

---

## 4. Риски и возможные регрессии

- **R-01:** сотрудники без активных поручений теряют доступ к инструментам (read и write) — намеренно («права только сужаются»), откат `GRIHA_ENFORCE_TOOL_ALLOWLIST=0`.
- **R-03:** viewer, ранее бывший editor/owner чата, теряет запись — соответствует инварианту.
- **R-05:** смена дефолтов (`deepseek-chat` → `deepseek-v4-pro`/`deepseek-flash`) меняет стоимость/качество; миграция старых конфигов только по флагу, иначе предупреждение.
- **R-07:** цены — консервативный peak; вход `deepseek-v4-pro` — оценка (подтвердить). `costUsd` теперь пишется во все вызовы, включая subagent/отмены → видимый рост расхода (ожидаемо).
- **R-08:** учёт Telegram включён по умолчанию (`GRIHA_TELEGRAM_USAGE=0` выключает); бюджет выключен до установки env-переменной. Локальный ledger — `providers.sqlite` (в `GRISH_AI_HOME`).
- **R-09:** граница дня переехала с UTC на локальную TZ пользователя/чата — счётчики «сегодня» около полуночи могут измениться; откат `GRIHA_TZ=UTC`.
- **R-10:** истёкший approval завершает ход статусом `failed` (`approval_expired`) вместо «вечного» waiting; нужен UI-лейбл (R-33/R-39).
- **R-14:** новый статус `interrupted` в `TurnStatus` (SSE и `/chat/turns/:id` его отдают; PWA показывает как завершённый ход). Таблица `tool_effects` additive.
- **R-15:** гранулярность SSE-событий крупнее (батч ~60 мс) — PWA конкатенирует; откат `GRIHA_STREAM_BATCH_MS=0`. Тик 200 мс + guard `running`: параллелизм в пределах одного тика (K слотов); при длинном ходе новые тики ждут завершения текущего батча — дальнейшее улучшение в R-26/Wave 1.
- **R-16:** bounded fallback (500 последних векторов) может не найти очень старые векторы при отключённом `sqlite-vec` — компенсируется индексацией (R-24/R-25); drift виден в `/ready`.
- **R-17:** smoke-скрипт и докуменация требуют ручного шага владельца.

---

## 5. Изменённые/новые файлы (основное)

- `packages/secretary-core/src/index.ts` (allowlist, canGrantRole, `TurnStatus "interrupted"`, `approval.expired`, `ProviderConfigPublic.legacyModels`, `BackgroundJob.leaseUntil`), `packages/secretary-core/src/time.ts` (new), `index.test.ts`.
- `packages/secretary-data/src/store.ts` (usage-колонки/индексы, `expireApprovals(onExpired)`, `requeueStaleTurns`, `tool_effects`, `appendEvent RETURNING`, TZ-границы, дефолт бюджета, vector search/status), `memory-rag.test.ts`.
- `packages/providers/src/pricing.ts` (new) + `pricing.test.ts`, `model-catalog.ts`, `model-roles` (без изменений), `openai-compatible.ts` (cache-hit), `types.ts`, `index.ts`, `catalog.test.ts`.
- `packages/config/src/index.ts` (`migrateLegacyConfigFile`, `resolveConfigPath`).
- `apps/api/src/app/turns/provider-call.ts` (new), `worker.ts`, `context-builder.ts`, `providers/service.ts`, `app/index.ts`, `app/auth/permissions.ts`, `routes/app/{chat,attachments,invites,members,memory}.ts`, `src/index.ts` (/ready vectorIndex).
- `apps/api/src/{security-allowlist,security-rights,usage-ledger,budgets,reliability}.test.ts` (new).
- `apps/secretary/src/app.ts` (SSE reconnect/дедуп, usage card, скрытие лимита, legacy-модель, дефолты).
- `apps/agent/src/runtime/providers/quota-store.ts`, `telegram-usage.ts` (new), `.pi/extensions/telegram-bot/{TelegramSessionPool,index}.ts`, 7 файлов `getConfigDir`, `scripts/backup.ts`.
- `apps/agent/tests/unit/{config-dir,telegram-usage,backup}.test.ts`.
- `deploy/update-safe.sh`, `deploy/backup-client.sh`, `deploy/test-update-safe.sh` (new), `deploy/griha-api.service` (new), `deploy/griha-api@.container` (new), `deploy/griha-ai.env.example`, `deploy/griha@.container`, `Containerfile`, `scripts/voice-smoke.sh` (new), `docs/RUNBOOK.md`, `docs/VOICE-STT-SETUP.md`, `docs/DECISIONS.md`.

---

## 6. Перенос коммитов без push (BLOCKED)

Локальная история `a7d16ca..7dcf382` (+ docs-коммит этого отчёта) экспортирована:

```bash
cd /workspace/grihaAi
git bundle create /workspace/griha-ai-wave0.bundle a7d16ca361b4cfebf87fe4a92573bc454b609f2a..HEAD
git bundle verify /workspace/griha-ai-wave0.bundle
git format-patch a7d16ca361b4cfebf87fe4a92573bc454b609f2a..HEAD -o /workspace/griha-ai-wave0-patches
```

Применить на машине с доступом к GitHub:

```bash
git fetch /workspace/griha-ai-wave0.bundle main:wave0 && git checkout main && git merge --ff-only wave0 && git push origin main
# или: git am /workspace/griha-ai-wave0-patches/*.patch && git push origin main
```

---

## 7. Следующий шаг — Wave 1 (P1, R-19…R-36)

- R-19 (thinking/cache-hit/`include_usage`/окна breakdown), R-20 (точная оценка токенов), R-21 (vision), R-22 (резерв бюджета на итерацию), R-23 (TTS-квота), R-24/R-25 (retention/индексы/память), R-26 (SSE push/лимит), R-27 (retry/backoff), R-28 (уведомления), R-29…R-31 (безопасность Medium, rate-limit invite-claim и др.), R-32/R-33 (UI прав/role-UI), R-34 (CI/e2e/метрики), R-35 (синхронизация доков), R-36.
- Критический путь обновлён: R-05/R-06/R-07/R-08/R-09 закрыты, R-22 и R-19 можно начинать сразу.
