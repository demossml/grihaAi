# План действий: Griha AI → 100 из 100

- **Дата:** 2026-12-19
- **База:** [AUDIT-REPORT-2026-12-19.md](./AUDIT-REPORT-2026-12-19.md)
- **Аудируемый снимок:** GitHub `main`, commit `a44be3f`
- **Цель:** привести «Гришу-Секретаря» к состоянию 100/100: опубликованный воспроизводимый код, экономный диалог, безопасность, реальный запуск, интеграции и проверяемое качество.

## 1. Что считаем «100 из 100»

Оценка по 6 блокам (итого 100):

| Блок | Вес | Критерий 100/100 |
|---|---:|---|
| 1. Репозиторий и релиз | 20 | `main` = источник истины; clean clone проходит install/typecheck/lint/build/tests; ТЗ и планы в репозитории; CI зелёный |
| 2. Экономный диалог | 20 | контекст по бюджету, summary, top-K памяти, `chat/agent/auto`, usage breakdown, дневной лимит, PWA-переключатель, замеры ≤2k input / ≤300 output |
| 3. Безопасность и надёжность | 20 | auth/IDOR/capability/approvals/rate limit/SSRF/timeout/cancel/backup restore проверены тестами и smoke; 0 critical/high |
| 4. Продуктовое ядро | 15 | Telegram + PWA + Пульт + виджеты + задачи + память работают end-to-end в staging и на телефоне |
| 5. Интеграции | 15 | реальная доставка напоминаний (Telegram/Web Push), STT/TTS или явное решение, embeddings/RAG, OAuth-коннекторы |
| 6. Эксплуатация и масштаб | 10 | `/ready`, метрики, логи, backup/restore drill, load smoke; P2 SaaS/биллинг — по отдельному решению |

P0 = без этого нельзя запускать/считать готовым. P1 = полноценный секретарь. P2 = масштаб/опции.

## 2. P0 — закрыть до следующего релиза

### P0.1. Опубликовать актуальный код и ТЗ на GitHub

**Проблема:** AUD-01/AUD-02 — локальные изменения экономичного диалога, PWA и ТЗ не в `main`.

**Действия:**
1. Проверить `git status`; добавить:
   - `apps/api/src/app/turns/context-builder.ts`
   - `apps/api/src/economy.test.ts`
   - изменения в `apps/api/src/app/{auth/permissions.ts,index.ts,turns/worker.ts,routes/app/chat.ts}`
   - изменения в `packages/secretary-core/src/index.ts`, `packages/secretary-data/src/store.ts`
   - изменения в `apps/secretary/src/{app.ts,styles.css}`
   - `docs/TECHNICAL-SPECIFICATION-GRIHA.md`, `docs/audit/*`
2. Commit + push `main`.
3. Проверить в чистом clone:
   ```bash
   git clone --depth 1 --branch main https://github.com/demossml/grihaAi /tmp/grihaAi-clean
   cd /tmp/grihaAi-clean
   npm install
   npm run typecheck && npm run lint && npm run build
   npm test -w @griha/secretary-core
   npm test -w @griha/secretary-data
   npm test -w @griha/providers
   npm test -w @griha/api
   npm test -w @griha/agent
   npm audit --omit=dev
   ```
4. Зафиксировать commit hash в `docs/audit/AUDIT-REPORT-<новая дата>.md`.

**Acceptance:** clean clone не содержит uncommitted/untracked; API-тесты ≥69 и economy-тесты в `main`; ТЗ доступно в `main`.

### P0.2. Проверить/добить экономный диалог после публикации

**Файлы:** `apps/api/src/app/turns/context-builder.ts`, `worker.ts`, `apps/api/src/routes/app/chat.ts`, `packages/secretary-data/src/store.ts`, `apps/secretary/src/app.ts`.

**Проверить контракт:**
- `chat` mode: без tools, быстрый профиль, `maxTokens` 300, короткий system prompt; в PWA переключатель `Авто/Диалог/Секретарь`.
- `agent` mode: JIT-инструменты (не весь каталог), `main`/reasoning, `maxTokens` 600, tool results не раздувают prompt.
- `auto`: детерминированная эвристика, без дополнительного LLM-классификатора.
- Context budget: стабильный system prefix → summary → последние 4-8 реплик → top-K памяти → user message; лимит на весь input.
- Summary: таблица `dialogue_state`, обновление при >12 сообщениях, сохранение `last_summarized_message_id`, удаление дублей.
- Accounting: `provider_usage` breakdown (context/summary/memory/tools/output/cache-hit), `GET /api/app/usage`, `daily_token_budget`, отказ/предупреждение при превышении.
- PWA: usage card, настройка дневного лимита, режим отображается в composer, STT auto-send в `chat`, TTS по предложениям, barge-in.

**Тесты (обязательные):**
- бюджет: 20 сообщений истории → в prompt попадает только разрешённое окно;
- summary: 14+ сообщений → summary создан, старые сообщения не дублируются;
- tool budget: `chat` не отправляет `tools`; `agent` отправляет ≤2 схемы;
- дневной лимит: превышение блокирует вызов и пишет понятную ошибку;
- usage endpoint возвращает breakdown; PWA показывает его в настройках;
- E2E: переключение режима, отправка, ответ, usage card, лимит.

**Acceptance:** замер на диалоге: средний input ≤2k токенов, голосовой ответ ≤300 токенов, тесты бюджета зелёные; в отчёте есть фактические числа (не только оценка).

### P0.3. Production-активация с инженером

**Проверить/выполнить на сервере:**
- `GRIHA_SECRETARY_PWA=1`, `GRIHA_SECRETARY_WORKER=1`, `GRIHA_APP_URL=https://mini.67coffee.ru/app`, `GRIHA_MINI_OWNER_IDS=<id>`, `NODE_ENV=production`;
- `DEEPSEEK_API_KEY` или BYOK через PWA; `GRIHA_MASTER_KEY`/файл `master.key` с правами 0600;
- Caddy: `/app/*`, `/api/app/*`, существующие `/`, `/mini`, `/api/mini/*`, `/api/widgets/*` → `griha-api`; TLS;
- BotFather `@griha_ai_bot`: Main Mini App URL = `https://mini.67coffee.ru/`, short name;
- `griha-ai.service`: `GRIHA_SECRETARY_PWA=1`, `GRIHA_APP_URL`, owner allowlist; `/app` в личке;
- прокси/VPN для `griha-api` (нужен для `getChatMember` в strict-виджетах) и `griha-ai`.

**Smoke-доказательства:**
```bash
curl -fsS https://mini.67coffee.ru/health
curl -fsS https://mini.67coffee.ru/ready
curl -fsS https://mini.67coffee.ru/api/app/meta
curl -s -o /dev/null -w '%{http_code} /app/\n' https://mini.67coffee.ru/app/
curl -s -o /dev/null -w '%{http_code} /app/app.js\n' https://mini.67coffee.ru/app/app.js
curl -s -o /dev/null -w '%{http_code} /app/icons/icon-192.png\n' https://mini.67coffee.ru/app/icons/icon-192.png
```
- Telegram: `/app` → код → вход в PWA; `/pult` → Пульт; сообщение в группе → виджет → участник открывает;
- телефон: PWA установлена/открывается без горизонтального скролла, голос push-to-talk, задача, память, провайдер, approval;
- приложить версии сервисов (`git rev-parse --short HEAD`, `systemctl status` без секретов).

**Acceptance:** все команды 200/ok; живой smoke на телефоне и в Telegram; логи без ошибок/утечек.

### P0.4. CI и защита релиза

Добавить `.github/workflows/ci.yml` (или аналог для текущего хостинга):
- `npm ci`; `npm run typecheck`; `npm run lint`; `npm run build`;
- тесты пакетов/API/agent (или быстрый subset + nightly full);
- `npm audit --omit=dev --audit-level=high`;
- secret scan (`gitleaks`/простой grep по паттернам);
- запрет merge при падении.
- PWA E2E (Playwright) минимум: `/app/`, dev-login/pairing, чат+SSE, stop, voice mock, settings, approval.
- На сервере: `deploy/update-safe.sh` + проверка `/ready` + backup перед обновлением.

**Acceptance:** PR с любым изменением автоматически проходит CI; тег/релиз содержит зелёный CI и backup path.

## 3. P1 — полноценный секретарь

### P1.1. Реальная доставка уведомлений и напоминаний

**Файлы:** `apps/api/src/routes/app/push.ts`, `apps/api/src/app/turns/worker.ts`, `packages/secretary-data/src/store.ts`, Telegram-мост в `apps/agent`, PWA service worker.

**Задачи:**
- dispatcher due reminders → notifications (idempotency `reminder:{id}:{nextRunAt}`), статусы pending/sent/failed, attempts, retry/backoff;
- Telegram sender: напоминание в нужный чат/пользователя; учитывать proxy/VPN, rate limits;
- Web Push sender: `web-push`/VAPID (public/private ключи в env), payload, click URL `/app/`; удаление просроченных subscriptions;
- quiet hours/приоритеты/дедупликация; настройки в PWA;
- тесты: due → notification → mock sender; повтор не дублирует; сбой не ломает turn; VAPID отсутствует → degraded, не падение.

**Acceptance:** напоминание из чата реально приходит в Telegram (и Web Push там, где поддерживается); есть журнал доставки; повторный запуск не дублирует.

### P1.2. STT/TTS и голос

**Решение:** DeepSeek не даёт аудио API. Выбрать один путь и зафиксировать:
- A) локальные модели (whisper.cpp / faster-whisper + Piper) на сервере;
- B) внешний STT/TTS провайдер (ключи в vault);
- C) браузерный Web Speech API как единственный fallback (тогда серверный голос явно исключить из 100/100).

**Задачи:** адаптеры `@griha/stt`/`@griha/tts`, `/api/app/voice/transcribe|tts`, лимиты размера/длительности, cleanup ассетов, streaming TTS по предложениям, barge-in, метрики latency (STT → LLM → первый токен → TTS), тесты с mock/локальным провайдером.

**Acceptance:** голосовой сценарий на телефоне: запись → STT → короткий ответ → TTS; первый звук ≤2-3 c; при сбое STT/TTS — понятный fallback, не зависание.

### P1.3. Embeddings/RAG и память

**Задачи:** embeddings-адаптер (локальный/внешний), таблица векторов (SQLite `sqlite-vec` сейчас, pgvector позже), батч-индексация, top-K с учётом tenant/user/чат, порог релевантности, очистка/retention, PII-фильтр, тесты изоляции и качества поиска.
**Acceptance:** поиск по памяти релевантнее FTS; нет утечки между пользователями; удаление памяти удаляет и индекс.

### P1.4. OAuth-интеграции (календарь/почта/CRM)

**Задачи:** API `/api/app/connectors/*`, OAuth start/callback/status/disconnect, шифрование refresh-токенов, scopes, tool-адаптеры (calendar events, email summary), PWA-экран, тесты с mock OAuth; провайдеры не должны быть Noop в UI.
**Acceptance:** пользователь подключает Google Calendar/почту (или выбранный сервис), видит события/письма в агенте, может отключить и удалить токены.

### P1.5. Провайдеры и модели

- Скрыть/заблокировать `anthropic`/`gemini` до реализации адаптеров либо реализовать adapter + capability matrix + тесты.
- Ротация master key/ключей, `test connection`, fallback/retry, лимиты RPM/дневные токены, отображение usage/cost.
- Реальный DeepSeek smoke: тест соединения, streaming, tool calls, лимит, ошибка 429/401/таймаут.

**Acceptance:** UI не предлагает нерабочие провайдеры; DeepSeek end-to-end; при 429/401/500 пользователь видит понятную ошибку; ключ не утекает.

### P1.6. Linked environments/MCP UI — минимальный уровень

- PWA-экран списка peers/окружений (статус, health, подключение/отключение) поверх существующего `peers` API.
- MCP-каталог/подключение инструментов в PWA с capability и тестами; не давать MCP доступ ко всем файлам/секретам.

**Acceptance:** владелец видит linked environments и MCP-подключения, действия ограничены capability/approval.

## 4. P2 — масштаб и опции (после стабилизации single-tenant)

- **PostgreSQL + pgvector + Redis/очередь + S3/MinIO** для multi-tenant/SaaS; миграция SQLite→Postgres с тестом на копии.
- **Квоты/биллинг:** usage metering, тарифы, платёжный провайдер, лимиты per-tenant.
- **Load/chaos:** k6/autocannon на 10-50 SSE/чатов, лимит очереди, деградация провайдера, диск/БД, restore drill.
- **Опции:** ACP/coding sandbox, native iOS/Android, realtime speech-to-speech, advanced widgets/report builder.
- Для каждого P2 — отдельное решение владельца, чтобы не размывать P0/P1.

## 5. Роли и зависимости

| Задача | Владелец | Зависимость |
|---|---|---|
| Publish main + TZ + economy | Разработчик/агент | локальные изменения |
| Production env/Caddy/BotFather/HTTPS | Инженер | доступы/секреты |
| DeepSeek key / STT-TTS выбор | Владелец + инженер | бюджет/провайдер |
| CI/E2E | Разработчик/агент | после P0.1 |
| P1 уведомления/голос/RAG/OAuth | Разработчик/агент + инженер | ключи/аккаунты |
| P2 SaaS/биллинг | Владелец + разработчик | отдельное решение |

## 6. 100/100 Definition of Done (финальный чек-лист)

- [ ] `main` clean clone: install/typecheck/lint/build/все тесты/`npm audit` зелёные; ТЗ и отчёты в `main`.
- [ ] P0.2: economy-режим реально работает в `chat/agent/auto`, usage/дневной лимит/переключатель в PWA, замеры приложены.
- [ ] P0.3: production smoke Telegram + PWA + телефон + виджет группы; скриншоты/curl/логи.
- [ ] P0.4: CI блокирует регрессии; PWA E2E и audit/secret scan автоматические.
- [ ] P1.1: напоминание доставлено в Telegram/Web Push; идемпотентность/повтор.
- [ ] P1.2: выбранный голосовой контур работает на телефоне; latency/fallback.
- [ ] P1.3: память с embeddings/RAG и изоляцией.
- [ ] P1.4: минимум один OAuth-коннектор с connect/disconnect и tool.
- [ ] P1.5: UI не обещает нереализованные провайдеры; DeepSeek end-to-end.
- [ ] Нет critical/high уязвимостей; 8 moderate разобраны или приняты с планом.
- [ ] Backup/restore drill и safe update проверены на копии/сервере.
- [ ] Открытые P2 явно отмечены как вне scope или запланированы отдельно.

## 7. Быстрый план на первые PR

1. **PR-1:** publish economy/TZ + clean-clone test + обновить audit report.
2. **PR-2:** CI workflow + Playwright PWA smoke.
3. **PR-3:** финальная проверка economy/usage + метрики/тесты на реальном mock provider.
4. **PR-4:** notification dispatcher + Telegram sender + Web Push sender (mock-first).
5. **PR-5:** STT/TTS адаптер (по выбранному решению) + voice E2E.
6. **PR-6:** embeddings/RAG + OAuth connector.
7. **PR-7:** production activation чек-лист с инженером и отчёт о smoke.

## 8. Что нужно от владельца/инженера перед стартом

1. Разрешение закоммитить/запушить локальные изменения (или доступ для этого).
2. Telegram: bot token, owner ID, BotFather Main Mini App, proxy/VPN.
3. Домен/HTTPS/Caddy и серверные env.
4. DeepSeek API-ключ (или решение использовать только BYOK).
5. Решение по STT/TTS: локальные модели или внешний провайдер; бюджет.
6. Решение по OAuth-интеграциям первого релиза (календарь/почта/что-то ещё).
7. Решение, входит ли P2 SaaS/биллинг/native/realtime в текущую цель 100/100.
