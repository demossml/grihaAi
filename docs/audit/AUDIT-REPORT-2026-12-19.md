# AUDIT-REPORT — Независимый аудит Griha AI

**Дата:** 2026-12-19 · **Поток:** S (Synthesis) · **Владелец:** di Sh · **Режим:** read-only к коду приложения
**Связанные файлы:** `09-FINDINGS-REGISTER.md` (единый реестр), `ACTION-PLAN-TO-100-2026-12-19.md` (план), `ROADMAP-2026-12-19.md` (дорожная карта), разделы `01`–`08`, `findings/findings-*.md`, `APPENDIX-EVIDENCE/`.

---

## 0. Резюме и вердикт

**Вердикт для production: NO-GO в текущем виде.** После закрытия P0 (17 High-находок, из них 5 по токенам, 4 по надёжности, 4 по производительности, 2 по правам, 2 по безопасности) — **GO WITH CONDITIONS**.

**Вердикт для «100/100»: NO-GO.** Оценка зрелости по пяти осям: функциональность 7/10, экономика токенов 5/10, производительность 5/10, надёжность/эксплуатация 4/10, безопасность 6/10; документация 5/10. До «100/100» нужен ACTION-PLAN P0–P2.

**Что хорошо (подтверждено кодом/тестами):** mention-only не создаёт turn и LLM-вызов (S4: 0 запросов); контекст ограничен бюджетом (chat — 0 tools, `max_tokens=300`; agent — 1–2 JIT-tool, `max_tokens=600`; summary экстрактивный, без LLM); дневной лимит пользователя и лимит общего чата блокируют вызов **до** провайдера; IDOR-изоляция по tenant/user/chat — PASS по всем проверенным сущностям; шифрование секретов AES-GCM/AAD и ротация ключа; approvals одноразовые по `actionHash`; SSRF-политика провайдеров (кроме DNS), safe-пути файлов; `npm ci` воспроизводим, typecheck/lint/build/тесты ядра — зелёные.

**Что блокирует production (P0):**
1. `AUD-SEC-001` — allowlist инструментов поручения не enforced (сотрудник может вызывать любой tool); `AUD-SEC-002` — любой пользователь поднимает себе `dailyTokenBudget`/`permissionMode` через `PATCH /me`.
2. `AUD-BIZ-001` — viewer может создать чат, писать, вызывать AI и создавать напоминания; `AUD-BIZ-002` — admin приглашает admin.
3. `AUD-TOK-001` — дефолтные модели DeepSeek (`deepseek-chat`/`deepseek-reasoner`) отключены вендором с 2026-07-24, новый ключ с дефолтами не работает; `fast == main`; `AUD-TOK-002/003/004/008` — subagent, отмены/approval и Telegram-рантайм вне учёта и лимитов, `costUsd=0` → месячный cost-лимит мёртв.
4. `AUD-TECH-001` — turn навсегда висит в `waiting_approval` после TTL; `AUD-TECH-003/005` — backup/update-safe теряет `master.key`/attachments/voice, нет auto-rollback, часть данных в контейнере пишется мимо volume; `AUD-TECH-006` — рестарт переигрывает turn с дублями side-effects и двойной оплатой LLM.
5. `AUD-PERF-001/002/003/005` — один single-flight воркер; синхронный SQLite на каждом чанке; SSE-reconnect дублирует поток; cosine-fallback блокирует event loop на 60–85 мс.

---

## 1. Снимок

| Параметр | Значение |
|---|---|
| Репозиторий | https://github.com/demossml/grihaAi |
| Ветка | `main` |
| HEAD | `aed29b9ff19fbfa4e735747729690c31f3309220` (= `2ce645dd06c73b4b1491a9e188be6f0e26bb5350` + docs-only коммит с планом аудита: `docs: add independent audit brief and token-economy checklist`) |
| Дата аудита / прогонов | 2026-12-19 (UTC) |
| Рабочая копия | `/workspace/grihaAi` (клон, read-only); стенды G1–G5 — отдельные копии `/workspace/G<n>-work`; результаты — только в `/workspace/AUDIT-GRIHA-2026-12-19/` |
| Окружение G0 | Node `v24.22.1`, npm `12.0.2`, Linux x86_64; `packageManager` в репо `npm@11.12.1`; в CI `node-version: 22` |
| Режим | read-only к коду, миграциям и прод-конфигам; платные LLM/STT/TTS-вызовы не выполнялись (mock/fake-fetch) |
| Потоки | G0 Baseline/tests; G1 Business; G2 Tokens; G3 Performance; G4 Tech/Reliability; G5 Security; G6 UX + Docs; S Synthesis |

**Что запускалось (G0, полный лог — `01-BASELINE-AND-TESTS.md`, `APPENDIX-EVIDENCE/G0-*`):**
`npm install` (exit 0; 3 install-скрипта заблокированы npm 12; 9 moderate уязвимостей), `npm ci` в чистой копии (exit 0; lockfile не изменён), `npm run typecheck` (37/37 задач, exit 0), `npm run lint` (900 файлов, 0 ошибок; 8 синтаксических правил), `npm run build` (22/22, exit 0), пакетные тесты: `secretary-core` 4/4, `secretary-data` 7/7, `providers` 10/10, `stt` 12/12 (+1 SKIP), `tts` 4/4, `embeddings` 3/3, `api` 92/92, `agent` **2028/2032** (4 падения — только отсутствие кириллического TTF; с `GRIHA_PDF_FONT_PATH` — 4/4 pass), `npm test` (turbo, все пакеты) — exit 1 на `render-tools` (тот же шрифт); `npm run test:e2e` — **BLOCKED** (chromium не стартует: `libglib-2.0.so.0`); `npm audit --omit=dev --audit-level=high` (exit 0; 0 high/critical, 9 moderate); ручной аналог CI secret scan (0 совпадений).
**Дополнительно:** локальные стенды G1–G5 с реальным SQLite/better-sqlite3 и fake-fetch/mock-провайдером; репро-тесты `G1-repro-*`, `G3-*`, `G4-*`, `G5-*`, `G2-measure*`.

---

## 2. Итог: вердикт, счётчики, потери токенов, hotspots

### 2.1. Вердикт

| Область | Вердикт | Обоснование |
|---|---|---|
| Production | **NO-GO** (до закрытия P0) | 17 High, включая 2 High-дыры безопасности, 2 — прав, 5 — токенов, 4 — надёжности, 4 — производительности; production-голос (`serverStt/serverTts`) не проверен (BLOCKED) |
| «100/100» | **NO-GO** | Нужны P0–P2: закрытие High, токен-учёт, hot paths, надёжность/эксплуатация, наблюдаемость, UX, тесты, затем SaaS-блокеры |
| После P0 | **GO WITH CONDITIONS** | Условия: 17 High закрыты и покрыты регрессиями; живая проверка DeepSeek-ключом; production-деплой/голос проверены на стенде |

### 2.2. Счётчики проверок и результатов

| Проверка | Результат |
|---|---|
| typecheck / build | PASS (37/37, 22/22) |
| lint | PASS формально (0 замечаний, но 8 синтаксических правил — `AUD-BASE-006`) |
| Пакетные тесты §5 плана | 7/8 пакетов PASS; `@griha/agent` 2028/2032 (шрифты — `AUD-BASE-002`) |
| Тесты всех пакетов (turbo) | 28/32 задач; падения — только render-шрифт; **12 пакетов (~90 тестов) вне CI** (`AUD-BASE-001`) |
| E2E (Playwright) | **BLOCKED** в sandbox; 7 сценариев на весь PWA (`AUD-BASE-007`) |
| `npm audit --omit=dev --audit-level=high` | PASS (0 high/critical; 9 moderate) |
| Secret scan | PASS по 3 шаблонам; покрытие узкое (`AUD-BASE-009`) |
| Бизнес-права (§4A) | 10/10 пунктов покрыты; IDOR/mention-only/PASS; ролевая модель FAIL (`AUD-BIZ-001/002`) |
| Экономика токенов (§4B) | 26 путей вызовов описаны; 0 платных вызовов; стенд S1–S10 |
| Производительность (§4C) | Бенчмарк выполнен; 14 находок; 4 High |
| Архитектура/надёжность (§4D/F) | 17 находок; 4 High |
| Безопасность (§4E) | 17 находок; 2 High, 7 Medium |
| UX/документация (§4G/H) | 11 UX + 8 DOC (после дедупликации 10 + 7 + 3 alt-ID) |

### 2.3. Находки

| Severity | Кол-во (уникальные) |
|---|---|
| Blocker | 0 |
| Critical | 0 |
| **High** | **17** |
| Medium | 43 |
| Low | 46 |
| **Всего** | **106** |

По областям: Security 18 · Business 19 · Tokens 13 · Performance 14 · Reliability 21 · UX 11 · Docs 10. (Детали, дедупликация и карточки — `09-FINDINGS-REGISTER.md`.)

### 2.4. Оценка потерь токенов по категориям

| Категория | Находки | Оценка потерь/риска | Доказательство |
|---|---|---|---|
| Telegram-рантайм (`apps/agent`, pi.dev) | TOK-008, TOK-014 | **100 %** расхода Telegram вне ledger и дневных лимитов; OCR 60/час/чат — единственный барьер; неограниченная история сессии | `quota-store.ts:70` без вызовов; `TelegramSessionPool.ts:1224`; `/usage` пуст |
| Фоновый `subagent` | TOK-002 | **100 %** вызова не учтено и не ограничено; `max_tokens` не задан → default вендора 8K/64K output на job | `worker.ts:383-430`; S8: 1 запрос, 0 строк usage |
| Отмена стрима и approval-ветка | TOK-003 | теряется частичный output + первый вызов approval-хода — до **~50–100 %** токенов хода | `worker.ts:759,807,812`; measure2: cancel → 0 строк |
| Денежный контроль | TOK-004 | `costUsd=0` всегда → месячный cost-лимит провайдера **мёртв**; UI `$0.0000` | `store.ts:2657`; `service.ts:203`; measure2 `checkLimits:null` |
| Vision/изображения | TOK-007 | **100 %** vision-токенов не в ledger; до 5×12 МБ base64 без ресайза; дубль user-сообщения | `worker.ts:290`; `chat.ts:9`; S5: 134 825 байт, 2 user-сообщения |
| Оценка токенов без usage | TOK-006 | недоучёт до **3.6×** (S3b: 4928 симв. ≈1232 ток. vs ledger 340); `chars/4` оптимистична для русского | `context-builder.ts:38-39,199-212`; S3b/S10 |
| Бюджеты в цикле и дефолты | TOK-009, TOK-010 | перерасход до **4×** лимита за agent-ход; дефолтный бюджет employee=0 (без лимита); день по UTC; группе **+50 %** контекста | `worker.ts:719-752`; `store.ts:1287-1299,2729-2734`; `context-builder.ts:153-156` |
| Thinking-режим DeepSeek | TOK-013 `[гипотеза]` | скрытые reasoning-токены **2–10×** output и латентность chat/vision (не измерено — BLOCKED) | `openai-compatible.ts:83-91`; доки вендора |
| Кэш/breakdown/TTS | TOK-005, TOK-011 | cache-hit всегда 0 (кэш в ~50× дешевле, не виден); TTS без суточной квоты; филлер ≈ $0.00225/ход при внешнем TTS | `openai-compatible.ts:181-182,219-220`; `voice.ts:113-140`; `app.ts:1058-1066` |

Ориентиры стоимости (DeepSeek V4.1 Flash, peak, за 1M: input cache-miss $0.30, output $1.20): chat-ход S1 (89 in + 4 out) ≈ **$0.000032**; agent-ход с 1 tool-call ≈ **$0.00016**; 4-итерационный agent-ход ≈ **$0.0007**. Деньги теряются не на длинном промпте, а на неучтённых и неограниченных вызовах.

### 2.5. Performance hotspots (замеры стенда G3)

| Hotspot | Замер | Находка |
|---|---|---|
| Single-flight TurnWorker, тик 500 мс | до +500 мс к старту; при стриме не идут уведомления/напоминания | PERF-001 |
| Синхронный SQLite на каждый чанк | 0.24–0.30 мс/чанк; 300 чанков = **91 мс** блокировки event loop; **85 SQL/turn** | PERF-002 |
| SSE reconnect | реплей `1,2,3,4,5,6` при `Last-Event-ID: 4` → дубли текста | PERF-003 |
| SSE-поллинг | 10 qps/соединение; 50 соединений = **500 qps** | PERF-004 |
| Cosine-fallback памяти | **58.7 мс p50 / 84.3 p95** на 1000×384 синхронно | PERF-005 |
| Контекст-билдер | 3.1/4.5 мс на 1k памяти; **11.9 мс p50 на 10k** (5 LIKE-запросов) | PERF-006 |
| Индексы | `SCAN voice_assets` (20k = 2.7 мс); post-filter usage/audit | PERF-007 |
| Retention/FS | `voice_assets` не чистятся; sync FS на файлах | PERF-008 |
| Быстрые места | `listMessages` 0.20–0.28 мс; `claimNextTurn` индекс; пустой `tick()` 0.337 мс; `listEvents` 0.025–0.061 мс | 04-PERFORMANCE §3 |

---

## 3. Полная таблица находок с доказательствами

106 уникальных находок (после дедупликации). Колонка «Файл / маршрут» — ключевое доказательство `файл:строка` из профильного реестра; полные поля (Expected vs Actual, Root cause, Fix, Regression test, Impact, Status) — в `findings/findings-*.md`, карточки High — в `09-FINDINGS-REGISTER.md` §4.

| ID | Severity | Area | Суть | Файл / строка (доказательство) | Alt-ID |
|---|---|---|---|---|---|
| **AUD-BIZ-001** | High | Business | Роль viewer может создать чат, писать, вызывать AI и создавать напоминания | apps/api/src/routes/app/chat.ts:110, 406-424, 441-467; packages/secretary-core/src/index.ts:436; packages/secretary-data/src/st… | — |
| **AUD-BIZ-002** | High | Business | admin может пригласить нового admin через POST /invites (обход admin_role_requires_owner) | apps/api/src/routes/app/invites.ts:7-12, 24-55; apps/api/src/routes/app/members.ts:32-33; packages/secretary-data/src/store.ts:… | — |
| **AUD-PERF-001** | High | Performance | Один TurnWorker: turn'ы строго последовательны, тик 500 мс, уведомления блокируют старт | apps/api/src/app/turns/worker.ts:169-219 (start/tick), 197-205 (dispatchDue/claim/executeTurn) | — |
| **AUD-PERF-002** | High | Performance | Синхронный SQLite на каждом чанке стрима (getTurn + appendEvent); 85 SQL-выполнений на turn | apps/api/src/app/turns/worker.ts:763-785 (цикл стрима), 777 (getTurn), 783 (appendEvent); packages/secretary-data/src/store.ts:… | — |
| **AUD-PERF-003** | High | Performance | SSE reconnect дублирует поток: ?afterSeq=0 перекрывает Last-Event-ID | apps/api/src/routes/app/chat.ts:326-331 (выбор initialSeq), apps/secretary/src/app.ts:528 (URL стрима) | — |
| **AUD-PERF-005** | High | Performance | Cosine-fallback по всем векторам блокирует event loop (58.7/84 мс p50/p95 на 1000 векторов) | packages/secretary-data/src/store.ts:2014-2085 (searchMemoryByVector), 2055-2078 (cosine fallback) | — |
| **AUD-SEC-001** | High | Security | assignment.allowedTools вычисляется, но не enforced — сотрудник исполняет любой tool | apps/api/src/app/turns/worker.ts:567-570, 560-654; POST /api/app/chat/:id/messages (turn worker); POST/api/app/assignments | AUD-UX-001, AUD-DOC-001 |
| **AUD-SEC-002** | High | Security | PATCH /me позволяет любому поднять dailyTokenBudget и включить permissionMode: auto_safe | PATCH /api/app/me — apps/api/src/app/index.ts:137-165; apps/api/src/app/auth/permissions.ts:15-16; apps/api/src/app/turns/worke… | — |
| **AUD-TECH-001** | High | Reliability | Turn навсегда остаётся в waiting_approval после TTL approval — expireApprovals не вызывается из tick | apps/api/src/app/turns/worker.ts:188-221; packages/secretary-data/src/store.ts:2458-2476; apps/api/src/routes/app/approvals.ts:19 | — |
| **AUD-TECH-003** | High | Reliability | update-safe.sh: нет auto-rollback, бэкап без master.key/attachments/voice, npm install --ignore-scripts, несуществующий griha-api.service | deploy/update-safe.sh:14-25,28,30-41 | — |
| **AUD-TECH-005** | High | Reliability | 7 мест homedir()/.grish-ai мимо GRISH_AI_HOME → потеря данных в контейнере и мимо backup | apps/agent/.pi/extensions/sqlite-rag-memory/index.ts:20; cron/index.ts:21; multi-agent/index.ts:14; proactive-assistant/index.t… | — |
| **AUD-TECH-006** | High | Reliability | Рестарт/lease-reclaim переигрывает turn → дубли tool side-effects и двойной расход LLM | packages/secretary-data/src/store.ts:1419-1438; apps/api/src/app/turns/worker.ts:692-717,449-507,806 | — |
| **AUD-TOK-001** | High | Tokens | Дефолтные модели DeepSeek (deepseek-chat/reasoner) отключены вендором с 2026-07-24; fast==main | apps/api/src/app/providers/service.ts:45, packages/providers/src/model-catalog.ts:45-49, apps/agent/.pi/extensions/telegram-bot… | — |
| **AUD-TOK-002** | High | Tokens | subagent-job вызывает LLM без maxTokens, без checkLimits/бюджета и без записи usage | apps/api/src/app/turns/worker.ts:383-430 (executeJob → subagent), apps/api/src/routes/app/jobs.ts:36-47 | AUD-SEC-010 |
| **AUD-TOK-003** | High | Tokens | usage не пишется при отмене стрима и для первого вызова approval-ветки | apps/api/src/app/turns/worker.ts:759, 777-780, 701-705, 807, 812-820 | — |
| **AUD-TOK-004** | High | Tokens | costUsd всегда 0 → месячный cost-лимит провайдера мёртв; UI показывает $0.0000 | apps/api/src/app/turns/worker.ts:313-331, packages/secretary-data/src/store.ts:2657, apps/api/src/app/providers/service.ts:203,… | — |
| **AUD-TOK-008** | High | Tokens | Telegram-рантайм (apps/agent) полностью вне usage-ledger и дневных бюджетов | apps/agent/src/runtime/providers/quota-store.ts:70; apps/agent/.pi/extensions/telegram-bot/index.ts:1106-1119; apps/agent/.pi/e… | — |
| **AUD-BASE-001** | Medium | Reliability | CI не запускает тесты 12 пакетов (включая stt/tts/embeddings), ~90 тестов вне CI | .github/workflows/ci.yml:27-33 | — |
| **AUD-BASE-002** | Medium | Reliability | 4 теста @griha/agent падают без кириллического TTF; CI/доки не ставят шрифт и не задают GRIHA_PDF_FONT_PATH | apps/agent/src/utils/reports/report-renderer.ts:92-101,122; .github/workflows/ci.yml:33 | — |
| **AUD-BASE-007** | Medium | UX | E2E BLOCKED в sandbox (нет libglib); покрытие — 7 сценариев на весь PWA (нет approvals/сотрудников/виджетов) | e2e/secretary.spec.ts (178 строк), e2e/fixture-server.mjs (31 строка), playwright.config.ts | — |
| **AUD-BIZ-003** | Medium | Business | Общий чат использует провайдера и личный бюджет автора, а не владельца/чата: employee без ключа не получает ответ | apps/api/src/app/turns/worker.ts:658-683, 719-734; apps/api/src/app/providers/service.ts:210-261; packages/secretary-core/src/i… | — |
| **AUD-BIZ-004** | Medium | Business | Chat-напоминание уведомляет (push/telegram) только создателя, не участников чата | apps/api/src/app/turns/worker.ts:223-262; apps/api/src/app/notifications/dispatcher.ts:217-260; packages/secretary-data/src/sto… | — |
| **AUD-BIZ-005** | Medium | Business | Дубль сообщения-напоминания в чате при повторе/сбое (идемпотентность только у notification) | apps/api/src/app/turns/worker.ts:223-261 | — |
| **AUD-BIZ-006** | Medium | Business | detectGrishaAddress не распознаёт «Гриша?» и «Гриша.» | packages/secretary-core/src/index.ts:454-460; apps/api/src/routes/app/chat.ts:133-136 | — |
| **AUD-BIZ-007** | Medium | Business | Вложения общего чата недоступны другим участникам (GET/DELETE → 404) | apps/api/src/routes/app/attachments.ts:130-149, 151-163; apps/api/src/routes/app/chat.ts:116-128, 176 | — |
| **AUD-BIZ-008** | Medium | Business | Владелец не видит usage сотрудников; сотрудник получает 403 на свой usage | apps/api/src/app/index.ts:125-138, 205-216; apps/api/src/routes/app/members.ts:9-16; packages/secretary-data/src/store.ts:2668-… | — |
| **AUD-DOC-002** | Medium | Docs | GET /api/app/chat/:id/recap заявлен в плане, но отсутствует в коде и ТЗ | docs/PLAN-COMPANY-CHAT-SECRETARY.md:182 (GET /api/app/chat/:id/recap); apps/api/src/routes/app/chat.ts | — |
| **AUD-DOC-003** | Medium | Docs | «Ответ Гриши в reply/thread» заявлен в PLAN-COMPANY-CHAT, реализовано частично | docs/PLAN-COMPANY-CHAT-SECRETARY.md:85,210,273; код apps/api/src/app/turns/worker.ts, apps/secretary/src/app.ts | — |
| **AUD-DOC-004** | Medium | Docs | ТЗ §5.4 называет вложения и push «не реализовано» — фактически реализованы | docs/TECHNICAL-SPECIFICATION-GRIHA.md:236,238 (противоречит §5.5 и docs/MASTER-PLAN-GRIHA.md:112-115) | — |
| **AUD-DOC-005** | Medium | Docs | ТЗ: «календарный renderer в PWA/Mini App» — фактически только Mini App | docs/TECHNICAL-SPECIFICATION-GRIHA.md:210; код apps/secretary/src/app.ts:1705-1735 | — |
| **AUD-PERF-004** | Medium | Performance | SSE-поллинг 100 мс на соединение (10 qps); /:id/events без лимита соединений | apps/api/src/routes/app/chat.ts:307-398 (turns stream), 469-511 (/:id/events) | — |
| **AUD-PERF-006** | Medium | Performance | Context-builder: 5 LIKE-запросов памяти, дубли listMessages/getConversation, listMessages(200) на каждый turn | apps/api/src/app/turns/context-builder.ts:112,145,148,161-164,177,229; apps/api/src/app/turns/worker.ts:275,821 | — |
| **AUD-PERF-007** | Medium | Performance | Нет индексов: SCAN voice_assets, post-filter в provider_usage/audit_events, TEMP B-TREE по памяти | packages/secretary-data/src/store.ts:45-443 (SCHEMA/индексы), 2391-2395 (voiceBytesSince), 2668-2712 (getUsageSummary), 2583-26… | — |
| **AUD-PERF-008** | Medium | Performance | voice_assets не чистится retention; синхронный FS в запросах и worker | packages/secretary-data/src/store.ts:2735-2773 (cleanupRetention), 2344-2395 (voice_assets); apps/api/src/routes/app/voice.ts:4… | — |
| **AUD-PERF-009** | Medium | Performance | Worker tick: dispatchDue (сеть) и cleanupRetention в критическом пути до claimNextTurn | apps/api/src/app/turns/worker.ts:193-201; apps/api/src/app/notifications/dispatcher.ts:152-211 | — |
| **AUD-SEC-003** | Medium | Security | Rate limit обходится подменой X-Forwarded-For (без доверенного прокси) | apps/api/src/app/rate-limit.ts:46-75 (все /api/app/* роуты, включая /auth/pair/claim, /auth/invite/claim, /chat/.../messages, /… | — |
| **AUD-SEC-004** | Medium | Security | Нет prompt-injection скана/границы для PWA-вложений, истории общего чата и памяти | apps/api/src/app/turns/worker.ts:254-303 (сборка userMessage из вложений), apps/api/src/app/turns/context-builder.ts:149-200 (h… | — |
| **AUD-SEC-005** | Medium | Security | Reflected XSS в OAuth-callback через returnTo (href/location.href) | GET /api/app/connectors/:provider/callback — apps/api/src/routes/app/connectors.ts:46-60 | — |
| **AUD-SEC-006** | Medium | Security | URL-политика провайдеров не резолвит DNS → SSRF через attacker-DNS на private IP | packages/providers/src/url-policy.ts:39-98; POST /api/app/providers, PATCH /api/app/providers/:id, POST /api/app/providers/:id/… | — |
| **AUD-SEC-007** | Medium | Security | Push-подписка принимает любой URL → web-push POST на приватный адрес (SSRF) | POST /api/app/push/subscriptions — apps/api/src/routes/app/push.ts:19-38; отправка — apps/api/src/app/notifications/dispatcher.… | — |
| **AUD-SEC-008** | Medium | Security | /api/auth/* без rate limit; pairing-код 32 бита; non-CT сравнение API-ключа | POST /api/auth/oauth/token, POST /api/auth/pairing/claim — apps/api/src/routes/auth.ts:16-58; apps/api/src/auth-store.ts:22-27,… | — |
| **AUD-SEC-009** | Medium | Security | Dev-guard определяет loopback по spoofable Host и наличию XFF | assertDevAccess — apps/api/src/app/auth/routes.ts:26-40; apps/api/src/app/config.ts:60-65 | — |
| **AUD-TECH-004** | Medium | Reliability | Backup неполный (*.sqlite верхнего уровня); backup-client.sh без консистентности/ротации/прав | apps/agent/scripts/backup.ts:65-70; deploy/backup-client.sh:9-15; deploy/griha-ai-backup.service:87 | — |
| **AUD-TECH-007** | Medium | Reliability | Нет retry/backoff/cooldown на transient/429 провайдера; RPM-лимит в памяти | apps/api/src/app/turns/worker.ts:826-834; apps/api/src/app/providers/service.ts:184-208; packages/providers/src/types.ts:8; pac… | — |
| **AUD-TECH-009** | Medium | Reliability | Retention не чистит messages/turns/conversation_events/attachments и файлы вложений | packages/secretary-data/src/store.ts:2735-2773; apps/api/src/routes/app/attachments.ts:101-111 | — |
| **AUD-TECH-010** | Medium | Reliability | partial не ретраится; fetch Telegram без таймаута; идемпотентность notification нетранзакционна | apps/api/src/app/notifications/dispatcher.ts:61-68,165-178,262-273; packages/secretary-data/src/store.ts:1776-1789 | — |
| **AUD-TECH-011** | Medium | Docs | Два агентных ядра и две памяти; бот пишет в secretary.sqlite, API читает БД агента | docs/ARCHITECTURE-SECRETARY.md:17; apps/agent/.pi/extensions/telegram-bot/index.ts:99,875-929; apps/api/src/control.ts:76,101,1… | — |
| **AUD-TECH-012** | Medium | Reliability | Масштабирование: single-writer SQLite, in-process queue/SSE/rate-limit, локальная ФС, нет RLS/репозиториев | packages/secretary-data/src/store.ts (класс 2793 строки); apps/api/src/app/index.ts:62-73,261; apps/api/src/app/rate-limit.ts:3… | — |
| **AUD-TECH-013** | Medium | Reliability | Deploy не покрывает API/PWA: нет unit, PublishPort=0, env example без PWA-переменных, Containerfile без API | deploy/ (файлы); Containerfile:12-21; deploy/griha@.container:51-59; deploy/griha-ai.env.example; deploy/griha-ai.service:19; d… | — |
| **AUD-TECH-014** | Medium | Reliability | Нет метрик/SLO/структурных логов API; /ready не проверяет провайдера/диск/очередь | apps/api/src/app/errors.ts:22; apps/api/src/app/turns/worker.ts:172; apps/api/src/index.ts:98-148; docs/SLO.md:3; docs/TECHNICA… | — |
| **AUD-TECH-015** | Medium | Docs | Нет регрессионных тестов на дефекты state machine; E2E без approval/reconnect | .github/workflows/ci.yml:14-17,27-33,45-62; package.json (packageManager); e2e/secretary.spec.ts | — |
| **AUD-TOK-005** | Medium | Tokens | cache_hit_tokens не парсится (всегда 0); breakdown month vs today; нет stream_options.include_usage | packages/providers/src/openai-compatible.ts:85-90, 181-182, 219-220; packages/secretary-data/src/store.ts:2668-2708 | — |
| **AUD-TOK-006** | Medium | Tokens | estimateTokens=chars/4; оценка без tool results/итераций/картинок — недоучёт до 3.6× | apps/api/src/app/turns/context-builder.ts:38-39, 199-212; apps/api/src/app/turns/worker.ts:816-817 | — |
| **AUD-TOK-007** | Medium | Tokens | Изображения до 5×12 МБ в base64 без ресайза/учёта токенов; текущее сообщение дублируется в истории | apps/api/src/app/turns/worker.ts:278-302; apps/api/src/routes/app/chat.ts:9 (attachments max 5); apps/api/src/app/turns/context… | — |
| **AUD-TOK-009** | Medium | Tokens | Бюджет проверяется один раз до цикла MAX_ITER=4; нет резервирования и атомарности | apps/api/src/app/turns/worker.ts:719-752, 757-808 | — |
| **AUD-TOK-010** | Medium | Tokens | Дефолтный бюджет employee=0 (без лимита); UTC-день; чат не видит usage без turn; группе +50% контекста | packages/secretary-data/src/store.ts:1287-1299, 2668-2708, 2729-2734; apps/api/src/routes/app/members.ts:12; apps/api/src/app/t… | — |
| **AUD-TOK-013** | Medium | Tokens | Thinking по умолчанию у deepseek-flash не выключается явно [гипотеза] | packages/providers/src/openai-compatible.ts:83-91; apps/api/src/app/providers/service.ts:45 | — |
| **AUD-UX-002** | Medium | UX | Роль-зависимый UI: всем показывается owner-навигация; viewer видит composer и сырой код ошибки | apps/secretary/src/app.ts:1828-1842 (moreHtml), :1381 (кнопка «Поделиться»), :1738-1768 (виджеты), :2039-2051 (участники) | — |
| **AUD-UX-003** | Medium | UX | В PWA нет подписки на события общего чата — сообщения/напоминания видны только после reload | apps/secretary/src/app.ts:526-606 (только subscribeTurn); серверный apps/api/src/routes/app/chat.ts:474-500 (GET /chat/:id/events) | — |
| **AUD-UX-004** | Medium | UX | Экран виджетов PWA без access/membership/token/revoke и без табеля/календаря (как в Mini App) | apps/secretary/src/app.ts:1705-1768; сравнить apps/mini-app/src/app.ts:1576-1600, packages/widgets/src/access.ts:24-65 | — |
| **AUD-BASE-003** | Low | Reliability | npm install пачкает package-lock.json (добавляет hasInstallScript для better-sqlite3) | package-lock.json (запись node_modules/better-sqlite3), package.json:4 | — |
| **AUD-BASE-004** | Low | Reliability | Версии npm/Node не зафиксированы (packageManager 11.12.1 / CI node 22 / sandbox npm 12); npm 12 блокирует install-скрипты | package.json:4,6-9; .github/workflows/ci.yml:16,53 | — |
| **AUD-BASE-005** | Low | Security | 9 moderate уязвимостей в прод-зависимостях (0 high/critical); moderate не отслеживаются | package.json (прод-зависимости), npm audit | — |
| **AUD-BASE-006** | Low | Reliability | lint формальный: 8 синтаксических правил, нет no-unused-vars, JS-файлы (sw.js, scripts) не линтуются | eslint.config.mjs:1-45; package.json:12 | — |
| **AUD-BASE-008** | Low | Reliability | Шум «policy record failed» в тестах (неполные моки); 2 интеграционных набора всегда SKIP | apps/agent/.pi/extensions/chat-setup/ChatSetupService.ts:403,475; packages/stt/src/integration.test.ts:22; apps/agent/tests/** … | — |
| **AUD-BASE-009** | Low | Security | Secret scan — греп по 3 шаблонам без сканера/истории; actions не запинены по SHA | .github/workflows/ci.yml:12,14,38-43,49,51 | — |
| **AUD-BIZ-009** | Low | Business | keyHint считается от ciphertext, а не от открытого ключа | packages/secretary-data/src/store.ts:2782-2788 | — |
| **AUD-BIZ-010** | Low | Business | Chat-напоминание нельзя править/удалить владельцу чата (только автору) | apps/api/src/routes/app/tasks.ts:137-176; packages/secretary-data/src/store.ts:1730-1757 | — |
| **AUD-BIZ-011** | Low | Business | Агентский tool reminder_create игнорирует proactiveReminders=false | apps/api/src/app/turns/worker.ts:469-485; apps/api/src/routes/app/chat.ts:448 | — |
| **AUD-BIZ-012** | Low | Business | Инвайт по умолчанию даёт роль member с лишними capabilities вместо employee | packages/secretary-data/src/store.ts:914-927; packages/secretary-core/src/index.ts:403-437; apps/api/src/routes/app/invites.ts:… | — |
| **AUD-BIZ-013** | Low | Business | Rate limit по IP (fallback local) без per-user; нет отдельного лимита на invite/claim | apps/api/src/app/rate-limit.ts:13-21, 62-64 | — |
| **AUD-BIZ-014** | Low | Business | redeemInvite неатомарен: UPDATE без used_at IS NULL и без проверки changes [гипотеза] | packages/secretary-data/src/store.ts:928-947 | — |
| **AUD-BIZ-015** | Low | Business | Нет DELETE чата/сообщений, recap, per-session revoke; logout убивает все сессии | apps/api/src/routes/app/chat.ts:24-29, 395-428; apps/api/src/app/auth/routes.ts:113-129; packages/secretary-data/src/store.ts:1… | — |
| **AUD-BIZ-016** | Low | Business | /me capabilities не учитывают overrides из user_capabilities | apps/api/src/app/index.ts:125-138; packages/secretary-data/src/store.ts:2233-2239 | — |
| **AUD-BIZ-017** | Low | Business | rrule recurrence считается в UTC; timezone/DST и переполнение месяца игнорируются | apps/api/src/app/turns/worker.ts:139-152, 256-260; packages/secretary-data/src/store.ts:1671-1709 | — |
| **AUD-BIZ-018** | Low | Business | tenant-admin может менять настройки/бюджет чужого общего чата | apps/api/src/routes/app/chat.ts:406-424; apps/api/src/routes/app/chat.ts:206-223, 225-257 | — |
| **AUD-BIZ-019** | Low | Business | assignment.scope сохраняется, но не применяется | apps/api/src/routes/app/assignments.ts:11-12, 15-23, 70-79; packages/secretary-core/src/index.ts:39-40; apps/api/src/app/turns/… | — |
| **AUD-DOC-006** | Low | Docs | ТЗ: устаревшие счётчики тестов (api 69/69 vs 92/92); agent 2032/2032 зависит от шрифта | docs/TECHNICAL-SPECIFICATION-GRIHA.md:641-643; docs/MASTER-PLAN-GRIHA.md:137; G0-test-*.log | — |
| **AUD-DOC-007** | Low | Docs | MASTER-PLAN упоминает deepseek-v4-pro, которого нет в каталоге (live — BLOCKED) | docs/MASTER-PLAN-GRIHA.md:109; packages/providers/src/model-catalog.ts:47-49 | — |
| **AUD-DOC-008** | Low | Docs | SECRETARY-PWA.md — устаревший срез v0.1 без пометки «исторический» | docs/SECRETARY-PWA.md:1-88 | — |
| **AUD-PERF-010** | Low | Performance | PWA: полный innerHTML-render ленты, перезапись textContent всего текста + scroll на каждый delta | apps/secretary/src/app.ts:1530-1540 (updateStreamingDOM), 1564-1577 (renderThread), 2174-2196 (render), 443-450 (loadMessages),… | — |
| **AUD-PERF-011** | Low | Performance | SQLite: нет кэша prepared statements, synchronous/cache_size/checkpoint | packages/secretary-data/src/store.ts:773-781 (pragma), вызовы this.db.prepare(...) по всему store.ts | — |
| **AUD-PERF-012** | Low | Performance | readFileSync + base64 изображений вложений на каждый turn | apps/api/src/app/turns/worker.ts:283-295 (изображения вложений) | — |
| **AUD-PERF-013** | Low | Performance | indexMissingMemories не вызывается; эмбеддинги последовательно по одному | apps/api/src/app/turns/worker.ts:333-353 (indexMissingMemories), 486-500 (memory_save), 508-524 (memory_search) | — |
| **AUD-PERF-014** | Low | Performance | Нет retry/backoff на transient-ошибки провайдера | packages/providers/src/openai-compatible.ts:90-150; apps/api/src/app/turns/worker.ts:763-830 | — |
| **AUD-SEC-011** | Low | Security | Peer/environment baseUrl без SSRF-политики; peer-токен в plaintext | apps/api/src/peer-links.ts:84-110; POST /api/app/environments, POST /api/peers, GET /api/peers/:id/events, POST /api/peers/:id/mcp | — |
| **AUD-SEC-012** | Low | Security | SSE событий беседы (/chat/:id/events) без лимита активных соединений | GET /api/app/chat/:id/events (SSE) — apps/api/src/routes/app/chat.ts:469-505 | — |
| **AUD-SEC-013** | Low | Security | Нет CSP и security-заголовков у PWA | apps/api/src/routes/app-static.ts:40-63, apps/secretary/index.html:1-16 | — |
| **AUD-SEC-014** | Low | Security | /transcribe принимает произвольный filePath (при наличии admin API-ключа) | POST /transcribe — apps/api/src/routes/transcribe.ts:9-27 | — |
| **AUD-SEC-015** | Low | Security | Узкий SECRET_RE в PWA-памяти: пропускает telegram-token/api_key/private key | apps/api/src/routes/app/memory.ts:21 (SECRET_RE); POST/PATCH /api/app/memory; worker.ts:487-490 | — |
| **AUD-SEC-016** | Low | Security | telegramId участников виден всем участникам беседы | GET /api/app/chat/:id/members — apps/api/src/routes/app/chat.ts:194-201; packages/secretary-data/src/store.ts:1195-1215 | — |
| **AUD-SEC-017** | Low | Security | Пропуск session/capability middleware по substring /auth/ и endsWith("/meta") | apps/api/src/app/index.ts:106-121 (пропуск middleware по строке пути) | — |
| **AUD-TECH-017** | Low | Reliability | passiveContext не используется; глобальный UPDATE настроек на каждом старте; нет schema_version | packages/secretary-data/src/store.ts:823,830-836; apps/api/src/routes/app/chat.ts:40,54; apps/api/src/app/turns/context-builder… | — |
| **AUD-TECH-018** | Low | Reliability | Локальные STT/TTS без семафора — параллельные запросы бьют по CPU/RAM | packages/tts/src/index.ts:72-126; packages/stt/src/providers.ts; apps/api/src/routes/app/voice.ts:25-108 | — |
| **AUD-TECH-019** | Low | Reliability | Job lease 60 с < timeout subagent 120 с, без heartbeat → дубли в мультипроцессе | packages/secretary-data/src/store.ts:2523,2560-2566; apps/api/src/app/turns/worker.ts:398-430 | — |
| **AUD-TECH-020** | Low | Reliability | PWA не обрабатывает approval.required/resolved; usage не пишется при cancel/ошибке | apps/secretary/src/app.ts:531-600,601-604; apps/api/src/app/turns/worker.ts:777-780,812-820 | — |
| **AUD-TOK-011** | Low | Tokens | TTS без суточной квоты и учёта символов/стоимости; филлер озвучивается | apps/api/src/routes/app/voice.ts:114-125; apps/api/src/app/rate-limit.ts:21; apps/api/src/routes/app/voice.ts:44-48 | — |
| **AUD-TOK-012** | Low | Tokens | indexMissingMemories не вызывается (мёртвый код); внешние embeddings без учёта | apps/api/src/app/turns/worker.ts:333-352; apps/api/src/routes/app/memory.ts:28-52 | — |
| **AUD-TOK-014** | Low | Docs | fast==main; flash-роутер без usage/лимитов и с retired-именем deepseek-v4-flash | apps/api/src/app/providers/service.ts:43-47; docs/PLAN-ECONOMY-DIALOGUE.md (модель fast), docs/FLASH_ROUTER.md | — |
| **AUD-UX-005** | Low | UX | replyToMessageId не проставляется ответу; в PWA нет reply-UI | apps/api/src/app/turns/worker.ts (нет replyToMessageId), apps/secretary/src/app.ts:72 (поле есть, UI нет), docs/PLAN-COMPANY-CH… | — |
| **AUD-UX-006** | Low | UX | errorText маппит 10 кодов из ~80 — пользователь видит сырые snake_case-коды | apps/secretary/src/app.ts:344-358 | — |
| **AUD-UX-007** | Low | UX | Нет queue/steer UI при активном turn (только cancel) | apps/api/src/routes/app/chat.ts:11 (mode: normal | queue | steer | interrupt), apps/secretary/src/app.ts:461-512 (всегда без mode) | — |
| **AUD-UX-008** | Low | UX | «Участники и права»: нет поля dailyTokenBudget и capability overrides | apps/secretary/src/app.ts:2034-2051 (membersHtml), apps/api/src/routes/app/members.ts:21-44 | — |
| **AUD-UX-009** | Low | UX | Нет индикатора остатка дневного бюджета в шапке личного чата сотрудника | apps/secretary/src/app.ts:2093-2146 (settingsHtml), :1394-1428 (threadComposerHtml) | — |
| **AUD-UX-010** | Low | UX | Нет high-risk инструментов в worker → ветка approval для dangerous tool не востребована | apps/api/src/app/turns/worker.ts:110-117 (TOOL_META), packages/secretary-core/src/mode-limit.ts:44-50 | — |
| **AUD-UX-011** | Low | UX | Нет юнит-тестов на detectGrishaAddress и API-тестов на reject/expire approvals | packages/secretary-core/src/index.test.ts; apps/api/src/approval-flow.test.ts | — |

---

## 4. Карта LLM / embedding / Vision / STT / TTS-вызовов и расхода токенов

### 4.1. Карта путей (`apps/api` — 16, `apps/agent` — 10; всего 26)

| # | Путь / функция | Триггер | Модель / роль, maxTokens | Контекст | Лимиты до вызова | Usage |
|---|---|---|---|---|---|---|
| 1 | Turn, режим `chat` (`worker.ts:658-825`, `context-builder.ts:139-226`) | `POST /chat/:id/messages` (личный; группа — обращение/reply/`always`) | `fast` = `deepseek-chat` по умолч., 300, t=0.5 | system ~84 ток. + summary ≤180 + history ≤8/600 + memory top-3 ≤120 + assignment + user ≤250; tools=0 | `checkLimits` → `dailyTokenBudget` → `tokenBudgetDaily` | только после успеха; `costUsd=0` |
| 2 | Turn, режим `agent` (`worker.ts:706-808`) | `dialogueMode=agent` или `auto` + `ACTION_PATTERN` | `main` = `deepseek-chat`, 600, t=0.2; `MAX_ITER=4` | как #1 + JIT 1–2 tool schemas + tool results | проверки один раз до цикла | после последней итерации; оценка первого контекста при отсутствии usage |
| 3 | Vision (`worker.ts:278-302,749-751`) | сообщение с изображением | `vision` = `deepseek-flash`, 300/600 | то же + base64 до 12 МБ ×5 | те же | usage из чанков или оценка; токены изображений не считаются |
| 4 | `subagent` job (`worker.ts:383-430`) | `POST /jobs {kind:"subagent"}` | `fast`, **maxTokens не задан** (default 8K/64K) | system + prompt ≤4000 симв. | **нет** | **нет** (S8: 0 строк) |
| 5 | `maybeSummarizeDialogue` | после каждого успешного turn | LLM нет (экстрактивно) | — | — | — |
| 6–8 | `memory_save`, `memory_search`, `/memory` | tool/маршруты памяти | локальный Hashing-embedding (0 стоимости) | текст ≤200 симв. | нет | нет |
| 9 | `indexMissingMemories` | **не вызывается** | embedding | — | — | — |
| 10 | STT `/voice/transcribe` | микрофон | faster-whisper локально или remote | аудио ≤25 МБ | квота 50 МБ/сутки, rate 10/10 мин | нет |
| 11 | TTS `/voice/tts` | озвучка по фразам + филлер | Piper локально или remote | ≤4000 симв./вызов | только rate 30/мин | нет |
| 12 | Legacy `/transcribe` | внешний вызов с `filePath` | STT | путь | нет | нет |
| 13 | `ProviderService.test` | кнопка проверки | `GET /models` | — | — | — |
| 14–16 | `digest`/`reminder_dispatch` jobs, `NotificationDispatcher`, старт worker | tick/`POST /jobs` | LLM нет | — | — | — |
| 17 | Pi-сессия (`TelegramSessionPool.ts:1224`) | каждое сообщение в Telegram | `models.main` DeepSeek | system, skills/tools, история сессии, правила, профиль | **нет** дневных бюджетов | **нет** (TOK-008) |
| 18 | Flash-роутер (`pool-call-flash.ts:52`) | `GRIHA_FLASH_ROUTER=1` (default OFF) | `deepseek-v4-flash` (retired), 256 | system ~420 + ≤1500 симв. | нет | нет |
| 19–20 | Vision/OCR, STT в Telegram | фото/документ/голос | `models.vision`, STT | изображение base64; аудио | OCR 60/час/чат (in-process) | нет |
| 21–25 | Personal learning, background review, skill improve, delegation, cron | `agent_settled`, команды, расписание | `models.main`/`learning` | последние 20 сообщений; prompt задачи | только `DelegationGuard` 32k в памяти | нет |
| 26 | Эмбеддинги памяти агента | запись/поиск | local hash / remote | текст | нет | нет |

### 4.2. Топ-10 источников потерь/рисков (из `02-TOKEN-ECONOMICS.md` §6)

| # | Место | Находка | Оценка |
|---|---|---|---|
| 1 | Telegram-рантайм `apps/agent` (pi.dev, vision/OCR, learning, cron) | TOK-008 | 100 % расхода вне ledger/лимитов |
| 2 | Дефолтные модели DeepSeek | TOK-001 | дефолт не работает / не тот модельный ряд; `fast==main` |
| 3 | Thinking по умолчанию у `deepseek-flash` | TOK-013 `[гипотеза]` | 2–10× output/латентность |
| 4 | `subagent` job | TOK-002 | 0 % учёта; до 8K/64K output на job |
| 5 | Отмена стрима и approval-ветка | TOK-003 | до 50–100 % токенов хода |
| 6 | Стоимость не считается | TOK-004 | денежный контроль = 0 |
| 7 | Изображения 5×12 МБ base64 | TOK-007 | 100 % vision-токенов не в ledger; дубль сообщения |
| 8 | `MAX_ITER=4` без перепроверки + `chars/4` | TOK-009, TOK-006 | до 4× лимита; недоучёт до 3.6× |
| 9 | Breakdown/cache/окна | TOK-005 | cache-hit всегда 0; окна today/month разные |
| 10 | Бюджеты сотрудников/чата | TOK-010 | дефолт 0=без лимита; UTC-день; группе +50 % контекста |

### 4.3. Бюджеты: соблюдение/нарушение

| Механизм | Работает? | Комментарий |
|---|---|---|
| Provider RPM | Да (до вызова turn) | in-memory map; не для subagent; сбрасывается при рестарте |
| Provider `dailyTokens` | Да (по ledger) | ledger неполный → фактический расход может превышать лимит |
| Provider `monthlyCostUsd` | **НЕТ** | `cost_usd` всегда 0 (TOK-004) |
| `dailyTokenBudget` пользователя | Да (S9: 0 запросов при превышении) | `0` = без лимита; дефолт employee 0; UTC-день; один раз за turn; self-escalation (SEC-002) |
| `tokenBudgetDaily` общего чата | Да (measure2: 0 запросов) | только group; считает usage по `JOIN turns`; subagent/flash-роутер не видят |
| max output | Да для turn | chat 300, agent 600; subagent и Telegram-vision — не задан |
| Бюджет контекста / JIT | Да | static 350 / recent 600 / summary 180 / memory 120 / user 250 / tools 2×180; группа 900/24 |
| Summary | Да, без LLM | экстрактивно, ≤1200 симв. |
| Квота голоса | STT да (50 МБ/сутки), TTS **нет** | TTS только 30/мин |
| Usage ledger | Частично | нет cancel, approval-1, subagent, Telegram, embeddings/STT/TTS; `costUsd=0` |

---

## 5. Карта hot paths, замеры и узкие места

```
POST /api/app/chat/:id/messages
 ├─ getConversation / canAccessConversation / getConversationRole (3 SELECT)
 ├─ listMessages(200) при reply; activeTurn(): listTurns(conv,50)
 ├─ createTurn (SELECT idempotency + INSERT)
 ├─ appendMessage (4 SQL) + appendEvent(turn.queued) + appendAudit
 └─ 202 → до 500 мс ожидания тика
TurnWorker.tick() каждые 500 мс
 ├─ cleanupRetention (раз в час, 6 DELETE)
 ├─ dispatchDueReminders + notifications.dispatchDue(20) ← сеть до claimNextTurn
 ├─ requeueStaleTurns / requeueStaleJobs
 ├─ claimNextTurn (индекс)
 └─ await executeTurn (держит this.running весь стрим)
      ├─ getRuntime (расшифровка ключа) → checkLimits
      ├─ buildContext: listMessages(60) + readFileSync(image)+base64
      ├─ buildDialogueContext: getDialogueState, getConversation, listMessages(16-28),
      │    listMemory ×5 (4 LIKE + fallback), listAssignmentsForUser
      ├─ до 4 итераций: heartbeatTurn; getTurn; consumeSteering;
      │    per chunk: getTurn (SELECT) + appendEvent(message.delta) (MAX(seq)+INSERT)
      ├─ maybeSummarizeDialogue → listMessages(200) каждый turn
      ├─ appendMessage(assistant) + recordUsage + message.completed/done + finishTurn
GET /chat/turns/:id/stream — поллинг 100 мс: listEvents + getTurn
PWA — EventSource → streamingText += text → textContent + scroll (каждый delta);
      done → loadMessages(100) + render() полный innerHTML
```

**Измерено:** 85 SQL-выполнений на короткий mock-turn (17× `SELECT * FROM turns`, 14× `turn_events`), 15.4 мс; 300 delta = 91 мс синхронной блокировки; 10 SSE-соединений = 100 qps, 50 = 500 qps; cosine-fallback 58.7/84.3 мс; memory LIKE 11.9 мс на 10k; пустой tick 0.337 мс (7–8 SQL = 14–16 запросов/с).

**Узкие места и оптимизации (сводно):** батчинг delta + убрать `getTurn` из цикла + кэш `seq` (PERF-002); K параллельных turn-слотов + wake/тик 100–200 мс + вынести `dispatchDue`/retention (PERF-001/009); исправить приоритет `afterSeq`/`Last-Event-ID` (PERF-003); in-process pub/sub для SSE + лимит на `/:id/events` (PERF-004, SEC-012); не сканировать все векторы при пустом vec-результате (PERF-005); один запрос памяти/FTS вместо цикла LIKE (PERF-006); индексы `voice_assets(tenant,user,created_at)`, `provider_usage(tenant,user,created_at)`, `provider_usage(turn_id)` (PERF-007); retention + async FS для voice/attachments (PERF-008); кэш prepared statements, `synchronous=NORMAL`, checkpoint (PERF-011).

---

## 6. Матрица бизнес-логики и прав

| Сценарий / область | Ожидаемо (источник) | Факт | Статус | ID |
|---|---|---|---|---|
| Pairing/invite/сессии/logout | Одноразовые коды, TTL, hash, cookie HttpOnly/SameSite/Secure | Реализовано; logout отзывает серверные сессии; Secure зависит от `NODE_ENV=production` | ✅ (оговорка) | BIZ-015 |
| Роли: owner/admin/employee/member/viewer | owner `*`, admin — без смены владельца, employee — лимиты, viewer — read-only | `member` — legacy с лишними capabilities; viewer может создать чат и писать; admin приглашает admin | ❌ | BIZ-001, BIZ-002, BIZ-012 |
| Capability-middleware на `/api/app/*` | Каждый маршрут имеет правило, неизвестный — deny | 45 правил покрывают маршруты; пропуск по substring `/auth/` и `/meta` | ⚠️ | SEC-017 |
| Self-эскалация прав/бюджета | Пользователь не повышает себе бюджет/mode | `PATCH /me` меняет `dailyTokenBudget` (0=без лимита) и `permissionMode` любому | ❌ | SEC-002 |
| Изоляция (IDOR) | Чужой id → 404/403 | PASS по чатам, сообщениям, задачам, напоминаниям, памяти, вложениям (от чужих), approvals, jobs, providers, connectors, assignments, members, audit | ✅ | — |
| Общий чат (`kind=group`) | settings по умолчанию, mention-only, `always`/`silent` | PASS для mention-only/always/silent; настройки может менять tenant-admin; `passiveContext` не читается | ⚠️ | BIZ-018, TECH-017 |
| Провайдер/бюджет общего чата | Провайдер/бюджет владельца чата или чата | Берётся провайдер и **личный** бюджет автора; employee без ключа в prod не получает ответ | ❌ | BIZ-003 |
| Mention-only без LLM | Обычное сообщение не создаёт turn/LLM | PASS: `turns=0`, `providerRequests=0` | ✅ | — |
| Адресация «Гриша» | Начало фразы, `@griha`, reply; середина — не триггер | PASS для `Гриша!`, `,`, `:`, `@griha`; «Гриша?»/«Гриша.» — false; юнит-тестов нет | ⚠️ | BIZ-006, UX-011 |
| Напоминания | Доставка в чат + notifications участникам, идемпотентность, TZ/DST | Создатель уведомляется, участники — нет; дубль сообщения при сбое; rrule в UTC; владелец чата не может править чужое | ⚠️/❌ | BIZ-004, BIZ-005, BIZ-010, BIZ-017 |
| Сотрудники/поручения | `allowedTools` → `permission_denied`, scope | allowlist не enforced; без поручения tools не блокируются; `scope` не применяется | ❌ | SEC-001, BIZ-019 |
| Файлы/вложения | Доступ по членству, PDF/vision, лимиты | Вложения общего чата другим участникам → 404; PDF-text/vision работают; лимиты 20 МБ/25 МБ | ⚠️ | BIZ-007 |
| Провайдеры/ключи | BYOK, шифрование, `keyHint`, rotation | PASS: AES-GCM/AAD, `toPublicProvider` без секрета, rotation с тестом; `keyHint` из ciphertext | ✅/⚠️ | BIZ-009 |
| Виджеты/коннекторы/MCP/окружения | access/membership/token/revoke; OAuth state; SSRF | Виджеты PASS (strict membership, token hash, revoke); OAuth state PASS, XSS callback; peer URL без SSRF, plaintext-токен | ✅/⚠️ | SEC-005, SEC-011 |
| Usage/бюджеты в UI | Свой расход, владелец видит сотрудников | employee получает 403 на свой usage; владелец не видит сотрудников; UI `$0.0000` | ❌ | BIZ-008, TOK-004 |

Итог G1: ядро изоляции крепкое; ролевая модель имеет две дыры и один прод-разрыв корпоративного сценария (`AUD-BIZ-003`).

---

## 7. Матрица технологий, архитектуры и рисков

| Область | Оценка | Факт | Риск / находка |
|---|---|---|---|
| Стек под задачу (single-tenant, Mac mini/VPS) | 8/10 | Node/TS/Hono + SQLite/WAL + sqlite-vec + vanilla PWA + SSE + web-push + pdfjs + локальные STT/TTS; соответствует `DECISIONS.md` | циклов зависимостей нет; `dist/` не в git |
| Границы модулей | 5/10 | Две параллельные системы: `apps/agent` (pi.dev/Telegram) и `apps/api` (Hono/TurnWorker/PWA) со своими памятью/провайдерами/approvals; бот пишет в `secretary.sqlite`, API читает БД агента | противоречит `ARCHITECTURE-SECRETARY.md:17`; рассинхрон памяти/лимитов (TECH-011) |
| State machine turn/job | 5/10 | Lease, heartbeat, idempotency, cancel, one-use approvals, readiness есть | approval-expiry (TECH-001), restart-replay (TECH-006), нет retry/cooldown (TECH-007), job lease < timeout (TECH-019) |
| Хранилище/миграции | 6/10 | Аддитивные миграции переживают старую БД; `CREATE IF NOT EXISTS` + `ensureColumn`; `sqlite-vec` опционален | нет `schema_version`; глобальный UPDATE настроек при старте (TECH-017); single-writer (TECH-012) |
| Масштабирование → SaaS | не готово (и не заявлено) | Один процесс, один SQLite-файл, локальная ФС, in-process queue/SSE/rate-limit, нет RLS/репозиториев | Postgres+pgvector/Redis/S3 требуют переписать слой данных/воркер/SSE (TECH-012) |
| Наблюдаемость | 3/10 | SLO описан для agent; у API нет метрик/структурных логов; `/ready` не проверяет провайдера/диск/очередь | TECH-014 |
| Backup / update-safe | 4/10 | `update-safe.sh` без auto-rollback, backup без `master.key`/attachments/voice, `npm install --ignore-scripts`, нет `griha-api.service` | TECH-003, TECH-004 |
| Deploy | 4/10 | `deploy/` не покрывает API/PWA; Containerfile стартует только `src/bot.ts`; env example без PWA-переменных | TECH-013, TECH-005 |
| Retention / рост БД | 4/10 | чистятся только журнальные таблицы; messages/turns/conversation_events/attachments/voice_assets растут | TECH-009, PERF-008 |
| Голос (локальный) | 5/10 | faster-whisper/Piper адаптеры, VAD 100 мс, fallback; семафора нет; TTS без квоты | TECH-018, TOK-011; live — BLOCKED |
| CI / воспроизводимость | 6/10 | `npm ci`, typecheck/lint/build, 5 пакетов, audit, secret-scan, Playwright | 12 пакетов вне CI (BASE-001); lint формальный (BASE-006); npm не запинен (BASE-004) |
| Безопасность | 6/10 | шифрование, сессии, IDOR, SSRF-лимиты, approvals, audit | SEC-001/002 High; XSS, DNS-SSRF, XFF, prompt injection, no CSP (SEC-003…009) |

---

## 8. Матрица ТЗ/планов vs факта

| Пункт | Где заявлено | Факт | Статус |
|---|---|---|---|
| mention-only не вызывает LLM для обычного сообщения | MASTER-PLAN, PLAN-COMPANY-CHAT | Подтверждено тестами и S4 | ✅ реализовано |
| Контекст ограничен бюджетом, JIT tools, summary без LLM | PLAN-ECONOMY-DIALOGUE | Подтверждено S1–S3 | ✅ реализовано |
| Бюджеты пользователя/чата блокируют до вызова | §3.2 плана | Подтверждено S9, measure2/groupBudget | ✅ реализовано |
| Usage ledger по моделям/ролям | §3.2 | Частично: cancel/approval/subagent/Telegram не пишутся; `costUsd=0` | ⚠️ частично (TOK-002/003/004/008) |
| Модели `fast`/`main`/`vision` актуальны | PLAN-ECONOMY-DIALOGUE | Дефолты отключены вендором; `fast==main` | ❌ (TOK-001) |
| `allowedTools` → `permission_denied` | MASTER-PLAN §2.5, PLAN-COMPANY-CHAT §6 | Не enforced | ❌ (SEC-001) |
| Viewer read-only | PLAN-COMPANY-CHAT §6/§12 | Viewer может создать чат и писать | ❌ (BIZ-001) |
| Общий чат на бюджете/провайдере чата | PLAN-COMPANY-CHAT §6 | Личный провайдер/бюджет автора | ❌ (BIZ-003) |
| Ответ Гриши в reply/thread | PLAN-COMPANY-CHAT §4/§10/§12 | Триггер работает; reply не проставляется, UI нет | ⚠️ частично (UX-005, DOC-003) |
| Напоминания: chat-scope, доставка, идемпотентность | PLAN-COMPANY-CHAT | Сообщение в чат + notification создателю; дубль сообщения при сбое | ⚠️ частично (BIZ-004/005) |
| `GET /api/app/chat/:id/recap` | PLAN-COMPANY-CHAT §8 | Отсутствует в коде и ТЗ | ❌ (DOC-002) |
| Вложения PWA (upload/chip/PDF/vision) | ТЗ §5.4 называет «не реализовано» | Реализовано, тесты/E2E | ⚠️ документация устарела (DOC-004) |
| Web Push (VAPID) | ТЗ §5.4 «не реализован» | Реализован, тесты с fake-транспортом | ⚠️ документация устарела (DOC-004) |
| Календарный renderer в PWA/Mini App | ТЗ §5.3 | Только Mini App | ❌ (DOC-005, UX-004) |
| Шаблон табеля 6.7 Coffee | PLAN/ТЗ | API/шаблоны есть; PWA-экран без шаблона/календаря | ⚠️ частично (UX-004) |
| Widgets access/membership/token/revoke | ТЗ | API + Mini App + тесты; PWA UI без access/token/revoke | ⚠️ частично (UX-004) |
| Автоголос, VAD, barge-in, филлер | MASTER-PLAN | E2E с mock STT/TTS PASS; production `serverStt` не проверен | ⚠️/`BLOCKED` |
| Локальный голос (faster-whisper/Piper) | DECISIONS | Адаптеры/тесты есть; реальные модели не запускались | ⚠️/`BLOCKED` |
| Google OAuth, биллинг отложены | DECISIONS | Нет кода — соответствует, задокументировано честно | ✅ (не баг) |
| iPhone/HTTPS/PWA install | MASTER-PLAN | Не проверено | `BLOCKED` |
| Тесты: api 69/69, providers 9/9, agent 2032/2032 | ТЗ §14.2 | api 92/92, providers 10/10; agent 2028/4 без шрифта | ⚠️ устаревшие числа (DOC-006) |
| `deepseek-v4-pro` в проде | MASTER-PLAN §3.1 | В каталоге нет; live-конфиг не проверен | ⚠️/`BLOCKED` (DOC-007) |
| CI запускает обязательные пакеты §5 | план §5 | stt/tts/embeddings и ещё 9 пакетов не запускаются | ❌ (BASE-001) |
| Readiness `/ready` | ТЗ | Проверяет БД, master key, storage, worker, dev-in-prod; **не** провайдера/диск/очередь | ⚠️ частично (TECH-013/014) |

---

## 9. Security / Privacy / Reliability — обзор

**Сильные стороны (подтверждены кодом и тестами):** AES-256-GCM с AAD и ротацией master-key; сессии/коды только в виде sha256-хешей, HttpOnly/SameSite/Secure в prod; logout отзывает серверные сессии; проверенный массив тестов на IDOR (shared-chat, widgets, assignments, attachments); Telegram initData HMAC + `auth_date`, widget launch-token (хеш, TTL, revoke, membership), OAuth state (24 байта, TTL, привязка к tenant/user); SSRF-политика провайдеров (https, запрет private/loopback/metadata, `redirect:"manual"`); safe-пути вложений/голоса/статики; `esc()` в PWA; agent-ветка prompt-injection (`sanitizeForAgent`, `<external_content>`); лимиты размеров, квоты, rate-limit; audit с tenant-фильтром; секреты не отдаются в API-ответах (`toPublicProvider`, `keyHint`).

**Ключевые разрывы:**
- **Права/доступ:** allowlist инструментов не enforced (SEC-001); self-escalation бюджета/режима (SEC-002); viewer пишет (BIZ-001); admin приглашает admin (BIZ-002).
- **Инъекции/браузер:** нет prompt-injection границы в PWA-пути (SEC-004); reflected XSS в OAuth-callback (SEC-005); нет CSP (SEC-013).
- **Сеть:** rate limit обходится XFF (SEC-003); `/api/auth/*` без лимита, pairing-код 32 бита, non-CT сравнение ключа (SEC-008); dev-guard по spoofable Host (SEC-009); SSRF через DNS (SEC-006), push-endpoint (SEC-007), peer URL (SEC-011).
- **Надёжность:** approval-expiry (TECH-001); restart-replay (TECH-006); нет retry/cooldown провайдера (TECH-007); one worker / SSE-поллинг (PERF-001/004); SSE-reconnect (PERF-003); backup/update-safe (TECH-003/004/005); retention (TECH-009, PERF-008); нет метрик/SLO API (TECH-014).
- **Приватность:** `telegramId` участников виден всем участникам (SEC-016); узкий фильтр секретов в PWA-памяти (SEC-015).

---

## 10. Что не удалось проверить (`BLOCKED`) и что нужно от владельца/инженера

| Что | Статус | Причина / что нужно |
|---|---|---|
| E2E Playwright (7 сценариев) | `BLOCKED` | В sandbox нет `libglib-2.0.so.0`/root; нужен Docker-образ с зависимостями или прогон в CI |
| Фактические прогоны GitHub Actions | `BLOCKED` | 403 API rate limit без токена; нужен токен/доступ к run-логам |
| Живые DeepSeek-вызовы (usage, thinking-токены, cache-hit, стоимость vision) | `BLOCKED` | Нет API-ключа (платные вызовы запрещены); нужен тестовый ключ/стенд |
| Telegram-рантайм в реальном исполнении (pi.dev-сессия, размеры контекста) | `BLOCKED` | Нет bot token/сети; статическая оценка |
| Live Telegram-группы, `/register`, `/start inv_`, доставка напоминаний в группу | `BLOCKED` | Нет доступа к боту |
| Google OAuth (Calendar/Gmail), refresh-токен | `BLOCKED` | Нет `GRIHA_GOOGLE_CLIENT_ID/SECRET` |
| Web Push / VAPID, HTTPS-домен | `BLOCKED` | Нет VAPID-ключей и домена |
| Реальный iPhone / iOS Safari / Telegram WebView, 320px | `BLOCKED` | Нет устройства; проверен только headless Chromium 390×844 |
| Реальные faster-whisper/Piper (качество, латентность, русская модель) | `BLOCKED` | Нет моделей/бинарей; 1 stt-набор SKIP |
| Production-деплой (systemd/Quadlet/Caddy, `/ready` на сервере), поведение reverse proxy (XFF/Host) | `BLOCKED` | Нет доступа к серверу; в репо нет конфигурации прокси |
| Многопроцессная гонка (invite claim, reminder dispatch, turn claim, notification) | `BLOCKED`/`[гипотеза]` | Нужны 2 процесса + общая БД |
| Реальная нагрузка/токены на проде (доля chat/agent/vision, отмены) | `BLOCKED` | Нет прод-статистики/БД |
| Точный токенайзер DeepSeek для русского | `BLOCKED` | Нет токенизатора; `chars/4` проверена арифметически |
| Полный ревью всех расширений `apps/agent/.pi/*` и Mini App-шаблонов | Не проверялось | Вне фокуса/времени; выборочно просмотрены gateway/execute-code/file-send/env-scrub/injection |
| Долгосрочный рост БД и время `cleanupRetention` на миллионах строк | `[гипотеза]` | Нужен длительный прогон |

**Что нужно от владельца/инженера (решения и доступы):**
1. **Решения по политике:** роль `member` в продукте (нужна ли); источник истины по `dailyTokenBudget` в `PATCH /me` (ТЗ:532 vs PLAN-COMPANY-CHAT §6); может ли tenant-admin менять настройки/бюджет чужого общего чата; должен ли сотрудник без поручения иметь доступ к инструментам; кто платит за общий чат (владелец чата / платформенный ключ).
2. **Модельный ряд DeepSeek:** подтвердить актуальные slug (`deepseek-flash`, `deepseek-v4-pro`), выдать тестовый ключ для live-проверки usage/thinking/cache.
3. **Прод-конфигурация:** как реально задеплоен API/PWA (юнит, порт, прокси, доверенные hops XFF), где лежат `master.key`/attachments/voice, есть ли `griha-api.service`.
4. **Голос:** включён ли `serverStt`/`serverTts` в prod; бинари/модели faster-whisper/Piper; проверка на iPhone.
5. **CI:** доступ к логам GitHub Actions; подтверждение наличия кириллического шрифта на раннере; включение turbo-тестов.
6. **Доступы для проверки:** VAPID-ключи и HTTPS-домен (Web Push), Telegram bot token/тестовая группа, Google OAuth тестовые креды.
7. **Приоритеты:** утвердить ACTION-PLAN (P0/P1/P2) и владельцев задач.

---

## 11. Расхождения и замечания синтеза

1. **Формат реестров.** `findings-UX.md` и `findings-DOC.md` используют `## AUD-…` + `**Severity:**` вместо формата `ID: … / Severity: …` из `README-COORDINATION.md`; `findings-BIZ.md` оборачивает карточки в код-блоки; `findings-TECH.md` смешивает `## AUD-TECH-001` и `ID:`-строку. Нормализовано в `09-FINDINGS-REGISTER.md` без изменения исходных файлов.
2. **Дедупликация.** 3 дубля между реестрами сведены к каноническим ID: `AUD-UX-001` и `AUD-DOC-001` → `AUD-SEC-001`; `AUD-SEC-010` → `AUD-TOK-002`. Ещё 3 ID `AUD-TECH-002/008/016` помечены в источнике как `MERGED`. Таким образом, из 112 ID в файлах уникальных находок — **106** (17 High / 43 Medium / 46 Low). Из-за переноса area при дедупликации счётчики по областям немного отличаются от сумм по потокам: Security 18 (2 High), Business 19 (2), Tokens 13 (5), Performance 14 (4), Reliability 21 (4), UX 11 (0), Docs 10 (0).
3. **Противоречие G5 vs G1 по `invites role=admin`.** `06-SECURITY.md` §5 помечает «admin может пригласить admin» как `[гипотеза]`/замечание, а `findings-BIZ.md` (`AUD-BIZ-002`, High, confirmed) подтверждает репро R3. В реестре учтено как High (`AUD-BIZ-002`); SEC-замечание — кросс-ссылка.
4. **Противоречие G5 vs G1 по viewer.** `06-SECURITY.md` §3 относит «Viewer не пишет (403)» к подтверждённым сильным сторонам, но `AUD-BIZ-001` (репро R2) показывает обход в собственном чате. Верно второе: «viewer read-only» подтверждён только для `conversationRole=viewer`, а не для tenant-роли.
5. **Число moderate-уязвимостей.** В `G0` вывод `npm install` даёт 8 moderate, а `npm audit --json` — 9 moderate. В отчёте и реестре использовано значение 9 (по `npm audit --json`, как в `AUD-BASE-005`).
6. **Счётчики тестов.** ТЗ §14.2 указывает api 69/69 и providers 9/9, фактически 92/92 и 10/10 (`AUD-DOC-006`); заявление agent 2032/2032 воспроизводится только при наличии кириллического TTF (`AUD-BASE-002`, `AUD-DOC-006`). В сводках использованы фактические числа G0.
7. **Area `Docs / Tokens` у `AUD-TOK-014`.** В реестре отнесён к Docs (первая область в исходнике); при подсчёте «по потокам» остаётся в TOK (14). Это объясняет расхождение Tokens 13 vs 14.
8. **`AUD-TECH-011/015` имеют Area `Docs` при префиксе TECH.** В реестре отнесены к Docs по полю Area; в потоке G4 они входят в 17 ID. Отсюда Docs 10 = 7 DOC-файла + TOK-014 + TECH-011/015 (с учётом дедупликации DOC-001).
9. **`AUD-PERF-003` в реестре отнесён к Performance, а не Reliability** (Area в источнике — «Performance (SSE reconnect/correctness hot path)»); в отчёте G4 он же упомянут как критичный для надёжности. На счётчики не влияет (4 High в Performance включают его).
10. **Связанные, но не объединённые находки** (чтобы не потерять разные последствия): `AUD-BIZ-005`↔`AUD-TECH-006`, `AUD-BIZ-013`↔`AUD-SEC-003`, `AUD-BIZ-003`↔`AUD-TOK-010`, `AUD-BIZ-004`↔`AUD-TECH-010`, `AUD-TOK-003`↔`AUD-TECH-020`, `AUD-PERF-008`↔`AUD-TECH-009`, `AUD-UX-004`↔`AUD-DOC-005`. Полный список — `09-FINDINGS-REGISTER.md` §2.
11. **Оценка «17 High» включает 2 High-кросс-ссылки, ставшие alt-ID**; если считать по исходным файлам, High — 19 (с UX-001 и DOC-001). В отчёте везде используется дедуплицированное значение 17.
12. **Два разных порога «production ready».** G1/G2/G5 дают «GO WITH CONDITIONS» по своим областям; G4 — «после High → GO WITH CONDITIONS». Синтез ужесточает общий вердикт до **NO-GO** в текущем виде из-за совокупности 17 High (включая дефолтные модели DeepSeek и ролевые дыры). Это осознанное решение синтеза, а не противоречие потоков.
13. **Не сверялось повторно:** ссылки `файл:строка` в `findings-*` приняты как есть (потоки G0–G6 проверяли их на HEAD `aed29b9f`); синтез не перечитывал код приложения, чтобы не выйти за рамки read-only и сроков. Расхождение `main = 2ce645dd` (план) vs `aed29b9f` (фактический HEAD) объясняется docs-only коммитом с планом аудита (см. `README-COORDINATION.md`).
14. **В `06-SECURITY.md` §4** указано «High — 2; Medium — 7; Low — 8», в `findings-SEC.md` — 17 ID; совпадает. В `05-TECH` сводка содержит 20 строк с 3 MERGED → 17 уникальных; в `09-REGISTER` §1.3 это отражено.
15. **BLOCKED-список неполон по потокам:** часть ограничений (например, полный ревью `apps/agent/.pi/*`, многопроцессные гонки, долгосрочный рост БД) сформулирована как «не проверялось»/`[гипотеза]`, а не как `BLOCKED`; в §10 сведено воедино без изменения классификации потоков.

16. **Проверка `MASTER-PLAN-GRIHA.md` (приложен к треду; 336 строк, дата 2026-12-19).** Документ в целом совпадает с выводами аудита и во многом описывает желаемое состояние. Расхождения заявлений с фактом:
    - §3.3 «Напоминания в общем чате… доставка в чат и notifications (Telegram/Web Push)» — фактически notification создаётся только создателю (`AUD-BIZ-004`), участники получают лишь сообщение в ленте (и PWA не обновляет ленту без reload — `AUD-UX-003`).
    - §3.4 «retention/cleanup событий» — очищаются только журнальные таблицы; `messages`/`turns`/`conversation_events`/`attachments`/`voice_assets` растут (`AUD-TECH-009`, `AUD-PERF-008`).
    - §3.5 «agent 2032/2032», «PWA E2E 7 passed» — в среде аудита: agent 2028/4 (шрифт, `AUD-BASE-002`), E2E `BLOCKED` (нет `libglib`) и покрытие только 7 сценариев (`AUD-BASE-007`); «8 moderate» vs 9 по `npm audit --json`.
    - §3.5 «инженер задеплоил… `griha-api`/`griha-ai` работают, `/ready` ok» — live-прод не проверялся (`BLOCKED`); в `deploy/` нет `griha-api.service`, Containerfile не стартует API (`AUD-TECH-013`).
    - §6.1 KPI «ни один turn не превышает `dailyTokenBudget`/`tokenBudgetDaily`» — не выполняется: `MAX_ITER=4` без перепроверки (`AUD-TOK-009`), subagent без лимитов (`AUD-TOK-002`), Telegram вне лимитов (`AUD-TOK-008`).
    - §6.1 «Ошибки turn < 2%; retry rate, queue lag, approval latency — в логах/метриках» — метрик/SLO у API нет (`AUD-TECH-014`), retry/backoff отсутствует (`AUD-TECH-007`).
    - §6.2 DoD: «viewer не пишет» — не выполняется (`AUD-BIZ-001`); «нет известных critical/high» — 17 High в реестре; «`serverStt`/`serverTts` включены, голос проверен на iPhone» — `BLOCKED`.
    - §2.4 «`fast` для диалога, `main` для секретаря» — фактически `fast == main == deepseek-chat` (`AUD-TOK-001`); §3.1 «`deepseek-v4-pro`» отсутствует в каталоге (`AUD-DOC-007`).
    - §7 митигация prompt injection опирается на «allowlist инструментов», который не enforced (`AUD-SEC-001`).
    Позитивно: §5 (P0/P1/P2) и §6.2 уже честно перечисляют значительную часть остатка (голос, resource grants, reply/recap, DST, метрики, Postgres/S3) — эти пункты не являются скрытыми багами; аудит фиксирует лишь несоответствие раздела «сделано» и KPI/DoD фактическому коду. `AUD-DOC-001` (allowlist заявлен как реализованный) остаётся единственным High по документации.

---

*Отчёт подготовлен потоком S (Synthesis) на основании файлов `01`–`08`, `findings/findings-*.md` и `APPENDIX-EVIDENCE/` по состоянию на 2026-12-19. Код приложения и чужие файлы не изменялись.*
