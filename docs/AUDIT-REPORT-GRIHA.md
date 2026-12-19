# Отчёт аудита Гриши

Дата: 2026-12-19 · Версия кода: `c199c74` (`main`) · Область: `grihaAi` (Telegram-бот, Пульт, PWA «Гриша-Секретарь», API, widgets, provider gateway, БД, deploy-скрипты).
Формат: по плану [AUDIT-PLAN-GRIHA.md](./AUDIT-PLAN-GRIHA.md). Аудит выполнен на локальной копии репозитория; live staging/Telegram/HTTPS-проверки помечены `BLOCKED` (нет доступа к серверу/секретам).

## 1. Итог

- Автоматические проверки: **PASS** (`typecheck 35/35`, `lint OK`, `build 21/21`, API **63/63**, agent **2032/2032**, пакеты `secretary-core` 4/4, `secretary-data` 4/4, `providers` 7/7).
- Секреты в репозитории: **PASS** (найдено только тестовое значение в unit-тесте secret-filter, не реальный ключ).
- Найдено реальных дефектов: **12** (High - 4, Medium - 6, Low - 2).
- Live-проверки Telegram/PWA на реальном сервере/телефоне, DeepSeek-ключ, STT/TTS, Web Push, BotFather/Caddy, backup/restore, нагрузка: **BLOCKED** (нет доступа/ключей в этой среде).
- Итоговый статус: **GO WITH CONDITIONS** - код собирается и тесты зелёные, но перед production-запуском нужно закрыть High-находки и выполнить staging smoke.

## 2. Находки

### F-01 [High] Logout не отзывает серверную сессию; `/auth/sessions` недоступен
**Где:** `apps/api/src/app/index.ts` (skip `/auth/` в `routes.use`), `apps/api/src/app/auth/routes.ts` (`/logout`, `/sessions`).
**Причина:** middleware пропускает все пути, содержащие `/auth/`, поэтому `c.get("appUser")` в `/auth/logout` и `/auth/sessions` всегда `undefined`. Logout очищает только browser cookie; запись сессии в БД остаётся валидной до 30 дней.
**Воспроизведение:** dev-login -> `me` 200 -> `POST /api/app/auth/logout` -> `GET /api/app/me` с той же cookie -> **200**.
**Влияние:** украденная/скопированная cookie продолжает работать после «Выйти»; `/auth/sessions` всегда 401.
**Рекомендация:** получать сессию из cookie внутри `/logout`/`/sessions` (либо не пропускать эти пути через skip), отзывать текущую/все сессии, добавить регрессионный тест.

### F-02 [Medium] Voice API возвращает несуществующий `assetId`; файл-сирота при отсутствии STT
**Где:** `apps/api/src/routes/app/voice.ts`, `packages/secretary-data/src/store.ts` (`createVoiceAsset`).
**Причина:** route генерирует `assetId` для имени файла, но `store.createVoiceAsset` создаёт собственный `id = shortId("va")`. В ответе возвращается route-`assetId`, которого нет в БД. Кроме того, файл и запись создаются до проверки `options.transcribe`, поэтому при `503 stt_not_configured` остаётся мусор.
**Воспроизведение:** `POST /api/app/voice/transcribe` (injected STT) -> 200 `assetId=va_...` -> `GET /api/app/voice/assets/<assetId>` -> **404**.
**Влияние:** аудио-ассеты нельзя получить по выданному ID; рост orphan-файлов/записей.
**Рекомендация:** использовать возвращённый из БД `asset.id` в ответе (или принимать id в store); проверять наличие STT до записи файла; добавить тест на `GET /voice/assets/:id` и cleanup.

### F-03 [High, условный] Dev-эндпоинты дают owner-сессию без аутентификации при `GRIHA_SECRETARY_DEV=1`
**Где:** `apps/api/src/app/config.ts`, `apps/api/src/app/auth/routes.ts` (`/dev-login`, `/pair/request`, `/claims`).
**Причина:** при включённом devMode любой клиент, достучавшийся до публичного API, получает owner-сессию (`/auth/dev-login`) или одноразовый owner-код (`/auth/pair/request`). Никакого ограничения по loopback/секрету нет.
**Влияние:** случайное включение dev-флага на сервере = полный доступ к Грише любому из сети.
**Рекомендация:** разрешать dev-login только с loopback или по отдельному `GRIHA_SECRETARY_DEV_TOKEN`; в production явно запрещать `GRIHA_SECRETARY_DEV`; проверять в `/ready`.

### F-04 [High] Approvals/permission modes не применяются в агентном worker
**Где:** `apps/api/src/app/turns/worker.ts` (`executeTool`), `packages/secretary-core/src/mode-limit.ts`, `packages/secretary-data/src/store.ts` (`app_approvals`, `getPermissionMode`).
**Причина:** `executeTool` напрямую выполняет `task_create`, `reminder_create`, `memory_save` и не вызывает `getPermissionMode`, `toolApprovalDecision`, `createApproval`/`consumeApproval`. API approvals и PWA-центр существуют, но worker не создаёт approval-запросов и не проверяет режим.
**Влияние:** `permissionMode=readonly` не блокирует write-инструменты в чате; `strict` не спрашивает подтверждение; UI «Подтверждения» не влияет на выполнение инструментов. Это несоответствие заявленной permission-модели и потенциальная опасность при добавлении внешних/опасных tools.
**Рекомендация:** добавить в Tool Registry risk/capability, проверять `toolApprovalDecision` перед каждым tool, создавать `app_approval` и переводить turn в `waiting_approval`; после approve проверять `actionHash` и consume; тесты на readonly/strict/approve/reject.

### F-05 [Medium] Роль member может запускать jobs/subagent; глобальный `DEEPSEEK_API_KEY` используется для любого пользователя
**Где:** `packages/secretary-core/src/index.ts` (`ROLE_CAPABILITIES.member` включает `jobs`), `apps/api/src/routes/app/jobs.ts`, `apps/api/src/app/providers/service.ts` (`getRuntime` fallback на `process.env.DEEPSEEK_API_KEY`).
**Причина:** member имеет capability `jobs`, может создавать `subagent`-задачу с произвольным prompt. Если у пользователя нет своего провайдера, `getRuntime` берёт общий env-ключ DeepSeek.
**Воспроизведение:** member-сессия -> `GET /api/app/jobs` 200, `POST /api/app/jobs {kind:"noop"}` 200.
**Влияние:** расход общего ключа/выполнение subagent member-пользователем; сейчас приложение в основном одно-владельческое, но при появлении member-аккаунтов это privilege/cost escalation.
**Рекомендация:** разделить `jobs.read/write` и `jobs.subagent`; subagent только admin/owner или с собственным провайдером; env-ключ только для owner/admin; тесты ролей.

### F-06 [Medium] Нет rate limiting на auth/chat/voice/upload
**Где:** `apps/api/src/app/auth/routes.ts`, `apps/api/src/app/index.ts`, `apps/api/src/routes/app/chat.ts`, `apps/api/src/routes/app/voice.ts`.
**Причина:** отсутствуют лимитеры на `/auth/pair/claim`, `/chat/*/messages`, `/voice/transcribe` (25 МБ), `/chat/turns/.../stream`; нет защиты от массовых попыток/параллельных SSE.
**Влияние:** brute-force/DoS, перегрузка SQLite/диска/CPU, множество открытых SSE.
**Рекомендация:** лимит по IP/пользователю на auth/chat/voice/SSE connection, лимит размера тела, backoff на failed pairing, мониторинг 429.

### F-07 [Medium] SSRF через `baseUrl` провайдера
**Где:** `apps/api/src/app/providers/routes.ts` (`baseUrl: z.string().url()`), `packages/providers/src/openai-compatible.ts` (`healthCheck`/`chat`).
**Причина:** владелец может указать произвольный URL, включая `http://127.0.0.1`, `http://169.254.169.254`, внутренние сервисы; API сделает запрос с Bearer-ключом и может раскрыть ответы/внутренние сервисы.
**Влияние:** SSRF/утечка ключа на подконтрольный сервер; в multi-tenant/remote сценарии выше.
**Рекомендация:** валидировать URL (https в prod, allowlist/deny private IP, DNS-rebinding защита), отдельный флаг для Ollama/localhost; не отправлять ключ на не-TLS.

### F-08 [Medium] Групповые виджеты по умолчанию fail-open по launch-token
**Где:** `packages/widgets/src/access.ts` (`tokenMember`), `apps/api/src/routes/widgets.ts` (`makeDefaultMembershipChecker`).
**Причина:** если `GRIHA_WIDGET_VERIFY_MEMBERSHIP !== "1"`, checker возвращает `null`; `evaluateWidgetAccess` при валидном launch-token считает пользователя участником чата. Ссылку можно переслать/скопировать; пользователь с Telegram-аккаунтом получит доступ к виджету (включая табель/данные).
**Влияние:** утечка групповых данных при пересылке ссылки; для чувствительных данных не соответствует fail-closed.
**Рекомендация:** для `chat`-виджетов с PII включить строгую проверку по умолчанию (token + getChatMember), либо явно хранить `allowTokenOnly` в access; документировать и тестировать.

### F-09 [Medium] Нет timeout на streaming провайдера; cancel не прерывает зависший fetch
**Где:** `apps/api/src/app/turns/worker.ts` (`AbortController`/`for await`), `packages/providers/src/openai-compatible.ts` (`fetch` без timeout), `apps/api/src/routes/app/chat.ts` (`/cancel` только меняет статус).
**Причина:** `cancelTurn` не связан с AbortController текущего запроса; worker проверяет cancel только при получении очередного chunk/итерации. `fetch` к провайдеру без таймаута; heartbeat turn только на итерациях. При зависшем соединении turn может долго оставаться `running`; после истечения lease возможен повторный claim в multi-worker.
**Рекомендация:** передавать AbortController в worker и абортить при cancel/timeout; установить fetch timeout на idle/первый токен; heartbeat во время стрима; тест «провайдер не отвечает + cancel».

### F-10 [High] Production-зависимости содержат 2 critical и 8 high уязвимостей
**Где:** `package-lock.json`, `npm audit --omit=dev`.
**Факт:** `23 vulnerabilities (1 low, 12 moderate, 8 high, 2 critical)`. Critical: `@earendil-works/pi-coding-agent` (via `cross-spawn`, `minimatch`, `semver`, `undici`), fix требует major upgrade до 1.10.0. High: `undici`, `ws`, `exceljs` (via `unzipper`/`uuid`), `pptxgenjs` (via `image-size`), `zod <4.6.6`, `brace-expansion`.
**Влияние:** DoS/argument injection/TLS/архивные атаки в зависимостях агента/экспорта; критично для публичного сервиса.
**Рекомендация:** запланировать обновление `@earendil-works/pi-coding-agent` и `zod`/`ws`/`exceljs`/`pptxgenjs`, прогнать agent/API тесты; не делать слепой `npm audit fix --force` без регрессии.

### F-11 [Medium] `/ready` всегда `storage:true` и не проверяет БД/worker/provider
**Где:** `apps/api/src/index.ts` (`GET /ready`).
**Причина:** readiness возвращает `storage: true` константой, `config: Boolean(cfg)`; не проверяет открытие secretary.sqlite, worker loop, provider, доступность voice/мастер-ключа.
**Влияние:** оркестратор/мониторинг считает сервис готовым при сломанной БД/worker; safe update smoke может пройти ложно.
**Рекомендация:** проверять `PRAGMA quick_check`/простую запись, наличие миграций, worker status, master key decryption, disk write; вернуть 503 при критичном сбое.

### F-12 [Low] Аудит ограничен глобальными 100 строками и фильтруется после выборки
**Где:** `apps/api/src/app/index.ts` (`GET /audit`), `packages/secretary-data/src/store.ts` (`listAudit(100)`).
**Причина:** `listAudit(100)` берёт последние 100 событий всех tenants, затем фильтрует по tenant; при активном multi-tenant аудит может быть неполным/пустым.
**Рекомендация:** фильтр tenant/user в SQL и пагинация; не полагаться на LIMIT до фильтра.

## 3. Что проверено и прошло

- `npm ci`/сборка/typecheck/lint/build: **PASS** (`typecheck 35/35`, `build 21/21`).
- Тесты: API **63/63**, agent **2032/2032**, `secretary-core` **4/4**, `secretary-data` **4/4**, `providers` **7/7**.
- Секреты в git: **PASS** (только тестовая строка в `secret-filter.test.ts`).
- Изоляция conversation/task/memory/provider/widget/approval по tenant/user: **PASS** по API-тестам (IDOR-проверки).
- Capability enforcement для providers/chat/memory/approvals/widgets/push: **PASS** (кроме F-05).
- InitData: подпись, `auth_date`, `signature` в data-check-string проверены тестами; **PASS**.
- Provider BYOK: AES-256-GCM roundtrip/AAD, ключ не отдаётся в API, mock/DeepSeek-совместимый SSE-парсер, ошибки 401/429/5xx: **PASS** тестами.
- SSE: `retry: 2000`, `Cache-Control: no-store, no-transform`, heartbeat, budget, `afterSeq`, `done`: **PASS** тестами.
- Widgets: валидация схемы, шаблон timesheet (календарь/таблица), access/token/revoke/expiry, actions/idempotency: **PASS** тестами.
- PWA: артефакты `/app/`, `manifest`, `sw`, `icons`, `/app/app.js`: **PASS** (API static test); XSS-экранирование шаблонов проверено статически.
- Задачи/напоминания/память/провайдеры/фоновые задачи: базовые CRUD и worker `digest`/`subagent`: **PASS** тестами.

## 4. BLOCKED / не проверено в этой среде

- Живой Telegram (`@griha_ai_bot`, pairing `/app`, группы, права, webhook/polling) - нет доступа/секретов.
- Live DeepSeek-ключ и реальная модель (latency/качество/429) - нет ключа; проверены mock/fake fetch.
- Реальный `/app` на HTTPS/телефоне, установка PWA, service worker/Web Push - нет staging/домена.
- Реальный STT/TTS (микрофон/аудио) - в коде есть browser fallback + интерфейсы; внешний провайдер не проверялся.
- BotFather Main Mini App, Caddy, systemd/Quadlet, VPN/прокси, backup/restore и safe update на сервере - нет доступа.
- Нагрузка 10–50 одновременных чатов/SSE и fault-injection (kill worker/API, диск) - не выполнялись.
- `npm audit` fix/обновление зависимостей - не выполнялся (нужен отдельный PR с регрессией).

## 5. Известные ограничения (не новые баги, но должны быть в отчёте)

- Реальная доставка напоминаний в Telegram/Web Push не подключена: создаются `notifications`/`reminder_dispatch`, но transport отсутствует.
- Серверный STT/TTS не подключён к внешнему провайдеру (DeepSeek не даёт audio); работает browser fallback.
- PWA UI для очереди/steer (`normal/steer/interrupt`) и linked environments/MCP не полностью выведен; API/worker для части есть.
- ACP coding adapter / sandbox / worktrees / diff / PR не включён (опциональный skill).
- PWA `GRIHA_SECRETARY_PWA` и `GRIHA_SECRETARY_WORKER` выключены по умолчанию; включаются env.

## 6. Приоритет исправлений

1. **F-01** - logout/revoke сессий (security).
2. **F-04** - реальная проверка permission modes/approvals в worker (security/functional).
3. **F-03** - запрет dev-login на публичном интерфейсе.
4. **F-10** - обновление критичных зависимостей.
5. **F-02/F-09** - voice asset ID/cleanup и timeout/cancel стрима.
6. **F-05/F-06/F-07/F-08** - роли/лимиты/SSRF/строгая membership-политика.
7. **F-11/F-12** - readiness/аудит.

## 7. Приложение: команды воспроизведения

- F-01/F-02: локальный сценарий с `createApp`/`createSecretaryRuntime` (dev-login -> logout -> me; voice transcribe -> asset GET) воспроизведён 2026-12-19: `me after logout 200`, `voice asset fetch by returned id 404`.
- F-05: member-сессия -> `GET /jobs`/`POST /jobs` 200.
- F-10: `npm audit --omit=dev` -> 23 vulnerabilities (2 critical, 8 high, 12 moderate, 1 low).
