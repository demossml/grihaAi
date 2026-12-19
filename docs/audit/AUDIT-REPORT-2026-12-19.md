# Аудит проекта Griha AI / «Гриша-Секретарь»

- **Дата:** 2026-12-19
- **Источник кода:** `https://github.com/demossml/grihaAi`
- **Ветка:** `main`
- **Аудируемый коммит:** `a44be3fb9be29f3670372c6fe6046959e7bcff38` (`docs(secretary): add economy dialogue mode plan`)
- **Клон для аудита:** `/tmp/grihaAi-audit` (чистый clone)
- **Режим:** read-only аудит; код приложения не изменялся.
- **Дополнительно:** сверка с локальным рабочим деревом `/Users/dmitrijsuvalov/grihaAi` и с ТЗ `docs/TECHNICAL-SPECIFICATION-GRIHA.md` (файл есть локально, но отсутствует в GitHub-снимке).

## 1. Итоговый вердикт

**Статус: GO для разработки и staging после публикации локальных изменений; NO-GO для «100 из 100» и production-запуска без закрытия P0.**

Код в GitHub-снимке проходит все автоматические проверки (typecheck, lint, build, 67 API-тестов, 2032 agent-теста, 4/4/9 тестов пакетов), критических/высоких уязвимостей в production-зависимостях нет (0 critical, 0 high, 8 moderate). Но **100/100 сейчас нет** по трём причинам:

1. **GitHub `main` отстаёт от локальной работы:** экономный диалог, usage/бюджет, правки PWA и ТЗ не закоммичены/не запушены. В удалённом `main` есть только план `docs/PLAN-ECONOMY-DIALOGUE.md`, но нет его реализации и нет `docs/TECHNICAL-SPECIFICATION-GRIHA.md`.
2. **Не закрыты продуктовые P1-функции:** реальная доставка уведомлений/Web Push, серверные STT/TTS, embeddings/RAG, OAuth-интеграции, UI-интеграции, E2E/CI.
3. **Не проверены живые внешние контуры:** Telegram BotFather/секреты, домен/HTTPS/Caddy, реальный DeepSeek-ключ, установка PWA на телефон и голос на устройстве. Это требует инженера/владельца.

## 2. Проверки, выполненные на GitHub-снимке

| Проверка | Команда | Результат |
|---|---|---|
| Установка | `npm install` | OK |
| Typecheck | `npm run typecheck` | **35/35 successful** |
| Lint | `npm run lint` | **OK** |
| Build | `npm run build` | **21/21 successful** |
| `@griha/secretary-core` | `npm test -w @griha/secretary-core` | **4/4 pass** |
| `@griha/secretary-data` | `npm test -w @griha/secretary-data` | **4/4 pass** |
| `@griha/providers` | `npm test -w @griha/providers` | **9/9 pass** |
| `@griha/api` | `npm test -w @griha/api` | **67/67 pass** |
| `@griha/agent` | `npm test -w @griha/agent` | **2032/2032 pass** |
| Production audit | `npm audit --omit=dev` | **0 critical, 0 high, 8 moderate** |
| Секреты | `git grep` по токенам/ключам | Только тестовые фикстуры (`sk-test-secret`, `sk-secret` и т.п.) |
| Git-снимок | `git log -1` | `a44be3fb...`; рабочее дерево clone чистое после проверки |

### 2.1. Важное расхождение GitHub и локального дерева

Локальное рабочее дерево на момент аудита:

```text
 M apps/api/src/app/auth/permissions.ts
 M apps/api/src/app/index.ts
 M apps/api/src/app/turns/worker.ts
 M apps/api/src/routes/app/chat.ts
 M apps/secretary/src/app.ts
 M apps/secretary/src/styles.css
 M packages/secretary-core/src/index.ts
 M packages/secretary-data/src/store.ts
?? apps/api/src/app/turns/context-builder.ts
?? apps/api/src/economy.test.ts
?? docs/TECHNICAL-SPECIFICATION-GRIHA.md
```

`git diff --stat`: **8 файлов, +408 / -52**. Эти изменения **не входят** в `origin/main` (`a44be3f`).

## 3. Находки

| ID | Severity | Область | Статус |
|---|---|---|---|
| AUD-01 | **P0** | Репозиторий/релиз | GitHub `main` не содержит актуальную реализацию и ТЗ |
| AUD-02 | **P0** | Экономный диалог | Реализация из `PLAN-ECONOMY-DIALOGUE` отсутствует в GitHub-снимке |
| AUD-03 | **P0** | Production | Не выполнен живой запуск/проверка Telegram, HTTPS, DeepSeek, телефона |
| AUD-04 | P1 | Уведомления | Нет реальной доставки Telegram/Web Push |
| AUD-05 | P1 | Голос/RAG | Нет серверных STT/TTS и embeddings по умолчанию |
| AUD-06 | P1 | Провайдеры | Anthropic/Gemini видны в UI/схеме, но адаптеры не реализованы |
| AUD-07 | P1 | Интеграции | OAuth-коннекторы календаря/почты/CRM не подключены к API/PWA |
| AUD-08 | P1 | Качество | Нет автоматических PWA E2E/CI/load/chaos проверок в репозитории |
| AUD-09 | P2 | SaaS | Нет Postgres/Redis/S3, billing/quotas и полноценной multi-tenant эксплуатации |
| AUD-10 | P2 | Опции | Linked environments UI, MCP UI, ACP/coding sandbox, native, realtime voice не реализованы |
| AUD-11 | P2 | Масштабирование | Нет доказательств нагрузки SSE/чатов, backup/restore drill |

### AUD-01 (P0) - GitHub `main` не является полным источником истины

**Доказательство:**
- В клоне `/tmp/grihaAi-audit` HEAD = `a44be3f`.
- `docs/TECHNICAL-SPECIFICATION-GRIHA.md` в клоне отсутствует.
- В клоне отсутствуют `apps/api/src/app/turns/context-builder.ts` и `apps/api/src/economy.test.ts`.
- В клоне нет изменений в `worker.ts`, `chat.ts`, `apps/secretary/src/app.ts`, `store.ts`, которые есть в локальном рабочем дереве.
- В удалённом `docs/PLAN-ECONOMY-DIALOGUE.md` написано, что реализация должна быть, но кода в `main` нет.

**Последствия:** деплой из GitHub не получит экономный режим, usage/бюджет, PWA-переключатель режимов и актуальное ТЗ. Аудит и CI проверяют не тот код, который ожидает владелец.

**Что сделать:** закоммитить и запушить рабочее дерево (включая ТЗ и `context-builder.ts`), после чего повторить аудит уже на новом `origin/main` и зафиксировать новый commit hash.

### AUD-02 (P0) - Экономный диалог не реализован в GitHub-снимке

**Доказательство (удалённый `main`, `apps/api/src/app/turns/worker.ts`):**
- `buildMessages()` берёт последние **20** сообщений (`listMessages(..., { limit: 20 })`).
- В `adapter.chat()` всегда передаются **все `TOOLS`**, роль всегда `main` (`role: iteration === 0 ? "main" : "main"`).
- Нет `context-builder`, нет `dialogueState`, нет `daily_token_budget`, нет `/api/app/usage`, нет режима `chat/agent/auto`.
- PWA `apps/secretary/src/app.ts` не содержит `dialogueMode`, `mode-chip`, usage card, auto-send/barge-in из ТЗ.
- В `@griha/api` 67 тестов, а ТЗ/локальная реализация заявляют 69 (добавлены `economy.test.ts`).

**Последствия:** каждый диалог отправляет лишнюю историю и весь каталог инструментов, не использует быстрый профиль, не соблюдает дневной бюджет и не показывает расход.

**Что сделать:** опубликовать локальную реализацию, затем проверить/дописать её до контракта:
- `DialogueContextBuilder`: system prefix → summary → recent messages → top-K memory → user message; строгие лимиты по бюджету;
- `chat` без tools + `fast`-модель + `maxTokens ≈ 300`; `agent` с JIT tools; `auto` без LLM-классификатора;
- таблица `dialogue_state`, summary каждые 12+ сообщений;
- `provider_usage` breakdown + дневной лимит + `/api/app/usage`;
- PWA mode chip, usage card, авто-отправка STT в `chat`, TTS по предложениям, barge-in;
- тесты бюджета/режимов/лимита/сводки.

### AUD-03 (P0) - Production-контур не проверен

**Не проверялось и не может быть подтверждено из репозитория:**
- Telegram bot token, owner IDs, BotFather Main Mini App, команды `/app`/`/pult` в реальном чате;
- DNS/Caddy/HTTPS `mini.67coffee.ru`, прокси/VPN для Telegram API и DeepSeek;
- реальный DeepSeek API-ключ, latency, расход и лимиты;
- установка PWA `/app/` на телефон, service worker, push/permissions, реальный голос;
- backup/restore и `deploy/update-safe.sh` на сервере.

**Что сделать:** пройти чек-лист production-активации в `ACTION-PLAN-TO-100-2026-12-19.md`, фаза P0; приложить вывод `curl /health`, `/ready`, `/api/app/meta`, `/app/`, журналы сервисов и живой smoke в Telegram.

### AUD-04 (P1) - Нет реальной доставки уведомлений

**Доказательство:**
- `apps/api/src/routes/app/push.ts` отдаёт `vapid-public-key`, хранит subscriptions и notifications, но **sender отсутствует**.
- `TurnWorker` при диспетчеризации напоминаний создаёт запись notifications; реальная отправка в Telegram/Web Push не подключена.
- `apps/agent` имеет Telegram-транспорт, но отдельного моста `notifications → Telegram` для PWA/секретаря нет.

**Что сделать:** dispatcher в `TurnWorker`/отдельном worker: due reminder → notification → Telegram/Web Push; idempotency key, dedupe, retry/backoff, quiet hours, отчёт о доставке. Для Web Push добавить `web-push`/VAPID sender и тесты с mock transport.

### AUD-05 (P1) - STT/TTS/embeddings не подключены по умолчанию

**Доказательство:**
- `apps/api/src/routes/app/voice.ts` использует только `options.transcribe`/`options.tts`; без инъекции возвращает `503 stt_not_configured` / `tts_not_configured`.
- PWA использует браузерные Web Speech API/MediaRecorder и `speechSynthesis` как fallback.
- DeepSeek - текстовая модель; аудио/embedding API у него нет.
- В `apps/agent/src/runtime/memory` есть FTS/память, но production embeddings/vector pipeline не подключён.

**Что сделать:** выбрать локальный/внешний STT и TTS (whisper.cpp/Piper или провайдер), зарегистрировать адаптеры через `@griha/stt`/`@griha/tts`; добавить embeddings-адаптер и store; указать явные env-флаги и fallback. Для MVP допустимо оставить браузерный голос, но тогда явно исключить серверный голос из критериев 100/100.

### AUD-06 (P1) - Провайдеры Anthropic/Gemini заявлены, но не реализованы

**Доказательство:**
- `apps/api/src/app/providers/routes.ts` принимает `kind: "anthropic" | "gemini"`.
- `packages/providers/src/registry.ts` поддерживает только `mock`, `deepseek`, `openai`, `openai_compatible`, `ollama`; для остальных throws `provider_not_supported`.
- `capabilities.ts`/catalog честно пишут «Native adapter is not implemented yet».

**Что сделать:** либо скрыть/заблокировать Anthropic/Gemini в UI и API до реализации, либо добавить адаптеры с отдельными тестами. DeepSeek/OpenAI-compatible остаётся P0.

### AUD-07 (P1) - OAuth/календарь/почта/CRM не подключены

**Доказательство:**
- В `apps/agent/src/services/connectors` есть `ConnectorStore` и `OAuthService` (Google/Notion/Atlassian конфигурации), но в `apps/api/src/routes/app` нет соответствующих маршрутов, а в PWA нет экрана подключения.
- В `apps/agent/src/providers/providers.ts` календарь/почта/CRM/бухгалтерия пока Noop-провайдеры.

**Что сделать:** добавить OAuth connect/callback/status/disconnect, хранение и refresh токенов в зашифрованном виде, tool adapters, UI в PWA, тесты с mock OAuth; проверить scopes и revoke.

### AUD-08 (P1) - Нет автоматических PWA E2E и CI-пайплайна в репозитории

**Доказательство:**
- В репозитории нет `.github/workflows`, нет Playwright/Cypress-конфигурации и тестов в `apps/secretary`.
- `npm test` покрывает backend-пакеты; PWA проверялся вручную/через внешний headless-скрипт.
- Нет k6/autocannon/chaos-сценариев.

**Что сделать:** добавить CI (install → typecheck → lint → build → unit/integration → `npm audit` → secret scan), Playwright smoke для `/app/` (pairing/dev-login, chat SSE, stop, composer, voice mock, settings, approval), нагрузочный smoke на 10-50 SSE/чатов, тест restore из backup.

### AUD-09 (P2) - Multi-tenant/SaaS и billing не готовы

**Доказательство:**
- Есть `tenant_id` и роли, но хранилище по умолчанию SQLite-файлы без Postgres/Redis/S3, без миграции на общий пул и без billing.
- Нет quotas/usage billing, изоляции файлов/аудио в объектном хранилище, платёжного провайдера.

**Что сделать:** только после стабилизации single-tenant: PostgreSQL + pgvector, Redis/очередь, S3/MinIO для voice/вложений, tenant isolation tests, quotas/billing, fleet/миграции.

### AUD-10 (P2) - Опциональные возможности

Не реализованы или не выведены в интерфейс: linked environments UI/relay, MCP-каталог/подключение из PWA, ACP/coding sandbox/worktrees/diff/PR, native iOS/Android, realtime speech-to-speech. Они не входят в MVP секретаря; включать только отдельными фича-флагами и после P0/P1.

### AUD-11 (P2) - Масштабирование и восстановление не проверены

Нет подтверждённых замеров p95/p99 latency, throughput SSE, очереди turn, размера SQLite/роста истории, поведения при сбоях провайдера/Telegram/диска. `TurnWorker` в API-процессе опрашивает БД; для 10-50 одновременных диалогов нужен нагрузочный baseline и план выноса worker/БД.

## 4. Матрица соответствия ТЗ (снимок GitHub)

| Область ТЗ | Статус в `main` | Комментарий |
|---|---|---|
| Auth/pairing/sessions/capabilities/IDOR | Реализовано | Тесты API проходят; dev guard и logout в схеме |
| Telegram-бот/команды/группы/правила | Реализовано в коде | Живой Telegram — BLOCKED |
| Mini App Пульт | Реализовано | Часть mini-settings = metadata, не runtime |
| Виджеты/календарь/таблица/access | Реализовано | Реальный getChatMember требует сети/токена; live providers — hooks |
| PWA T3-mobile thread + voice UI | Реализовано | Без economy-переключателя/usage в удалённом `main` |
| API `/api/app/*` | Реализовано | `/usage`, budget, dialogue mode отсутствуют в удалённом `main` |
| Провайдеры DeepSeek/OpenAI-compatible/BYOK | Реализовано | Anthropic/Gemini только заявлены |
| Экономный диалог | **Не реализовано в GitHub** | Есть только план + локальные незакоммиченные изменения |
| Память/задачи/напоминания | Частично | CRUD/FTS есть; embeddings и реальная доставка — нет |
| STT/TTS | Частично | Браузерный fallback; серверные адаптеры не подключены |
| Web Push/уведомления | Частично | Подписки/VAPID endpoint есть; sender/Telegram bridge нет |
| OAuth/календарь/почта/CRM | Не реализовано | Есть заготовки в agent, нет интеграции в API/PWA |
| Security/rate limit/SSRF/audit | Реализовано | Последние правки аудита в `4d4ca9c`; тесты проходят |
| CI/E2E/load/backup drill | Не реализовано/не проверено | Нет `.github/workflows`, Playwright/k6-конфигов |
| Multi-tenant/SaaS/billing | Не реализовано | tenant_id есть, Postgres/Redis/S3/биллинг отсутствуют |
| Linked environments/MCP UI/ACP/native/realtime | Не реализовано | Опционально P2 |

## 5. Что уже работает и подтверждено

- Предыдущие исправления аудита (`4d4ca9c`) присутствуют в GitHub: logout/revoke сессий, dev guard, voice asset lifecycle, approvals/permission modes, роли/jobs, rate limiting, SSRF URL policy, strict widget membership, timeout/cancel, dependency upgrades, `/ready`, audit pagination.
- `npm audit --omit=dev`: **0 critical / 0 high / 8 moderate** (migrate moderate separately).
- Секреты в репозитории не найдены, кроме тестовых фикстур.
- API-тесты покрывают auth, providers, chat/SSE, approvals, jobs, tasks/reminders, memory, widgets, voice, IDOR/capability.
- Agent-тесты покрывают legacy Telegram/агентный runtime, OCR/PDF/Excel/напоминания/расходы/workspace и т.д.

## 6. Ограничения аудита

Аудит не заменяет:
- живой smoke в Telegram и на телефоне;
- проверку HTTPS/Caddy, BotFather, VPN/прокси;
- проверку реального DeepSeek API и расходов;
- реальный микрофон/динамик iOS/Android/Telegram WebView;
- проверку backup/restore и safe update на сервере.

Эти пункты нужно закрыть в фазе P0/P1 плана действий и приложить доказательства (curl, логи, скриншоты/замеры).

## 7. Следующий шаг

1. Опубликовать локальные изменения (`git add` + commit + push) и обновить `docs/TECHNICAL-SPECIFICATION-GRIHA.md` в `main`.
2. Повторить аудит на новом `origin/main` (ожидаемо: API 69/69, economy context/budget/usage присутствуют).
3. Закрыть P0 production-активацию с инженером.
4. Идти по [ACTION-PLAN-TO-100-2026-12-19.md](./ACTION-PLAN-TO-100-2026-12-19.md).

## 8. Артефакты

- Клон для аудита: `/tmp/grihaAi-audit`
- Отчёт: `docs/audit/AUDIT-REPORT-2026-12-19.md`
- План действий: `docs/audit/ACTION-PLAN-TO-100-2026-12-19.md`
