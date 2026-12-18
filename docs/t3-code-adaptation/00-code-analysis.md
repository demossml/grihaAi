# Глубокий разбор T3 Code: что реально берём в Гришу

**Источник анализа:** `pingdotgg/t3code`, ветка `main`, коммит `63a036c1bebea9d181ba05e8fb69ebfff83d09e5` (2026-12-18).
**Лицензия:** MIT (Copyright (c) 2026 T3 Tools Inc). Небольшие участки кода можно переносить с сохранением copyright notice в `THIRD_PARTY_NOTICES.md`.
**Объём репозитория:** ~1.99 ГБ; это полноценный продукт (server, web, desktop, mobile, ACP/провайдеры, source-control, relay), а не библиотека.

## 1. Главный вывод

T3 Code - **control plane для coding-агентов** на стеке **Effect + Effect Schema + Effect SQL/Stream + React Compiler + Electron/Mobile**. Гриша - **секретарь** на стеке **plain TypeScript + Hono + Zod/TypeBox + better-sqlite3 + vanilla PWA + Telegram**. Поэтому:

- **Копировать крупные модули T3 нельзя** - они завязаны на Effect-сервисы, огромные Schema-контракты и coding-домен. Это даст переписывание половины сервера.
- **Брать напрямую можно только небольшие pure-модули** (канонический JSON, каталог моделей, mode-limit, оценка размера JSON, SSE-паттерн).
- **Остальное берём как архитектурные правила и UX-паттерны**, реализуя на нашем стеке.
- **Coding-специфику (worktrees, git, terminal, preview, PR/issues, ACP-реестр) не тащим в ядро**.

## 2. Что показал анализ исходников

| Модуль T3 Code | Размер | Что внутри | Вывод для Гриши |
|---|---:|---|---|
| `apps/server/src/orchestration-v2/Orchestrator.ts` | ~805 КБ | Команды → события, сериализация, turn/run state machine, проверки режимов | **Не копировать**; взять принцип: команда не делает I/O, события и проекции пишутся транзакционно, side effects - через outbox |
| `packages/contracts/src/orchestrationV2.ts` | ~214 КБ | Полные wire-схемы thread/run/item/approval/capabilities/projection | **Не копировать целиком**; взять slim-подмножество в `@griha/secretary-core` |
| `apps/server/src/orchestration-v2/EventSink.ts` | ~69 КБ | Транзакционная запись событий + проекций + outbox + публикация подписчикам | Взять схему; наша реализация проще: SQLite-транзакция + `turn_events` + `outbox` |
| `apps/server/src/orchestration-v2/EffectWorker.ts` | ~56 КБ | Воркер side-effects, lanes, retries, recovery, finalization | Взять правила recovery/lanes, не код |
| `packages/provider-core/src/server/ProviderAdapter.ts` | ~45 КБ | Адаптер провайдера, capabilities, events, errors, steer/interrupt, runtime policy | Взять subset capability/error/event-модели; наш `@griha/providers` проще |
| `packages/client-runtime/src/connection/supervisor.ts` | ~82 КБ | Единый retry-owner, probe перед reconnect, backoff, wakeups, кэш/подписки | Взять алгоритм (rewrite ~200 строк в PWA), не копировать Effect |
| `apps/web/src/components/ChatView.tsx` | ~217 КБ | Полный React-UI coding-чата | **Не копировать**; взять UX-паттерны (timeline, approvals, reconnect) |
| `apps/server/src/auth/EnvironmentAuth.ts` | ~75 КБ | Сессии, scopes, pairing, capabilities | Взять правила narrowing/access:write, не код |
| `apps/server/src/auth/SessionStore.ts` | ~47 КБ | Хешированные сессии, DPoP/bearer, отзыв | Взять модель хеширования/отзыва; DPoP отложить |
| `apps/server/src/auth/PairingGrantStore.ts` | ~31 КБ | Одноразовые pairing grants, TTL, narrowing | Взять идею; у нас уже есть pairing-коды PWA |
| `packages/contracts/src/auth.ts` | ~28 КБ | Scope enum, legacy/narrowing, responses | Взять модель scopes/проверки, не весь enum |
| `packages/contracts/src/clientRpcPermissions.ts` | ~9 КБ | Таблица method → required scopes | Взять формат таблицы для наших routes |

### Три ключевых инварианта T3, которые нам точно нужны

1. **Durable intent.** Сначала фиксируем намерение/событие, потом выполняем I/O. ACK = намерение принято, а не работа выполнена. Side effects идут через outbox/worker и могут быть переиграны только по правилам recovery.
2. **Честные capabilities/permissions.** Провайдер/клиент заявляет только то, что реально умеет; нельзя эмулировать permission mode, скрывать несовместимость или выдавать больше прав, чем у родителя. Все токены/подсессии только сужают scope.
3. **Состояние и транспорт разделены.** Клиент хранит проекцию/курсор; reconnect не должен терять события или показывать ложный live-статус. Один retry-owner на соединение, probe перед заменой сокета, кэш не маскирует offline.

## 3. Что берём как код (маленькие MIT-модули)

Перед переносом каждого файла: добавить `THIRD_PARTY_NOTICES.md` с MIT-текстом T3 Tools Inc; в файле оставить ссылку на оригинал и copyright; не тащить Effect-импорты.

| ID | Что берём | Откуда | Как адаптируем | Куда у нас |
|---|---|---|---|---|
| C1 | `canonicalizeJson` (детерминированный JSON с сортировкой ключей) | `packages/contracts/src/canonicalDigest.ts` | **Не берём FNV-1a как security hash.** Берём только canonicalize; action_hash считаем SHA-256 (`node:crypto`) | `packages/secretary-core/src/canonical-json.ts` + approvals |
| C2 | `classifyCatalogModels`, `applyCatalogDefault`, `applyModelCatalog` - слияние каталога моделей/дефолтов/legacy | `packages/provider-core/src/server/ModelCatalog.ts` | Убрать Effect-типы; заменить на наши `ModelDescriptor`; добавить DeepSeek-модели и aliases | `packages/providers/src/model-catalog.ts` |
| C3 | `exceededDispatchModeLimit`, `narrowToCeiling`, `runtimeModeCeilingRefusal` - проверка mode-ceiling | `apps/server/src/orchestration-v2/DispatchModeLimit.ts` | Заменить `RuntimeMode/InteractionMode` на наши `PermissionMode`/`capabilityLimit`; учесть «права только сужаются» | `packages/secretary-core/src/mode-limit.ts` |
| C4 | `jsonStringBytes`, `estimateJsonBytes`, `estimateSerializedBytes` - быстрая оценка JSON-байтов | `apps/server/src/orchestration-v2/LiveStreamBudget.ts` | Перенести pure-функции + WeakMap-кэш; лимиты для SSE/буфера событий (items/bytes/overflow → reconnect) | `apps/api/src/app/turns/stream-budget.ts` |
| C5 | SSE-паттерн: heartbeat, `no-store, no-transform`, `x-accel-buffering: no`, пропуск битого события с логом | `apps/server/src/eventStreamResponse.ts` | Переписать на Web Streams/Hono; исправить текущий SSE (добавить no-transform, heartbeat 20с, drop счётчик) | `apps/api/src/routes/app/chat.ts` |
| C6 | Таблица method → required scopes и семантика `sessionGrantsScope`/`authScopeRequiredResponse` | `packages/contracts/src/clientRpcPermissions.ts`, `packages/contracts/src/auth.ts`, `apps/server/src/auth/RpcAuthorization.ts` | Взять таблицу как шаблон; наши capabilities в `@griha/secretary-core`, Hono middleware `requireScope`; не тащить legacy-scope совместимость, T3-методы и DPoP | `apps/api/src/app/auth/permissions.ts` |
| C7 | `ProviderCapabilities`/`ProviderAdapterEvent`/ошибки как **подмножество**: честные capabilities, `usage_limit`, interrupt timeout, steer unsupported/declined | `packages/provider-core/src/server/ProviderAdapter.ts`, `packages/contracts/src/orchestrationV2.ts` | Взять только необходимые поля/классы (streaming, tools, steering, approvals, subagents, context, usage), реализовать plain TS | `packages/providers/src/capabilities.ts` |
| C8 | `ModelCapabilities`/`ProviderOptionDescriptor` (опции модели/режима) | `packages/contracts/src/model.ts` | Взять структуру option-дескрипторов для UI и проверки `currentValue`; без Effect Schema | `packages/providers/src/types.ts` |

> `canonicalJsonDigest` из T3 - это FNV-1a 64-bit для UI/дедупликации. Для approval `action_hash` безопаснее SHA-256/HMAC. Это осознанное улучшение, а не копия.

## 4. Что переносим как паттерн (код пишем свой)

| ID | Паттерн T3 | Где в T3 смотреть | Что конкретно внедряем у нас | Наш план |
|---|---|---|---|---|
| P1 | Durable event sourcing: команда → события → проекции + outbox → effect worker | `Orchestrator.ts`, `EventSink.ts`, `EffectWorker.ts`, docs `01_architecture.md` | Команды без I/O; транзакция `turn_events` + `outbox`; воркер с lease/attempt; recovery правил; idempotency/receipts | [01-thread-protocol.md](./01-thread-protocol.md), [02-steering-queue.md](./02-steering-queue.md) |
| P2 | Thread projection + cursor + snapshot/delta + dedupe | `orchestrationV2Projection.ts`, `threadSnapshotHttp.ts`, `threadHistoryController.ts` | Snapshot + `seq`, курсор только после применения, partial timeline, resume, no duplicates; PWA reducer | [01-thread-protocol.md](./01-thread-protocol.md), [09-pwa-thread-timeline.md](./09-pwa-thread-timeline.md) |
| P3 | Provider lifecycle/capabilities/honest permissions/model manifest | `ProviderAdapter.ts`, `ModelCatalog.ts`, docs `03_providers.md` | Capability matrix; не эмулировать modes; ошибки `usage_limit/transient/auth/context_overflow`; bundled manifest + remote refresh; role→model | [05-provider-gateway.md](./05-provider-gateway.md) |
| P4 | Permissions/scopes/approval semantics | `auth.ts`, `clientRpcPermissions.ts`, `RpcAuthorization.ts`, `PairingGrantStore.ts` | Capability catalog; narrowing only; method→scope; pairing TTL; `access:write` для выдачи credential; approvals с action_hash | [03-approvals.md](./03-approvals.md), [04-capabilities.md](./04-capabilities.md) |
| P5 | Connection supervisor | `client-runtime/src/connection/supervisor.ts`, docs `09_connection-runtime.md` | Один retry-owner; jittered backoff; probe живого SSE/канала до reconnect; online/visibility wakeups; разделение transport health и data freshness | [09-pwa-thread-timeline.md](./09-pwa-thread-timeline.md) (раздел reconnect) |
| P6 | Remote/linked environments | docs `05_remote.md`, `06_t3-connect.md`, `peerLinks`, `PeerThreadRelay` | Environment registry + pairing + scope ceiling; linked thread stream как тот же формат (read-only); без Clerk/T3 Connect/relay/cloudflared на старте | [07-remote-control-plane.md](./07-remote-control-plane.md), [08-linked-environments.md](./08-linked-environments.md) |
| P7 | Server updates: trial + backup + commit/rollback | docs `07_server-updates.md`, `serviceLauncher` | Preflight → snapshot → migrate → start trial → `/ready` + smoke → commit/rollback; retained snapshot; не продолжать user-stopped/waiting-approval turns | [13-env-health-safe-update.md](./13-env-health-safe-update.md) |
| P8 | Background tasks/subagents/restart recovery | `EffectWorker.ts`, `DelegateLaunches`, `RestartContinuation.ts` | Separate job worker, lease/retry, subagent capability subset, restart continuation only for eligible runs | [11-background-tasks-subagents.md](./11-background-tasks-subagents.md) |
| P9 | Провайдерский `ProviderHost`/MCP/skills boundaries | docs `03_providers.md`, `runtime/mcp`, `toolset` | Tool registry с capability, MCP access levels, skills не расширяют права, untrusted tool results | [12-mcp-skills.md](./12-mcp-skills.md) |
| P10 | UI-паттерны T3 | `ChatView`, `ComposerContextPermissions`, `CommandPalette`, `ConnectionStatusDot`, `ConfirmDialogHost` | Timeline действий, permission badge, approvals, provider picker, reconnect indicator, command palette (позже) - **переписать на нашем PWA**, без React-копипасты | [09-pwa-thread-timeline.md](./09-pwa-thread-timeline.md), [10-pwa-approvals-providers.md](./10-pwa-approvals-providers.md) |

## 5. Что НЕ берём (осознанно)

### 5.1. Стек и крупные файлы
- **Effect/Effect Schema/Layer/Atom/Effect SQL/Effect HTTP** - перевод Гриши на Effect ради T3-кода не оправдан: у нас уже работают Hono + Zod/TypeBox + better-sqlite3. Берём идеи, не рантайм.
- `Orchestrator.ts` (805 КБ), `orchestrationV2.ts` (214 КБ), `ChatView.tsx` (217 КБ), `supervisor.ts` (82 КБ), `EnvironmentAuth.ts` (75 КБ), `EventSink.ts` (69 КБ), `EffectWorker.ts` (56 КБ) - **не вендорить**.
- React Compiler/Tailwind/Electron/Mobile Nitro - не переносим сейчас; PWA у нас на vanilla TS.

### 5.2. Coding-функции
- Worktrees, git operations, source-control providers (GitHub/GitLab/Bitbucket/Azure/Forgejo…), terminal (Ghostty/PTY), preview/tunnel, PR/issues/Jira/Linear, ACP Registry и десятки coding-провайдеров, agent sessions import, mobile IDE.
- Это отдельный продукт; в Грише они не нужны для секретаря. Возможны позже как отдельный skill `coding` ([06-acp-coding-adapter.md](./06-acp-coding-adapter.md), [14-optional-coding-sandbox.md](./14-optional-coding-sandbox.md)).

### 5.3. Облако/идентичность
- T3 Connect (Clerk, relay Worker, Durable Objects, cloudflared, device approval, managed tunnels) - слишком тяжёлая и завязанная на инфраструктуру T3.
- DPoP и WebSocket tickets - полезны, но **не в MVP**; на старте достаточно HttpOnly cookie/paired bearer + scoped tokens + HTTPS. DPoP можно добавить на этапе remote hardening.
- Desktop frontend picker/Electron IPC/pop-out windows - не нужны для PWA.
- Огромный набор провайдеров (`provider-cursor/kiro/muse/opencode/...`) - DeepSeek-first; адаптеры остальных добавляем по мере необходимости.

### 5.4. Что не копируем даже как код
- FNV-1a digest для security-решений (`canonicalJsonDigest`) - только canonicalize; хеш - SHA-256.
- `sendWidget`/Telegram-специфику T3 не содержит; наш виджет-контур уже свой.
- T3 shell/скрипты установки/обновления - берём протокол, а не systemd/launcher T3 (у нас свой deploy).

## 6. Оптимальный список внедрения (что реально делаем)

### Волна 0 - безопасность/контракты (малый объём, максимальный эффект)
1. **C1 + approval action hash**: canonical JSON + SHA-256; привязать approvals к `toolCallId + args + turnId`.
2. **C3 + C6**: `mode ceiling` и таблица route/method → capability; narrowing only; middleware `requireCapability`.
3. **C5 + C4**: усилить SSE (heartbeat/no-transform/drop bad event) + лимит буфера событий (`items/bytes`) с reconnect-подсказкой.
4. **C2 + C7 + C8**: каталог моделей, capability matrix, честные ошибки провайдера и usage limits.

### Волна 1 - надёжный диалог и UX
5. **P1 + P2**: event-sourcing light (receipts, atomic event+projection+outbox, effect lanes), resumable stream, queue/steer/cancel, snapshot+delta.
6. **P10 (часть)**: PWA timeline: activity/tool/approval карточки, reconnect, permission badge, provider picker.
7. **P4**: approvals UI в PWA/Telegram, session grants, permission modes.

### Волна 2 - внешние контуры
8. **P5**: connection supervisor в PWA (один retry-owner, probe, backoff).
9. **P6**: remote/linked environments: pairing, scoped tokens, mode ceiling; без T3 Connect/Clerk.
10. **P7**: server update trial/backup/rollback + `/ready`, backup scripts.

### Волна 3 - масштаб и автоматизация
11. **P8**: background jobs/subagents + restart recovery rules.
12. **P9**: MCP registry + access levels + skills.
13. **P3 (добор)**: model manifest refresh, cost/usage метрики.

### Волна 4 - опционально
14. **ACP/coding adapter + sandbox/worktrees** (только отдельный skill и фича-флаг).

## 7. Критерии, почему именно такой выбор

- **Максимальный эффект за минимальный объём:** canonical JSON/SHA-256, scopes, mode ceilings, SSE/budget, model catalog - это небольшие изменения, закрывающие реальные риски безопасности/надёжности.
- **Совместимость со стеком:** не требуют Effect/React/Electron; работают в Hono/vanilla TS/SQLite.
- **Польза для секретаря:** timeline, approvals, providers, remote/update - нужны; worktrees/terminal/PR - нет.
- **Лицензионная чистота:** MIT позволяет переносить C1-C8 с notice; крупные модули всё равно не копируем.

## 8. Что делаем первым PR

**PR-1 `feat(core): t3-aligned contracts and security baseline`**
- `canonicalJson` + `actionHash` (SHA-256) в `@griha/secretary-core`.
- `mode-limit` (адаптация C3) + `capability` middleware/таблица (C6).
- `ProviderCapabilities`/ошибки/usage limit (C7/C8) + `ModelCatalog` (C2).
- SSE `eventStreamResponse`-паттерн (C5) + `stream-budget` (C4).
- Тесты: canonical hash tamper, scope narrowing, mode ceiling, model catalog, SSE reconnect/overflow.

**PR-2** - event protocol/queue/steer + PWA timeline.
**PR-3** - approvals UI + permission modes.
**PR-4** - connection supervisor + remote environments.
**PR-5** - update/backup + jobs/MCP.
