# План аудита Griha AI для независимого агента-аудитора

**Дата:** 2026-12-19  
**Аудируемая версия:** `main` = `2ce645dd06c73b4b1491a9e188be6f0e26bb5350`  
**Репозиторий:** https://github.com/demossml/grihaAi  
**Режим аудита:** read-only по отношению к коду приложения; писать можно только отчёт и план действий в `docs/audit/`.

---

## 1. Цель аудита

Проверить, что Griha AI реально достигает заявленной миссии и не теряет деньги/время/права в коде, а не только в документации.

Главные вопросы аудита:

1. **Бизнес-логика:** работает ли секретарь как личный секретарь руководителя и как корпоративный секретарь компании; соблюдаются ли роли, права, изоляция и сценарии сотрудников/общих чатов.
2. **Экономика токенов:** где именно тратятся токены, есть ли скрытые/лишние LLM-вызовы, действительно ли работают лимиты и бюджеты, сколько стоит каждая функция.
3. **Скорость и горячие пути:** где код выполняется быстро, а где тормозит; какие действия пользователя запускают лишнюю работу, запросы к БД, эмбеддинги, рендер или LLM.
4. **Технологии и архитектура:** соответствуют ли выбранные технологии (SQLite, sqlite-vec, Node/Hono, pi.dev, PWA, локальный голос) задачам и где пределы.
5. **Надёжность и безопасность:** утечки, IDOR, обход прав/approvals, потеря сессий/данных, сбои провайдеров, backup/restore, наблюдаемость.
6. **Достоверность документации:** что заявлено в ТЗ/планах и что фактически есть в коде и тестах.

**Не цель:** переписать приложение, сделать SaaS-миграцию с нуля или запускать production-операции. Аудит должен найти факты, доказательства и приоритеты.

---

## 2. Откуда взять исходники и документы

### 2.1. Исходники
```bash
git clone --depth 1 --branch main https://github.com/demossml/grihaAi grihaAi-audit
cd grihaAi-audit
git rev-parse HEAD
```
Если репозиторий закрыт - использовать выданный GitHub-доступ/токен, не логировать его. Не работать в основной рабочей копии владельца: только отдельный клон/временная папка.

### 2.2. Документы (читать до кода)
Обязательно прочитать:
- `docs/MASTER-PLAN-GRIHA.md` - миссия, принципы, current state, оставшийся план.
- `docs/TECHNICAL-SPECIFICATION-GRIHA.md` - ТЗ, функциональные/нефункциональные требования, API, данные, деплой.
- `docs/DECISIONS.md` - принятые решения (голос локальный, SaaS поэтапно, биллинг отложен, Google OAuth отложен, Cloudflare не используем).
- `docs/PLAN-COMPANY-CHAT-SECRETARY.md` - общие чаты, mention-only, сотрудники, напоминания.
- `docs/PLAN-ECONOMY-DIALOGUE.md` - экономный диалог, бюджет токенов, голосовой режим.
- `docs/IMPLEMENTATION-PLAN-T3-MOBILE-COMPOSER.md`, `docs/PLAN-T3-MOBILE-COMPOSER.md` - UX чата.
- `docs/AUDIT-REPORT-GRIHA.md`, `docs/audit-fix-plans/`, `docs/AUDIT-PLAN-GRIHA.md` - предыдущий аудит и исправления (проверить, что реально закрыто).
- `docs/T3-CODE-ADAPTATION` (`docs/t3-code-adaptation/`) - какие паттерны T3 взяты.
- `docs/VOICE-STT-SETUP.md`, `docs/SECRETARY-PWA.md`, `docs/SECURITY.md`, `docs/SLO.md`.

### 2.3. Карта кода
- `apps/api/src/app/` - ядро PWA API: auth, providers, turns, notifications, connectors, turns/context-builder.
- `apps/api/src/routes/app/` - chat, voice, memory, tasks, approvals, jobs, widgets, push, connectors, environments, attachments, skills.
- `apps/api/src/index.ts` - сборка Hono, readiness, legacy routes, static PWA.
- `apps/secretary/` - PWA `/app/`: `src/app.ts`, `src/styles.css`, `public/sw.js`, `index.html`.
- `apps/agent/` - Telegram-бот, pi.dev runtime, skills, documents, OCR/PDF/Excel, memory, learning.
- `apps/mini-app/` - Пульт Mini App.
- `packages/secretary-core` - типы, capabilities, permission modes, canonical JSON, detectGrishaAddress.
- `packages/secretary-data` - SQLite store, миграции, RAG/sqlite-vec, approvals, jobs, notifications, connectors, invites/assignments, retention.
- `packages/providers` - OpenAI-compatible/DeepSeek adapter, Vision, model catalog, URL/SSRF policy, crypto, key rotation.
- `packages/stt`, `packages/tts`, `packages/embeddings` - локальные/внешние провайдеры.
- `packages/widgets`, `packages/skills`, `packages/render-*`, `packages/tts`.
- `deploy/` - update-safe, backup, systemd/Quadlet, env example.
- `e2e/` - Playwright PWA тесты, fixture server.
- `.github/workflows/ci.yml` - CI.

---

## 3. Контекст: что мы хотели достичь

Проверять реализацию нужно относительно этих целей, а не только относительно кода.

### 3.1. Продуктовые цели
1. **Личный секретарь владельца:** Telegram + PWA `/app`, текст/голос/файлы/изображения, задачи/напоминания/память, approval для действий, виджеты, отчёты.
2. **Корпоративный секретарь:** владелец приглашает сотрудников; у каждого личный чат с Гришей и ограниченный дневной бюджет; сотрудники видят только выданные общие чаты и свои поручения; права настраиваются.
3. **Общий чат сотрудников:** обычное общение людей; Гриша по умолчанию не отвечает на каждое сообщение, а только по обращению (`Гриша, ...`, `@griha`, reply) или если включён `always`; пассивные сообщения сохраняются как контекст без LLM-вызова; напоминания в чате работают; viewer не пишет.
4. **Экономный диалог:** короткий контекст, summary, top-K памяти, JIT-инструменты, лимиты вывода, model roles, usage ledger, дневные лимиты пользователя/чата.
5. **Локальный голос:** серверные faster-whisper + Piper; continuous mode с VAD/паузами/филлером/barge-in; браузерный fallback; iPhone-совместимость.
6. **Безопасность:** capability-права, изоляция tenant/user/chat, approvals, шифрование секретов, rate limiting, SSRF, audit, retention.
7. **Масштаб:** сейчас SQLite+WAL+sqlite-vec; на SaaS-этапе PostgreSQL+pgvector, Redis/S3 по необходимости; биллинг отложен, проект бесплатный.

### 3.2. Заявленные сильные стороны (проверить, а не верить)
- mention-only не вызывает LLM для обычных сообщений общего чата;
- контекст ограничен бюджетом и не тащит весь чат/все инструменты;
- системные/пользовательские/чатовые бюджеты реально блокируют вызов;
- usage фиксирует реальные или оценочные токены по моделям/ролям;
- память изолирована по tenant/user/chat и не утекает;
- локальный голос работает без браузерного STT;
- файлы/PDF/изображения обрабатываются безопасно;
- тесты/CI и production readiness подтверждают заявления.

---

## 4. Что и как проверять

### A. Бизнес-логика и права

Проверить по коду и сценариям:
1. **Авторизация:** pairing code, sessions, logout/revoke, cookie flags, dev-login/prod guard, invite registration (`/app/?invite=`, Telegram `/register`), `GRIHA_OPEN_REGISTRATION`.
2. **Роли:** `owner`, `admin`, `member/employee`, `viewer`; capabilities в `ROLE_CAPABILITIES`; capability middleware на всех `/api/app/*`; overrides (`user_capabilities`); защита от расширения прав.
3. **Изоляция:** GET/PATCH/DELETE conversations, messages, tasks, reminders, memory, attachments, widgets, approvals, jobs, providers, connectors, assignments, invites, members. Проверить IDOR: чужой id → 404/403; личный чат одного сотрудника не виден другому; общий чат виден только участникам.
4. **Общие чаты:** `kind=group`, `aiMode=mention_only/always/silent`, `passiveContext`, `proactiveReminders`, `tokenBudgetDaily`; кто может менять настройки; viewer read-only.
5. **Mention-only:** обычное сообщение: сохраняется, событие/`conversation_events` есть, `turn` не создан, LLM не вызван; обращение в начале, `@griha`, reply на сообщение Гриши; «Гриша» в середине фразы не триггер; `always` работает; личный чат всегда вызывает.
6. **Напоминания:** создание в личном/общем чате, `scope=chat`, доставка в чат/notifications, идемпотентность, повтор не дублирует, timezone/DST, завершение/удаление, Telegram chatId/Web Push.
7. **Сотрудники/поручения:** invite employee без общего чата; `assignments`, `assignment_events`, `allowedTools`, `scope`; инструмент вне allowlist → `permission_denied`; tool при отсутствии поручения; владелец видит прогресс; сотрудник видит только свои.
8. **Файлы/вложения:** upload/download/delete, лимиты, MIME/расширение, path traversal, owner/tenant, PDF text, image vision, OCR-ограничения.
9. **Провайдеры/ключи:** BYOK, шифрование, `keyHint`, rotation, `checkLimits`, платформенный ключ только owner/admin/shared flag, unsupported provider kinds скрыты/отклонены.
10. **Виджеты/коннекторы/MCP/окружения:** access policy, membership, launch token, revoke/expiry, OAuth state/refresh/disconnect, token encryption, MCP catalog scopes, peer list без token.

**Артефакт:** матрица «сценарий → ожидаемо → факт → доказательство (файл/строка, тест, curl)».

### B. Экономика токенов и бюджетирование (главный приоритет)

Построить **карту всех LLM/embedding/vision/STT/TTS вызовов**. Найти в коде:
```bash
rg -n "createProviderAdapter|\.chat\(|\.embed\(|embedBatch|transcribe|synthesize|fetchImpl|provider_usage|recordUsage|dailyTokenBudget|tokenBudgetDaily|buildDialogueContext|maybeSummarizeDialogue|selectToolNames|maxTokens|maxOutput|contextTokens|toolSchemaTokens|vision|deepseek-flash" apps packages
```
Для каждого вызова зафиксировать:
- триггер (какой endpoint/сообщение/действие/фоновая задача);
- путь кода (файл, функция, строка);
- модель/роль и `maxTokens`;
- из чего состоит prompt: system, summary, history (сколько сообщений/токены), memory top-K, tool schemas, attachments/PDF/image base64, tool results;
- retries/timeout/дублирование (например, summary, background jobs, subagent, напоминания, embeddings);
- записывается ли usage; реальный или оценочный; input/output/cost;
- проверяются ли лимиты **до** вызова: пользователь, чат, провайдер (RPM/daily/monthly).

Обязательно проверить гипотезы потерь:
1. **Пассивный общий чат:** не создаёт ли он `turn`, не запускает ли worker/LLM/embedding на каждое сообщение; не вызывается ли LLM для системных/сервисных событий.
2. **Context builder:** не превышает ли реальный prompt бюджет; не дублируются ли system/summary/history; не попадают ли все tools вместо JIT; не вырос ли summary/память; не отправляются ли лишние tool results/таблицы; не учитывается ли токенайзер приблизительно там, где нужна точность.
3. **Model routing:** `chat` использует fast? `agent` main? vision только при image? Не уходит ли `deepseek-reasoner`/дорогая модель на бытовой диалог; не подставляется ли vision для всех сообщений.
4. **Retries/дубли:** повторный вызов после таймаута/отмены/ошибки; дубли notifications/напоминаний; summary на каждом сообщении; embeddings на каждое сохранение памяти; subagent/background jobs без ограничений; при `cancel` не продолжается ли стрим.
5. **Бюджеты:** `dailyTokenBudget` и `tokenBudgetDaily` реально проверяются до вызова? Что при `0` (без лимита)? Кто платит, если провайдер не вернул usage? Учитываются ли оценочные токены? Не сбрасывается ли бюджет при pagination/steam; race conditions.
6. **Vision/файлы:** размер base64, число изображений, PDF text, повторная отправка; лимиты; стоимость vision.
7. **Usage/UI:** совпадает ли usage ledger с реальными вызовами; корректны ли breakdown (context/summary/memory/tool/cache); отображается ли стоимость; есть ли вызовы без записи usage.
8. **Фоновые задачи:** `digest`, `reminder_dispatch`, `subagent`, cron; используют ли они платформенный ключ; лимиты/бюджеты; нужны ли они вообще.

**Формат результата:** таблица «Путь/функция → триггер → частота → avg/max токенов → риск потери → что исправить → оценка экономии». Отдельно: топ-10 мест потерь токенов с оценкой %/токенов и доказательством. Проверить реальные цифры на mock/локальном стенде: считать usage/размеры prompt; можно инструментировать в временном тесте, не коммитя изменения.

### C. Скорость, горячие пути и производительность

Проверить и по возможности измерить:
1. **Turn path:** `POST /chat/:id/messages` → createTurn → worker tick/claim → context-builder (history/memory/embeddings/attachments) → provider stream → SSE → finish. Где блокирующие synchronous SQLite-запросы в event loop, лишние круги.
2. **SSE:** polling интервал, количество запросов к БД на каждого подписчика, reconnect/afterSeq, лишние full-list/event serialization, memory/CPU при 10-50 соединениях.
3. **Context-builder:** `listMessages`, поиск памяти по словам (несколько `listMemory` подряд), embeddings на запрос, `sqlite-vec` query, fallback cosine по всем векторам, сериализация, оценки токенов.
4. **Store/SQLite:** индексы на `messages`, `turn_events`, `notifications`, `provider_usage`, `memory_items`, `memory_embeddings`, `conversation_events`, `conversations`; N+1; `listAudit`; full table scans; WAL/checkpoint; размер БД.
5. **PWA:** `render()` на каждый delta; re-render всей ленты; перерисовка composer/скролл; размер DOM; service worker; загрузка больших вложений; `localStorage`.
6. **Voice:** MediaRecorder chunk/start, VAD, STT/TTS latency, timeout; обработка аудио на сервере; temp files/cleanup.
7. **Background jobs:** `tick()` интервал, lease, claimNextTurn/Job, requeue stale, dispatch reminders/notifications; что выполняется на каждый tick при пустой очереди.
8. **Network/provider:** timeout/idle/backoff, обрыв, отмена; очередь ожидания; лимит SSE.
9. **Бенчмарк:** локальный стенд с mock-провайдером/реальной БД: 100/1000 сообщений, 10/50 SSE, 1000 memory, 100 tasks; замерить p50/p95 времени/запросов; не запускать реальные платные вызовы массово.

**Формат результата:** hot-path карта + «быстро/медленно/почему», узкие места с файлами/строками, конкретные оптимизации (индексы, кэш, batching, async, лимит, debounce, worker loop, SSE).

### D. Технологии и архитектура

Оценить:
- Node/TS/Hono, SQLite/better-sqlite3, `sqlite-vec`, `pi.dev`, PWA vanilla TS, SSE, `web-push`, `pdfjs-dist`, STT/TTS/embeddings адаптеры.
- Границы модулей, дублирование, циклические зависимости, размер/связанность, обработка миграций БД, совместимость старых БД (ALTER TABLE/ensureColumn).
- Соответствие решениям: локальный голос; SQLite сейчас / PostgreSQL+pgvector на SaaS; no Cloudflare; Google OAuth отложен; billing отложен.
- Риски масштабирования: один API-процесс + TurnWorker + SQLite; несколько реплик/tenant; очередь; S3; RLS.
- Что стоит упростить/удалить (dead code, дублирующиеся адаптеры, старые пути).

### E. Безопасность и приватность

Проверить:
- auth/session/cookie (`HttpOnly`, `Secure`, `SameSite`), logout revokes server session, brute-force/rate limit, dev-mode endpoints;
- IDOR/tenant/user/chat isolation по всем таблицам/роутам, соавторство/участники;
- capability matrix и обходы (member/viewer/employee/owner), `PATCH /me`, approvals, assignment tool allowlist;
- шифрование секретов (AES-GCM/AAD), master-key rotation, отсутствие утечки ключей/токенов в API/logs/ошибках;
- SSRF (provider/connector URLs, redirects, private IP, DNS), path traversal (attachments, voice assets), XSS (PWA templates, chat content, widget payloads), CSRF/Origin, file upload MIME/size;
- prompt injection из вложений/ссылок/памяти → tool calls; approvals/high-risk; shell/child_process/agent paths;
- rate limits по auth/chat/voice/SSE/attachments/widgets; лимиты размеров; audit/retention; PII в логах;
- CSRF/Telegram initData/HMAC, widget launch token/membership, OAuth state/refresh/revoke.

### F. Надёжность и эксплуатация

- Turn/job state machine: lease, retry, cancel, timeout, recovery после рестарта; дубли; idempotency.
- SSE resume/afterSeq/drop; события при waiting approval; cancel посреди стрима.
- Notifications: claim/retry/backoff/idempotency/partial/failed/Gone subscription; reminder dispatch; duplicate prevention.
- Backup/restore: скрипты, где лежат БД/секреты, воспроизводимость; update-safe rollback; readiness checks (`/ready`), worker/provider/storage.
- Retention/compaction: события/usage/audit/voice assets/attachments; рост SQLite.
- Ошибки провайдеров/Telegram/сети/VPN: timeout, retry, деградация; логи без секретов.
- CI/тесты: проверка, что CI реально запускает нужные пакеты/тесты/E2E, что `npm ci` воспроизводим, lockfile; npm audit/secret scan.

### G. UX и функциональные потоки

Проверить сценарии (в т.ч. тесты/headless):
1. Владелец входит в PWA, видит чат, шлёт текст/фото/PDF, получает потоковый ответ и Vision/OCR по возможностям.
2. Автоголос: доступность при `serverStt`, запись, VAD, авто-отправка, филлер, озвучка, barge-in; iPhone viewport/composer.
3. Сотрудник: invite-link/Telegram, личный чат, бюджет, поручения, общий чат mention-only, viewer read-only.
4. В общем чате: обычное сообщение не вызывает Гришу; `Гриша, ...` вызывает; reply вызывает; напоминание приходит; события/SSE.
5. Approvals: запрос, approve/reject, одноразовость, audit; dangerous tool.
6. PWA attachments: paperclip/file chooser на мобильном, upload, chip/remove, send без текста, PDF text, image vision.
7. PWA settings: providers, usage/budget, Web Push, connectors, skills, employees/assignments; ошибки/404/offline.
8. Widgets: access/member/token/revoke; 6.7 Coffee табель/календарь; mobile layout.

### H. Документация vs код

Сверить утверждения `docs/TECHNICAL-SPECIFICATION-GRIHA.md`, `docs/MASTER-PLAN-GRIHA.md`, `docs/PLAN-COMPANY-CHAT-SECRETARY.md`, `docs/DECISIONS.md` с фактическим кодом/тестами. Отдельно отметить:
- что заявлено реализованным, но отсутствует;
- что есть, но не описано;
- что отложено/blocked (Google OAuth, billing, serverStt env на сервере, live Telegram-группы, реальный iPhone).
Не считать известные ограничения багами, если они честно задокументированы; отмечать, если документация вводит в заблуждение.

---

## 5. Обязательные проверки и команды

В чистом клоне:
```bash
npm install
npm run typecheck
npm run lint
npm run build
npm test -w @griha/secretary-core
npm test -w @griha/secretary-data
npm test -w @griha/providers
npm test -w @griha/stt
npm test -w @griha/tts
npm test -w @griha/embeddings
npm test -w @griha/api
npm test -w @griha/agent
npm run test:e2e
npm audit --omit=dev --audit-level=high
```
Зафиксировать точные числа/ошибки. Если тест/сборка недоступны (нет сети/браузера/нативных бинарников) - указать `BLOCKED` и что именно пробовали.

Дополнительно:
- secret scan по репозиторию (без тестовых фикстур);
- tracing/логирование provider calls на локальном mock-провайдере (не использовать реальные ключи без необходимости);
- временные скрипты/патчи **не коммитить**; после аудита удалить;
- для бизнес-сценариев использовать `e2e/fixture-server.mjs`/локальный сервер и тестовые данные;
- production-проверки (Telegram/iPhone/HTTPS) - только описать как `BLOCKED`, если нет доступа; не пытаться получить секреты.

---

## 6. Классификация находок и доказательства

Каждая находка:
- **ID** (`AUD-01`, ...);
- **severity:** `Blocker` / `Critical` / `High` / `Medium` / `Low`;
- **область:** Business / Tokens / Performance / Security / Reliability / UX / Docs;
- **факт и доказательство:** `файл:строка`, команда/вывод, тест, воспроизведение;
- **ожидание vs реальность** (со ссылкой на ТЗ/план);
- **причина** (root cause);
- **исправление** и **регрессионный тест**;
- **оценка эффекта** (токены/деньги/латентность/риск/приоритет).

Не включать догадки как подтверждённые баги: помечать `[гипотеза]` и писать, как проверить.

---

## 7. Что должно быть в итоговых файлах

Аудитор создаёт в `docs/audit/` (в клоне/рабочей копии):

### 7.1. `AUDIT-REPORT-<YYYY-MM-DD>.md`
1. Снимок: repo URL, branch, commit, дата, что запускалось.
2. Итог: GO / GO WITH CONDITIONS / NO-GO для production и 100/100; счётчики:
   - проведённые проверки и результаты;
   - критичные/высокие находки;
   - оценка потерь токенов по категориям;
   - performance hotspots.
3. Полная таблица находок с доказательствами.
4. **Карта LLM/embedding/Vision/STT/TTS-вызовов** и расхода токенов:
   - путь, триггер, модель, контекст, лимиты, usage;
   - топ-10 источников потерь/рисков;
   - соблюдение/нарушение бюджетов.
5. **Карта hot paths** и замеры/узкие места.
6. Матрица бизнес-логики и прав (owner/employee/viewer/shared chat/mention-only/assignments).
7. Матрица технологий/архитектуры/рисков.
8. Матрица ТЗ/планов vs факта (реализовано/частично/нет/blocked).
9. Security/privacy/reliability обзор.
10. Что не удалось проверить (`BLOCKED`) и что нужно от владельца/инженера.

### 7.2. `ACTION-PLAN-TO-100-<YYYY-MM-DD>.md`
1. Цель 100/100 и критерии приёмки.
2. Приоритеты P0/P1/P2 с зависимостями:
   - P0: проверить/закрыть production-голос (serverStt/TTS), права/изоляцию, бюджеты, критические баги.
   - P1: токен-оптимизации, hot paths, performance, reliability, UX, недостающие тесты/наблюдаемость.
   - P2: SaaS/Postgres+pgvector/Redis/S3, нагрузка, опциональные фичи.
3. Таблица задач: ID, priority, файлы, изменение, acceptance test, ожидаемый эффект (токены/мс/риск), зависимость.
4. Топ-10 быстрых побед (quick wins).
5. Риски и решения владельца.

---

## 8. Порядок работы аудитора

1. Клонировать `main`, зафиксировать commit, прочитать документы и карту кода.
2. Запустить базовые проверки; записать результаты.
3. Провести статический аудит бизнес-логики/прав (A) и безопасности (E).
4. Построить карту LLM/стоимости (B), найти лишние вызовы/бюджеты; проверить на локальных сценариях/моках.
5. Профилировать hot paths (C): API/SSE/context/memory/PWA/job tick.
6. Проверить надёжность/ops (F), UX-сценарии (G), достоверность документации (H).
7. Сформировать отчёт и план; перепроверить ссылки на файлы/строки; не менять код приложения.

---

## 9. Критерий «аудит проведён качественно»

- Все обязательные команды выполнены или явно отмечены `BLOCKED`.
- Для каждой заявленной ключевой функции есть факт/доказательство.
- Есть **количественная оценка** токенов/вызовов/латентности хотя бы по основным путям; названы топ-10 потерь/рисков.
- Проверены mention-only, budgets, approvals, изоляция tenant/user/chat, employee assignments, file/vision, voice env flags.
- Находки не дублируют известные ограничения; они разделены на подтверждённые баги, риски, ограничения, blocked.
- В `ACTION-PLAN-TO-100` каждая задача имеет файлы, acceptance-тест и приоритет.
