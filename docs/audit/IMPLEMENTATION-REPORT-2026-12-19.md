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

---

# ДОПОЛНЕНИЕ — Wave 1 (P1, R-19…R-36)

**Дата:** 2026-12-19 (продолжение той же сессии) · **HEAD на момент отчёта:** `19a0826` (код), отчёт — docs-коммит поверх.
**Push в GitHub:** по-прежнему `BLOCKED` (нет токена). Bundle/патчи обновлены (см. §6 выше; путь тот же — `a7d16ca..HEAD`).

## W1. Сводка по задачам Wave 1

| ID | Статус | Commit | Что сделано | Доказательство (файлы / тесты) | Остаток / блокер |
|---|---|---|---|---|---|
| **R-19** thinking-off, cache-hit, `stream_options`, окна breakdown | **done** | `67be38a` | `openai-compatible.ts`: `stream_options:{include_usage:true}`; для deepseek `role=fast|vision` → `thinking:{type:"disabled"}` (флаг `GRIHA_THINKING_DISABLE=0`); парсинг `prompt_cache_hit_tokens` и `prompt_tokens_details.cached_tokens`; `getUsageSummary`: `breakdown` = today, `breakdownMonth` = month (окна не смешиваются); PWA показывает оба; UI usage-card с «(оценка по прайсу peak)». | `packages/providers/src/thinking.test.ts` (payload/thinking/cache-hit; 3 теста); `apps/api/src/economy-wave1.test.ts` (окна breakdown) | Live-проверка отсутствия reasoning-токенов на реальном ключе — **BLOCKED (owner)**; live-доля cache-hit — там же |
| **R-20** точная оценка токенов | **done** | `67be38a` | `estimateTokens`: кириллица ≈3 симв./ток (консервативно), латиница 4; `estimateInputTokens`: полный payload (все сообщения + tool_calls + tool results + схемы + image-токены 1100/300); `provider_usage.estimated` + `estimate_method` (`provider_usage`/`payload_estimate`); оценка по каждой итерации (per-call ledger). | `economy-wave1.test.ts` (кириллица, tool results, image-токены, estimated/estimate_method); `usage-ledger.test.ts` (`estimate_method` на cancel/успехе) | — |
| **R-21** vision: дедуп, кэш, лимиты, учёт | **done** (ресайз — частично) | `67be38a` | `historyMessages` исключает текущее сообщение по `turnId` (не по строке); `worker.buildContext` async: чтение через `fs.promises`, in-memory кэш dataUrl по attachmentId (≤32), лимиты `GRIHA_VISION_MAX_IMAGE_BYTES` (8 МБ) и `GRIHA_VISION_MAX_TURN_BYTES` (12 МБ), `detail` для openai-kind при >400 КБ; image-токены в оценке. | `economy-wave1.test.ts` (1 user-реплика; кэш: 2-й turn не читает файл; лимит байт); `usage-ledger.test.ts` | Нативный ресайз ≤1024px не реализован — нет image-библиотеки в зависимостях и сети в sandbox; заменено лимитами байт + detail + кэш (owner может добавить `sharp` в деплой-образ) |
| **R-22** резерв бюджета на итерацию | **done** | `67be38a` | Таблица `budget_reservations` + атомарный `store.reserveBudget`/`releaseBudgetReservation` (used + reserved + tokens ≤ budget); в `executeTurn` — резерв `estimateInput + maxOutput` перед каждой итерацией, освобождение в `finally`; при отказе — graceful stop: сообщение «Дневной лимит…» / «…общего чата», `done {budgetExceeded:true}`, провайдер не вызывается. | `economy-wave1.test.ts` (атомарный резерв/релиз; блок до 1-й итерации; стоп перед 2-й итерацией после tool-call, usage ≤ бюджета) | — |
| **R-23** TTS-квота, учёт, филлер, семафор | **done** | `149595b` | Таблица `tts_usage` + `recordTtsChars`/`ttsCharsToday` (TZ-день); `/voice/tts`: проверка `GRIHA_TTS_DAILY_CHARS` (default 20 000) → 429 `tts_daily_quota_exceeded` с `{limit, used}` до синтеза, запись символов после успеха; `/usage` отдаёт `ttsCharsToday/ttsDailyChars`; PWA не озвучивает филлер при `features.serverTts`; семафоры в `@griha/tts` (`withTtsSlot`, `GRIHA_LOCAL_TTS_CONCURRENCY`, default 2) и `@griha/stt` (`GRIHA_LOCAL_STT_CONCURRENCY`). | `apps/api/src/voice-quota.test.ts` (10+15→200, 3-я →429, лимиты/аудит); `packages/tts/src/tts.test.ts` (семафор: maxActive=2, все 6 задач выполнены) | — |
| **R-24** retention/индексы/async FS/tuning | **done** | `7e11d79` | `cleanupRetention`: `voice_assets` по `expires_at` + удаление файлов, `messages` (365д), `conversation_events` (30д), терминальные `turns` (90д), `attachments` (30д) — env `GRIHA_RETENTION_*`; `checkpointWal()` после cleanup в worker; индексы `voice_assets(tenant,user,created_at)`, `provider_usage(tenant,user,created_at)`, `provider_usage(turn_id)`, `audit_events(tenant,user,id)`; PRAGMA `synchronous=NORMAL`, `cache_size`, `mmap_size`; `fs.promises` в voice/attachments (write+read). | `packages/secretary-data/src/retention.test.ts` (voice-файл удалён, messages/events/turns/attachments; EXPLAIN: `idx_voice_assets_user`/`idx_provider_usage_user`, без SCAN) | Внешний `VACUUM` по расписанию — нет (вместо него `wal_checkpoint(TRUNCATE)`); prepared-statement кэш — не делали |
| **R-25** context-builder: один запрос памяти, summarize-gate, reindex | **done** | `7e11d79` | `store.searchMemoryByWords` (один SQL с OR по словам, лимит) вместо запроса на слово; fallback `listMemory` ограничен; assignments запрашиваются только для employee; `maybeSummarizeDialogue` — дешёвый `countMessagesAfter` (≤8 новых → без чтения 200 сообщений); `indexMissingMemories` подключён после завершённого хода. | `apps/api/src/context-perf.test.ts` (1 запрос памяти, 0 вызовов listMemory при попадании; 0 запросов assignments для owner; 2000 записей <250 мс; summarize без новых сообщений не читает messages; reindex после tick) | FTS5 не добавляли (OR-запрос достаточно; FTS — additive на будущее) |
| **R-26** SSE push/адаптивный поллинг, лимит `/:id/events`, rAF | **done** | `48ac53d` | In-process pub/sub в store (`onTurnEvent`/`onConversationEvent`, notify в `appendEvent`/`appendConversationEvent`); SSE пробуждается мгновенно, fallback 100 мс (активный turn) / 500 мс (idle); `/:id/events` — лимит `GRIHA_APP_MAX_SSE_PER_USER` (429 `too_many_streams`) + release; PWA `updateStreamingDOM` coalesced через `requestAnimationFrame`. | `apps/api/src/sse.test.ts` (push <200 мс; 20 подписчиков idle → ≤40 listEvents вместо ~80/100 мс; лимит 429) | Cross-process pub/sub (Redis) — Wave 3 (R-44); e2e-прогон — **BLOCKED** |
| **R-27** retry/backoff/cooldown | **done** | `7847699` | `runProviderCall`: 1–2 ретрая (`GRIHA_PROVIDER_RETRIES`, default 1, cap 2) только до первого чанка, backoff+jitter, аудит `provider.retry`; классификация `ProviderError` (`transient`/`usage_limit`/`auth`/`context_overflow`); парсинг `Retry-After` в адаптере; при 429 — персистентный cooldown `provider_cooldowns` (`GRIHA_PROVIDER_RETRIES`/Retry-After, default 60 с) + аудит `provider.cooldown`, `provider_cooldown` до истечения; RPM-ключ по `config.id`. | `apps/api/src/provider-retry.test.ts` (503→200; 429+Retry-After→cooldown и блок после «рестарта»; auth/после-первого-чанка без ретрая; флаг 0 и cap 2) | — |
| **R-28** уведомления/напоминания | **done** (транзакция — частично) | `f3ec084` | Fan-out chat-напоминаний всем участникам (`GRIHA_REMINDER_FANOUT=0` отключает); идемпотентный ключ сообщения (`messages.idempotency_key` + unique index) — повторный dispatch не дублирует; per-channel частичный ретрай (`notifications.delivered_channels_json`, доставленные каналы пропускаются); таймауты Telegram (`AbortSignal.timeout`) и web-push (`timeout`); `nextRecurrence` в TZ пользователя (DAILY/WEEKLY/MONTHLY, clamp 31→28/29, DST-safe); `reminder_create` уважает `proactiveReminders=false`; `GET /notifications/:id` через `store.getNotification`. | `apps/api/src/reminders.test.ts` (fan-out/идемпотентность/флаг; 31 янв→28 фев; DST Нью-Йорк; partial retry 1 раз; maxAttempts; tool отказ) | Единая SQL-транзакция `appendMessage + createNotification + updateReminder` не оборачивалась (идемпотентность по ключам даёт тот же эффект при повторе); владелец чата, правящий чужое chat-напоминание — не делали (права остались по автору) |
| **R-29** безопасность A | **done** | `8249a41` | `resolveClientIp` + `GRIHA_TRUSTED_PROXY_HOPS` (XFF только через доверенные хопы; иначе socket); лимитер на `/api/auth/*` (`AUTH_RATE_RULES`: claim/oauth/token 10/5мин, default 60/мин) и `auth/invite/claim` (10/10мин); pairing-код 8 байт (16 hex); `timingSafeEqual` для API-ключей; dev-guard по `socket.remoteAddress` (loopback), не по Host/XFF; точный allowlist публичных путей (`/meta`, `/auth/*`, `/usage/record`) — `/attachments/meta` больше не обходит сессию; cap на buckets. | `apps/api/src/security-hardening.test.ts` (XFF не обходит лимит → 429; /api/auth лимит; pairing 16 hex; keysEqual; dev-login XFF → 403; look-alike пути → 401; /meta 200) | Конфиг прокси-хопов на сервере — owner (env описан) |
| **R-30** prompt-injection boundary | **done** | `349f465` | `apps/api/src/app/security/prompt-guard.ts`: `scanForInjection` (override/identity/zero-width, ru+en), `escapeExternalTags`, `wrapExternalContent`, `sanitizeForAgent`; вложения-текст → sanitize (атака → `[CONTENT_BLOCKED_BY_SECURITY]`); имена вложений экранируются; история группового чата и память обёрнуты в `<external_content>` с экранированием закрывающего тега; собственная реплика оборачивается при маркерах; результаты коннекторов (calendar/email) сканируются → `content_blocked_by_security`. | `apps/api/src/prompt-injection.test.ts` (helpers; group history/memory; вложение с атакой не доходит до модели и задача не создаётся) | MCP-результаты (вне API-контура) не покрыты — Wave 2/R-38 |
| **R-31** безопасность C | **done** (кроме DNS-проверки peer-запросов в рантайме) | `e031ce3` | XSS: `sanitizeReturnTo` (только `/app/...`), escapeHtml; CSP (`script-src 'self'`, `frame-ancestors 'none'`, …) + `X-Content-Type-Options`/`Referrer-Policy`/`X-Frame-Options`/`Permissions-Policy` на PWA-статические ответы; DNS-SSRF `assertPublicHostResolution` в адаптере (`GRIHA_SSRF_DNS=0` off) + peer baseUrl через `validateProviderBaseUrl`; allowlist push-endpoint (FCM/Mozilla/Apple/Windows + `GRIHA_PUSH_ALLOWED_HOSTS`); расширенный `SECRET_RE` в memory + tool; `/transcribe` — allowlist корней (`GRIHA_TRANSCRIBE_ROOTS`, по умолчанию tmpdir + voiceDir); telegramId участников виден только owner/admin (и себе). | `apps/api/src/security-c.test.ts` (7 тестов: returnTo/XSS, CSP-заголовки, DNS/приватные адреса, push allowlist, peer SSRF, секреты, telegramId, transcribe roots) | DNS-проверка выполняется для LLM-адаптера и при валидации peer URL; для исходящих запросов коннекторов/уведомлений — отдельно не добавлялась (push ограничен allowlist’ом) |
| **R-32** usage/права сотрудников | **done** | `9561e3b` | `ROLE_CAPABILITIES.employee += usage.read`; `store.effectiveCapabilities` (роль + overrides allow/deny) → `/me`; `GET /members` — `effectiveCapabilities`, `usageToday/usageMonth` (tokens/cost/calls), `dailyTokenBudget`; PWA: карточка участника показывает usage/лимит и редактирует `dailyTokenBudget` (PATCH), в настройках — «остаток X из Y». | `apps/api/src/usage-rights.test.ts` (employee /usage 200 и только свой; /members 403; owner видит агрегаты; PATCH бюджета; overrides в /me) | UI-индикатор остатка в шапке чата — не добавляли (в настройках есть) |
| **R-33** PWA UX | **partial** (ядро done; виджеты-паритет и e2e — остаток) | `19a0826`, `0f73eea` | Role-UI: навигация и пункты «Ещё» скрываются по capabilities (`canUse`); viewer — read-only вместо composer; словарь ошибок (~40 кодов) с человекочитаемым fallback; live-обновление общего чата через `/chat/:id/events` (дедуп по `messageId`, debounce-reload без перезагрузки страницы); reply: цитата в ленте, кнопка «↪ Ответить», баннер в composer, `replyToMessageId` уходит в API, ответ ассистента ссылается на сообщение пользователя своего хода (worker); steer: сообщение во время стрима становится уточнением (`POST /chat/turns/:id/steer`, чип «Уточнить»). | `apps/secretary/src/app.ts`, `apps/secretary/src/styles.css`, `apps/api/src/app/turns/worker.ts`; `apps/api/src/consistency.test.ts` («assistant reply links», 178/178 api); `typecheck`/`build` для `apps/secretary`; `npx playwright test --list` → 10 тестов; e2e — **BLOCKED** (нет Chromium/libglib) | Остаток: паритет виджетов PWA↔Mini App (календарь-грид/таблицы/access/revoke), индикатор «В очереди»/остатка в шапке, Playwright-сценарии (e2e в CI) |
| **R-34** CI, тесты, наблюдаемость | **done** | `54c7137` | CI: все 17 тест-пакетов + guard-шаг (падает, если пакет с `test` не запущен) + `deploy/test-update-safe.sh` + `scripts/doc-check.sh` + `fonts-dejavu-core` в e2e; `engines: node >=22`; `/metrics` (Prometheus: uptime, RSS, turns queued/running/waiting, jobs queued, oldest turn age, db healthy; bearer/API-key); `/ready`: `disk` (statfs, критичный), `queue` (лаг >5 мин — сигнал), `provider` (enabled-провайдер/env/devMode, критичный). | `apps/api/src/observability.test.ts` (metrics 401/200 и значения; ready disk/queue/provider; stuck-turn lag); `bash deploy/test-update-safe.sh` (scenario 3 — статика); guard-скрипт проверен локально | Расширение Playwright-сценариев (approvals/reconnect/сотрудники/виджеты) не делали — e2e **BLOCKED** в sandbox, запуск в CI; лог-`turnId`/latency уже в turn_events/metrics |
| **R-35** синхронизация документации | **done** | `3ff2abb` | `docs/audit/AUDIT-REPORT-2026-12-19.md` и `ACTION-PLAN-TO-100-2026-12-19.md` заменены полными версиями (81 КБ/47 КБ); ТЗ §5.4/§6/§14.2 обновлены (push sender, вложения, embeddings, числа тестов); баннер статуса в `SECRETARY-PWA.md`; `scripts/doc-check.sh` (анти-устаревшие фразы, полнота копий, наличие отчёта) + шаг в CI. | `bash scripts/doc-check.sh` — OK | — |
| **R-36** остаточные Medium/Low | **done** (часть) | `0ea313d` | `detectGrishaAddress`: `Гриша?`/`Гриша.`; доступ к вложению по членству в общем чате (`canAccessAttachment`); `keyHint` из plaintext-хвоста ключа (`provider_configs.api_key_hint`), не из шифротекста; per-session revoke `POST /api/app/auth/sessions/:id/revoke`; `passiveContext=false` исключает чужие сообщения группы из контекста; однократная миграция `shared→group` через `schema_meta`. | `apps/api/src/consistency.test.ts` (6 тестов); `secretary-core`/`secretary-data` тесты | `assignment.scope` не применяется; `passiveContext` не влияет на mention-only (только контекст) — остаются на Wave 2 |

## W1.2 Результаты проверок (после последнего изменения кода, commit `0f73eea`; первый прогон Wave 1 — `19a0826`)

> Wave 1: коммиты `67be38a` … `0d3f204` (документация Wave 1); доработка R-33 — `0f73eea` (поверх Wave 2): live-группы, reply, steer, 178 api-тестов.
> Диапазон для переноса: `27634da..HEAD` (включает Wave 1, Wave 2 и доработку R-33); чистый Wave 1 без Wave 2 — `27634da..0d3f204`.

| Проверка | Результат |
|---|---|
| `npm run typecheck` | **PASS** — 37/37 |
| `npm run lint` | **PASS** |
| `npm run build` | **PASS** — 22/22 |
| `@griha/secretary-core` | **PASS** — 6/6 |
| `@griha/secretary-data` | **PASS** — 11/11 |
| `@griha/providers` | **PASS** — 16/16 |
| `@griha/tts` / `@griha/stt` | **PASS** — 5/5, 12/12 |
| `@griha/api` | **PASS** — 178/178 (после доработки R-33; на момент первого отчёта по Wave 1 — 169/169) |
| `@griha/agent` | полный набор — только CI (в sandbox — timeout); точечно `telegram-usage`, `config-dir`, `backup`, `provider-quota-manifest` → **9/9 PASS** (ранее 18/18 с `telegram-prompt-timeout`) |
| `npm run test:e2e` | **BLOCKED** — Chromium: `libglib-2.0.so.0: cannot open shared object file` (CI ставит зависимости) |
| `npm audit --omit=dev --audit-level=high` | **PASS по порогу high** — 0 high/critical, 9 moderate (`semver` через pi-coding-agent) |
| `bash deploy/test-update-safe.sh` | **PASS** (3 сценария) |
| `bash scripts/doc-check.sh` | **PASS** |

## W1.3 Что осталось владельцу/инженеру по Wave 1

1. Живой DeepSeek-ключ: подтвердить отсутствие reasoning-токенов в chat (R-19), cache-hit в ledger, цены; `GRIHA_PROVIDER_RETRIES` — при необходимости 0.
2. Прокси: задать `GRIHA_TRUSTED_PROXY_HOPS=1` (или 2) в `deploy/griha-ai.env.example`-окружении; `GRIHA_TRANSCRIBE_ROOTS` — при использовании `/transcribe` вне tmpdir/voice; `GRIHA_TTS_DAILY_CHARS`, `GRIHA_REMINDER_FANOUT` — по политике.
3. E2E: прогнать `npm run test:e2e` в CI (R-33 остаток — live-общий чат, reply, queue/steer, виджеты — требует Playwright-прогона).
4. Wave 2: resource grants (R-38), approvals UX (R-39), eval (R-41), архитектура «два агента» (R-37), а также остатки R-33 и `assignment.scope`/`passiveContext` из R-36.

---

# ДОПОЛНЕНИЕ 2 — Wave 2 (R-37…R-41)

**Дата:** 2026-12-19 · **HEAD кода:** `a96db60` (+ docs-коммит отчёта) · **Push:** `BLOCKED`.

| ID | Статус | Commit | Что сделано | Доказательство | Остаток / блокер |
|---|---|---|---|---|---|
| **R-37** архитектура «два агента» и cross-DB | **done** (ADR — к подтверждению владельцем) | `f3aee46` | `docs/adr/ADR-001-two-agents-and-cross-db.md`: единый ledger расхода (API, ingest R-08), агент — адаптер; cross-DB чтения API только по allowlist с purpose/mode; временные readwrite-исключения Mini App перечислены явно; `apps/api/src/app/cross-db-policy.ts` (`CROSS_DB_ALLOWLIST`, `assertCrossDbFileAllowed(file, mode)`), проверки в `control.ts` (readonly), `settings.ts`, `mini-app/provider.ts` (readwrite, где пишет); ссылка в `ARCHITECTURE-SECRETARY.md`. | `apps/api/src/cross-db.test.ts`: unit политики (readonly/readwrite/unknown) + аудит исходников: `new Database(` в `apps/api/src` встречается только в `control.ts`, `settings.ts`, `mini-app/provider.ts`, и каждый вызывает `assertCrossDbFileAllowed` | Новые cross-DB интеграции запрещены тестом; полное устранение (агент отдаёт HTTP) — Wave 3 по решению владельца |
| **R-38** resource grants | **done** (tasks-тип без enforcement) | `509f268` | Таблица `resource_grants` (+индексы); store: `createGrant` (upsert), `listGrants`, `deleteGrant`, `grantPermission` (учитывает `expires_at`), `canAccessConversation` учитывает chat-grant; API `GET/POST/DELETE /api/app/grants` (capability `remote.control`, только owner/admin, запрет self-grant, валидация субъекта/ресурса, audit `grant.*`); enforcement: файлы (`GET /attachments/:id` — grant `file`), память (`GET /memory?include=shared` — grant `memory` на owner id; PATCH/DELETE — только `read_write`), чаты (доступ к чтению — grant `chat`, запись — только `read_write`). | `apps/api/src/grants.test.ts` (файл: 404→grant→200→revoke→404; память: скрыта→read видна→PATCH 404→read_write→200; чат: 404→read 200/запись 403→read_write→202; отказы, expired) | `resourceType: "task"` принимается в API, но enforcement для задач не добавлялся (задачи и так self-scoped); UI грантов в PWA не делали (API) |
| **R-39** approvals UX | **done** (e2e-сценарий — в CI) | `fbfef76` | PWA слушает в live-стриме `approval.required` (подгружает approvals, перерисовывает ленту с карточкой без reload), `approval.resolved`, `approval.expired`; API-регрессии: reject → инструмент не выполняется, `tool.finished.error=approval_rejected`, `tool.started` нет; повторный/противоречивый decide → 409 `approval_not_pending`. | `apps/api/src/approval-flow.test.ts` (+2 теста); `apps/secretary/src/app.ts` | Playwright-сценарий «карточка без reload» не добавлен в e2e (BLOCKED локально); `toolApprovalDecision("default","high")` уже покрыт в `secretary-core` |
| **R-40** Mini App/виджеты и мобильная проверка | **partial** | `a96db60` | CSS `@media (max-width: 360px)` (компактные отступы, скрытие длинного имени модели, перенос кнопок, сетка `bar-row`); `e2e/mobile.spec.ts` для 320/390/430 (нет горизонтального overflow на chat/more/settings, без pageerror) — обнаружен Playwright (10 тестов в 2 файлах); `docs/MOBILE-CHECKLIST.md` (10 пунктов, iPhone Safari / Telegram WebView). | `npx playwright test --list` → 10 тестов; `npm run build`/`typecheck` PWA | Паритет виджетов PWA↔Mini App (календарь-грид/табель) и прогон e2e 320/390/430 — **BLOCKED** (нет Chromium/libglib; CI); iPhone-чек-лист — owner |
| **R-41** eval-набор и golden-диалоги | **done** | `33518df` | `evals/golden-dialogues.json` (13 сценариев: chat-economy, task/reminder/memory create, адресация, viewer read-only, employee allowlist deny/allow, бюджет до вызова и резерв, mention-only, prompt-injection вложение, self-escalation); `scripts/eval.ts` (mock-провайдер, in-process store+worker+Hono, отчёт tokens/cost/latency/tools/failures → `evals/eval-report.json`); npm script `eval`; CI-шаг. | `npx tsx scripts/eval.ts` → **13/13 passed, 882 tokens, $0.001046** | — |

## W2.2 Проверки (после последнего изменения кода `a96db60`)

typecheck **37/37**, lint **PASS**, build **22/22**; secretary-core 6/6, secretary-data 11/11, providers 16/16, tts 5/5, stt 12/12, **api 177/177**; `npx tsx scripts/eval.ts` **13/13**; `deploy/test-update-safe.sh` PASS; `scripts/doc-check.sh` PASS; agent точечно 9/9; `npm run test:e2e` — **BLOCKED** (`libglib-2.0.so.0`), `npx playwright test --list` обнаруживает 10 тестов (7 существующих + 3 mobile); `npm audit --omit=dev --audit-level=high` — 0 high/critical.

## W2.3 Остаток / owner
- Подтвердить ADR-001 (единый ledger; cross-DB исключения Mini App до Wave 3).
- Прогнать e2e в CI (включая `e2e/mobile.spec.ts`), заполнить `docs/MOBILE-CHECKLIST.md` на iPhone/Telegram WebView.
- Далее Wave 3: R-42…R-46 (репозитории, Postgres/pgvector, Redis/S3, мультитенант/RLS, нагрузка/DR) — фактически требует решений/инфраструктуры владельца; из кодового в sandbox достижимо: R-42 (интерфейс репозиториев) и часть R-45 (квоты) — помечать `BLOCKED`/`partial` честно.

---

# ДОПОЛНЕНИЕ 3 — Wave 3 (R-42…R-46) и Wave 4 (R-47…R-50)

**Дата:** 2026-12-19 · **HEAD кода:** `9b2d6bf` (+ docs-коммит отчёта) · **Push:** `BLOCKED`.

## W3. Сводка по задачам Wave 3

| ID | Статус | Commit | Что сделано | Доказательство | Остаток / блокер |
|---|---|---|---|---|---|
| **R-42** абстракция репозиториев | **partial** | `6851c53` | `packages/secretary-data/src/repositories.ts`: интерфейсы `ConversationRepository`, `MessageRepository`, `TurnRepository`, `UsageRepository`, `ApprovalRepository`, `NotificationRepository`, `AttachmentRepository`, `Repositories`; SQLite-адаптер `createSqliteRepositories(store)`; `RepositoryOverrides` (per-repo partial) + `withRepositoryOverrides`; в `createSecretaryRuntime` — `options.repositories`, `runtime.repositories`, маршрут `GET /usage` читает `repositories.usage.summary` (API зависит от интерфейса, не от store). | Контрактный тест `packages/secretary-data/src/repositories.test.ts` (все 7 репозиториев: idempotent append, claim/events, approvals consume/expire, notifications, attachments, overrides); `apps/api/src/repositories.test.ts` (инъецированный `usage.summary` виден в `/usage`; дефолтные репозитории на runtime) — api 182/182, data 12/12 | Полный перевод всех роутов/worker на репозитории (сейчас через интерфейс идёт `/usage` + точка инъекции; остальное — напрямую store) — следующий шаг; вынос rate-limit/queue/SSE за интерфейсы: rate-limit seam сделан (R-44), SSE-транспорт — in-process store listeners (R-26) |
| **R-43** PostgreSQL + pgvector | **partial / BLOCKED** (нужен PG) | `9b2d6bf` | `scripts/pg-migration.ts export|verify`: детерминированный SQLite→NDJSON (stable-stringify + сортировка) с `manifest.json` (rows + sha256 по каждой таблице) и проверкой идентичности; `docs/POSTGRES-MIGRATION.md`: таблица соответствий SQLite→PG, эскиз DDL (JSONB, TIMESTAMPTZ, `vector(384)` + HNSW), порядок миграции, тест идентичности, RLS-план, откат через `GRIHA_STORAGE_DRIVER`. | `npx tsx scripts/pg-migration.ts export … && verify …` на сиде: **export: 39 tables, 12 rows; verify OK: 39 tables identical** | **BLOCKED (owner+engineer):** PostgreSQL 16 + pgvector на staging, `GRIHA_PG_URL`; реализация `@griha/secretary-data-pg` и загрузка NDJSON → PG; feature flag `GRIHA_STORAGE_DRIVER` |
| **R-44** Redis/S3 | **partial / BLOCKED** (нужна инфраструктура) | `9b2d6bf` | В `apps/api/src/app/rate-limit.ts`: интерфейс `RateLimitStore` + `MemoryRateLimitStore` (по умолчанию) + инъекция `createRateLimiter({ store })` — готовая точка для Redis-адаптера без изменения роутов. `docs/SCALE-INFRA-REDIS-S3.md`: план (Redis rate-limit/pub-sub, S3/MinIO ключи объектов, fallback, тесты, откат env). | `apps/api/src/security-hardening.test.ts` describe «rate-limit store seam» (кастомный store получает счётчики, 3-й запрос → 429) | **BLOCKED:** Redis 7 + MinIO на staging, креды; адаптеры `RedisRateLimitStore`, Redis pub/sub для SSE (сейчас fallback на поллинг БД уже есть), `S3BlobStore` |
| **R-45** multi-tenant/RLS, квоты, onboarding | **partial** | `9b2d6bf` | Квота пользователей на tenant: `GRIHA_TENANT_MAX_USERS` (default 100, `0` = без лимита), проверка в `POST /api/app/auth/invite/claim` по `peekInvite` (невалидный/использованный invite не расходуется, `429 tenant_user_quota_exceeded`); `tenantUserCount`/`peekInvite` в store; invite-only остаётся по умолчанию. | `apps/api/src/tenants.test.ts`: изоляция tenant A↔B (чат/вложения/память/members/usage/grants → 404/пусто); квота (2-й пользователь ok, 3-й → 429, invite не сгорает, `0` = unlimited) — api 182/182 | **BLOCKED:** RLS-политики — только на PostgreSQL (после R-43); квоты по количеству чатов/сообщений/размера файлов на tenant не добавлялись (только users); открытая регистрация — существующий флаг агента `GRIHA_OPEN_REGISTRATION` (вне API) |
| **R-46** нагрузка, хаос, DR | **partial** (отчёт готов; staging/имя) | `9b2d6bf` | `scripts/load-test.ts` (in-process, НЕ на проде): датасет 1000 сообщений / 1000 памяти / 100 задач / 100 напоминаний; замеры p50/p95: `appendMessage` 0.35/0.48 мс, `listMessages(60)` 0.17/0.26, `appendEvent` 0.14/0.21, `listEvents(afterSeq)` 0.06/0.12, `buildDialogueContext` (1000 памяти) 1.19/1.49, turn pipeline (mock) ~7.6/14.0; **SSE fan-out 50 подписчиков → 50/50 за ~9 мс**; chaos: провайдер 503 → turn failed, следующий turn completed; отчёт `docs/audit/load-report-2026-12-19.json`. `scripts/restore-drill.ts`: seed → `backupFullState` → restore в новый каталог → sha256 манифеста, `quick_check`, совпадение counts (users/messages/conversations/usage), master.key/attachments/exports. CI-шаги: restore-drill + load-test. | `npx tsx scripts/load-test.ts` — отчёт; `npx tsx scripts/restore-drill.ts` → **restore drill OK** (users=1, conversations=1, messages=5, usage=120, checksums OK, quick_check ok) | Нагрузка k6/внешние клиенты и 2-процессный режим — **BLOCKED** (нужен staging); kill -9 worker/реальный рестарт под нагрузкой — не моделировались; отчёт — на текущем single-node |

## W4. Wave 4 (R-47…R-50) — не выполняется (out-of-scope / BLOCKED по DECISIONS)

| ID | Статус | Причина |
|---|---|---|
| R-47 Биллинг/тарифы | **out-of-scope / BLOCKED** | DECISIONS §3: «проект пока бесплатный; биллинг/платежи/тарифы откладываются; провайдер оплаты — отдельным решением позже». Нужно решение владельца и платёжный провайдер. |
| R-48 Google OAuth Calendar/Gmail | **BLOCKED** | DECISIONS §2: Google login не делаем, OAuth-интеграция отложена; нужны OAuth-креды владельца (`GRIHA_GOOGLE_CLIENT_ID/SECRET`). Код коннекторов (включая mock) уже есть. |
| R-49 Realtime speech-to-speech | **out-of-scope** | DECISIONS §6: вне первого релиза; платный трафик/провайдер. Текущий контур: запись → STT → ответ → TTS (R-17/R-23). |
| R-50 Native iOS/Android, ACP/coding sandbox | **out-of-scope** | DECISIONS §6: отдельный продукт, не входит в 100/100 первого релиза. |

## W3.2 Проверки после последней правки (`9b2d6bf`)

typecheck **37/37**, lint **PASS**, build **22/22**; secretary-core 6/6, secretary-data 12/12, providers 16/16, tts 5/5, stt 12/12, **api 182/182**; `npx tsx scripts/eval.ts` **13/13**; `npx tsx scripts/load-test.ts` — отчёт сгенерирован (SSE 50/50, chaos recovered); `npx tsx scripts/restore-drill.ts` — OK; `npx tsx scripts/pg-migration.ts export|verify` — OK (39 таблиц); `deploy/test-update-safe.sh` PASS; `scripts/doc-check.sh` PASS; `npm run test:e2e` — **BLOCKED** (`libglib-2.0.so.0`, CI); `npm audit --omit=dev --audit-level=high` — 0 high/critical.

## W3.3 Что осталось владельцу/инженеру (Wave 3)

1. R-43: PostgreSQL 16 + `pgvector`/`pg_trgm` на staging + `GRIHA_PG_URL` → реализация PG-репозиториев, загрузка `pg-migration.ts export` и `verify`, тест на копии дампа, `GRIHA_STORAGE_DRIVER=postgres`.
2. R-44: Redis 7 + MinIO (креды) → Redis rate-limit store (та же `RateLimitStore`), Redis pub/sub для SSE, S3-адаптер блобов.
3. R-45: RLS-политики на PG (после R-43); согласовать лимиты tenant (сейчас только `GRIHA_TENANT_MAX_USERS=100`).
4. R-46: повторный load-test/restore-drill на staging-копии (реальные 2 процесса, k6), приложить отчёт; решения по Wave 4 (R-47…R-50) — отдельные.

---

# ДОПОЛНЕНИЕ 4 — доработки после Wave 3 (закрытие остатков)

**Дата:** 2026-12-19 · **HEAD кода:** `0eab18d` · **Push:** `BLOCKED`.

| Пункт | Что сделано | Commit | Доказательство |
|---|---|---|---|
| **R-36 (AUD-BIZ-019)** `assignment.scope` | `assignmentAppliesToConversation` в `@griha/secretary-core` (`scope.conversationIds[]` / `scope.conversationId`; без scope — как раньше); применён в `worker.processToolBatch` (allowlist инструментов считается только по применимым поручениям) и в `context-builder` (текст поручения и схемы инструментов). R-36 теперь **done** полностью. | `d42eb41` | `packages/secretary-core/src/index.test.ts` (scope-кейсы), `apps/api/src/security-allowlist.test.ts` (задача в чате вне scope → `permission_denied`, в разрешённом чате → создаётся); secretary-core 7/7 |
| **R-42** (продвижение) | Чат (`createChatRoutes`), approvals (`createApprovalRoutes`) и вложения (`createAttachmentRoutes`) переведены на репозитории (`conversations/messages/turns/attachments/approvals` — через `Repositories`, дефолт — SQLite-адаптер); `app/index.ts` передаёт `repositories`. | `b05158a` | `apps/api/src/repositories.test.ts`: подмена `conversations.get → null` даёт 404 в чат-роуте (доказывает, что роут читает через репозиторий); api 183/183 |
| **R-33/R-40** виджеты PWA | Блок `calendar` в PWA-виджетах рендерится месячной сеткой (`.calendar-grid`, Пн–Вс, сегодня/вне месяца, до 3 событий + «+N», несортированные события списком) — паритет с Mini App; стили добавлены; пустой список — «Событий нет». | `0eab18d` | `typecheck`/`build` PWA; CSS `.calendar-card` (использует существующие `.calendar-grid/.calendar-cell/.calendar-daynum`) |

**Проверки после последней правки (`0eab18d`):** typecheck 37/37, lint PASS, build 22/22; secretary-core 7/7, secretary-data 12/12, providers 16/16, tts 5/5, stt 12/12, **api 183/183**; eval 13/13; restore drill OK; load report генерируется; doc-check PASS; update-safe PASS; e2e — `BLOCKED` (libglib); audit — 0 high/critical.

**Остаток после доработок:** R-42 — tasks/memory/worker по-прежнему напрямую через store (репозитории покрывают conversations/messages/turns/usage/approvals/notifications/attachments); R-33/R-40 — e2e-прогон (Playwright) и iPhone-чек-лист; R-40 — вкладки виджетов как отдельные табы (сейчас последовательные секции); внешние блокеры R-43/R-44/R-45(RLS)/R-46(staging) без изменений.

---

# Локальная приёмка и перенос в main (2026-12-19)

Bundle `griha-ai-all-waves.bundle` проверен (`git bundle verify`: requires/contains OK), все 37 коммитов применены в локальный `main`.

Дополнительно исправлено после переноса:
- `POST /transcribe`: allowlist корней теперь включает `/tmp` и его реальный путь (macOS), чтобы штатный `voice.ogg` из `/tmp` не отклонялся с 400.
- `e2e/mobile.spec.ts`: навигация после thread-экрана через `chat-back` (нижняя навигация в чате скрыта по дизайну), а не через невидимый bottomnav.
- `e2e/secretary.spec.ts`: неоднозначный локатор usage-строки «Сегодня» (появилась строка breakdown) — берётся первая.
- `apps/render-cli`: актуализированы ожидания `list-templates` (добавлен существующий шаблон `timesheet-report`).
- `package-lock.json`: синхронизирован `engines.node >=22`.

Проверки после последних правок:
- `npm run typecheck` — 37/37 PASS
- `npm run lint` — PASS
- `npm run build` — 22/22 PASS
- `npm test` — 32/32 задач PASS; `@griha/agent` 2037/2037, `@griha/api` 183/183
- `npm run test:e2e` — 10/10 PASS
- `npx tsx scripts/eval.ts` — 13/13 PASS
- `npx tsx scripts/restore-drill.ts` — OK
- `npx tsx scripts/load-test.ts` — OK (SSE fan-out 50/50)
- `npx tsx scripts/pg-migration.ts export|verify` — OK
- `bash deploy/test-update-safe.sh` — PASS
- `bash scripts/doc-check.sh` — PASS
- `npm audit --omit=dev --audit-level=high` — 0 high/critical
